// The tool that draws a picture (`picture_draw`, 4.106), in whole turns of the folder host: the lead
// on a priced Anthropic connection, its pictures on an OpenRouter connection through pi-ai's own
// provider, both answered from a script. A picture drawn is kept as a file by the harness with its
// exact bytes, said to the agent and shown to it, told to the host and named with the reply, and
// its cost counted in the turn, the agent's run and the user's day; the tool is declared only where
// the user names a connection and a model for pictures and the agent's definition gives it the
// right; and a limit already spent draws nothing. Every name, text, key and picture is invented.
import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import type { DrawAsk, Drawn, FilesPort, Log, PictureKept, Release, TraceEvent, TraceRecord, Usage } from "../../src/contract";
import type { AgentDefinition, PromptPart } from "../../src/files/api";
import { parsePart } from "../../src/files/parts";
import { Images } from "../../src/harness/images";
import { SHIPPED_GUIDANCE } from "../../src/harness/shipped";
import type { LoopToolCtx, LoopToolResult } from "../../src/loop/types";
import { pictureDraw, type PictureToolDeps } from "../../src/tools/picture";
import { request, type Stage, stage, USER } from "../harness/support";
import { anthropicStream, anthropicTurn } from "../model/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const CLAUDE = { name: "Anthropic", provider: "anthropic", auth: "key", model: "claude-sonnet-4-6" } as const;
const CLAUDE_KEY = "sk-ant-api03-fixture-0123456789abcdef";
const EASEL = { name: "Easel", provider: "openrouter", auth: "key", model: "openai/gpt-4o" } as const;
const EASEL_KEY = "sk-or-fixture-easel-0123456789";
const FLUX = "black-forest-labs/flux.2-pro";
const NAMED = `pictures:\n  connection: Easel\n  model: ${FLUX}\n`;

function crc32(bytes: Uint8Array): number {
  let c = ~0;
  for (const byte of bytes) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "ascii"), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/** An invented picture: a PNG of colour bands, `width` by `height`. */
function png(width: number, height: number): Uint8Array {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x++) {
      raw[row + 1 + x * 3] = (x * 7) & 255;
      raw[row + 2 + x * 3] = (y * 5) & 255;
      raw[row + 3 + x * 3] = 128;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk("IHDR", header), pngChunk("IDAT", deflateSync(raw)), pngChunk("IEND", new Uint8Array())]));
}

const PICTURE = png(64, 48);
const B64 = Buffer.from(PICTURE).toString("base64");

/** A folder definition, `name`, holding `tools`, whose `permissions.yml` gives it `right` where one is given. */
function agent(name: string, right: "no" | "yes" | "reply" | undefined, tools: readonly string[]): Record<string, string> {
  return {
    [`.agents/${name}/agent.yml`]: `description: "Fixture ${name}."\n`,
    [`.agents/${name}/config.yml`]: 'connection: "default"\n',
    [`.agents/${name}/tools.yml`]: `tools:\n${tools.map((tool) => `  ${tool}: "held"\n`).join("")}`,
    ...(right !== undefined ? { [`.agents/${name}/permissions.yml`]: `draw: "${right}"\n` } : {}),
    [`.agents/${name}/system-prompt.md`]: `Fixture ${name}: you do what you are asked to.\n`,
  };
}

/** The painter holds `picture_draw` in its own list. */
function painter(right?: "no" | "yes" | "reply"): Record<string, string> {
  return agent("painter", right, ["picture_draw"]);
}

/** The seeker holds tool search alone, and reaches the rest through it. */
function seeker(right?: "no" | "yes" | "reply"): Record<string, string> {
  return agent("seeker", right, ["tool_search", "tool_use"]);
}

/** Whether a request to Anthropic already carries a tool's result: its agent's call after a tool ran. */
function answered(body: Record<string, unknown>): boolean {
  return JSON.stringify(body["messages"] ?? []).includes('"tool_result"');
}

/** Whether a request is the seeker's. */
function seekers(body: Record<string, unknown>): boolean {
  return JSON.stringify(body["system"] ?? "").includes("Fixture seeker");
}

