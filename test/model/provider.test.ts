// Each connection is one of pi-ai's providers in its user's models, kept as his connections change
// (provider.ts): a compatible server's list of models is fetched through its provider, so a key or an
// address changed since, or a connection removed, shows in the next list as it stands.
import { afterEach, expect, test } from "bun:test";
import type { Rig } from "./support";
import { json, rig, USER } from "./support";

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
