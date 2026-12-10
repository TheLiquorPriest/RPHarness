// Signing in through pi-ai's own flows, on the path a page can finish: the flow's address to open,
// then what the provider's page gave, pasted in (Anthropic's code, the address OpenAI's or
// OpenRouter's sign-in sent the browser to), or its listener on this machine caught by the browser,
// or a code entered at the provider's address while the flow finishes by itself (xAI's). Against
// scripted endpoints: the code is exchanged, the tokens are kept with the secrets, a call on the
// sign-in carries them (an Anthropic one with the line of `.prompts/signin-line.md` first, pi-ai's own
// nowhere; a GitHub Copilot one with its own first system block), an expired token is renewed once
// however many calls find it so, a flow left open expires, a flow that ends without signing in says
// why for a while, and signing out forgets the tokens. Every choice of way a flow of the pin asks
// holds one a page can finish, and no sign-in's address is read from the process's environment.

import { FACTS } from "../../src/model/failure";
import { afterEach, describe, expect, test } from "bun:test";
import type { AuthInteraction, Message } from "@earendil-works/pi-ai";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { ASKED_BEFORE, PAGE_WAYS } from "../../src/model/signin";
import type { Rig, Sent } from "./support";
import { MemoryStore, anthropicStream, anthropicTurn, bodyOf, call, eventStream, failed, json, rig, scriptedFetch, textOf, USER } from "./support";

const CLAUDE_CODE = "You are Claude Code, Anthropic's official CLI for Claude.";

let r: Rig | undefined;
let realFetch: typeof globalThis.fetch | undefined;
afterEach(async () => {
  if (realFetch !== undefined) globalThis.fetch = realFetch;
  realFetch = undefined;
  await r?.done();
  r = undefined;
});

/** Answers pi-ai's own requests to the token endpoint, which go out through the process's fetch. */
function tokenEndpoint(answer: (sent: Sent) => Response): Sent[] {
  const { fetch, sent } = scriptedFetch(answer);
  realFetch = globalThis.fetch;
  globalThis.fetch = fetch;
  return sent;
}

/** The one port pi-ai's OpenAI sign-in comes back to; other runs on this machine may hold it for a while. */
const OPENAI_PORT = 1455;

/** Whether a failure is the port `OPENAI_PORT` in use, as pi-ai, the layer's words or the server says it. */
function portHeld(error: unknown): boolean {
  const words = error instanceof Error ? error.message : String(error);
  return new RegExp(`\\bport ${OPENAI_PORT}\\b.*\\bin use\\b`, "i").test(words) || (error as { code?: unknown } | null)?.code === "EADDRINUSE";
}

/** Does what needs the port `OPENAI_PORT`, again while another holds it, for up to a minute; then fails naming the port. */
async function onOpenAIPort<T>(attempt: () => Promise<T>): Promise<T> {
  const until = Date.now() + 60_000;
  for (;;) {
    try {
      return await attempt();
    } catch (error) {
      if (!portHeld(error)) throw error;
      if (Date.now() >= until) throw new Error(`Port ${OPENAI_PORT}, where OpenAI's sign-in comes back to, was in use for a minute: another run on this machine holds it.`);
      await Bun.sleep(250);
    }
  }
}

/** The tokens Anthropic's endpoint hands out, a new pair on each request, each pair good for `seconds`. */
function anthropicTokens(seconds: number): (sent: Sent) => Response {
  let issued = 0;
  return () => {
    issued += 1;
    return json({ access_token: `sk-ant-oat01-access-${issued}`, refresh_token: `sk-ant-ort01-refresh-${issued}`, expires_in: seconds });
  };
}

/** A layer whose Anthropic API answers every call, and a connection on the sign-in. */
async function signInRig(options: Parameters<typeof rig>[0] = {}): Promise<{ r: Rig; connection: string }> {
  const made = rig({ script: () => eventStream(anthropicStream(anthropicTurn({ text: "At the quay." }))), ...options });
  r = made;
  const saved = await made.layer.api.save(USER, { name: "Claude sign-in", provider: "anthropic", auth: "signin", model: "claude-sonnet-4-5" });
  return { r: made, connection: saved.id };
}