/** Both providers behind one fetch: OpenRouter's images endpoint draws `PICTURE` at a billed cost; Anthropic's answers each request with `chat`'s events. */
function server(chat: (n: number, body: Record<string, unknown>) => Record<string, unknown>[]): { fetch: typeof globalThis.fetch; chats: Record<string, unknown>[]; images: Record<string, unknown>[] } {
  const chats: Record<string, unknown>[] = [];
  const images: Record<string, unknown>[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const sent = new Request(input, init);
    const body = JSON.parse(await sent.text()) as Record<string, unknown>;
    if (sent.url.includes("openrouter.ai")) {
      images.push(body);
      return new Response(JSON.stringify({ data: [{ b64_json: B64, media_type: "image/png" }], usage: { prompt_tokens: 12, completion_tokens: 1024, completion_tokens_details: { image_tokens: 1024 }, cost: 0.03 } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    chats.push(body);
    return new Response(anthropicStream(chat(chats.length, body)), { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  return { fetch: Object.assign(fetch, { preconnect: (): void => undefined }), chats, images };
}

/** A stage on the two connections, Anthropic's its default. */
async function staged(fetch: typeof globalThis.fetch, more: Partial<Parameters<typeof stage>[0]> = {}): Promise<Stage> {
  const s = (open = await stage({ fetch, answers: [], ...more }));
  const claude = await s.harness.models.save(USER, CLAUDE, CLAUDE_KEY);
  await s.harness.models.setDefault(USER, claude.id);
  await s.harness.models.save(USER, EASEL, EASEL_KEY);
  return s;
}

type Of<K extends TraceRecord["event"]["kind"]> = TraceRecord & { event: Extract<TraceRecord["event"], { kind: K }> };

/** The names of the tools a request to Anthropic declared. */
function declared(body: Record<string, unknown> | undefined): string[] {
  return ((body?.["tools"] ?? []) as { name: string }[]).map((tool) => tool.name);
}

test("a scripted provider's picture is kept as a file with its exact bytes, shown to the agent, told to the host with the reply, and its cost counted in the turn, the agent's run and the day", async () => {
  const { fetch, chats, images } = server((n) =>
    n === 1 ? anthropicTurn({ tool: { id: "toolu_1", name: "picture_draw", input: { prompt: "the harbour at dusk", name: "harbour at dusk!", reply: true } }, usage: { input: 1_000, output: 100 } }) : anthropicTurn({ text: "<reply>The harbour, drawn.</reply>", usage: { input: 1_500, output: 50 } }),
  );
  const s = await staged(fetch, { config: NAMED, files: painter("reply") });
  const req = request("t1", { lead: "painter" });
  const { outcome } = await s.turn(req);
  expect(outcome.status).toBe("released");

  // What OpenRouter was asked: the agent's words, through the shipped request part, which is those words alone.
  expect(images).toHaveLength(1);
  expect(images[0]).toMatchObject({ model: FLUX, prompt: "the harbour at dusk" });

  // The paid call on record as it came back; then where its picture was kept by the harness, in the turn's folder for pictures, named from the agent's name held to letters, digits and hyphens, with the picture's exact bytes.
  const [drawn] = s.trace.of("picture_drawn") as Of<"picture_drawn">[];
  expect(drawn?.event).toMatchObject({ callId: "toolu_1", connection: "Easel", model: FLUX, pictures: 1, tries: 1, usage: { calls: 1, cost: { total: 0.03 } } });
  const [placed] = s.trace.of("picture_kept") as Of<"picture_kept">[];
  const kept = placed?.event.kept[0];
  expect(kept).toMatchObject({ mimeType: "image/png", bytes: PICTURE.byteLength, width: 64, height: 48, reply: true });
  const path = kept?.path ?? "";
  expect(path).toMatch(/output\/pictures\/harbour-at-dusk-[0-9a-f]{6}\.png$/);
  const read = await s.env.files.readBytes(req.scope, path);
  expect(read.status === "bytes" ? [...read.data] : read).toEqual([...PICTURE]);

  // Said to the agent, and shown it: its model takes pictures, and the picture is within what it takes, so it goes as it is.
  const answer = JSON.stringify(chats[1]);
  expect(answer).toContain(`Drawn and kept: ${path} (64 by 48). It goes with the reply. It follows for you to see.`);
  expect(answer).toContain(B64);

  // Told to the host as it was kept, and named with the reply.
  const told = s.told.find((one) => one.kind === "picture")?.payload as PictureKept | undefined;
  expect(told).toMatchObject({ callId: "toolu_1", path, mimeType: "image/png", bytes: PICTURE.byteLength, width: 64, height: 48, connection: "Easel", model: FLUX, prompt: "the harbour at dusk", reply: true, usage: { calls: 1, cost: { total: 0.03, totalFromProvider: true } } });
  const release = s.told.find((one) => one.kind === "released")?.payload as Release | undefined;
  expect(release?.pictures).toEqual([path]);

  // Its cost, counted with the agent's calls: the turn's, the agent's run's and the day's each hold the picture's call beside the two of the chat.
  const chatCost = (s.trace.of("call_ended") as Of<"call_ended">[]).reduce((total, record) => total + (record.event.usage.cost?.total ?? 0), 0);
  expect(outcome.usage.calls).toBe(3);
  expect(outcome.usage.imageOutput).toBe(1024);
  expect(outcome.usage.cost?.total).toBeCloseTo(chatCost + 0.03, 12);
  const agent = (s.trace.of("agent_ended") as Of<"agent_ended">[]).find((record) => record.agent?.definition === "painter");
  expect(agent?.event.usage.calls).toBe(3);
  expect(agent?.event.usage.cost?.total).toBeCloseTo(chatCost + 0.03, 12);
  const day = await s.harness.usage.day(USER);
  expect(day.calls).toBe(3);
  expect(day.cost?.total).toBeCloseTo(chatCost + 0.03, 12);
}, 30_000);

test("the tool is declared, and found by tool_search, only where a connection and a model are named for pictures and the agent's definition gives the right to draw", async () => {
  // The seeker searches for it at its first call; every other call replies.
  const { fetch, chats } = server((_n, body) => (seekers(body) && !answered(body) ? anthropicTurn({ tool: { id: "toolu_s", name: "tool_search", input: { words: "draw a picture" } } }) : anthropicTurn({ text: "<reply>Fixture.</reply>" })));
  const s = await staged(fetch, { files: { ...painter(), ...seeker() } });
  const config = join(s.dir, "files", "config.yml");
  /** What a fresh session of the painter is declared, and whether a fresh session of the seeker finds the tool, under `settings` and `right` for both. */
  const under = async (session: string, settings: string, right: "no" | "yes" | undefined): Promise<{ declared: string[]; found: boolean }> => {
    await writeFile(config, settings, "utf8");
    for (const name of ["painter", "seeker"]) {
      const rights = join(s.dir, "files", ".agents", name, "permissions.yml");
      if (right === undefined) await rm(rights, { force: true });
      else await writeFile(rights, `draw: "${right}"\n`, "utf8");
    }
    const before = chats.length;
    const painted = await s.turn(request("t1", { lead: "painter", scope: { user: USER, chat: request("t1").scope.chat, session: `${session}-painter`, turn: "t1" } }));
    expect(painted.outcome.status).toBe("released");
    const sought = await s.turn(request("t1", { lead: "seeker", scope: { user: USER, chat: request("t1").scope.chat, session: `${session}-seeker`, turn: "t1" } }));
    expect(sought.outcome.status).toBe("released");
    const search = (s.trace.of("tool_ended") as Of<"tool_ended">[]).filter((record) => record.event.tool === "tool_search").at(-1);
    if (search === undefined) throw new Error("The seeker searched.");
    return { declared: declared(chats[before]), found: JSON.stringify(search.event.result.content).includes("picture_draw") };
  };
  expect(await under("s1", "", "yes")).toEqual({ declared: expect.not.arrayContaining(["picture_draw"]), found: false });
  expect(await under("s2", "pictures:\n  connection: Easel\n", "yes")).toEqual({ declared: expect.not.arrayContaining(["picture_draw"]), found: false });
  expect(await under("s3", NAMED, undefined)).toEqual({ declared: expect.not.arrayContaining(["picture_draw"]), found: false });
  expect(await under("s4", NAMED, "no")).toEqual({ declared: expect.not.arrayContaining(["picture_draw"]), found: false });
  expect(await under("s5", NAMED, "yes")).toEqual({ declared: expect.arrayContaining(["picture_draw"]), found: true });
}, 30_000);

test("the right is asked at the call: a session that opened with the right reaches the tool by tool_use once it is taken away, and is answered as one that holds no such tool, with nothing sent", async () => {
  const { fetch, images } = server((n) => (n === 2 ? anthropicTurn({ tool: { id: "toolu_u", name: "tool_use", input: { name: "picture_draw", args: { prompt: "the harbour at dusk" } } } }) : anthropicTurn({ text: "<reply>Fixture.</reply>" })));
  const s = await staged(fetch, { config: NAMED, files: seeker("yes") });
  expect((await s.turn(request("t1", { lead: "seeker" }))).outcome.status).toBe("released");
  await rm(join(s.dir, "files", ".agents", "seeker", "permissions.yml"));
  expect((await s.turn(request("t2", { lead: "seeker" }))).outcome.status).toBe("released");
  expect(images).toHaveLength(0);
  const used = (s.trace.of("tool_ended") as Of<"tool_ended">[]).find((record) => record.event.callId === "toolu_u");
  expect(used?.event.result.content).toEqual([{ type: "text", text: "You hold no tool named picture_draw." }]);
  expect(s.trace.of("picture_drawn")).toHaveLength(0);
  expect(s.trace.of("picture_failed")).toHaveLength(0);
}, 30_000);

test("a picture asked to go with a reply that has already gone out is not drawn, and the agent is told so", async () => {
  const { fetch, chats, images } = server((n) =>
    n === 1 ? anthropicTurn({ text: "<reply>The harbour.</reply>", tool: { id: "toolu_1", name: "picture_draw", input: { prompt: "the harbour at dusk", reply: true } } }) : anthropicTurn({ text: "Fixture: nothing after the reply." }),
  );
  const s = await staged(fetch, { config: NAMED, files: painter("reply") });
  const { outcome } = await s.turn(request("t1", { lead: "painter" }));
  expect(outcome.status).toBe("released");
  expect(images).toHaveLength(0);
  expect(JSON.stringify(chats[1])).toContain("Nothing was drawn: the reply has already gone out, so no picture can go with it. Call again without reply for a picture that is only kept.");
  expect(outcome.usage.calls).toBe(2);
  expect(s.trace.of("picture_drawn")).toHaveLength(0);
}, 30_000);

test("a picture asked to go with the reply by an agent that may not send one is not drawn, and nothing is counted", async () => {
  const { fetch, chats, images } = server((n) =>
    n === 1 ? anthropicTurn({ tool: { id: "toolu_1", name: "picture_draw", input: { prompt: "the harbour at dusk", reply: true } } }) : anthropicTurn({ text: "<reply>The harbour.</reply>" }),
  );
  const s = await staged(fetch, { config: NAMED, files: painter("yes") });
  const { outcome } = await s.turn(request("t1", { lead: "painter" }));
  expect(outcome.status).toBe("released");
  expect(images).toHaveLength(0);
  expect(JSON.stringify(chats[1])).toContain("Nothing was drawn: you may draw pictures, and may not send one with the reply. Call again without reply for a picture that is only kept.");
  expect(outcome.usage.calls).toBe(2);
  expect((await s.harness.usage.day(USER)).calls).toBe(2);
}, 30_000);

test("a picture asked to go with a reply in a run that has none is not drawn, and nothing is counted", async () => {
  const { fetch, chats, images } = server((n) =>
    n === 1 ? anthropicTurn({ tool: { id: "toolu_1", name: "picture_draw", input: { prompt: "the harbour at dusk", reply: true } } }) : anthropicTurn({ text: "Fixture: nothing drawn." }),
  );
  const s = await staged(fetch, { config: NAMED, files: painter("reply") });
  // A job's run of no turn: there is no reply for a picture to go with.
  const started = await s.harness.jobs!.start(request("t1").scope, { agent: "painter", brief: "Fixture brief: draw the harbour for the reply." });
  if ("refused" in started) throw new Error(started.refused);
  await s.trace.seen(() => s.trace.of("job").some((record) => record.event.job.id === started.id && record.event.job.state === "done"));
  expect(images).toHaveLength(0);
  expect(JSON.stringify(chats[1])).toContain("Nothing was drawn: this run has no reply for a picture to go with. Call again without reply for a picture that is only kept.");
  expect(s.trace.of("picture_drawn")).toHaveLength(0);
  expect((await s.harness.usage.day(USER)).calls).toBe(2);
}, 30_000);

const WARDEN = "---\nname: warden\ndescription: Fixture lead that can drop what its sub-agents wrote.\nmodel: default\ntools: [delegate, agent_drop]\ngiven: [prompt:*]\n---\nFixture warden: you run the turn.\n";

/** How many tools' results a request to Anthropic carries: how far its agent's work has gone. */
function results(body: Record<string, unknown>): number {
  return JSON.stringify(body["messages"] ?? []).split('"tool_result"').length - 1;
}

test("a sub-agent's picture to go with the reply does not go once its lead drops its writes, and its file stays", async () => {
  const { fetch, images } = server((_n, body) => {
    if (JSON.stringify(body["system"] ?? "").includes("Fixture painter")) return results(body) === 0 ? anthropicTurn({ tool: { id: "toolu_p", name: "picture_draw", input: { prompt: "the harbour at dusk", reply: true } } }) : anthropicTurn({ text: "Drawn." });
    const step = results(body);
    if (step === 0) return anthropicTurn({ tool: { id: "toolu_d", name: "delegate", input: { agent: "painter", brief: "Draw the harbour at dusk." } } });
    if (step === 1) return anthropicTurn({ tool: { id: "toolu_x", name: "agent_drop", input: { agent: "painter-1" } } });
    return anthropicTurn({ text: "<reply>The harbour stays undrawn.</reply>" });
  });
  const s = await staged(fetch, { config: NAMED, files: { ".agents/warden.md": WARDEN, ...painter("reply") } });
  const req = request("t1", { lead: "warden" });
  const { outcome } = await s.turn(req);
  expect(outcome.status).toBe("released");
  expect(images).toHaveLength(1);
  // It went with the reply as it was drawn, until its lead dropped what it wrote.
  expect((s.told.find((one) => one.kind === "picture")?.payload as PictureKept | undefined)?.reply).toBe(true);
  expect(s.told.filter((one) => one.kind === "dropStaged").map((one) => (one.payload as { id: string }).id)).toEqual(["painter-1"]);
  expect((s.told.find((one) => one.kind === "released")?.payload as Release | undefined)?.pictures).toBeUndefined();
  // Its file is paid for and the harness's: it stays.
  const path = (s.trace.of("picture_kept") as Of<"picture_kept">[])[0]?.event.kept[0]?.path ?? "";
  const read = await s.env.files.readBytes(req.scope, path);
  expect(read.status === "bytes" ? [...read.data] : read).toEqual([...PICTURE]);
}, 30_000);

test("a picture asked for once a limit on calls is spent is not drawn, and the agent is told so", async () => {
  const { fetch, images } = server(() => anthropicTurn({ tool: { id: "toolu_1", name: "picture_draw", input: { prompt: "the harbour at dusk" } }, usage: { input: 1_000, output: 100 } }));
  const s = await staged(fetch, { config: `${NAMED}limits:\n  turn:\n    calls: 1\n`, files: painter("yes") });
  const { outcome } = await s.turn(request("t1", { lead: "painter" }));
  expect(outcome.status).toBe("limit");
  expect(images).toHaveLength(0);
  const ended = (s.trace.of("tool_ended") as Of<"tool_ended">[]).find((record) => record.event.tool === "picture_draw");
  expect(ended?.event.result.content).toEqual([{ type: "text", text: "picture_draw did not run: a limit was already spent when it was called, so it never started." }]);
  expect(s.trace.of("picture_drawn")).toHaveLength(0);
}, 30_000);

/** The pictures OpenRouter was sent to draw from, as their bytes. */
function sentFrom(body: Record<string, unknown> | undefined): Uint8Array[] {
  return ((body?.["input_references"] ?? []) as { image_url: { url: string } }[]).map((ref) => new Uint8Array(Buffer.from(ref.image_url.url.split(",")[1] ?? "", "base64")));
}

const QUIET: Log = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };

test("a picture to draw from is made smaller as the player's settings say, and the agent is told; with both at none it is sent as it is stored", async () => {
  // Each turn's first call draws from the likeness; its next replies.
  const { fetch, chats, images } = server((_n, body) => (!answered(body) ? anthropicTurn({ tool: { id: "toolu_1", name: "picture_draw", input: { prompt: "the same harbour", from: ["persistent-workspace/likeness.png"] } } }) : anthropicTurn({ text: "<reply>Drawn.</reply>" })));
  const s = await staged(fetch, { config: `${NAMED}  fromMaxSide: 32\n`, files: painter("yes") });
  const sizes = new Images(QUIET);
  const req = request("t1", { lead: "painter" });
  expect((await s.env.files.write(req.scope, "persistent-workspace/likeness.png", { op: "bytes", data: PICTURE }, "harness")).status).toBe("written");
  expect((await s.turn(req)).outcome.status).toBe("released");
  const [smaller] = sentFrom(images[0]);
  expect(smaller === undefined ? undefined : await sizes.size(smaller)).toEqual({ width: 32, height: 24 });
  expect(JSON.stringify(chats[1])).toContain("persistent-workspace/likeness.png was sent to the image model smaller than its file, 32 by 24, as the player's settings for a picture drawn from say.");
  // Both at none: sent as it is stored, and nothing said of it.
  await writeFile(join(s.dir, "files", "config.yml"), `${NAMED}  fromMaxSide: ~\n  fromMaxBytes: ~\n`, "utf8");
  expect((await s.turn(request("t2", { lead: "painter" }))).outcome.status).toBe("released");
  expect(sentFrom(images[1]).map((data) => [...data])).toEqual([[...PICTURE]]);
  expect(JSON.stringify(chats[3])).not.toContain("smaller than its file");
}, 30_000);

test("a turn cut off after a picture was drawn for its reply, gone on with, releases with that picture named", async () => {
  const { fetch } = server((n) => (n === 1 ? anthropicTurn({ tool: { id: "toolu_1", name: "picture_draw", input: { prompt: "the harbour at dusk", reply: true } } }) : anthropicTurn({ text: "<reply>The harbour, drawn.</reply>" })));
  const s = await staged(fetch, { durable: true, config: `${NAMED}limits:\n  turn:\n    calls: 2\n`, files: painter("reply") });
  const cut = await s.turn(request("t1", { lead: "painter" }));
  expect(cut.outcome.status).toBe("limit");
  const path = (s.trace.of("picture_kept") as Of<"picture_kept">[])[0]?.event.kept[0]?.path ?? "";
  expect(path).not.toBe("");
  const later = await s.turn(request("t1", { lead: "painter", resume: { more: { calls: 1 } } }));
  expect(later.outcome.status).toBe("released");
  expect((s.told.find((one) => one.kind === "released")?.payload as Release | undefined)?.pictures).toEqual([path]);
}, 30_000);

// The tool alone, its means and the host's files stood in for, where a whole turn cannot hold the moment it asks of.

const SPENT: Usage = { calls: 1, input: 12, cacheRead: 0, cacheWrite: 0, output: 1_024, imageOutput: 1_024, cost: { input: 0, output: 0.03, cacheRead: 0, cacheWrite: 0, total: 0.03, totalFromProvider: true } };
const DRAWN: Drawn = { status: "drawn", connection: "Easel", model: FLUX, pictures: [{ data: PICTURE, mimeType: "image/png" }], usage: SPENT };

/** A shipped prompt part, read from RPH's own files. */
function shippedPart(path: string, name: string): PromptPart {
  const text = readFileSync(join(SHIPPED_GUIDANCE, path), "utf8");
  const lines = text.split("\n").length - 1;
  const { part } = parsePart({ status: "read", path, level: "shipped", kind: "yours", text, start: 1, end: lines, lines, bytes: Buffer.byteLength(text), hash: "", modified: 0 }, name, "prompts", []);
  if (part === undefined) throw new Error(`${path} is no part.`);
  return part;
}

/** The tool for a painter with the right `reply`, its draw and its files' write as given, and its pictures to draw from as `stored` holds them: what it recorded, what it counted, what it drew from, and its run. */
function alone(
  draw: PictureToolDeps["means"]["draw"],
  more: Partial<PictureToolDeps> & { write?: FilesPort["write"]; stored?: Record<string, Uint8Array> } = {},
): { run(args: Record<string, unknown>): Promise<LoopToolResult>; records: TraceEvent[]; counted: Usage[]; asked: DrawAsk[] } {
  const records: TraceEvent[] = [];
  const counted: Usage[] = [];
  const asked: DrawAsk[] = [];
  const answers = shippedPart(".prompts/picture-answers.md", "picture-answers");
  const { write, stored = {}, ...deps } = more;
  const places: FilesPort["places"] = async () => ({ notes: "persistent-workspace/", session: "sessions/s1/", turn: "turns/t1/", writable: [] });
  const written: FilesPort["write"] = async (_scope, path, op) => ({ status: "written", path, kind: "generated", op: op.op, bytes: 0, hash: null, before: null });
  const readBytes: FilesPort["readBytes"] = async (_scope, path) => {
    const data = stored[path];
    return data === undefined ? { status: "missing", path } : { status: "bytes", path, level: "chat", kind: "notes", data, size: data.byteLength, hash: "", modified: 0 };
  };
  // The tool asks nothing else of the files here.
  const files = { places, write: write ?? written, readBytes } as Pick<FilesPort, "places" | "write" | "readBytes"> as FilesPort;
  const drawing: PictureToolDeps["means"]["draw"] = (ask, call, signal) => {
    asked.push(ask);
    return draw(ask, call, signal);
  };
  const tool = pictureDraw({
    files,
    guidance: { part: async (name) => (name === "picture-answers" ? answers : undefined), definition: async () => ({ draw: "reply" }) as AgentDefinition },
    text: undefined,
    notices: () => undefined,
    pictures: { folder: "pictures", seen: false },
    means: { draw: drawing, images: new Images(QUIET) },
    log: QUIET,
    now: () => 0,
    ...deps,
  });
  const ctx: LoopToolCtx = {
    scope: { user: USER, chat: "lighthouse", session: "s1", turn: "t1" },
    agent: { id: "painter", definition: "painter" },
    run: "run-1",
    callId: "call-1",
    signal: new AbortController().signal,
    onUpdate: () => undefined,
    record: (event) => records.push(event),
    spend: { reached: () => [], begin: () => (spent) => counted.push(spent) },
  };
  return { run: (args) => tool.run(args as never, ctx), records, counted, asked };
}

/** A picture of a size that the base64 of one byte less is no shorter than its own: a bound a byte under it, counted in base64, would let it pass. */
const UNEVEN = [png(64, 48), png(64, 49), png(65, 48), png(66, 48)].find((picture) => (picture.byteLength - 1) % 3 !== 0) ?? PICTURE;

test("a picture to draw from a byte past pictures.fromMaxBytes is made smaller, and what is sent is never over it", async () => {
  const most = UNEVEN.byteLength - 1;
  const t = alone(async () => DRAWN, { stored: { "persistent-workspace/likeness.png": UNEVEN }, pictures: { folder: "pictures", seen: false, fromMaxBytes: most } });
  const result = await t.run({ prompt: "the same harbour", from: ["persistent-workspace/likeness.png"] });
  const sent = t.asked[0]?.from?.[0]?.data;
  expect(sent === undefined ? -1 : sent.byteLength).toBeLessThanOrEqual(most);
  expect(JSON.stringify(result.content)).toContain("persistent-workspace/likeness.png was sent to the image model smaller than its file");
}, 30_000);

/** An invented picture: a GIF of one pixel. */
const GIF = new Uint8Array(Buffer.from("47494638396101000100800000000000ffffff21f90401000000002c00000000010001000002024401003b", "hex"));

test("a picture to draw from within the settings is sent as it is stored, under the type its bytes are, whatever its ending says", async () => {
  const t = alone(async () => DRAWN, { stored: { "persistent-workspace/likeness.png": GIF }, pictures: { folder: "pictures", seen: false } });
  const result = await t.run({ prompt: "the same harbour", from: ["persistent-workspace/likeness.png"] });
  expect(t.asked[0]?.from?.map((one) => [[...one.data], one.mimeType])).toEqual([[[...GIF], "image/gif"]]);
  expect(JSON.stringify(result.content)).not.toContain("smaller than its file");
}, 30_000);

test("with no picture processor nothing is drawn from a picture, and nothing is sent or counted", async () => {
  const none = { processor: async () => undefined, check: async () => undefined, size: async () => undefined, prepare: async () => undefined } as Pick<Images, "processor" | "check" | "size" | "prepare"> as Images;
  const t = alone(async () => DRAWN, { stored: { "persistent-workspace/likeness.png": PICTURE } });
  const drawNever: PictureToolDeps["means"]["draw"] = async () => {
    throw new Error("Fixture: nothing should be drawn.");
  };
  const unread = alone(drawNever, { stored: { "persistent-workspace/likeness.png": PICTURE }, means: { draw: drawNever, images: none } });
  const result = await unread.run({ prompt: "the same harbour", from: ["persistent-workspace/likeness.png"] });
  expect(result.content).toEqual([{ type: "text", text: "Nothing was drawn: pictures to draw from cannot be read, since this installation's picture processor was not found. Call again without from to draw from the words alone." }]);
  expect([unread.records, unread.counted]).toEqual([[], []]);
  // The same call with the processor draws.
  await t.run({ prompt: "the same harbour", from: ["persistent-workspace/likeness.png"] });
  expect(t.asked).toHaveLength(1);
}, 30_000);

test("a reply that goes out while the pictures to draw from are read is gone, and nothing is sent", async () => {
  let asks = 0;
  const t = alone(async () => DRAWN, { stored: { "persistent-workspace/likeness.png": PICTURE }, replyOpen: () => (asks += 1) === 1, withReply: () => false });
  const result = await t.run({ prompt: "the harbour at dusk", from: ["persistent-workspace/likeness.png"], reply: true });
  expect(result.content).toEqual([{ type: "text", text: "Nothing was drawn: the reply has already gone out, so no picture can go with it. Call again without reply for a picture that is only kept." }]);
  expect([t.asked, t.records, t.counted]).toEqual([[], [], []]);
}, 30_000);

test("a picture whose reply went out while it was being drawn is kept, and the agent is told it does not go", async () => {
  const t = alone(async () => DRAWN, { replyOpen: () => true, withReply: () => false });
  const result = await t.run({ prompt: "the harbour at dusk", reply: true });
  const kept = t.records.find((event): event is Extract<TraceEvent, { kind: "picture_kept" }> => event.kind === "picture_kept");
  const path = kept?.kept[0]?.path ?? "";
  expect(kept?.kept[0]?.reply).toBe(false);
  expect(JSON.stringify(result.content)).toContain(`${path} is kept, and does not go with the reply: the reply went out while it was being drawn.`);
}, 30_000);

test("a paid call is on record and counted before its files are written", async () => {
  const writing = Promise.withResolvers<void>();
  const t = alone(async () => DRAWN, {
    write: () => {
      writing.resolve();
      return new Promise(() => undefined);
    },
  });
  void t.run({ prompt: "the harbour at dusk" });
  await writing.promise;
  expect(t.records.map((event) => event.kind)).toEqual(["picture_drawn"]);
  expect(t.records[0]).toMatchObject({ kind: "picture_drawn", callId: "call-1", pictures: 1, usage: SPENT, tries: 1 });
  expect(t.counted).toEqual([SPENT]);
}, 30_000);

test("what a draw's tries spent before it threw is counted", async () => {
  const tried: Usage = { calls: 1, input: 12, cacheRead: 0, cacheWrite: 0, output: 0 };
  const t = alone(async (_ask, call) => {
    call.told?.({ kind: "try_failed", connection: "Easel", model: FLUX, failure: "server", status: 500, tries: 1, retries: 2, retried: true, usage: tried });
    throw new Error("Fixture: the layer broke.");
  });
  await expect(t.run({ prompt: "the harbour at dusk" })).rejects.toThrow("Fixture: the layer broke.");
  expect(t.counted).toEqual([tried]);
}, 30_000);
