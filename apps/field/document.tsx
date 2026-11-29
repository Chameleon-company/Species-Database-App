import { translate } from "@sda/i18n/translate";
import { themeColor } from "./pwa.ts";
import { focusTarget, page } from "./src/styles.ts";

export default () => (
  <html lang="en">
    <head>
      <meta charset="UTF-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1.0" />
      <meta name="theme-color" content={themeColor} />
      <link rel="icon" href="data:," />
      <link rel="apple-touch-icon" href="/icons/icon-192.png" />
      <title>{translate("en", "appName")}</title>
    </head>
    <body style={page}>
      <div id="app" tabIndex={-1} style={focusTarget} />
      <div id="update" role="status" aria-atomic={false} />
      <script type="module" src="/src/main.tsx" />
    </body>
  </html>
);
