import { colors, fontSizes, radius, theme } from "./tokens.ts";

const block = (selector: string, variables: Record<string, string>) => {
  const lines = Object.entries(variables).map(([name, value]) => `  --${name}: ${value};`);
  return `${selector} {\n${lines.join("\n")}\n}`;
};

const colorVariables = Object.fromEntries(
  Object.keys(colors).map((name) => [`color-${name}`, `var(--${name})`]),
);

const fontSizeVariables = Object.fromEntries(
  Object.entries(fontSizes).flatMap(([name, { size, ...modifiers }]) => [
    [`text-${name}`, size],
    ...Object.entries(modifiers).map(([modifier, value]) => [`text-${name}--${modifier}`, value]),
  ]),
);

/** The stylesheet that Tailwind compiles. `sources` are the paths that it scans for classes. */
export const styles = (sources: string[]) =>
  [
    '@import "tailwindcss" source(none);',
    '@import "tw-animate-css";',
    ...sources.map((source) => `@source ${JSON.stringify(source)};`),
    "@custom-variant dark (&:is(.dark *));",
    block(":root", { radius, ...colors }),
    block("@theme inline", { ...theme, ...fontSizeVariables, ...colorVariables }),
    `@layer base {
  * { @apply border-border outline-ring/50; }
  body { @apply bg-background text-foreground font-sans antialiased; }
}`,
  ].join("\n");
