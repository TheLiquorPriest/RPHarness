// Model picker listing (`ModelsApi.models`): saved connection lookup by id, name, or "default"/null,
// live provider `/models` discovery merged with Pi's catalogue and supported thinking `efforts`,
// unsaved connection draft previews (`ModelPreviewAsk`) with strict secret-to-place safety,
// and embedding model discovery with offline defaults. All network calls are local mocks.

import { afterEach, describe, expect, test } from "bun:test";
import type { ModelChoice } from "../../src/contract";
import { builtInProviders } from "../../src/model/kinds";
import { failed, json, type Rig, rig, USER } from "./support";

const OPENAI_KEY = "sk-proj-harbour-0123456789abcdef";
const ANTHROPIC_KEY = "sk-ant-api03-harbour-0123456789abcdef";
const GOOGLE_KEY = "AIzaHarbourFixtureKey0123456789";
const SERVER_KEY = "sk-server-harbour-0123456789abcdef";
const PREVIEW_KEY = "sk-preview-harbour-0123456789abcdef";
const GATEWAY_SECRET = "gw-harbour-secret-0123456789";

let r: Rig | undefined;
const cleanup: (() => void)[] = [];

afterEach(async () => {
  for (const fn of cleanup.splice(0)) fn();
  await r?.done();
  r = undefined;
});

describe("connection lookup by id, name, and default", () => {
  test("models and limits resolve a saved connection by id, exact name, case-insensitive name, 'default', and null", async () => {
    r = rig({ script: () => json({ data: [{ id: "harbour-local", max_model_len: 32_768, max_output_tokens: 901 }] }) });
    const saved = await r.layer.api.save(USER, { name: "Harbour Local", provider: "openai-compatible", auth: "none", baseUrl: "http://127.0.0.1:8080/v1", model: "harbour-local" });
    await r.layer.api.setDefault(USER, saved.id);

    const byId = await r.layer.api.models(USER, saved.id);
    const byName = await r.layer.api.models(USER, "Harbour Local");
    const byLower = await r.layer.api.models(USER, "harbour local");
    const byDefault = await r.layer.api.models(USER, "default");
    const byNull = await r.layer.api.models(USER, null);

    const reported = { id: "harbour-local", name: "harbour-local", maxReply: 901, maxReplySource: "provider" } satisfies ModelChoice;
    expect(byId).toEqual([reported]);
    expect(byName).toEqual(byId);
    expect(byLower).toEqual(byId);
    expect(byDefault).toEqual(byId);
    expect(byNull).toEqual(byId);

    const limByName = await r.layer.api.limits(USER, "Harbour Local");
    const limByDefault = await r.layer.api.limits(USER, "default");
    expect(limByName.contextWindow).toEqual({ tokens: 32_768, from: "connection" });
    expect(limByDefault.contextWindow).toEqual({ tokens: 32_768, from: "connection" });
    await r.layer.api.save(USER, { id: saved.id, name: "Harbour Local", provider: "openai-compatible", auth: "none", baseUrl: "http://127.0.0.1:8080/v1", model: "harbour-local", limits: { "harbour-local": { maxTokens: 123 } } });
    const overridden = { ...reported, maxReply: 123, maxReplySource: "override" } satisfies ModelChoice;
    expect(await r.layer.api.models(USER, saved.id)).toEqual([overridden]);
  });

  test("reports clear errors when no default connection exists or a named connection is missing", async () => {
    r = rig();
    await expect(r.layer.api.models(USER, null)).rejects.toThrow("There is no default connection to list models for.");
    await expect(r.layer.api.models(USER, "default")).rejects.toThrow("There is no default connection to list models for.");
    await expect(r.layer.api.models(USER, "Missing Connection")).rejects.toThrow("That connection is no longer there: reload the page.");
  });
});

