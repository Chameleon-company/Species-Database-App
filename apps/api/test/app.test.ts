import { spawn, spawnSync } from "node:child_process";
import { createServer, type AddressInfo } from "node:net";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.ts";
import { createDb, isLocalHost, tlsFor } from "../src/db.ts";
import { species_en } from "../src/db/schema.ts";
import { LOCAL_DATABASE_URL, createLocalDb } from "./local-db.ts";

const pick = (env: NodeJS.ProcessEnv, names: string[]) =>
  Object.fromEntries(names.flatMap((name) => (env[name] === undefined ? [] : [[name, env[name]]])));

const local = createLocalDb();
const app = createApp({ db: local.db });

afterAll(() => local.close());

describe("GET /api/health", () => {
  it("returns ok without a database call", async () => {
    const res = await app.request("/api/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });
});

describe("GET /privacy", () => {
  it("serves the page as HTML to anyone", async () => {
    const res = await createApp({ db: local.db, privacyPage: "<title>Privacy</title>" }).request(
      "/privacy",
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^text\/html/);
    expect(await res.text()).toBe("<title>Privacy</title>");
  });

  it("answers 503 when the app has no page", async () => {
    const res = await app.request("/privacy");
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "privacy page is not configured" });
  });
});

describe("GET /health", () => {
  it("returns healthy when the database answers", async () => {
    const res = await app.request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "healthy", database: "connected" });
  });

  it("returns 500 with no error detail when the database does not answer", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const offline = createDb("postgresql://postgres:postgres@%2Fnonexistent-socket-dir/postgres");

    const res = await createApp({ db: offline.db }).request("/health");

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ status: "unhealthy", database: "disconnected" });
    expect(log).toHaveBeenCalledOnce();
    expect(log.mock.calls[0]?.[1]).toBeInstanceOf(Error);
    log.mockRestore();
    await offline.close();
  });
});

describe("transactions", () => {
  it("roll back every write when one step fails", async () => {
    const marker = `rollback-test-${Date.now()}`;
    const write = local.db.transaction(async (tx) => {
      await tx.insert(species_en).values({
        scientific_name: marker,
        common_name: marker,
        leaf_type: "Simple",
        fruit_type: "Drupe",
      });
      throw new Error("second write failed");
    });

    await expect(write).rejects.toThrow("second write failed");
    const rows = await local.db
      .select()
      .from(species_en)
      .where(eq(species_en.scientific_name, marker));
    expect(rows).toEqual([]);
  });
});

describe("server.ts under plain Node", () => {
  it("resolves every import and checks PORT before it serves", () => {
    const run = spawnSync(process.execPath, ["src/server.ts"], {
      cwd: new URL("..", import.meta.url),
      env: {
        ...pick(process.env, ["PATH", "Path", "SystemRoot", "HOME", "TMPDIR", "TEMP", "TMP"]),
        DATABASE_URL: LOCAL_DATABASE_URL,
        PORT: "not-a-port",
      },
      encoding: "utf8",
    });
    expect(run.stderr).toContain('PORT must be a whole number from 1 to 65535, not "not-a-port".');
    expect(run.status).toBe(1);
  });
});

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

describe("server.ts with CORS_ORIGINS", () => {
  it("allows the listed origins and no other", async () => {
    const port = await freePort();
    const server = spawn(process.execPath, ["src/server.ts"], {
      cwd: new URL("..", import.meta.url),
      env: {
        ...pick(process.env, ["PATH", "Path", "SystemRoot", "HOME", "TMPDIR", "TEMP", "TMP"]),
        DATABASE_URL: LOCAL_DATABASE_URL,
        PORT: String(port),
        CORS_ORIGINS: " https://app.test , https://admin.test,",
      },
    });
    let output = "";
    server.stdout.on("data", (chunk) => (output += String(chunk)));
    server.stderr.on("data", (chunk) => (output += String(chunk)));
    try {
      await new Promise<void>((resolve, reject) => {
        server.stdout.on("data", () => output.includes("API on") && resolve());
        server.on("exit", (code) => reject(new Error(`server.ts exited with ${code}: ${output}`)));
      });
      const get = (Origin: string) =>
        fetch(`http://127.0.0.1:${port}/api/health`, { headers: { Origin } });
      expect((await get("https://admin.test")).headers.get("access-control-allow-origin")).toBe(
        "https://admin.test",
      );
      expect(
        (await get("https://evil.test")).headers.get("access-control-allow-origin"),
      ).toBeNull();
    } finally {
      server.kill();
    }
  }, 20_000);
});

