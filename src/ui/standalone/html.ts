// PLAN §4. The server can render this document without loading Preact or a DOM.
import { RPH_UI_CSS } from "../styles/theme.ts";

const escapeHtml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");

export function renderStandaloneHtml({ title = "RPHarness · Writing studio", scriptSrc = "/assets/rph-app.js",
  theme = "dark" }: { title?: string; scriptSrc?: string; theme?: "dark" | "light" } = {}) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%23111318'/%3E%3Ctext x='16' y='23' text-anchor='middle' font-size='20' fill='%23d9a441'%3E%E2%9C%A7%3C/text%3E%3C/svg%3E">
<title>${escapeHtml(title)}</title>
<style data-rph-ui>${RPH_UI_CSS}
body { margin: 0; background: ${theme === "light" ? "#faf9f6" : "#111318"} }
#rph-root { height: 100vh; height: 100dvh; }
</style></head><body>
<div id="rph-root" data-theme="${theme}"></div>
<script type="module" src="${escapeHtml(scriptSrc)}"></script></body></html>`;
}