describe("built-in providers: Pi catalog + efforts + live /models merge", () => {
  test("OpenAI merges live /models with Pi catalog, preserves Pi efforts and names, and omits efforts for newly discovered live models", async () => {
    r = rig({
      script: () =>
        json({
          object: "list",
          data: [
            { id: "gpt-4.1", name: "raw-gpt-4.1" },
            { id: "gpt-5.9-harbour-preview", display_name: "GPT 5.9 Harbour Preview" },
          ],
        }),
    });
    const saved = await r.layer.api.save(USER, { name: "OpenAI", provider: "openai", auth: "key", model: "gpt-4.1" }, OPENAI_KEY);
    const list = await r.layer.api.models(USER, saved.id);

    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.url).toBe("https://api.openai.com/v1/models");
    expect(r.sent[0]?.headers.authorization).toBe(`Bearer ${OPENAI_KEY}`);
    expect(r.sent[0]?.redirect).toBe("error");

    // Known non-reasoning Pi catalog model keeps Pi's name and efforts: ["off"].
    const gpt41 = list.find((m) => m.id === "gpt-4.1");
    expect(gpt41).toBeDefined();
    expect(gpt41?.name).not.toBe("raw-gpt-4.1");
    expect(gpt41?.efforts).toEqual(["off"]);

    // Known reasoning Pi catalog model carries Pi's supported thinking levels.
    const gpt5 = list.find((m) => m.id === "gpt-5");
    expect(gpt5?.efforts).toContain("high");

    // Newly discovered live model is included with efforts omitted so all efforts remain available.
    const fresh = list.find((m) => m.id === "gpt-5.9-harbour-preview");
    expect(fresh).toEqual({ id: "gpt-5.9-harbour-preview", name: "GPT 5.9 Harbour Preview" });
    expect("efforts" in fresh!).toBe(false);
  });

  test("Anthropic sends x-api-key + anthropic-version to /v1/models without duplicating /v1 and populates max/xhigh efforts", async () => {
    r = rig({
      script: () =>
        json({
          data: [{ id: "claude-harbour-next", display_name: "Claude Harbour Next" }],
        }),
    });
    const direct = await r.layer.api.save(USER, { name: "Claude", provider: "anthropic", auth: "key", model: "claude-opus-4-6" }, ANTHROPIC_KEY);
    const list = await r.layer.api.models(USER, direct.id);

    expect(r.sent[0]?.url).toBe("https://api.anthropic.com/v1/models");
    expect(r.sent[0]?.headers["x-api-key"]).toBe(ANTHROPIC_KEY);
    expect(r.sent[0]?.headers["anthropic-version"]).toBe("2023-06-01");
    expect(list.find((m) => m.id === "claude-harbour-next")).toEqual({ id: "claude-harbour-next", name: "Claude Harbour Next" });
    expect(list.find((m) => m.id === "claude-haiku-5-5")?.efforts).toContain("max");

    // Proxy baseUrl ending in /v1 must not produce /v1/v1/models.
    const proxied = await r.layer.api.save(USER, { name: "Claude Proxy", provider: "anthropic", auth: "key", baseUrl: "https://proxy.example.com/v1", model: "claude-opus-4-6" }, ANTHROPIC_KEY);
    await r.layer.api.models(USER, proxied.id);
    expect(r.sent[1]?.url).toBe("https://proxy.example.com/v1/models");
  });

  test("Google sends x-goog-api-key header (never query string) and parses models/<id> entries", async () => {
    r = rig({
      script: () =>
        json({
          models: [{ name: "models/gemini-harbour-next", displayName: "Gemini Harbour Next" }],
        }),
    });
    const saved = await r.layer.api.save(USER, { name: "Gemini", provider: "google", auth: "key", model: "gemini-2.5-pro" }, GOOGLE_KEY);
    const list = await r.layer.api.models(USER, saved.id);

    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.url).toBe("https://generativelanguage.googleapis.com/v1beta/models");
    expect(r.sent[0]?.url).not.toContain(GOOGLE_KEY);
    expect(r.sent[0]?.headers["x-goog-api-key"]).toBe(GOOGLE_KEY);
    expect(list.find((m) => m.id === "gemini-harbour-next")).toEqual({ id: "gemini-harbour-next", name: "Gemini Harbour Next" });
    expect(list.find((m) => m.id === "gemini-2.5-pro")?.efforts).toContain("high");
  });

  test("built-in providers fall back gracefully to Pi catalog on 401/404/network failure and send nothing when no key is set", async () => {
    r = rig({ script: () => failed(401, { error: { message: "unauthorized" } }) });
    const keyed = await r.layer.api.save(USER, { name: "OpenAI", provider: "openai", auth: "key", model: "gpt-4.1" }, OPENAI_KEY);
    const withError = await r.layer.api.models(USER, keyed.id);
    expect(r.sent).toHaveLength(1);
    expect(withError.some((m) => m.id === "gpt-4.1")).toBe(true);

    // No key saved: does not even call /models for OpenAI, returns Pi catalog directly.
    const unkeyed = await r.layer.api.save(USER, { name: "OpenAI Unkeyed", provider: "openai", auth: "key", model: "gpt-4.1" });
    const withoutKey = await r.layer.api.models(USER, unkeyed.id);
    expect(r.sent).toHaveLength(1);
    expect(withoutKey.some((m) => m.id === "gpt-4.1")).toBe(true);
  });

  test("OpenRouter fetches public /api/v1/models even without a key and merges newly listed models", async () => {
    r = rig({
      script: () =>
        json({
          data: [{ id: "harbour/new-chat-1", name: "Harbour New Chat 1" }],
        }),
    });
    const list = await r.layer.api.models(USER, { provider: "openrouter" });
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.url).toBe("https://openrouter.ai/api/v1/models");
    expect(r.sent[0]?.headers.authorization).toBeUndefined();
    expect(list.find((m) => m.id === "harbour/new-chat-1")).toEqual({ id: "harbour/new-chat-1", name: "Harbour New Chat 1" });
    expect(list.length).toBeGreaterThan(1);
  });

  test("Astra keeps its per-provider limits and effort mappings, and Ultra requires an explicit client", () => {
    const providers = builtInProviders();
    expect(providers.some((provider) => provider.id === "google-ai-ultra")).toBe(false);
    const variants = providers.flatMap((provider) => provider.getModels().filter((m) => m.id.includes("gpt-6.3-astra")));
    expect(variants).toHaveLength(8);
    for (const model of variants) {
      expect(model.contextWindow).toBe(["openai", "openai-codex", "azure"].includes(model.provider) ? 272_000 : 1_050_000);
      expect(model.maxTokens).toBe(128_000);
      if (model.provider === "vercel-ai-gateway") expect(model.thinkingLevelMap).toEqual({ xhigh: "xhigh" });
      else expect(model.thinkingLevelMap).toMatchObject({ minimal: model.provider === "openai-codex" ? "low" : null, max: "max" });
    }
  });

  test("OpenAI and OpenAI Codex sign-in catalogs include gpt-6.3-astra with supported thinking efforts", async () => {
    r = rig();
    for (const provider of ["openai", "openai-codex"] as const) {
      const list = await r.layer.api.models(USER, { provider, auth: "signin" });
      const astra = list.find((m) => m.id === "gpt-6.3-astra");
      expect(astra).toMatchObject({ maxReply: 128_000, maxReplySource: "catalog" });
      expect(astra?.name).toBe("GPT-6.3 Astra");
      expect(astra?.efforts).toBeDefined();
      expect(astra?.efforts!.length).toBeGreaterThan(0);
      expect(astra?.efforts).toContain("high");
      expect(astra?.efforts).toContain("xhigh");
    }
    expect(r.sent).toHaveLength(0);
  });
});