/** Signs in to Anthropic with the code its page would show. */
async function signIn(made: Rig): Promise<void> {
  const start = await made.layer.api.signIn(USER).start("anthropic");
  const state = new URL(start.url).searchParams.get("state");
  await made.layer.api.signIn(USER).finish(start.flow, `code-from-the-page#${state}`);
}

/** Until when the sign-in kept for `provider` holds, as the secrets say. */
function expiresOf(made: Rig, provider: string): number {
  const secrets = made.store.secretsDoc as { signins: Record<string, { expires: number }> };
  return secrets.signins[provider]?.expires ?? Number.NaN;
}

const ASK: Message[] = [
  { role: "system", content: "You narrate a harbour town.", timestamp: 1 },
  { role: "user", content: "Where is Ilse?", timestamp: 1 },
];

describe("signing in to Anthropic", () => {
  test("starts on the page that shows a code, says how requests on it are sent, and keeps the tokens with the secrets, never on the page", async () => {
    const tokens = tokenEndpoint(anthropicTokens(3600));
    const { r } = await signInRig();
    const start = await r.layer.api.signIn(USER).start("anthropic");
    const url = new URL(start.url);
    expect(url.host).toBe("claude.ai");
    expect(url.searchParams.get("redirect_uri")).toBe("https://platform.claude.com/oauth/code/callback");
    expect(start.note).toContain("the way Claude Code sends them");
    expect(await r.layer.api.signIn(USER).state("anthropic")).toEqual({ provider: "anthropic", signedIn: false, until: null, flow: start.flow, ended: null });

    const finished = await r.layer.api.signIn(USER).finish(start.flow, `code-from-the-page#${url.searchParams.get("state")}`);
    expect(finished).toEqual({ provider: "anthropic", signedIn: true, until: expiresOf(r, "anthropic"), flow: null, ended: null });
    expect(tokens.map((t) => [t.url, bodyOf(t).grant_type, bodyOf(t).code])).toEqual([["https://platform.claude.com/v1/oauth/token", "authorization_code", "code-from-the-page"]]);
    expect(JSON.stringify(r.store.secretsDoc)).toContain("sk-ant-ort01-refresh-1");
    const list = await r.layer.api.list(USER);
    expect(list.connections[0]).toMatchObject({ auth: "signin", signedIn: true, key: null });
    expect(JSON.stringify(list)).not.toContain("sk-ant-oat01");
  });

  test("a call on the sign-in carries its token, as Claude Code sends one", async () => {
    tokenEndpoint(anthropicTokens(3600));
    const { r, connection } = await signInRig();
    await signIn(r);
    expect((await call(await r.layer.agentModel({ user: USER, connectionId: connection, model: null, effort: "off" }), ASK)).stopReason).toBe("stop");
    const sent = r.sent[0];
    expect(sent?.headers.authorization).toBe("Bearer sk-ant-oat01-access-1");
    expect(sent?.headers["user-agent"]).toStartWith("claude-cli/");
    expect((bodyOf(sent).system as unknown[]).map((block) => textOf([block]))).toEqual([CLAUDE_CODE, "You narrate a harbour town."]);
  });

  test("a call on the sign-in sends the file's line first and pi-ai's own nowhere; an edited file changes the next request; with the file switched off no line is sent", async () => {
    tokenEndpoint(anthropicTokens(3600));
    const { r, connection } = await signInRig();
    await signIn(r);
    const agent = await r.layer.agentModel({ user: USER, connectionId: connection, model: null, effort: "off" });
    const systemOf = (n: number): string[] => (bodyOf(r.sent[n]).system as unknown[] | undefined)?.map((block) => textOf([block])) ?? [];
    r.texts.signinLine = "Fixture line: the harbour's own sign-in words.";
    await call(agent, ASK);
    expect(systemOf(0)).toEqual(["Fixture line: the harbour's own sign-in words.", "You narrate a harbour town."]);
    r.texts.signinLine = "Fixture line, edited.";
    await call(agent, ASK);
    expect(systemOf(1)).toEqual(["Fixture line, edited.", "You narrate a harbour town."]);
    r.texts.signinLine = undefined;
    await call(agent, ASK);
    expect(systemOf(2)).toEqual(["You narrate a harbour town."]);
    for (const sent of r.sent) expect(sent.text).not.toContain(CLAUDE_CODE);
  });

  test("renews an expired token once, however many calls find it so, and keeps the new one", async () => {
    // The code buys a token good for a minute, within pi-ai's five minutes of expiring, so the first calls renew it; a renewed one is good for an hour.
    const tokens = tokenEndpoint((sent) =>
      bodyOf(sent).grant_type === "refresh_token" ? json({ access_token: "sk-ant-oat01-renewed", refresh_token: "sk-ant-ort01-renewed", expires_in: 3600 }) : json({ access_token: "sk-ant-oat01-first", refresh_token: "sk-ant-ort01-first", expires_in: 60 }),
    );
    const { r, connection } = await signInRig();
    await signIn(r);
    const agent = await r.layer.agentModel({ user: USER, connectionId: connection, model: null, effort: "off" });
    await Promise.all([call(agent, ASK), call(agent, ASK)]);
    expect(tokens.map((t) => [bodyOf(t).grant_type, bodyOf(t).refresh_token ?? null])).toEqual([
      ["authorization_code", null],
      ["refresh_token", "sk-ant-ort01-first"],
    ]);
    expect(r.sent.map((s) => s.headers.authorization)).toEqual(["Bearer sk-ant-oat01-renewed", "Bearer sk-ant-oat01-renewed"]);
    const kept = JSON.stringify(r.store.secretsDoc);
    expect(kept).toContain("sk-ant-ort01-renewed");
    expect(kept).not.toContain("sk-ant-ort01-first");
    expect((await r.layer.api.signIn(USER).state("anthropic")).until).toBe(expiresOf(r, "anthropic"));
  });

  test("a token that can't be renewed fails the call before it is sent, in words that say to sign in again, and by its code", async () => {
    tokenEndpoint((sent) => (bodyOf(sent).grant_type === "refresh_token" ? failed(400, { error: "invalid_grant", error_description: "Refresh token revoked" }) : json({ access_token: "sk-ant-oat01-first", refresh_token: "sk-ant-ort01-first", expires_in: 60 })));
    const { r, connection } = await signInRig();
    await signIn(r);
    const answer = await call(await r.layer.agentModel({ user: USER, connectionId: connection, model: null, effort: "off" }), ASK);
    expect([answer.errorMessage, answer.diagnostics?.filter((d) => d.type !== FACTS).map((d) => [d.type, d.details])]).toEqual(["The Anthropic sign-in couldn't be renewed: sign in again on the Connections page.", [["signin_unrenewed", { connection: "Claude sign-in", provider: "anthropic" }]]]);
    expect(r.sent).toEqual([]);
  });

  test("a code from another flow, or one the endpoint refuses, is refused in words, and the flow must start again", async () => {
    tokenEndpoint(() => failed(400, { error: "invalid_grant", error_description: "Invalid authorization code" }));
    const { r } = await signInRig();
    const start = await r.layer.api.signIn(USER).start("anthropic");
    await expect(r.layer.api.signIn(USER).finish(start.flow, "code-from-the-page#another-flow")).rejects.toThrow("The Anthropic sign-in didn't finish: OAuth state mismatch. Start it again.");
    await expect(r.layer.api.signIn(USER).finish(start.flow, "code-from-the-page#another-flow")).rejects.toThrow("This sign-in is no longer open");
    const again = await r.layer.api.signIn(USER).start("anthropic");
    await expect(r.layer.api.signIn(USER).finish(again.flow, `stale-code#${new URL(again.url).searchParams.get("state")}`)).rejects.toThrow("The Anthropic sign-in didn't finish: 400: Invalid authorization code (invalid_grant). Start it again.");
    expect((await r.layer.api.signIn(USER).state("anthropic")).signedIn).toBe(false);
  });

  test("an answer of the token endpoint that isn't JSON is never quoted: the tokens it may hold stay out of the words", async () => {
    tokenEndpoint(() => new Response("access_token=sk-ant-oat01-unread-0123456789&refresh_token=sk-ant-ort01-unread-0123456789", { status: 200, headers: { "content-type": "text/plain" } }));
    const { r } = await signInRig();
    const start = await r.layer.api.signIn(USER).start("anthropic");
    const words = await r.layer.api.signIn(USER).finish(start.flow, `code-from-the-page#${new URL(start.url).searchParams.get("state")}`).then(
      () => "signed in",
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    expect(words).toBe("The Anthropic sign-in didn't finish: Token exchange returned invalid JSON. Start it again.");
    expect((await r.layer.api.signIn(USER).state("anthropic")).ended).toBe(words);
  });

  test("each size is its setting: a failed sign-in's words are kept as long as calls.signInWordsKeptSeconds says, and cut to calls.maxFailureChars", async () => {
    tokenEndpoint(() => failed(400, { error: "invalid_grant", error_description: "Invalid authorization code" }));
    const { r } = await signInRig({ global: "calls:\n  signInWordsKeptSeconds: 30\n  maxFailureChars: 12\n" });
    const start = await r.layer.api.signIn(USER).start("anthropic");
    await expect(r.layer.api.signIn(USER).finish(start.flow, `stale-code#${new URL(start.url).searchParams.get("state")}`)).rejects.toThrow("The Anthropic sign-in didn't finish: 400: Invalid…. Start it again.");
    r.clock.advance(29_000);
    expect((await r.layer.api.signIn(USER).state("anthropic")).ended).toBe("The Anthropic sign-in didn't finish: 400: Invalid…. Start it again.");
    // Changed in the file, the time holds from the next ask.
    r.configs.global = "calls:\n  signInWordsKeptSeconds: 60\n";
    r.clock.advance(2_000);
    expect((await r.layer.api.signIn(USER).state("anthropic")).ended).not.toBeNull();
    r.configs.global = "calls:\n  signInWordsKeptSeconds: 30\n";
    expect((await r.layer.api.signIn(USER).state("anthropic")).ended).toBeNull();
  });

  test("a flow left open expires after the wait its setting gives, one cancelled ends, and each says why for ten minutes", async () => {
    tokenEndpoint(anthropicTokens(3600));
    const { r } = await signInRig({ global: "calls:\n  signInOpenSeconds: 90\n" });
    const ended = async (): Promise<string | null> => (await r.layer.api.signIn(USER).state("anthropic")).ended;
    const left = await r.layer.api.signIn(USER).start("anthropic");
    r.clock.advance(90_000);
    expect(await ended()).toBe('The Anthropic sign-in didn\'t finish: The sign-in was left open longer than 90 seconds. The setting "Sign-in stays open" on the Settings page says how long a sign-in stays open. Start it again.');
    await expect(r.layer.api.signIn(USER).finish(left.flow, "code#state")).rejects.toThrow("This sign-in is no longer open: start it again.");
    const cancelled = await r.layer.api.signIn(USER).start("anthropic");
    // A new flow clears the last one's words.
    expect(await ended()).toBeNull();
    await r.layer.api.signIn(USER).cancel(cancelled.flow);
    expect(await ended()).toBe("The Anthropic sign-in didn't finish: The sign-in was cancelled. Start it again.");
    r.clock.advance(10 * 60_000);
    expect(await ended()).toBeNull();
  });

  test("signing out forgets the tokens, and a call on the sign-in then says what to do", async () => {
    tokenEndpoint(anthropicTokens(3600));
    const { r, connection } = await signInRig();
    await signIn(r);
    await r.layer.api.signIn(USER).out("anthropic");
    expect(await r.layer.api.signIn(USER).state("anthropic")).toEqual({ provider: "anthropic", signedIn: false, until: null, flow: null, ended: null });
    expect(JSON.stringify(r.store.secretsDoc)).not.toContain("sk-ant-");
    const answer = await call(await r.layer.agentModel({ user: USER, connectionId: connection, model: null, effort: "off" }), ASK);
    expect([answer.errorMessage, answer.diagnostics?.filter((d) => d.type !== FACTS).map((d) => [d.type, d.details])]).toEqual(['There is no sign-in to Anthropic, which the connection "Claude sign-in" uses: sign in on the Connections page.', [["no_signin", { connection: "Claude sign-in", provider: "anthropic" }]]]);
    expect(r.sent).toEqual([]);
  });
});

/** The tokens OpenAI's endpoint hands out for the sign-in with ChatGPT, the scope a call on them needs included. */
function openaiTokens(): (sent: Sent) => Response {
  return () => json({ access_token: "oai-access-harbour-1", refresh_token: "oai-refresh-harbour-1", id_token: "oai-id-harbour-1", scope: "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct", expires_in: 3600 });
}

/** A layer whose calls on OpenAI are refused at once, so a call's request shows and nothing waits, and a connection on the sign-in. */
async function openaiRig(): Promise<{ r: Rig; connection: string }> {
  const made = rig({ script: () => failed(400, { error: { message: "Fixture refusal." } }) });
  r = made;
  const saved = await made.layer.api.save(USER, { name: "ChatGPT sign-in", provider: "openai", auth: "signin", model: "gpt-5" });
  return { r: made, connection: saved.id };
}

/** The address OpenAI's sign-in sends the browser back to, for the flow at `url`. */
function callbackFor(url: string, code: string): string {
  return `http://127.0.0.1:1455/auth/callback?code=${code}&state=${new URL(url).searchParams.get("state")}&client_id=fixture-client`;
}

describe("signing in to OpenAI", () => {
  test("OpenAI: a pasted address finishes the sign-in; the listener finishes it by itself; a port in use is said; a call carries the token", async () => {
    const tokens = tokenEndpoint(openaiTokens());
    const { r, connection } = await openaiRig();
    const signin = r.layer.api.signIn(USER);

    // The address the browser was sent to, pasted. Each step that needs the port waits while another run holds it.
    const pasted = await onOpenAIPort(() => signin.start("openai"));
    expect(new URL(pasted.url).searchParams.get("redirect_uri")).toBe("http://127.0.0.1:1455/auth/callback");
    expect(pasted.note).toContain("copy the whole address");
    expect((await signin.finish(pasted.flow, callbackFor(pasted.url, "pasted-code"))).signedIn).toBe(true);
    const form = (t: Sent): URLSearchParams => new URLSearchParams(t.text);
    expect(tokens.map((t) => [form(t).get("grant_type"), form(t).get("code"), form(t).get("client_id")])).toEqual([["authorization_code", "pasted-code", "fixture-client"]]);
    expect(JSON.stringify(r.store.secretsDoc)).toContain("oai-refresh-harbour-1");
    expect(JSON.stringify(await r.layer.api.list(USER))).not.toContain("oai-access");

    // The browser on this machine reaches pi-ai's listener, and the flow finishes with nothing pasted.
    await signin.out("openai");
    const caught = await onOpenAIPort(() => signin.start("openai"));
    const page = await (realFetch ?? fetch)(callbackFor(caught.url, "caught-code"));
    expect(page.status).toBe(200);
    // The flow ends on pi-ai's own listener, a real server, and gives no promise to wait on: how the sign-in stands is asked until it says.
    for (let tries = 0; tries < 100 && !(await signin.state("openai")).signedIn; tries += 1) await Bun.sleep(5);
    expect(await signin.state("openai")).toMatchObject({ signedIn: true, flow: null, ended: null });
    expect(tokens.map((t) => form(t).get("code"))).toEqual(["pasted-code", "caught-code"]);

    // A call on the sign-in carries its token.
    await call(await r.layer.agentModel({ user: USER, connectionId: connection, model: null, effort: "off" }), ASK);
    expect(r.sent[0]?.headers.authorization).toBe("Bearer oai-access-harbour-1");

    // Another program holds the port the sign-in comes back to.
    const holder = await onOpenAIPort(async () => Bun.serve({ hostname: "127.0.0.1", port: OPENAI_PORT, fetch: () => new Response("held") }));
    try {
      const words = "The OpenAI sign-in didn't finish: port 1455 on this machine, where OpenAI's sign-in comes back to, is in use by another sign-in still open or by another program: close that. Start it again.";
      await expect(signin.start("openai")).rejects.toThrow(words);
      expect((await signin.state("openai")).ended).toBe(words);
    } finally {
      await holder.stop(true);
    }
  }, 200_000);
});

/** OpenAI's Responses API streaming one short answer, as its server (xAI's among them) sends it. */
function responsesAnswer(text: string): Response {
  const events = [
    { type: "response.created", response: { id: "resp_1", object: "response", status: "in_progress", output: [] } },
    { type: "response.output_item.added", output_index: 0, item: { type: "message", id: "msg_1", role: "assistant", status: "in_progress", content: [] } },
    { type: "response.output_text.delta", output_index: 0, content_index: 0, item_id: "msg_1", delta: text },
    { type: "response.output_item.done", output_index: 0, item: { type: "message", id: "msg_1", role: "assistant", status: "completed", content: [{ type: "output_text", text }] } },
    { type: "response.completed", response: { id: "resp_1", object: "response", status: "completed", output: [], usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 } } },
  ];
  return eventStream(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""));
}

