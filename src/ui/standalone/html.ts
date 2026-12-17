// PLAN §4. The server can render this document without loading Preact or a DOM.
import { RPH_UI_CSS } from "../styles/theme.ts";

const escapeHtml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");

export function renderStandaloneHtml({ title = "RPHarness · Writing studio", scriptSrc = "/assets/rph-app.js",
  theme = "dark" }: { title?: string; scriptSrc?: string; theme?: "dark" | "light" } = {}) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">
<title>${escapeHtml(title)}</title>
<style data-rph-ui>${RPH_UI_CSS}
body { margin: 0; background: ${theme === "light" ? "#faf9f6" : "#111318"} }
#rph-root { height: 100vh; height: 100dvh; }
</style></head><body>
<div id="rph-root" data-theme="${theme}"></div>
<script type="module" src="${escapeHtml(scriptSrc)}"></script></body></html>`;
}