describe("ModelPreviewAsk and secret-to-place safety", () => {
  test("previews unsaved compatible server drafts and returns [] cleanly when baseUrl or key is missing", async () => {
    r = rig({
      script: () =>
        json({
          data: [
            { id: "served-custom" },
            { id: "gpt-4.1" },
          ],
        }),
    });

    // No baseUrl yet: returns [] cleanly without throwing or fetching.
    expect(await r.layer.api.models(USER, { provider: "openai-compatible", auth: "none" })).toEqual([]);
    // Key auth without key yet: returns [] cleanly without fetching.
    expect(await r.layer.api.models(USER, { provider: "openai-compatible", auth: "key", baseUrl: "http://127.0.0.1:8080/v1" })).toEqual([]);
    expect(r.sent).toHaveLength(0);

    // Keyless preview fetches models and attaches borrowed Pi efforts where known.
    const preview = await r.layer.api.models(USER, { provider: "openai-compatible", auth: "none", baseUrl: "http://127.0.0.1:8080/v1" });
    const borrowed = { id: "gpt-4.1", name: "gpt-4.1", efforts: ["off"] as const, maxReply: 32_768, maxReplySource: "catalog" } satisfies ModelChoice;
    expect(preview).toEqual([
      { id: "served-custom", name: "served-custom" },
      borrowed,
    ]);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.headers.authorization).toBeUndefined();
  });

  test("NEVER sends a saved connection's stored key or headers to a changed baseUrl or changed provider in ModelPreviewAsk", async () => {
    r = rig({ script: () => json({ data: [{ id: "live-model" }] }) });

    // 1. Saved built-in OpenAI connection with stored key + secret header.
    const openai = await r.layer.api.save(
      USER,
      { name: "Main OpenAI", provider: "openai", auth: "key", model: "gpt-4.1", headers: { "x-gateway": GATEWAY_SECRET } },
      OPENAI_KEY,
    );

    // Same provider + same baseUrl (none): reuses stored key + header.
    await r.layer.api.models(USER, { provider: "openai", connection: openai.id, auth: "key" });
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.url).toBe("https://api.openai.com/v1/models");
    expect(r.sent[0]?.headers.authorization).toBe(`Bearer ${OPENAI_KEY}`);
    expect(r.sent[0]?.headers["x-gateway"]).toBe(GATEWAY_SECRET);

    // Changed baseUrl WITHOUT a new key: must NOT send stored key or header to the new address.
    const changedBuiltin = await r.layer.api.models(USER, {
      provider: "openai",
      connection: openai.name,
      auth: "key",
      baseUrl: "https://other.example.invalid/v1",
    });
    expect(r.sent).toHaveLength(1);
    expect(changedBuiltin.some((m) => m.id === "gpt-4.1")).toBe(true);

    // Changed baseUrl WITH an explicit new preview key: sends ONLY the new preview key, NEVER stored key or stored headers.
    await r.layer.api.models(USER, {
      provider: "openai",
      connection: openai.id,
      auth: "key",
      baseUrl: "https://other.example.invalid/v1",
      key: PREVIEW_KEY,
    });
    expect(r.sent).toHaveLength(2);
    expect(r.sent[1]?.url).toBe("https://other.example.invalid/v1/models");
    expect(r.sent[1]?.headers.authorization).toBe(`Bearer ${PREVIEW_KEY}`);
    expect(r.sent[1]?.headers["x-gateway"]).toBeUndefined();

    // 2. Saved compatible connection with stored key + header.
    const compat = await r.layer.api.save(
      USER,
      { name: "Harbour Proxy", provider: "openai-compatible", auth: "key", baseUrl: "http://127.0.0.1:8080/v1", model: "live-model", headers: { "x-gateway": GATEWAY_SECRET } },
      SERVER_KEY,
    );

    // Same provider + same baseUrl (trailing slash normalized): reuses stored key + header.
    await r.layer.api.models(USER, { provider: "openai-compatible", connection: compat.name, auth: "key", baseUrl: "http://127.0.0.1:8080/v1/" });
    expect(r.sent).toHaveLength(3);
    expect(r.sent[2]?.headers.authorization).toBe(`Bearer ${SERVER_KEY}`);
    expect(r.sent[2]?.headers["x-gateway"]).toBe(GATEWAY_SECRET);

    // Changed baseUrl without new key: sends NOTHING and returns [].
    expect(
      await r.layer.api.models(USER, { provider: "openai-compatible", connection: compat.id, auth: "key", baseUrl: "http://127.0.0.1:9090/v1" }),
    ).toEqual([]);
    expect(r.sent).toHaveLength(3);

    // Changed provider at same baseUrl without new key: sends NOTHING and returns [].
    expect(
      await r.layer.api.models(USER, { provider: "anthropic-compatible", connection: compat.id, auth: "key", baseUrl: "http://127.0.0.1:8080/v1" }),
    ).toEqual([]);
    expect(r.sent).toHaveLength(3);

    // Verify stored secrets never appeared on any other host.
    for (const s of r.sent) {
      if (new URL(s.url).host === "other.example.invalid") {
        expect(JSON.stringify(s.headers)).not.toContain(OPENAI_KEY);
        expect(JSON.stringify(s.headers)).not.toContain(GATEWAY_SECRET);
      }
    }
  });

  test("redacts an unsaved preview key if a compatible server echoes it in an error", async () => {
    r = rig({ script: () => failed(401, { error: `bad key ${PREVIEW_KEY}` }) });
    await expect(
      r.layer.api.models(USER, { provider: "openai-compatible", auth: "key", baseUrl: "http://127.0.0.1:8080/v1", key: PREVIEW_KEY }),
    ).rejects.toThrow(/401:/);
    const err = await r.layer.api
      .models(USER, { provider: "openai-compatible", auth: "key", baseUrl: "http://127.0.0.1:8080/v1", key: PREVIEW_KEY })
      .catch((e: unknown) => String(e));
    expect(err).not.toContain(PREVIEW_KEY);
  });
});

