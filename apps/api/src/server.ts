import { readFileSync } from "node:fs";
import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { parseOrigins } from "./cors.ts";
import { POOL_CLOSE_SECONDS, checksCertificate, createDb, isLocalHost } from "./db.ts";
import { createAdminAuth } from "./require-admin.ts";
import { createImageResolver } from "./resolve-image.ts";
import { createStorage } from "./storage.ts";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function requireEnv(name: string): string {
  return (
    process.env[name] ||
    fail(`${name} is not set. Copy .env.example to .env at the repository root.`)
  );
}

function readDatabaseUrl(): string {
  const value = requireEnv("DATABASE_URL");
  const valid =
    URL.canParse(value) && ["postgres:", "postgresql:"].includes(new URL(value).protocol);
  return valid ? value : fail("DATABASE_URL must be a postgresql:// URL. See .env.example.");
}

function readPort(): number {
  const value = process.env.PORT || "3000";
  const port = Number(value);
  return Number.isInteger(port) && port > 0 && port < 65536
    ? port
    : fail(`PORT must be a whole number from 1 to 65535, not "${value}".`);
}

const databaseUrl = readDatabaseUrl();
const target = new URL(databaseUrl);
if (!isLocalHost(target) && !checksCertificate(target)) {
  console.warn("The database connection is encrypted, but the API does not check its certificate.");
}
const { db, close } = createDb(databaseUrl);
const storage = createStorage({
  url: process.env.SUPABASE_URL,
  key: process.env.SUPABASE_KEY,
  publicUrl: process.env.SUPABASE_PUBLIC_URL,
});
if (!storage) {
  console.warn(
    "File upload is off. SUPABASE_URL or SUPABASE_KEY is missing or not valid, or SUPABASE_PUBLIC_URL is not valid.",
  );
}
const auth = createAdminAuth(process.env.SUPABASE_URL);
if (!auth) {
  console.warn(
    "Admin sign-in is off. SUPABASE_URL is missing or not valid, so every admin route answers 401.",
  );
}
const app = createApp({
  db,
  storage,
  auth,
  corsOrigins: parseOrigins(process.env.CORS_ORIGINS),
  resolveImage: createImageResolver(),
  privacyPage: readFileSync(new URL("privacy.html", import.meta.url), "utf8"),
});
const hostname = process.env.HOST || "127.0.0.1";

const server = serve({ fetch: app.fetch, hostname, port: readPort() }, ({ address, port }) => {
  console.log(`API on http://${address}:${port}, database at ${new URL(databaseUrl).host}`);
});

let closing = false;

function shutdown() {
  if (closing) fail("Second stop signal. Exiting without waiting for open requests.");
  closing = true;
  const requests = setTimeout(
    () => fail("Open requests did not finish in 10 seconds. Exiting."),
    10_000,
  ).unref();
  server.close(() => {
    clearTimeout(requests);
    const limit = POOL_CLOSE_SECONDS + 2;
    setTimeout(
      () => fail(`The database pool did not close in ${limit} seconds. Exiting.`),
      limit * 1000,
    ).unref();
    close().then(
      () => process.exit(0),
      (error: unknown) =>
        fail(
          `The database pool did not close: ${error instanceof Error ? error.message : String(error)}`,
        ),
    );
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
