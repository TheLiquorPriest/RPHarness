// The page the folder host shows a browser that comes back to its listener after a sign-in to one of
// his MCP servers: true when it is written, so a code that arrived is the browser's part done, and one
// that did not says so with what the authorization server said; never pi-mcp's own words. Every name is
// invented.
import { expect, test } from "bun:test";
import { signInPage } from "../../src/hosts/folder/signin-page";

test("a code that arrived is the browser's part done; none, the sign-in not finished, with what the authorization server said, escaped", () => {
  expect(signInPage("harbor", { arrived: true })).toContain("The browser's part of signing in to harbor is done. You can close this page: the application finishes the sign-in.");
  expect(signInPage("harbor", { arrived: false })).toContain("The sign-in to harbor did not finish here. Close this page and start it again.</p>");
  expect(signInPage("harbor", { arrived: false, details: "The <keeper> said no." })).toContain("The sign-in to harbor did not finish here. Close this page and start it again. The authorization server said: The &lt;keeper&gt; said no.");
});
