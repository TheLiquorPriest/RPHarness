// The page the folder host shows a browser that comes back to the harness's listener on this machine
// after a sign-in to one of his MCP servers (`ServerSignInApi.start`'s `page`). It is written as the
// browser arrives, before anything is asked of the server's switch, so it promises nothing: the
// browser's part is done, or the sign-in did not finish here, with what the authorization server said.

import type { SignInPage } from "../../contract/index";

/** Text as HTML takes it. */
function escaped(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** The page, as HTML, for a sign-in to `server`. */
export function signInPage(server: string, page: SignInPage): string {
  const said = page.arrived
    ? `The browser's part of signing in to ${server} is done. You can close this page: the place you started the sign-in from says whether it finished.`
    : `The sign-in to ${server} did not finish here.${page.details !== undefined ? ` The authorization server said: ${page.details}` : ""} You can close this page: the place you started the sign-in from says where it stands.`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escaped(server)}</title></head><body><p>${escaped(said)}</p></body></html>`;
}
