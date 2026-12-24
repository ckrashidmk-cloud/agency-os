import React from "react";
import ReactDOM from "react-dom/client";
import App from "@/App";
import { applyCachedBranding } from "@/lib/themeUtils";
import { announceNewVersion } from "@/lib/staleBuild";
import "./index.css";

applyCachedBranding();

// A file of the old version is gone after a deploy (a PDF tool, a style sheet):
// offer the new version. Page files also reload once (see lib/lazyPage).
window.addEventListener("vite:preloadError", () => announceNewVersion());

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
