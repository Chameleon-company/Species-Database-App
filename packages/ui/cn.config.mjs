import { fontSizes } from "./src/styles/tokens.ts";

/** The custom font sizes in `src/styles/tokens.ts`, which `cn` merges. */
export default { extend: { theme: { text: Object.keys(fontSizes) } } };
