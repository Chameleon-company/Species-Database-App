import { title } from "../title.ts";

export default () => (
  <html lang="en">
    <head>
      <title>{title}</title>
    </head>
    <body>
      <div id="app" />
      <script type="module" src="/src/main.tsx" />
    </body>
  </html>
);
