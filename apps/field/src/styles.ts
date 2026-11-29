import type { DOMCSSProperties } from "preact";

export const green = "#2d6a0a";

export const page = {
  margin: "0",
  padding: "16px",
  fontFamily: "system-ui, sans-serif",
  lineHeight: "1.5",
  color: "#1b2a1b",
  background: "#f7faf5",
} satisfies DOMCSSProperties;

export const text = { margin: "0" } satisfies DOMCSSProperties;

/** Focusable by script only, so it needs no focus ring. */
export const focusTarget = { outline: "none" } satisfies DOMCSSProperties;

export const heading = {
  margin: "0",
  fontSize: "1.5rem",
  lineHeight: "1.25",
} satisfies DOMCSSProperties;

export const block = { display: "block" } satisfies DOMCSSProperties;

export const link = {
  display: "inline-block",
  padding: "12px 0",
  color: green,
} satisfies DOMCSSProperties;

export const prompt = {
  position: "fixed",
  zIndex: "10",
  right: "16px",
  bottom: "calc(16px + env(safe-area-inset-bottom))",
  left: "16px",
  maxWidth: "480px",
  margin: "0 auto",
  padding: "16px",
  border: "1px solid #d8edbd",
  borderRadius: "12px",
  background: "#fff",
  boxShadow: "0 4px 16px rgba(27, 42, 27, 0.16)",
} satisfies DOMCSSProperties;

export const promptActions = {
  display: "grid",
  gridTemplateColumns: "1fr 1fr",
  gap: "8px",
  marginTop: "12px",
} satisfies DOMCSSProperties;

export const button = {
  minHeight: "48px",
  padding: "8px",
  border: `1px solid ${green}`,
  borderRadius: "8px",
  font: "inherit",
  lineHeight: "1.25",
  color: green,
  background: "none",
} satisfies DOMCSSProperties;

export const primaryButton = {
  ...button,
  color: "#fff",
  background: green,
} satisfies DOMCSSProperties;

export const pendingButton = { ...button, opacity: "0.6" } satisfies DOMCSSProperties;
