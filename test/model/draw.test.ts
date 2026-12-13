// Pictures drawn on the user's connection for pictures (4.106), through pi-ai's own OpenRouter provider,
// its fetch scripted: nothing drawn or sent until a connection and a model are named; what the provider
// receives (its address, the key in one header, no redirect followed, the options as asked); the cost as
// OpenRouter bills it; a busy provider tried again, a refusal of credit not, each try told; a model that
// writes and draws nothing; a model newer than pi's list, refused until `pictures.api` names how it is
// spoken to; a try that never answers ended at `pictures.waitSeconds`; a connection with no key, which
// sends nothing; a picture drawn at its second try one call in Pi's telemetry, with what both tries spent.
// Everything here is invented.

import { describe, expect, test } from "bun:test";
import { InMemoryTelemetryContext } from "@earendil-works/pi-telemetry";
import { type Rig, USER, bodyOf, failed, json, rig } from "./support";

const KEY = "sk-or-harbour-pictures-0123456789";
/** Invented bytes, standing for a picture: the layer keeps them as they come. */
const PICTURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0x10, 0x20]);
const B64 = Buffer.from(PICTURE).toString("base64");
const FLUX = "black-forest-labs/flux.2-pro";
const GEMINI = "google/gemini-2.5-flash-image";

/** OpenRouter's images endpoint's answer: one picture, and what it billed. */
const drawn = (cost = 0.03): Response => json({ data: [{ b64_json: B64, media_type: "image/png" }], usage: { prompt_tokens: 12, completion_tokens: 1024, completion_tokens_details: { image_tokens: 1024 }, cost } });

/** The settings that draw with `model` on `Harbour`, tries waiting nothing. */
const GLOBAL = (model: string, more = ""): string => `calls:\n  retryWaitSeconds: 0\npictures:\n  connection: Harbour\n  model: ${model}\n${more}`;

async function withConnection(r: Rig, key: string | null = KEY): Promise<void> {
  await r.layer.api.save(USER, { name: "Harbour", provider: "openrouter", auth: "key", model: "openai/gpt-4o" }, key);
}