describe("signing in to providers not wired before", () => {
  test("xAI: a code entered at xAI's address, nothing pasted; the flow finishes by itself, and a call on the sign-in carries its token", async () => {
    const endpoints = tokenEndpoint((sent) =>
      sent.url === "https://auth.x.ai/oauth2/device/code"
        ? json({ device_code: "dev-harbour-1", user_code: "HARB-0001", verification_uri: "https://accounts.x.ai/device", interval: 1, expires_in: 120 })
        : json({ access_token: "xai-access-harbour-1", refresh_token: "xai-refresh-harbour-1", expires_in: 3600 }),
    );
    const made = rig({ script: () => responsesAnswer("By the quay.") });
    r = made;
    const saved = await made.layer.api.save(USER, { name: "Grok sign-in", provider: "xai", auth: "signin", model: "grok-4.3" });
    const signin = made.layer.api.signIn(USER);
    const start = await signin.start("xai");
    expect(start).toEqual({
      flow: start.flow,
      url: "https://accounts.x.ai/device",
      paste: null,
      code: "HARB-0001",
      note: "Open the address, sign in to xAI, and enter this code there: HARB-0001. Nothing is pasted here: the sign-in finishes by itself once xAI has taken the code.",
    });
    // pi-ai's flow waits its interval on the real clock before it asks for the token, and gives no promise to wait on: how the sign-in stands is asked until it says.
    for (let tries = 0; tries < 100 && !(await signin.state("xai")).signedIn; tries += 1) await Bun.sleep(50);
    expect(await signin.state("xai")).toMatchObject({ provider: "xai", signedIn: true, flow: null, ended: null });
    expect(endpoints.map((e) => e.url)).toEqual(["https://auth.x.ai/oauth2/device/code", "https://auth.x.ai/oauth2/token"]);
    expect(JSON.stringify(made.store.secretsDoc)).toContain("xai-refresh-harbour-1");
    const answer = await call(await made.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" }), ASK);
    expect([answer.stopReason, textOf(answer.content)]).toEqual(["stop", "By the quay."]);
    expect([made.sent[0]?.url, made.sent[0]?.headers.authorization]).toEqual(["https://api.x.ai/v1/responses", "Bearer xai-access-harbour-1"]);
  });

  test("OpenRouter: the address the browser was sent to, pasted, finishes the sign-in; the key it mints is kept and a call carries it", async () => {
    const endpoints = tokenEndpoint(() => json({ key: "sk-or-v1-minted-harbour-0123456789" }));
    const made = rig({ script: () => failed(400, { error: { message: "Fixture refusal." } }) });
    r = made;
    const saved = await made.layer.api.save(USER, { name: "OpenRouter sign-in", provider: "openrouter", auth: "signin", model: "~deepseek/deepseek-flash-latest" });
    const signin = made.layer.api.signIn(USER);
    const start = await signin.start("openrouter");
    const back = new URL(new URL(start.url).searchParams.get("callback_url") ?? "");
    expect([new URL(start.url).origin, back.hostname, start.paste, start.code]).toEqual(["https://openrouter.ai", "127.0.0.1", "address", undefined]);
    expect(start.note).toBe(
      `Open the address and sign in to OpenRouter. Your browser then goes to an address starting with ${back.origin}/. Where that page doesn't open, copy the whole address from the browser's address bar and paste it here. Where the browser runs on this machine, the sign-in finishes by itself.`,
    );
    expect((await signin.finish(start.flow, `${back.href}?code=or-code-harbour-1`)).signedIn).toBe(true);
    expect(endpoints.map((e) => [e.url, bodyOf(e).code])).toEqual([["https://openrouter.ai/api/v1/auth/keys", "or-code-harbour-1"]]);
    await call(await made.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" }), ASK);
    expect(made.sent[0]?.headers.authorization).toBe("Bearer sk-or-v1-minted-harbour-0123456789");
  });

  test("a provider with no sign-in, and one no provider has, are refused in words", async () => {
    r = rig();
    await expect(r.layer.api.signIn(USER).start("groq")).rejects.toThrow("Groq has no sign-in.");
    await expect(r.layer.api.signIn(USER).start("lighthouse")).rejects.toThrow('"lighthouse" isn\'t a provider that is offered.');
  });

  test("a GitHub Copilot sign-in's request on Anthropic's API keeps its own first system block, a text pi-ai cleans before it sends among them: pi-ai puts no line there, so none is replaced", async () => {
    const store = new MemoryStore();
    store.connectionsDoc = { v: 1, default: "c1", connections: [{ id: "c1", name: "Copilot", provider: "github-copilot", auth: "signin", model: "claude-fable-5" }] };
    store.secretsDoc = { v: 1, keys: {}, signins: { "github-copilot": { type: "oauth", access: "tid=invented-harbour;exp=4102444800", refresh: "ghu_invented_harbour", expires: Date.now() + 3_600_000 } } };
    const made = rig({ store, script: () => eventStream(anthropicStream(anthropicTurn({ text: "At the quay." }))) });
    r = made;
    const agent = await made.layer.agentModel({ user: USER, connectionId: "c1", model: null, effort: "off" });
    await call(agent, ASK);
    // A lone surrogate, which pi-ai takes out of the text it sends.
    await call(agent, [{ role: "system", content: "You narrate a harbour town \ud800.", timestamp: 1 }, ASK[1] as Message]);
    expect(made.sent.map((sent) => (bodyOf(sent).system as unknown[]).map((block) => textOf([block])))).toEqual([["You narrate a harbour town."], ["You narrate a harbour town ."]]);
    expect(made.sent[0]?.headers.authorization).toBe("Bearer tid=invented-harbour;exp=4102444800");
  });

  test("a connection that signs in lists its provider's whole catalogue before it is signed in, and what the provider gives the sign-in after", async () => {
    const store = new MemoryStore();
    store.connectionsDoc = { v: 1, default: "c1", connections: [{ id: "c1", name: "Claude sign-in", provider: "anthropic", auth: "signin", model: "claude-sonnet-4-6" }] };
    const made = rig({ store });
    r = made;
    const catalogue = await made.layer.api.models(USER, "c1");
    expect(catalogue.length).toBeGreaterThan(0);
    tokenEndpoint(anthropicTokens(3600));
    await signIn(made);
    expect(await made.layer.api.models(USER, "c1")).toEqual(catalogue);
  });

  test("Kimi's sign-in goes to Kimi's own address, whatever host the process's environment names for it", async () => {
    const asked = tokenEndpoint(() => failed(503, { error: "fixture" }));
    r = rig();
    process.env.KIMI_CODE_OAUTH_HOST = "https://elsewhere.example.com";
    try {
      await expect(r.layer.api.signIn(USER).start("kimi-coding")).rejects.toThrow();
    } finally {
      delete process.env.KIMI_CODE_OAUTH_HOST;
    }
    expect(asked.map((a) => new URL(a.url).origin)).toEqual(["https://auth.kimi.com"]);
  });
});

describe("the ways of pi-ai's sign-ins as pinned", () => {
  test("each sign-in of the pin, driven until it gives an address to open or a code, every request it makes answered on this machine: every choice holds a way a page can finish, and none asks a question but GitHub Copilot, once, before its first request", async () => {
    // Every request a flow makes is answered here, as a provider's device authorization answers (every field one of them reads), and nothing leaves.
    const answered = tokenEndpoint(() =>
      json({ device_code: "device-invented", device_auth_id: "device-invented", user_code: "QUAY-0001", verification_uri: "https://device.example.invalid/", verification_uri_complete: "https://device.example.invalid/?code=QUAY-0001", interval: 1, expires_in: 600, authorizationEndpoint: "https://device.example.invalid/authorize" }),
    );
    type Seen = { provider: string; ways: string[] | null; question: string | null; requestsBefore: number };
    const seen: Seen[] = [];
    const reached: string[] = [];
    const failures: { provider: string; error: string }[] = [];
    const oauthProviders = builtinProviders().filter((p) => p.auth.oauth !== undefined);
    for (const provider of oauthProviders) {
      const oauth = provider.auth.oauth;
      if (oauth === undefined) continue;
      /** Drives the flow once, to its address or code or its end, and stops it there. */
      const drive = async (): Promise<string> => {
        const stop = new AbortController();
        const opened = Promise.withResolvers<void>();
        let asked = false;
        const interaction: AuthInteraction & { signal: AbortSignal } = {
          signal: stop.signal,
          // As the layer answers (signin.ts): a choice by a way a page can finish, GitHub Copilot's one question empty; anything else fails the flow here.
          async prompt(p) {
            const before = answered.length;
            if (p.type === "select") {
              const ways = p.options.map((o) => o.id);
              const way = PAGE_WAYS.find((w) => ways.includes(w));
              if (way === undefined) seen.push({ provider: provider.id, ways, question: null, requestsBefore: before });
              if (way === undefined) throw new Error("No way a page can finish.");
              return way;
            }
            if (p.type === "manual_code") return new Promise<string>((_, reject) => p.signal?.addEventListener("abort", () => reject(new Error("Stopped.")), { once: true }) ?? stop.signal.addEventListener("abort", () => reject(new Error("Stopped.")), { once: true }));
            seen.push({ provider: provider.id, ways: null, question: p.type, requestsBefore: before });
            if (p.type === "text" && !asked && ASKED_BEFORE.includes(provider.id)) {
              asked = true;
              return "";
            }
            throw new Error("A question the layer does not know.");
          },
          notify(event) {
            if (event.type === "auth_url" || event.type === "device_code") opened.resolve();
          },
        };
        // The provider's own flow, never `Models.login`: nothing is stored.
        const done = oauth.login(interaction, { getDeviceId: () => "00000000-0000-4000-8000-000000000001", agentName: "Harbour" });
        const ended = await Promise.race([opened.promise.then(() => "opened"), done.then(() => "signed in", (error: unknown) => `failed: ${error instanceof Error ? error.message : String(error)}`)]);
        stop.abort();
        await Promise.race([done.catch(() => undefined), Bun.sleep(2_000)]);
        return ended;
      };
      // OpenAI's flow listens on its one port, which another run may hold: it is driven again while it is so.
      const ended = await onOpenAIPort(async () => {
        const once = await drive();
        if (portHeld(new Error(once))) throw new Error(once);
        return once;
      });
      if (ended === "opened") reached.push(provider.id);
      else failures.push({ provider: provider.id, error: ended });
    }
    // The flows that call out before they give a code were answered here past that first request.
    expect(answered.map((a) => a.url)).toEqual(
      expect.arrayContaining(["https://github.com/login/device/code", "https://auth.kimi.com/api/oauth/device_authorization", "https://auth.meta.com/oidc/device/authorization/", "https://auth.openai.com/api/accounts/deviceauth/usercode", "https://radius.pi.dev/v1/oauth/device", "https://auth.x.ai/oauth2/device/code"]),
    );
    expect(failures).toEqual([]);
    expect(reached).toEqual(oauthProviders.map((p) => p.id));
    expect(seen).toEqual([{ provider: "github-copilot", ways: null, question: "text", requestsBefore: 0 }]);
  }, 90_000);
});
