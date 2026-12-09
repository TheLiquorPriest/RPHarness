// The page the folder host shows a browser that comes back to the harness's listener on this machine
// after a sign-in to one of his MCP servers. It is written as the browser arrives, before anything is
// asked of the server's switch, so it promises nothing: a code that arrived is the browser's part done,
// and one that did not says so, with what the authorization server said; never pi-mcp's own words.
// Every name is invented.
import { expect, test } from "bun:test";
import { signInPage } from "../../src/hosts/folder/signin-page";

test("a code that arrived is the browser's part done; none, the sign-in not finished here, with what the authorization server said, escaped", () => {
  expect(signInPage("harbor", { arrived: true })).toContain("<p>The browser's part of signing in to harbor is done. You can close this page: the place you started the sign-in from says whether it finished.</p>");
  expect(signInPage("harbor", { arrived: false })).toContain("<p>The sign-in to harbor did not finish here. You can close this page: the place you started the sign-in from says where it stands.</p>");
  expect(signInPage("harbor", { arrived: false, details: "The <keeper> said no." })).toContain("<p>The sign-in to harbor did not finish here. The authorization server said: The &lt;keeper&gt; said no. You can close this page: the place you started the sign-in from says where it stands.</p>");
});
