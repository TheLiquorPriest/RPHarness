// The kinds of connection the Connections page is offered, read from pi-ai as pinned: every chat
// provider pi-ai has and every provider of classifiers alone, under its own name and in its order, then the two compatible servers; how
// each may sign its calls, and what a key of it needs beside it, read from the provider's own key
// setup, which asks nobody and sends nothing here. A setting a later pin of pi-ai adds fails this
// file until the layer has words for it.

import { afterEach, expect, test } from "bun:test";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import type { KeyWay } from "../../src/model/kinds";
import { SETTING_WORDS, keySetupOf, kinds, offerOf } from "../../src/model/kinds";
import type { Rig } from "./support";
import { rig, USER } from "./support";

let r: Rig | undefined;
afterEach(async () => {
  await r?.done();
  r = undefined;
});

test("the providers offered are pi-ai's chat providers and its providers of classifiers alone in pi-ai's order, then the two compatible servers, each as pi-ai says it signs and what it needs", async () => {
  r = rig();
  const offers = (await r.layer.api.list(USER)).providers;
  const offered = builtinProviders().filter((p) => p.getModels().length > 0 || p.refreshModels !== undefined || (p.classify !== undefined && (p.getAllModels?.() ?? []).some((m) => m.type === "classifier")));
  expect(offers.map((o) => o.id)).toEqual([...offered.map((p) => p.id), "openai-compatible", "anthropic-compatible"]);
  expect(offers.map((o) => o.name)).toEqual([...offered.map((p) => p.name), "OpenAI-compatible", "Anthropic-compatible"]);
  // A provider of classifiers alone is a kind that classifies and writes nothing; every other writes.
  expect(offers.filter((o) => !o.writes).map((o) => o.id)).toEqual(["typesafe"]);
  expect(offers.find((o) => o.id === "typesafe")).toMatchObject({ auth: ["key"], classifies: true, writes: false });
  const of = (id: string) => offers.find((o) => o.id === id);
  // Codex is signed in to and takes no key; Bedrock and Vertex take a key alone, their other ways being the machine's credentials.
  expect(of("openai-codex")).toMatchObject({ auth: ["signin"], settings: [] });
  expect(of("amazon-bedrock")).toMatchObject({ auth: ["key"], settings: [], needsBaseUrl: false });
  expect(of("google-vertex")).toMatchObject({ auth: ["key"], settings: [] });
  expect(of("anthropic")).toMatchObject({ auth: ["key", "signin"], settings: [] });
  expect(of("xai")).toMatchObject({ auth: ["key", "signin"] });
  expect(of("azure")).toMatchObject({ auth: ["key"], needsBaseUrl: true, settings: [] });
  expect(of("cloudflare-ai-gateway")?.settings).toEqual([
    { name: "CLOUDFLARE_ACCOUNT_ID", label: "Cloudflare account ID", about: "The ID of your Cloudflare account, as its dashboard shows it. It becomes part of the address your requests go to." },
    { name: "CLOUDFLARE_GATEWAY_ID", label: "AI Gateway ID", about: "The name of your gateway, as Cloudflare's AI Gateway page lists it. It becomes part of the address your requests go to." },
  ]);
  expect(of("cloudflare-workers-ai")?.settings.map((s) => s.name)).toEqual(["CLOUDFLARE_ACCOUNT_ID"]);
  expect(of("openai-compatible")).toMatchObject({ auth: ["key", "none"], needsBaseUrl: true, settings: [] });
});

test("reading what every provider's key setup asks sends no request: each read afresh, the process's fetch failing it", async () => {
  const real = globalThis.fetch;
  const sent: string[] = [];
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof globalThis.fetch>[0]): Promise<Response> => {
      sent.push(input instanceof Request ? input.url : String(input));
      throw new Error("A key setup made a request.");
    },
    { preconnect: real.preconnect },
  );
  // pi-ai's providers made anew, those offered, and each setup read by `keySetupOf`, never the readings the process keeps.
  const offered = new Set(kinds().map((k) => k.id));
  const providers = builtinProviders().filter((p) => offered.has(p.id) && p.auth.apiKey?.login !== undefined);
  let ways: (KeyWay | undefined)[];
  try {
    ways = await Promise.all(providers.map(keySetupOf));
  } finally {
    globalThis.fetch = real;
  }
  expect(sent).toEqual([]);
  // Every setup ran to its end: those that end with a key say what they ask, as the offers do.
  const offers = await Promise.all(kinds().map(offerOf));
  expect(providers.map((p, at) => [p.id, ways[at]?.settings.map((s) => s.name) ?? null])).toEqual(providers.map((p) => [p.id, offers.find((o) => o.id === p.id)?.auth.includes("key") === true ? (offers.find((o) => o.id === p.id)?.settings.map((s) => s.name) ?? null) : null]));
});

test("every setting a provider of the pin asks beside its key has the layer's words", async () => {
  const asked = (await Promise.all(kinds().map(offerOf))).flatMap((o) => o.settings.map((s) => s.name));
  expect(asked.filter((name) => !Object.hasOwn(SETTING_WORDS, name))).toEqual([]);
});
