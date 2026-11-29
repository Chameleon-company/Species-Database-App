import { readFileSync } from "node:fs";

const css = readFileSync(new URL("./src/styles/globals.css", import.meta.url), "utf8");
const globals = css.replace(/\/\*[\s\S]*?\*\//g, "");

/** The custom font sizes in `globals.css`, which `cn` merges. */
const text = [...globals.matchAll(/--text-([a-z0-9]+(?:-[a-z0-9]+)*):/g)].map(([, name]) => name);

export default { extend: { theme: { text } } };
