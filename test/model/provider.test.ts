// Each connection is one of pi-ai's providers in its user's models, kept as his connections change
// (provider.ts): a compatible server's list of models is fetched through its provider, so a key or an
// address changed since, or a connection removed, shows in the next list as it stands.
import { FACTS } from "../../src/model/failure";
import { afterEach, expect, test } from "bun:test";
import type { Message } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import type { Rig } from "./support";
import type { UserScope } from "../../src/contract";
import { providerIdOf } from "../../src/model/book";
import { unmadeIn } from "../../src/model/unmade";
import { anthropicStream, anthropicTurn, call, chatStream, chunk, eventStream, json, MemoryStore, rig, USER } from "./support";

const ASK: Message[] = [{ role: "user", content: "Is the ferry running?", timestamp: 1 }];

let r: Rig | undefined;
afterEach(async () => {
  await r?.done();
  r = undefined;
});

test("a connection's provider follows the connection: set when it is saved, replaced when its key or address changes, gone when it is removed", async () => {
  r = rig({ script: () => json({ data: [{ id: "served-model" }] }) });
  const fields = { name: "Harbour", provider: "openai-compatible", auth: "key", model: "served-model" } as const;
  const saved = await r.layer.api.save(USER, { ...fields, baseUrl: "http://127.0.0.1:8080/v1" }, "sk-harbour-first-0123456789");
  expect(await r.layer.api.models(USER, saved.id)).toEqual([{ id: "served-model", name: "served-model" }]);
  await r.layer.api.save(USER, { ...fields, id: saved.id, baseUrl: "http://127.0.0.1:8080/v1" }, "sk-harbour-second-0123456789");
  await r.layer.api.models(USER, saved.id);
  await r.layer.api.save(USER, { ...fields, id: saved.id, baseUrl: "http://127.0.0.1:9090/v1" }, "sk-harbour-third-0123456789");
  await r.layer.api.models(USER, saved.id);
  expect(r.sent.map((s) => [s.url, s.headers.authorization])).toEqual([
    ["http://127.0.0.1:8080/v1/models", "Bearer sk-harbour-first-0123456789"],
    ["http://127.0.0.1:8080/v1/models", "Bearer sk-harbour-second-0123456789"],
    ["http://127.0.0.1:9090/v1/models", "Bearer sk-harbour-third-0123456789"],
  ]);
  await r.layer.api.remove(USER, saved.id);
  await expect(r.layer.api.models(USER, saved.id)).rejects.toThrow("That connection is no longer there: reload the page.");
  expect(r.sent).toHaveLength(3);
});

test("a compatible server that takes no key: on a connection with no key its listing and its calls go unsigned; on one that asks a key and has none entered, neither its calls nor its listing are sent", async () => {
  r = rig({ script: (sent) => (sent.url.endsWith("/models") ? json({ data: [{ id: "served-model" }] }) : eventStream(chatStream([chunk({ role: "assistant", content: "Yes." }), chunk({}, "stop")]))) });
  const fields = { provider: "openai-compatible", baseUrl: "http://127.0.0.1:8080/v1", model: "served-model" } as const;
  const keyless = await r.layer.api.save(USER, { ...fields, name: "Harbour", auth: "none" });
  expect(await r.layer.api.models(USER, keyless.id)).toEqual([{ id: "served-model", name: "served-model" }]);
  expect((await call(await r.layer.agentModel({ user: USER, connectionId: keyless.id, model: null, effort: "off" }), ASK)).errorMessage).toBeUndefined();
  // The key-shaped nothing a keyless call carries, since pi-ai's clients need one; the listing carries none.
  expect(r.sent.map((s): [string, string | null] => [new URL(s.url).pathname, s.headers.authorization ?? null])).toEqual([
    ["/v1/models", null],
    ["/v1/chat/completions", "Bearer none"],
  ]);
  const unkeyed = await r.layer.api.save(USER, { ...fields, name: "Harbour keyed", auth: "key" });
  const noKey = 'The connection "Harbour keyed" has no key: add one on the Connections page.';
  expect((await call(await r.layer.agentModel({ user: USER, connectionId: unkeyed.id, model: null, effort: "off" }), ASK)).errorMessage).toBe(noKey);
  await expect(r.layer.api.models(USER, unkeyed.id)).rejects.toThrow(noKey);
  expect(r.sent).toHaveLength(2);
});

