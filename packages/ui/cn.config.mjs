import { theme } from "./src/styles/tokens.ts";

const sizes = Object.keys(theme).filter(
  (name) => /^text-(?!shadow|wrap)[a-z0-9-]+$/.test(name) && !name.includes("--"),
);

/** The custom font sizes in `src/styles/tokens.ts`, which `cn` merges. */
export default {
  extend: { theme: { text: sizes.map((name) => name.replace("text-", "")) } },
};