describe("server.ts without the Storage variables", () => {
  it("serves /health, the read routes and the privacy page, and the upload answers through the guard", async () => {
    const port = await freePort();
    const server = spawn(process.execPath, ["src/server.ts"], {
      cwd: new URL("..", import.meta.url),
      env: {
        ...pick(process.env, ["PATH", "Path", "SystemRoot", "HOME", "TMPDIR", "TEMP", "TMP"]),
        DATABASE_URL: LOCAL_DATABASE_URL,
        PORT: String(port),
      },
    });
    let output = "";
    server.stdout.on("data", (chunk) => (output += String(chunk)));
    server.stderr.on("data", (chunk) => (output += String(chunk)));
    try {
      await expect.poll(() => output, { timeout: 10_000 }).toContain("API on");
      const base = `http://127.0.0.1:${port}`;
      for (const path of ["/health", "/api/bundle", "/privacy"]) {
        expect([path, (await fetch(base + path)).status]).toEqual([path, 200]);
      }
      const upload = await fetch(`${base}/upload-media/file`, { method: "POST", body: "x" });
      expect(output).toContain("File upload is off");
      expect(upload.status).toBe(401);
    } finally {
      server.kill();
    }
  }, 20_000);
});

describe("tlsFor", () => {
  const tls = (url: string) => tlsFor(new URL(url));

  it("uses no TLS for a local host with no sslmode, whatever the case", () => {
    expect(tls("postgresql://u:p@127.0.0.1:54322/db")).toEqual({ ssl: false });
    expect(tls("postgresql://u:p@LOCALHOST:54322/db")).toEqual({ ssl: false });
  });

  it("follows sslmode on a local host", () => {
    expect(tls("postgresql://u:p@localhost:5432/db?sslmode=require")).toEqual({});
  });

  it("requires TLS for a remote host, even when sslmode asks for less", () => {
    expect(tls("postgresql://u:p@db.example.com:5432/db")).toEqual({ ssl: "require" });
    expect(tls("postgresql://u:p@db.example.com:5432/db?sslmode=disable")).toEqual({
      ssl: "require",
    });
    expect(tls("postgresql://u:p@db.example.com:5432/db?sslmode=prefer")).toEqual({
      ssl: "require",
    });
  });

  it("lets verify-full and verify-ca check the certificate on a remote host", () => {
    expect(tls("postgresql://u:p@db.example.com:5432/db?sslmode=verify-full")).toEqual({});
    expect(tls("postgresql://u:p@db.example.com:5432/db?sslmode=verify-ca")).toEqual({});
  });
});

describe("isLocalHost", () => {
  const local = (url: string) => isLocalHost(new URL(url));

  it("accepts loopback names, the 127.0.0.0/8 range and Unix sockets", () => {
    expect(local("postgresql://u@127.0.0.2:5432/db")).toBe(true);
    expect(local("postgresql://u@localhost.:5432/db")).toBe(true);
    expect(local("postgresql://u@%2Fvar%2Frun%2Fpostgresql/db")).toBe(true);
    expect(local("postgresql://u@db/db?host=/var/run/postgresql")).toBe(true);
  });

  it("rejects other hosts", () => {
    expect(local("postgresql://u@db.example.com:5432/db")).toBe(false);
    expect(local("postgresql://u@127.example.com:5432/db")).toBe(false);
  });
});

describe("server.ts DATABASE_URL check", () => {
  it("exits with a clear message for a URL that is not postgresql://", () => {
    const run = spawnSync(process.execPath, ["src/server.ts"], {
      cwd: new URL("..", import.meta.url),
      env: { ...pick(process.env, ["PATH", "Path", "SystemRoot"]), DATABASE_URL: "http://x" },
      encoding: "utf8",
    });
    expect(run.stderr).toContain("DATABASE_URL must be a postgresql:// URL.");
    expect(run.status).toBe(1);
  });
});
