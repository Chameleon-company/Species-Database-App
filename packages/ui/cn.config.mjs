import { readFileSync } from "node:fs";

const globals = readFileSync(new URL("./src/styles/globals.css", import.meta.url), "utf8");

/** The custom font sizes in `globals.css`, which `cn` merges. */
const text = [...globals.matchAll(/--text-([a-z]+):/g)].map(([, name]) => name);

export default { extend: { theme: { text } } };
