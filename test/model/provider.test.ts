// Each connection is one of pi-ai's providers in its user's models, kept as his connections change
// (provider.ts): a compatible server's list of models is fetched through its provider, so a key or an
// address changed since, or a connection removed, shows in the next list as it stands.
import { afterEach, expect, test } from "bun:test";
import type { Message } from "@earendil-works/pi-ai";
import type { Rig } from "./support";
import { call, chatStream, chunk, eventStream, json, rig, USER } from "./support";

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