describe("draw", () => {
  test("with no connection or no model named for pictures nothing is drawn and nothing sent; the kinds pi-ai draws on alone draw, and their image models are listed from pi's catalogue", async () => {
    const r = rig({ script: () => drawn() });
    await withConnection(r);
    expect(await r.layer.api.draw(USER, { prompt: "a lighthouse at dusk" })).toEqual({ status: "none" });
    r.configs.global = "pictures:\n  connection: Harbour\n";
    expect(await r.layer.api.draw(USER, { prompt: "a lighthouse at dusk" })).toEqual({ status: "none" });
    expect(r.sent).toHaveLength(0);
    // Every kind pi-ai has a provider that draws for, with image models in its catalogue: OpenRouter and Radius at this pin.
    expect((await r.layer.api.list(USER)).providers.filter((p) => p.draws).map((p) => p.id)).toEqual(["openrouter", "radius"]);
    const pictures = await r.layer.api.models(USER, null, "picture");
    expect(pictures.map((m) => m.id)).toContain(FLUX);
    expect(pictures.map((m) => m.id)).toContain(GEMINI);
    // The chat list is as it was.
    expect((await r.layer.api.models(USER, null)).map((m) => m.id)).not.toContain(FLUX);
    const beforeDraws = r.sent.length;
    // A connection on a provider that draws nothing is said so.
    await r.layer.api.save(USER, { name: "Claude", provider: "anthropic", auth: "key", model: "claude-sonnet-4-5" }, KEY);
    r.configs.global = "pictures:\n  connection: Claude\n  model: any\n";
    expect(await r.layer.api.draw(USER, { prompt: "a quay" })).toEqual({ status: "failed", failure: { code: "draws_none", connection: "Claude", provider: "anthropic" } });
    r.configs.global = "pictures:\n  connection: Gone\n  model: any\n";
    expect(await r.layer.api.draw(USER, { prompt: "a quay" })).toEqual({ status: "failed", failure: { code: "connection_gone", connection: "Gone" } });
    expect(r.sent).toHaveLength(beforeDraws);
    await r.done();
  });

  test("a picture comes back as its bytes, its cost as OpenRouter billed it; the request goes to the connection's address with its key in one header, follows no redirect, and asks the shape and size set", async () => {
    const r = rig({ script: () => drawn(), global: GLOBAL(FLUX, "  size: 2K\n  aspectRatio: '3:4'\n") });
    await withConnection(r);
    const result = await r.layer.api.draw(USER, { prompt: "a lighthouse at dusk", aspectRatio: "16:9" });
    expect(result).toMatchObject({ status: "drawn", connection: "Harbour", model: FLUX });
    if (result.status !== "drawn") throw new Error("not drawn");
    expect(result.pictures.map((p) => [[...p.data], p.mimeType])).toEqual([[[...PICTURE], "image/png"]]);
    expect(result.usage).toMatchObject({ calls: 1, output: 1024, imageOutput: 1024, cost: { total: 0.03, totalFromProvider: true } });
    expect(r.sent).toHaveLength(1);
    const [sent] = r.sent;
    expect(sent?.url).toBe("https://openrouter.ai/api/v1/images");
    expect(sent?.redirect).toBe("error");
    expect(sent?.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(Object.entries(sent?.headers ?? {}).filter(([name, value]) => name !== "authorization" && value.includes(KEY))).toEqual([]);
    // The call's own shape stands over the setting's; the size is the user's alone.
    expect(bodyOf(sent)).toEqual({ model: FLUX, prompt: "a lighthouse at dusk", response_format: "b64_json", aspect_ratio: "16:9", resolution: "2K" });
    await r.done();
  });

  test("pictures given to draw from go with the prompt, in order", async () => {
    const r = rig({ script: () => drawn(), global: GLOBAL(FLUX) });
    await withConnection(r);
    const from = [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5])];
    expect(await r.layer.api.draw(USER, { prompt: "the same face, older", from: from.map((data) => ({ data, mimeType: "image/png" })) })).toMatchObject({ status: "drawn" });
    expect(bodyOf(r.sent[0]).input_references).toEqual(from.map((data) => ({ type: "image_url", image_url: { url: `data:image/png;base64,${Buffer.from(data).toString("base64")}` } })));
    await r.done();
  });

  test("a busy provider is tried again after the wait it asked for, the try told; a refusal for credit is not, its words quoted with the key taken out", async () => {
    let busy = true;
    const r = rig({
      script: () => {
        if (!busy) return drawn();
        busy = false;
        return new Response(JSON.stringify({ error: { message: "slow down" } }), { status: 429, headers: { "content-type": "application/json", "retry-after": "2" } });
      },
      global: GLOBAL(FLUX),
    });
    await withConnection(r);
    const result = await r.clock.settle(r.layer.api.draw(USER, { prompt: "a quay" }));
    expect(result).toMatchObject({ status: "drawn", usage: { calls: 2, cost: { total: 0.03 } } });
    expect(r.sent).toHaveLength(2);
    expect(r.logs).toEqual(["A try at drawing a picture failed."]);
    expect(r.logFields[0]).toMatchObject({ connection: "Harbour", model: FLUX, failure: "overloaded", status: 429, tries: 1, retries: 2, retried: true, wait: 2000, asked: 2000 });

    const poor = rig({ script: () => failed(402, { error: { message: `No credits left on key ${KEY}` } }), global: GLOBAL(FLUX) });
    await withConnection(poor);
    const refused = await poor.clock.settle(poor.layer.api.draw(USER, { prompt: "a quay" }));
    expect(refused).toMatchObject({ status: "failed", failure: { code: "failed", connection: "Harbour", model: FLUX, kind: "credit", status: 402, tries: 1 }, usage: { calls: 1 } });
    expect(poor.sent).toHaveLength(1);
    const said = refused.status === "failed" && refused.failure.code === "failed" ? refused.failure.said : undefined;
    expect(said).toContain("No credits left");
    expect(said).not.toContain(KEY);
    await r.done();
    await poor.done();
  });

  test("a picture drawn at the second try is one model call in Pi's telemetry, under its connection, with what both tries spent", async () => {
    let tries = 0;
    const r = rig({
      script: () =>
        (tries += 1) === 1
          ? json({ id: "gen-1", choices: [{ finish_reason: "error", message: { content: "" } }], usage: { prompt_tokens: 9, completion_tokens: 7 } })
          : json({ id: "gen-2", choices: [{ finish_reason: "stop", message: { content: "", images: [{ type: "image_url", image_url: { url: `data:image/png;base64,${B64}` } }] } }], usage: { prompt_tokens: 9, completion_tokens: 1290 } }),
      global: GLOBAL(GEMINI),
    });
    await withConnection(r);
    const connection = (await r.layer.api.list(USER)).connections.find((one) => one.name === "Harbour")!.id;
    const telemetry = new InMemoryTelemetryContext();
    let told = 0;
    const drawing = telemetry.startSpan({ name: "fixture.call" }, (span) => r.layer.draw({ prompt: "a quay" }, { scope: { user: USER }, telemetry: span, told: () => (told += 1) }));
    // The first try fails as its answer is read; the second waits on the layer's clock.
    while (told === 0) await Bun.sleep(1);
    const result = await r.clock.settle(drawing);
    expect(result).toMatchObject({ status: "drawn", usage: { calls: 2, input: 18, output: 1_297 } });
    const requests = telemetry.getSpans().filter((span) => span.name === "pi.ai.request");
    expect(requests.map((span) => [span.attributes["provider"], span.attributes["usage.input"], span.attributes["usage.output"]])).toEqual([[`connection:${connection}`, 18, 1_297]]);
    expect(requests[0]?.attributes["cost.total"]).toBe(result.status === "drawn" ? result.usage.cost?.total : -1);
    await r.done();
  });

  test("a model that writes and draws nothing answers in its own words, none of pi-ai's", async () => {
    const r = rig({ script: () => json({ id: "gen-1", choices: [{ finish_reason: "stop", message: { content: "I can't draw that harbour." } }], usage: { prompt_tokens: 9, completion_tokens: 7 } }), global: GLOBAL(GEMINI) });
    await withConnection(r);
    expect(await r.layer.api.draw(USER, { prompt: "a quay" })).toMatchObject({ status: "failed", failure: { code: "no_picture", connection: "Harbour", model: GEMINI, said: "I can't draw that harbour.", tries: 1 }, usage: { calls: 1, input: 9, output: 7 } });
    expect(r.sent[0]?.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    await r.done();
  });

  test("a model pi's list does not hold is refused, naming the ways its provider speaks, until pictures.api names one; then it is drawn with, priced only by the provider's bill", async () => {
    const r = rig({ script: () => drawn(0.05), global: GLOBAL("harbour/new-painter") });
    await withConnection(r);
    expect(await r.layer.api.draw(USER, { prompt: "a quay" })).toEqual({ status: "failed", failure: { code: "unknown_model", connection: "Harbour", model: "harbour/new-painter", apis: ["openrouter-chat-images", "openrouter-images"] } });
    expect(r.sent).toHaveLength(0);
    r.configs.global = GLOBAL("harbour/new-painter", "  api: openrouter-images\n");
    expect(await r.layer.api.draw(USER, { prompt: "a quay" })).toMatchObject({ status: "drawn", model: "harbour/new-painter", usage: { calls: 1, cost: { total: 0.05, totalFromProvider: true } } });
    expect(bodyOf(r.sent[0]).model).toBe("harbour/new-painter");
    // A model the list holds is spoken to as the list says, whatever the setting names.
    r.configs.global = GLOBAL(GEMINI, "  api: openrouter-images\n");
    await r.clock.settle(r.layer.api.draw(USER, { prompt: "a quay" }));
    expect(r.sent[1]?.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    await r.done();
  });

  test("a try that never answers is ended at pictures.waitSeconds as one that timed out, and made again", async () => {
    let tries = 0;
    const r = rig({
      script: () => {
        tries += 1;
        return tries === 1 ? new Promise<Response>(() => {}) : drawn();
      },
      global: GLOBAL(FLUX, "  waitSeconds: 30\n"),
    });
    await withConnection(r);
    const result = await r.clock.settle(r.layer.api.draw(USER, { prompt: "a quay" }));
    expect(result).toMatchObject({ status: "drawn", usage: { calls: 2 } });
    expect(r.logFields[0]).toMatchObject({ failure: "timeout", tries: 1, retried: true });
    await r.done();
  });

  test("each failed try is told once, the last too, where pi-ai's engine has no try left to ask about it; each counts its call", async () => {
    const r = rig({ script: () => failed(503, { error: { message: "upstream busy" } }), global: GLOBAL(FLUX) });
    await withConnection(r);
    const result = await r.clock.settle(r.layer.api.draw(USER, { prompt: "a quay" }));
    expect(result).toMatchObject({ status: "failed", failure: { code: "failed", kind: "overloaded", status: 503, tries: 3 }, usage: { calls: 3 } });
    expect(r.sent).toHaveLength(3);
    expect(r.logs).toEqual(Array(3).fill("A try at drawing a picture failed."));
    expect(r.logFields.map((f) => [f?.tries, f?.retries, f?.retried, f?.wait ?? null])).toEqual([
      [1, 2, true, 0],
      [2, 2, true, 0],
      [3, 2, false, null],
    ]);
    await r.done();
  });

  test("a 200 whose body says a failure is made again as a whole call, as the settings say", async () => {
    let tries = 0;
    const r = rig({
      script: () => {
        tries += 1;
        return tries === 1 ? json({ error: { message: "upstream fault", code: 502 } }) : drawn();
      },
      global: GLOBAL(FLUX),
    });
    await withConnection(r);
    expect(await r.clock.settle(r.layer.api.draw(USER, { prompt: "a quay" }))).toMatchObject({ status: "drawn", usage: { calls: 2 } });
    expect(r.sent).toHaveLength(2);
    expect(r.logFields).toHaveLength(1);
    expect(r.logFields[0]).toMatchObject({ tries: 1, retried: true });
    await r.done();
  });

  test("a stop during the wait between tries ends the call with nothing more sent", async () => {
    const r = rig({ script: () => new Response(JSON.stringify({ error: { message: "slow down" } }), { status: 429, headers: { "content-type": "application/json", "retry-after": "30" } }), global: GLOBAL(FLUX) });
    await withConnection(r);
    const stop = new AbortController();
    const drawing = r.layer.api.draw(USER, { prompt: "a quay" }, stop.signal);
    await r.clock.idle();
    expect(r.logFields).toEqual([expect.objectContaining({ tries: 1, retried: true, wait: 30_000 })]);
    stop.abort();
    expect(await drawing).toMatchObject({ status: "failed", failure: { code: "stopped" }, usage: { calls: 1 } });
    expect(r.sent).toHaveLength(1);
    await r.done();
  });

  test("a connection with no key draws nothing and sends nothing", async () => {
    const r = rig({ script: () => drawn(), global: GLOBAL(FLUX) });
    await withConnection(r, null);
    expect(await r.layer.api.draw(USER, { prompt: "a quay" })).toEqual({ status: "failed", failure: { code: "no_key", connection: "Harbour" } });
    expect(r.sent).toHaveLength(0);
    await r.done();
  });

  test("what an image model writes is cleaned of the connection's key, with no picture and beside one", async () => {
    const words = (content: string, picture: boolean) => () => json({ id: "gen-1", choices: [{ finish_reason: "stop", message: { content, ...(picture ? { images: [{ type: "image_url", image_url: { url: `data:image/png;base64,${B64}` } }] } : {}) } }], usage: { prompt_tokens: 9, completion_tokens: 7 } });
    const none = rig({ script: words(`I will not draw. Your key is ${KEY}.`, false), global: GLOBAL(GEMINI) });
    await withConnection(none);
    const refused = await none.layer.api.draw(USER, { prompt: "a quay" });
    expect(refused).toMatchObject({ status: "failed", failure: { code: "no_picture" } });
    expect(JSON.stringify(refused)).not.toContain(KEY);
    await none.done();
    const beside = rig({ script: words(`Here, drawn with ${KEY}.`, true), global: GLOBAL(GEMINI) });
    await withConnection(beside);
    const drawnWith = await beside.layer.api.draw(USER, { prompt: "a quay" });
    expect(drawnWith).toMatchObject({ status: "drawn", said: expect.stringContaining("Here, drawn with") });
    expect(JSON.stringify(drawnWith)).not.toContain(KEY);
    await beside.done();
  });

  test("a picture that came back whole is given back though a stop lands while its answer is read", async () => {
    const stop = new AbortController();
    const body = JSON.stringify({ data: [{ b64_json: B64, media_type: "image/png" }], usage: { prompt_tokens: 12, completion_tokens: 1024, completion_tokens_details: { image_tokens: 1024 }, cost: 0.03 } });
    let sent = 0;
    const fetch = Object.assign(
      async (): Promise<Response> => {
        sent += 1;
        // The provider drew and billed it already; the stop comes as its answer is read.
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            stop.abort();
            controller.enqueue(new TextEncoder().encode(body));
            controller.close();
          },
        });
        return new Response(stream, { status: 200, headers: { "content-type": "application/json" } });
      },
      { preconnect: (): void => undefined },
    );
    const r = rig({ fetch, global: GLOBAL(FLUX) });
    await withConnection(r);
    const result = await r.layer.api.draw(USER, { prompt: "a quay" }, stop.signal);
    expect(result).toMatchObject({ status: "drawn", usage: { calls: 1, cost: { total: 0.03 } } });
    expect(result.status === "drawn" ? result.pictures.map((p) => [...p.data]) : result).toEqual([[...PICTURE]]);
    expect(sent).toBe(1);
    await r.done();
  });

  test("a way to speak to a newer model that its provider does not speak is named in the refusal", async () => {
    const r = rig({ script: () => drawn(), global: GLOBAL("harbour/new-painter", "  api: openai-images\n") });
    await withConnection(r);
    expect(await r.layer.api.draw(USER, { prompt: "a quay" })).toEqual({ status: "failed", failure: { code: "unknown_model", connection: "Harbour", model: "harbour/new-painter", apis: ["openrouter-chat-images", "openrouter-images"], api: "openai-images" } });
    expect(r.sent).toHaveLength(0);
    await r.done();
  });
});
