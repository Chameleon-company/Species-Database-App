import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { HashRouter } from "react-router-dom";
import "virtual:styles.css";
import App from "./app/App";
import { preloadCurrentPage } from "./app/pages";
import { LanguageProvider } from "./LanguageContext";

preloadCurrentPage();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <LanguageProvider>
      <HashRouter>
        <App />
      </HashRouter>
    </LanguageProvider>
  </StrictMode>
);
