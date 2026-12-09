// The tool that draws a picture (`picture_draw`, 4.106), in whole turns of the folder host: the lead
// on a priced Anthropic connection, its pictures on an OpenRouter connection through pi-ai's own
// provider, both answered from a script. A picture drawn is kept as a file by the harness with its
// exact bytes, said to the agent and shown to it, told to the host and named with the reply, and
// its cost counted in the turn, the agent's run and the user's day; the tool is declared only where
// the user names a connection and a model for pictures and the agent's definition gives it the
// right; and a limit already spent draws nothing. Every name, text, key and picture is invented.
import { afterEach, expect, test } from "bun:test";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import type { PictureKept, Release, TraceRecord } from "../../src/contract";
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

  // Kept by the harness in the turn's folder for pictures, named from the agent's name held to letters, digits and hyphens, with the picture's exact bytes.
  const [drawn] = s.trace.of("picture_drawn") as Of<"picture_drawn">[];
  const kept = drawn?.event.kept[0];
  expect(kept).toMatchObject({ mimeType: "image/png", bytes: PICTURE.byteLength, width: 64, height: 48 });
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

test("a picture asked to go with a reply that had already gone out is kept and said not to go", async () => {
  const { fetch, chats, images } = server((n) =>
    n === 1 ? [...anthropicTurn({ text: "<reply>The harbour.</reply>", tool: { id: "toolu_1", name: "picture_draw", input: { prompt: "the harbour at dusk", reply: true } } })] : anthropicTurn({ text: "Fixture: drawn after the reply." }),
  );
  const s = await staged(fetch, { config: NAMED, files: painter("reply") });
  const { outcome } = await s.turn(request("t1", { lead: "painter" }));
  expect(outcome.status).toBe("released");
  expect(images).toHaveLength(1);
  const path = (s.trace.of("picture_drawn") as Of<"picture_drawn">[])[0]?.event.kept[0]?.path ?? "";
  expect(JSON.stringify(chats[1])).toContain(`${path} is kept, and does not go with the reply: the reply had already gone out.`);
  expect((s.told.find((one) => one.kind === "released")?.payload as Release | undefined)?.pictures).toBeUndefined();
  expect((s.told.find((one) => one.kind === "picture")?.payload as PictureKept | undefined)?.reply).toBe(false);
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
  const path = (s.trace.of("picture_drawn") as Of<"picture_drawn">[])[0]?.event.kept[0]?.path ?? "";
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
