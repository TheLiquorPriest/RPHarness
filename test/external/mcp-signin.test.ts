// Signing in to his MCP server reached at an address (4.91 (d)), against a server and an authorization
// server of the test's own on this machine, the second at another origin. A server that asks for a
// sign-in stands as one tool that says so; nothing goes to the authorization server's origin until its
// own switch (`mcp-sign-in`) is on, and the sign-in waits, said, until it is; then it goes on, a pasted
// address finishes it, the tokens are kept in the secrets document and the server's tools are offered,
// and no token shows in an answer or in words. Every server, name and value is invented.
import { afterEach, expect, test } from "bun:test";
import type { Server } from "bun";
import type { JsonObject, JsonValue, SignInPage, SwitchesPort, SwitchState } from "../../src/contract";
import { externalList } from "../../src/external/list";
import { resourceTools } from "../../src/external/mcp/resources";
import { McpServers, type McpTerms } from "../../src/external/mcp/servers";
import type { Guidance } from "../../src/files/api";
import type { McpOAuth, McpServer } from "../../src/files/mcp";
import { signInPage } from "../../src/hosts/folder/signin-page";
import { type Stage, stage, USER as READER } from "../harness/support";
import { ctx, lineOf, quiet, secrets, textOf, toolNamed, USER, words } from "./support";

const ACCESS = "fixture-access-token-5518";
const REFRESH = "fixture-refresh-token-9902";
const guidance = { tool: async () => undefined } as unknown as Guidance;
const terms: McpTerms = { commandTimeout: 5_000, httpTimeout: 5_000, answerMax: 1 << 20, secrets, startMs: 10_000, callMs: 5_000 };

let opened: Server<undefined>[] = [];
let servers: McpServers | undefined;
let staged: Stage | undefined;
afterEach(async () => {
  await servers?.close();
  servers = undefined;
  await staged?.close();
  staged = undefined;
  for (const one of opened) one.stop(true);
  opened = [];
});