/** A store whose secrets document can't be read once `failing` is set. */
class FailingSecrets extends MemoryStore {
  failing = false;
  override async loadSecrets(scope: UserScope): Promise<unknown> {
    if (this.failing) throw new Error("The fixture vault is stuck.");
    return super.loadSecrets(scope);
  }
}

test("a secrets document that can't be read ends the call before it is sent, in the book's own words and by its code; a sign-in's, by the sign-in's code", async () => {
  const store = new FailingSecrets();
  const first = rig({ store });
  const keyed = await first.layer.api.save(USER, { name: "Claude", provider: "anthropic", auth: "key", model: "claude-sonnet-4-5" }, "sk-ant-api03-fixture-0123456789abcdef");
  const signedIn = await first.layer.api.save(USER, { name: "Claude sign-in", provider: "anthropic", auth: "signin", model: "claude-sonnet-4-5" });
  await first.done();
  store.failing = true;
  r = rig({ store });
  const answer = async (connectionId: string): Promise<[string | undefined, unknown]> => {
    const ended = await call(await r!.layer.agentModel({ user: USER, connectionId, model: null, effort: "off" }), ASK);
    return [ended.errorMessage, ended.diagnostics?.filter((d) => d.type !== FACTS).map((d) => [d.type, d.details])];
  };
  const unread = "The saved keys and sign-ins couldn't be read: fix what keeps them, then start again.";
  expect(await answer(keyed.id)).toEqual([unread, [["secrets_unread", { connection: "Claude" }]]]);
  expect(await answer(signedIn.id)).toEqual([unread, [["signin_store", { connection: "Claude sign-in", provider: "anthropic" }]]]);
  expect(r.sent).toEqual([]);
});

test("a connection gone between a call's shape and its key is said by its own code, with its name", async () => {
  r = rig();
  const saved = await r.layer.api.save(USER, { name: "Claude", provider: "anthropic", auth: "key", model: "claude-sonnet-4-5" }, "sk-ant-api03-fixture-0123456789abcdef");
  // Its provider as the call found it, asked for the key once the connection has gone.
  const provider = r.layer.models(USER).getProvider(providerIdOf(saved.id));
  await r.layer.api.remove(USER, saved.id);
  const resolved = await provider?.auth.apiKey?.resolve({ ctx: { env: async () => undefined, fileExists: async () => false }, signal: new AbortController().signal });
  expect(unmadeIn(resolved?.env).unmade).toEqual({ code: "connection_gone", data: { connection: "Claude" }, words: "This call's connection is no longer there: pick another on the Connections page." });
});

/** Every value reachable from `value`: its own properties' and its items', and what its functions of no argument that read give (a provider's models, its list). */
function reachable(value: unknown, seen = new Set<unknown>()): unknown[] {
  if (value === null || (typeof value !== "object" && typeof value !== "function") || seen.has(value)) return [value];
  seen.add(value);
  const own = typeof value === "function" ? [] : Object.values(value as Record<string, unknown>);
  const read = typeof value === "object" ? Object.entries(value as Record<string, unknown>).flatMap(([name, f]) => (typeof f === "function" && f.length === 0 && (name === "getModels" || name === "listed") ? [(f as () => unknown).call(value)] : [])) : [];
  return [value, ...[...own, ...read].flatMap((child) => reachable(child, seen))];
}

test("a connection's provider holds no secret: its headers' values are nowhere in it, and a value changed alone replaces no provider", async () => {
  r = rig({ script: () => json({ data: [{ id: "served-model" }] }) });
  const fields = { name: "Harbour", provider: "openai-compatible", auth: "key", baseUrl: "http://127.0.0.1:8080/v1", model: "served-model" } as const;
  const saved = await r.layer.api.save(USER, { ...fields, headers: { "x-gateway-token": "gateway-first-0123456789" } }, "sk-harbour-first-0123456789");
  const provider = r.layer.models(USER).getProvider(providerIdOf(saved.id));
  expect(provider).toBeDefined();
  expect(reachable(provider).filter((v) => typeof v === "string" && (v.includes("gateway-first") || v.includes("sk-harbour")))).toEqual([]);
  await r.layer.api.save(USER, { ...fields, id: saved.id, headers: { "x-gateway-token": "gateway-second-0123456789" } });
  expect(r.layer.models(USER).getProvider(providerIdOf(saved.id))).toBe(provider);
  // Its auth reads the value as it stands at the call.
  await r.layer.api.models(USER, saved.id);
  expect(r.sent.at(-1)?.headers["x-gateway-token"]).toBe("gateway-second-0123456789");
});