describe("embedding, picture, and classifier model listing", () => {
  test("of: 'embedding' merges live /models (sorting embed-matching IDs first) with provider defaults, and works offline", async () => {
    r = rig({
      script: () =>
        json({
          data: [
            { id: "gpt-4.1" },
            { id: "text-embedding-4-harbour" },
            { id: "text-embedding-3-small" },
          ],
        }),
    });
    const saved = await r.layer.api.save(USER, { name: "OpenAI", provider: "openai", auth: "key", model: "gpt-4.1" }, OPENAI_KEY);
    const list = await r.layer.api.models(USER, saved.name, "embedding");

    // Live embed models come first, then remaining well-known OpenAI defaults, then other live models.
    const ids = list.map((m) => m.id);
    expect(ids.slice(0, 4)).toEqual(["text-embedding-4-harbour", "text-embedding-3-small", "text-embedding-3-large", "text-embedding-ada-002"]);
    expect(ids).toContain("gpt-4.1");
    // Well-known default keeps its friendly display name when live only returned id.
    expect(list.find((m) => m.id === "text-embedding-3-small")?.name).toBe("Text Embedding 3 Small");

    // Offline preview (no key): still returns sensible provider defaults for openai, google, mistral, openrouter.
    const offlineGoogle = await r.layer.api.models(USER, { provider: "google" }, "embedding");
    expect(offlineGoogle.map((m) => m.id)).toEqual(["gemini-embedding-001", "text-embedding-004"]);
    const offlineMistral = await r.layer.api.models(USER, { provider: "mistral" }, "embedding");
    expect(offlineMistral.map((m) => m.id)).toEqual(["mistral-embed"]);
  });

  test("of: 'embedding' sorts embed models first on a local loopback server over real HTTP", async () => {
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (req) => {
        if (new URL(req.url).pathname === "/v1/models") {
          return json({ data: [{ id: "llama-3.2" }, { id: "nomic-embed-text" }] });
        }
        return new Response("not found", { status: 404 });
      },
    });
    cleanup.push(() => server.stop(true));

    r = rig({ fetch: globalThis.fetch });
    const list = await r.layer.api.models(
      USER,
      { provider: "openai-compatible", auth: "none", baseUrl: `http://127.0.0.1:${server.port}/v1` },
      "embedding",
    );
    expect(list.map((m) => m.id)).toEqual(["nomic-embed-text", "llama-3.2"]);
  });

  test("of: 'picture' merges compatible server models and of: 'classifier' works on ModelPreviewAsk", async () => {
    r = rig({ script: () => json({ data: [{ id: "local-flux-1", name: "Local Flux 1" }] }) });
    const pictures = await r.layer.api.models(
      USER,
      { provider: "openai-compatible", auth: "none", baseUrl: "http://127.0.0.1:8080/v1" },
      "picture",
    );
    expect(pictures).toEqual([{ id: "local-flux-1", name: "Local Flux 1" }]);

    const classifiers = await r.layer.api.models(USER, { provider: "typesafe" }, "classifier");
    expect(classifiers.map((m) => m.id)).toEqual(["jev-latest"]);
  });
});