/** What an authorization server answers: its metadata, a client's registration and the token; none for any other path. */
async function authorizing(req: Request): Promise<Response | undefined> {
  const url = new URL(req.url);
  const origin = url.origin;
  if (url.pathname === "/.well-known/oauth-authorization-server") {
    return Response.json({ issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`, registration_endpoint: `${origin}/register`, response_types_supported: ["code"], code_challenge_methods_supported: ["S256"], grant_types_supported: ["authorization_code", "refresh_token"], token_endpoint_auth_methods_supported: ["none"] });
  }
  if (url.pathname === "/register") return Response.json({ client_id: "fixture-client", ...((await req.json()) as JsonObject) }, { status: 201 });
  if (url.pathname === "/token") return Response.json({ access_token: ACCESS, refresh_token: REFRESH, token_type: "Bearer", expires_in: 3600 });
  return undefined;
}

/** An authorization server at its own origin, each request counted. */
function authorizationServer(): { origin: string; asked: string[] } {
  const asked: string[] = [];
  const server = Bun.serve({
    port: 0,
    fetch: async (req) => {
      asked.push(new URL(req.url).pathname);
      return (await authorizing(req)) ?? new Response(null, { status: 404 });
    },
  });
  opened.push(server);
  return { origin: `http://localhost:${server.port}`, asked };
}

/**
 * An MCP server that answers only a request that carries the token (none once `revoked`), and says where
 * its authorization server is; with none named, it is its own, at its own origin; `sent` counts what it
 * is sent.
 */
function protectedServer(authorization?: string, revoked: { now: boolean } = { now: false }, sent: string[] = [], onCall?: () => void): string {
  const server = Bun.serve({
    port: 0,
    fetch: async (req) => {
      const url = new URL(req.url);
      sent.push(url.pathname);
      if (authorization === undefined) {
        const answered = await authorizing(req);
        if (answered !== undefined) return answered;
      }
      if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) return Response.json({ resource: `${url.origin}/mcp`, authorization_servers: [authorization ?? url.origin] });
      // A call of a tool or a read of a resource, where the test asks it, turns things (a switch, the token) before it is answered.
      if (onCall !== undefined && req.method === "POST") {
        const method = ((await req.clone().json()) as { method?: string }).method;
        if (method === "tools/call" || method === "resources/read") onCall();
      }
      if (revoked.now || req.headers.get("authorization") !== `Bearer ${ACCESS}`) return new Response(null, { status: 401, headers: { "www-authenticate": 'Bearer error="invalid_token"' } });
      if (req.method === "GET") return new Response(null, { status: 405 });
      if (req.method !== "POST") return new Response(null, { status: 200 });
      const asked = (await req.json()) as { id?: JsonValue; method: string; params?: Record<string, JsonValue> };
      if (asked.id === undefined) return new Response(null, { status: 202 });
      const result =
        asked.method === "initialize"
          ? { protocolVersion: asked.params?.["protocolVersion"] ?? "2025-06-18", capabilities: { tools: {}, resources: {} }, serverInfo: { name: "fixture-vault", version: "1" } }
          : asked.method === "tools/list"
            ? { tools: [{ name: "open", inputSchema: { type: "object", properties: {} } }] }
            : asked.method === "resources/list"
              ? { resources: [{ uri: "fixture://vault", name: "vault" }] }
              : asked.method === "resources/read"
                ? { contents: [{ uri: "fixture://vault", mimeType: "text/plain", text: "the vault's ledger" }] }
                : { content: [{ type: "text", text: `opened with ${req.headers.get("authorization") ?? "nothing"}` }] };
      return Response.json({ jsonrpc: "2.0", id: asked.id, result });
    },
  });
  opened.push(server);
  return `http://localhost:${server.port}/mcp`;
}

test("a sign-in waits for the authorization server's own switch; then a pasted address signs in, and its tools are offered", async () => {
  await signedIn();
});

/** A server signed in to through the authorization server, as the first test walks it; what the second needs of it. */
async function signedIn() {
  const authorization = authorizationServer();
  const revoked = { now: false };
  const vault: McpServer = { name: "vault", runs: { address: protectedServer(authorization.origin, revoked), headers: {} }, env: {}, path: ".tools/mcp.json", level: "global" };
  const switched = new Map<string, SwitchState>([[`mcp-server ${vault.name}`, "on"]]);
  const switches: SwitchesPort = { state: async (_user, thing) => switched.get(`${thing.kind} ${thing.name}${thing.kind === "mcp-sign-in" ? ` ${thing.target}` : ""}`) ?? "waiting" };
  const kept = new Map<string, JsonObject>();
  servers = new McpServers({ switches, secret: async () => undefined, log: quiet, kept: () => ({ load: async (key) => kept.get(key), save: async (key, state) => void (state === null ? kept.delete(key) : kept.set(key, state)) }) });

  // Not signed in: it stands as itself, and a call of it says it waits for the player's sign-in.
  const waiting = await servers.tools(USER, [vault], guidance, terms, words);
  expect(waiting.map((tool) => tool.name)).toEqual(["mcp__vault"]);
  expect(lineOf(await (waiting[0] as (typeof waiting)[0]).run({}, ctx()))).toEqual(["server_sign_in", { tool: "mcp__vault", server: "vault" }]);
  expect((await servers.signIns.state(USER, vault)).needed).toBe(true);

  // The authorization server's origin is not switched on: nothing is sent there, and the sign-in says it waits for it.
  expect(await servers.signIns.start(USER, vault)).toEqual({ waits: [authorization.origin] });
  expect(authorization.asked).toEqual([]);
  expect((await servers.signIns.state(USER, vault)).calls).toEqual([{ origin: authorization.origin, state: "waiting" }]);
  // The list has the server with its sign-in, the origin as a thing to switch on of its own, and a server his file switches off, said so.
  const tide: McpServer = { name: "tide", runs: { command: "tide" }, env: {}, off: true, path: ".tools/mcp.json", level: "global" };
  const files = { scope: { user: USER }, rules: async () => [], manifestFiles: async () => [], hooks: async () => [], toolsNamed: async () => [], mcpServers: async () => [vault, tide].map((one) => ({ name: one.name, path: one.path, level: one.level, server: one, written: McpServers.target(one), problems: [] })) } as unknown as Guidance;
  const listed = await externalList(files, switches, servers);
  expect(listed.map((entry) => [entry.kind, entry.name, entry.runs, entry.state, entry.signIn?.needed ?? null, entry.problem ?? null])).toEqual([
    ["mcp-server", "vault", McpServers.target(vault), "on", true, null],
    ["mcp-sign-in", "vault", authorization.origin, "waiting", null, null],
    ["mcp-server", "tide", "tide", "waiting", null, "switched off in its file (`enabled: false`)"],
  ]);

  // Switched on, the sign-in goes on: the address to open, and the pasted address it ended at finishes it.
  switched.set(`mcp-sign-in ${vault.name} ${authorization.origin}`, "on");
  const started = await servers.signIns.start(USER, vault);
  if (!("flow" in started)) throw new Error(`It did not start: ${JSON.stringify(started)}.`);
  const asked = new URL(started.url);
  expect(asked.origin).toBe(authorization.origin);
  const state = await servers.signIns.finish(USER, started.flow, { url: `${started.redirect}?code=fixture-code&state=${asked.searchParams.get("state") ?? ""}` });
  expect(state.signedIn).toBe(true);
  expect(state.needed).toBe(false);
  expect(authorization.asked).toContain("/token");
  expect(JSON.stringify([...kept.values()])).toContain(ACCESS);

  // Signed in, its tools are offered, and a call carries the token while no answer shows it.
  const tools = await servers.tools(USER, [vault], guidance, terms, words);
  expect(tools.map((tool) => tool.name)).toEqual(["mcp__vault__open"]);
  expect(textOf(await toolNamed(tools, "open").run({}, ctx()))).toBe("opened with Bearer [secret]");
  return { authorization, revoked, switched, tools, vault };
}

test("a refused token whose renewal would call an origin switched off since waits for its switch, and nothing is sent there", async () => {
  const { authorization, revoked, switched, tools, vault } = await signedIn();
  switched.set(`mcp-sign-in ${vault.name} ${authorization.origin}`, "off");
  revoked.now = true;
  const before = authorization.asked.length;
  expect(lineOf(await toolNamed(tools, "open").run({}, ctx()))).toEqual(["server_sign_in", { tool: toolNamed(tools, "open").name, server: "vault", origin: authorization.origin }]);
  expect(authorization.asked.length).toBe(before);
});

test("a sign-in the browser comes back to on this machine without a code ends, and says why", async () => {
  const authorization = authorizationServer();
  const vault: McpServer = { name: "vault", runs: { address: protectedServer(authorization.origin), headers: {} }, env: {}, path: ".tools/mcp.json", level: "global" };
  const kept = new Map<string, JsonObject>();
  servers = new McpServers({ switches: { state: async () => "on" }, secret: async () => undefined, log: quiet, kept: () => ({ load: async (key) => kept.get(key), save: async (key, state) => void (state === null ? kept.delete(key) : kept.set(key, state)) }) });
  const started = await servers.signIns.start(USER, vault, { listen: true, page: (page) => JSON.stringify(page) });
  if (!("flow" in started)) throw new Error(`It did not start: ${JSON.stringify(started)}.`);
  const back = new URL(started.redirect);
  back.search = new URLSearchParams({ error: "access_denied", error_description: "The keeper said no.", state: new URL(started.url).searchParams.get("state") ?? "" }).toString();
  await fetch(back);
  for (let tries = 0; tries < 50 && (await servers.signIns.state(USER, vault)).flow !== null; tries++) await Bun.sleep(20);
  const state = await servers.signIns.state(USER, vault);
  expect([state.flow, state.ended]).toEqual([null, 'Signing in to "vault" failed: The keeper said no.']);
});

test("a sign-in his file gives its own client and callback port goes back to that port, and registers no client", async () => {
  const authorization = authorizationServer();
  const vault: McpServer = { name: "vault", runs: { address: protectedServer(authorization.origin), headers: {}, oauth: { clientId: "harbor-client", callbackPort: 33418 } }, env: {}, path: ".tools/mcp.json", level: "global" };
  servers = new McpServers({ switches: { state: async () => "on" }, secret: async () => undefined, log: quiet, kept: () => ({ load: async () => undefined, save: async () => {} }) });
  const started = await servers.signIns.start(USER, vault);
  if (!("flow" in started)) throw new Error(`It did not start: ${JSON.stringify(started)}.`);
  expect(started.redirect).toBe("http://127.0.0.1:33418/callback");
  expect(new URL(started.url).searchParams.get("client_id")).toBe("harbor-client");
  expect(authorization.asked).not.toContain("/register");
  await servers.signIns.cancel(USER, started.flow);
});

test("the host's press refuses a server his files do not name, and one his file switches off, sending nothing to it or its authorization server", async () => {
  const authorization = authorizationServer();
  const address = protectedServer(authorization.origin);
  const s = (staged = await stage({ files: { ".tools/mcp.json": JSON.stringify({ mcpServers: { vault: { url: address, enabled: false } } }) }, switches: { state: async () => "on" }, answers: [] }));
  const signIn = s.harness.external.signIn(READER);
  await expect(signIn.start("harbor")).rejects.toThrow('There is no server named "harbor".');
  await expect(signIn.start("vault")).rejects.toThrow('The server "vault" is switched off in its file, so nothing signs in to it.');
  expect(authorization.asked).toEqual([]);
});

test("a sign-in is refused while the server's own switch is not on, and for a server that asks for none", async () => {
  const kept = new Map<string, JsonObject>();
  servers = new McpServers({ switches: { state: async () => "waiting" }, secret: async () => undefined, log: quiet, kept: () => ({ load: async (key) => kept.get(key), save: async () => {} }) });
  const vault: McpServer = { name: "vault", runs: { address: "http://localhost:1/mcp", headers: {} }, env: {}, path: ".tools/mcp.json", level: "global" };
  await expect(servers.signIns.start(USER, vault)).rejects.toThrow('The server "vault" is not switched on: switch it on, then sign in.');
  const keyed: McpServer = { name: "keyed", runs: { address: "http://localhost:1/mcp", headers: { Authorization: [{ secret: "keyed-token" }] } }, env: {}, path: ".tools/mcp.json", level: "global" };
  await expect(servers.signIns.start(USER, keyed)).rejects.toThrow('The server "keyed" asks for no sign-in.');
});

/** A server that is its own authorization server, its sign-in started with its switch on; and the switch. */
async function ownStarted(options: { redirect?: string } | { listen: true; page: (page: SignInPage) => string } = {}, more: { oauth?: McpOAuth; secret?: (name: string) => string | undefined } = {}) {
  const asked: string[] = [];
  const switched = { state: "on" as SwitchState };
  const revoked = { now: false };
  // A call or a read the test turns: the server's switch is turned to waiting at its own request, and the token it carries refused.
  const turning = { atCall: false, switchToo: true, at: -1 };
  const onCall = () => {
    if (!turning.atCall) return;
    if (turning.switchToo) switched.state = "waiting";
    revoked.now = true;
    turning.at = asked.length;
  };
  const vault: McpServer = { name: "vault", runs: { address: protectedServer(undefined, revoked, asked, onCall), headers: {}, ...(more.oauth !== undefined ? { oauth: more.oauth } : {}) }, env: {}, path: ".tools/mcp.json", level: "global" };
  const kept = new Map<string, JsonObject>();
  servers = new McpServers({ switches: { state: async () => switched.state }, secret: async (_user, name) => more.secret?.(name), log: quiet, kept: () => ({ load: async (key) => kept.get(key), save: async (key, state) => void (state === null ? kept.delete(key) : kept.set(key, state)) }) });
  const started = await servers.signIns.start(USER, vault, options);
  if (!("flow" in started)) throw new Error(`It did not start: ${JSON.stringify(started)}.`);
  const back = (query: Record<string, string>) => {
    const url = new URL(started.redirect);
    url.search = new URLSearchParams({ ...query, state: new URL(started.url).searchParams.get("state") ?? "" }).toString();
    return url;
  };
  return { vault, asked, switched, revoked, turning, kept, started, back, signIns: servers.signIns };
}

const NOT_ON = 'The server "vault" is not switched on: switch it on, then sign in.';

test("a sign-in sends its server's own origin nothing once the server's switch is not on: a pasted address ends it as a server not switched on", async () => {
  const { vault, asked, switched, started, back, signIns } = await ownStarted();
  switched.state = "waiting";
  const before = asked.length;
  await expect(signIns.finish(USER, started.flow, { url: back({ code: "fixture-code" }).href })).rejects.toThrow(NOT_ON);
  expect(asked.slice(before)).toEqual([]);
  const state = await signIns.state(USER, vault);
  expect([state.signedIn, state.flow, state.ended]).toEqual([false, null, NOT_ON]);
});

test("a sign-in the listener on this machine completes asks the server's switch too, and ends as a server not switched on", async () => {
  const { vault, asked, switched, back, signIns } = await ownStarted({ listen: true, page: (page) => JSON.stringify(page) });
  switched.state = "waiting";
  const before = asked.length;
  await fetch(back({ code: "fixture-code" }));
  for (let tries = 0; tries < 50 && (await signIns.state(USER, vault)).flow !== null; tries++) await Bun.sleep(20);
  expect(asked.slice(before)).toEqual([]);
  const state = await signIns.state(USER, vault);
  expect([state.signedIn, state.flow, state.ended]).toEqual([false, null, NOT_ON]);
});

test("the page a browser comes back to is the host's: told a code arrived, or that none did and what the authorization server said, cleaned", async () => {
  const pages: SignInPage[] = [];
  const page = (one: SignInPage) => {
    pages.push(one);
    return `<p>${JSON.stringify(one)}</p>`;
  };
  const arrived = await ownStarted({ listen: true, page });
  expect(await (await fetch(arrived.back({ code: "fixture-code" }))).text()).toBe('<p>{"arrived":true}</p>');
  await servers?.close();
  const refused = await ownStarted({ listen: true, page });
  await fetch(refused.back({ error: "access_denied", error_description: "The keeper said no." }));
  expect(pages).toEqual([{ arrived: true }, { arrived: false, details: "The keeper said no." }]);
});

test("a call and a read whose renewal would ask the server's own origin after its switch turned off send nothing more, answer that the server is not switched on, and leave no sign-in owed", async () => {
  const { vault, asked, switched, revoked, turning, started, back, signIns } = await ownStarted();
  await signIns.finish(USER, started.flow, { url: back({ code: "fixture-code" }).href });
  const live = servers;
  if (live === undefined) throw new Error("No servers.");
  const tools = await live.tools(USER, [vault], guidance, terms, words);
  turning.atCall = true;
  expect(lineOf(await toolNamed(tools, "open").run({}, ctx()))).toEqual(["not_switched_on", { tool: "mcp__vault__open", name: "vault", kind: "mcp-server", waiting: true }]);
  expect(asked.slice(turning.at)).toEqual([]);
  expect((await signIns.state(USER, vault)).needed).toBe(false);
  // The same for a read: the switch is on again and the token held, and both turn at the read's own request.
  switched.state = "on";
  revoked.now = false;
  const resources = await resourceTools({ servers: live, user: USER, list: [vault], guidance, terms, words });
  const read = toolNamed(resources, "read_mcp_resource");
  expect(lineOf(await read.run({ server: "vault", uri: "fixture://vault" }, ctx()))).toEqual(["not_switched_on", { tool: "read_mcp_resource", name: "vault", kind: "mcp-server", waiting: true }]);
  expect(asked.slice(turning.at)).toEqual([]);
  expect((await signIns.state(USER, vault)).needed).toBe(false);
});

test("a read whose sign-in no longer holds while its server runs answers that the server waits for the player's sign-in", async () => {
  const { vault, turning, kept, started, back, signIns } = await ownStarted();
  await signIns.finish(USER, started.flow, { url: back({ code: "fixture-code" }).href });
  const live = servers;
  if (live === undefined) throw new Error("No servers.");
  await live.tools(USER, [vault], guidance, terms, words);
  const resources = await resourceTools({ servers: live, user: USER, list: [vault], guidance, terms, words });
  // The server refuses the token it holds, and nothing kept can renew it: the switch stays on.
  kept.clear();
  turning.atCall = true;
  turning.switchToo = false;
  expect(lineOf(await toolNamed(resources, "read_mcp_resource").run({ server: "vault", uri: "fixture://vault" }, ctx()))).toEqual(["server_sign_in", { tool: "read_mcp_resource", server: "vault" }]);
});

test("a start whose server's switch turns off between its requests sends nothing after the turn, and is refused as a server not switched on", async () => {
  const sent: string[] = [];
  let checks = 0;
  const vault: McpServer = { name: "vault", runs: { address: protectedServer(undefined, undefined, sent), headers: {} }, env: {}, path: ".tools/mcp.json", level: "global" };
  // On for the start's own check and its first request; waiting from then on.
  servers = new McpServers({ switches: { state: async () => (++checks <= 2 ? "on" : "waiting") }, secret: async () => undefined, log: quiet, kept: () => ({ load: async () => undefined, save: async () => {} }) });
  await expect(servers.signIns.start(USER, vault)).rejects.toThrow(NOT_ON);
  expect(sent).toEqual(["/.well-known/oauth-protected-resource/mcp"]);
});

test("a start that would listen on this machine without the host's page is refused before anything listens or is sent", async () => {
  const sent: string[] = [];
  const vault: McpServer = { name: "vault", runs: { address: protectedServer(undefined, undefined, sent), headers: {} }, env: {}, path: ".tools/mcp.json", level: "global" };
  servers = new McpServers({ switches: { state: async () => "on" }, secret: async () => undefined, log: quiet, kept: () => ({ load: async () => undefined, save: async () => {} }) });
  await expect(servers.signIns.start(USER, vault, { listen: true } as never)).rejects.toThrow("A sign-in that listens on this machine needs the host's page for the browser.");
  expect(sent).toEqual([]);
});

test("the folder host's page for a sign-in the authorization server refused shows what it said, cleaned of the sign-in's secrets and escaped", async () => {
  const CLIENT_SECRET = "fixture-client-secret-4471";
  const refused = await ownStarted({ listen: true, page: (page) => signInPage("vault", page) }, { oauth: { clientId: "vault-client", clientSecret: [{ secret: "vault-client-secret" }] }, secret: (name) => (name === "vault-client-secret" ? CLIENT_SECRET : undefined) });
  const page = await (await fetch(refused.back({ error: "access_denied", error_description: `<b>no</b> for ${CLIENT_SECRET}` }))).text();
  expect(page).toContain("The sign-in to vault did not finish here. The authorization server said: &lt;b&gt;no&lt;/b&gt; for [secret] You can close this page: the place you started the sign-in from says where it stands.");
  expect(page).not.toContain(CLIENT_SECRET);
});