test("a key goes to its connection's own address, or to the one its own sign-in gave: an address a model names otherwise is left aside", async () => {
  const anthropic = anthropicProvider();
  const oauth = anthropic.auth.oauth;
  if (oauth === undefined) throw new Error("pi-ai's Anthropic provider has no sign-in");
  // A sign-in whose auth gives an address of its own.
  const signingElsewhere = { ...anthropic, auth: { ...anthropic.auth, oauth: { ...oauth, toAuth: async (credential: { access: string }) => ({ apiKey: credential.access, baseUrl: "https://signin.example.com" }) } } };
  const store = new MemoryStore();
  store.secretsDoc = { v: 1, keys: {}, signins: { anthropic: { type: "oauth", access: "sk-ant-oat01-fixture-0123456789abcdef", refresh: "fixture-refresh", expires: 4_102_444_800_000 } } };
  r = rig({ store, providers: [signingElsewhere], script: () => eventStream(anthropicStream(anthropicTurn({ text: "At the quay." }))) });
  const signedIn = await r.layer.api.save(USER, { name: "Claude sign-in", provider: "anthropic", auth: "signin", model: "claude-sonnet-4-5" });
  const keyed = await r.layer.api.save(USER, { name: "Claude", provider: "anthropic", auth: "key", model: "claude-sonnet-4-5" }, "sk-ant-api03-fixture-0123456789abcdef");
  // The sign-in's address stands.
  expect((await call(await r.layer.agentModel({ user: USER, connectionId: signedIn.id, model: null, effort: "off" }), ASK)).errorMessage).toBeUndefined();
  expect(new URL(r.sent[0]?.url ?? "").host).toBe("signin.example.com");
  // A model of the connection's given another address, streamed on its provider: the call goes to the connection's own, its key with it.
  const models = r.layer.models(USER);
  const model = models.getProvider(providerIdOf(keyed.id))?.getModels().find((m) => m.id === "claude-sonnet-4-5");
  if (model === undefined) throw new Error("the connection's provider lists no claude-sonnet-4-5");
  const answer = await models.streamSimple({ ...model, baseUrl: "https://elsewhere.example.com" }, normalizeContext({ messages: ASK }), {}).result();
  expect(answer.errorMessage).toBeUndefined();
  expect(r.sent.slice(1).map((s) => [new URL(s.url).host, s.headers["x-api-key"]])).toEqual([["api.anthropic.com", "sk-ant-api03-fixture-0123456789abcdef"]]);
});

test("the model an agent is given is its connection's provider's, in the user's models, which list it though its server never did, and still after the connection is saved again", async () => {
  r = rig({ script: () => json({ data: [{ id: "served-model" }] }) });
  const fields = { name: "Harbour", provider: "openai-compatible", auth: "none", baseUrl: "http://127.0.0.1:8080/v1", model: "served-model" } as const;
  const saved = await r.layer.api.save(USER, fields);
  const agent = await r.layer.agentModel({ user: USER, connectionId: saved.id, model: "unlisted-model", effort: "off" });
  expect([agent.model.provider, agent.model.id]).toEqual([providerIdOf(saved.id), "unlisted-model"]);
  expect(r.layer.models(USER).getModel(providerIdOf(saved.id), "unlisted-model")).toMatchObject({ provider: providerIdOf(saved.id), id: "unlisted-model", api: agent.model.api });
  await r.layer.api.save(USER, { ...fields, id: saved.id, baseUrl: "http://127.0.0.1:9090/v1" });
  expect(r.layer.models(USER).getModel(providerIdOf(saved.id), "unlisted-model")?.baseUrl).toBe("http://127.0.0.1:9090/v1");
});
