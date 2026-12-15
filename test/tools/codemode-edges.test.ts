// Code mode at its edges (4.96), in whole turns of the folder host: a script that spins is ended at
// once by a stop of its turn, of its job, and by the harness's close, while another chat's turn goes on
// as fast as without it; its time, its memory and its output are held to the user's settings; it reaches
// nothing but its agent's tools (no file system, socket or environment, no tool its agent does not
// hold); a call that needs the player's word waits for it; and a picture is drawn only for an agent
// that may draw, on the connection named for pictures, counted, traced and kept as the agent's own.
// Every name, text and picture is invented.
import { afterEach, expect, test } from "bun:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { type Cursor, UsageDoc, type UsageState } from "@earendil-works/pi-durable";
import type { Message } from "@earendil-works/pi-ai";
import type { ApprovalsPort, SwitchesPort, TraceRecord } from "../../src/contract";
import { CHAT, png, request, said, type Stage, stage, USER, WatchedSink } from "../harness/support";
import { jobOf } from "../jobs/support";
import { Seat } from "../../src/durable/seat";
import { anthropicStream, anthropicTurn } from "../model/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const ON: SwitchesPort = { state: async () => "on" };
const LEAD = "---\nname: lead\ndescription: Fixture lead.\nmodel: default\ntools: [codemode, world_apply]\ngiven: [prompt:*]\n---\nFixture lead: you run the turn.\n";
const SPIN = "while (true) {}";
const WORLD = { world_apply: { tier: "write" as const, lane: "engine", description: "Fixture: records a change.", run: async () => said("recorded") } };

/** The text of the last message of a request: what the agent was handed after its call. */
function lastResult(messages: readonly Message[]): string {
  const last = messages.at(-1);
  return last?.role === "toolResult" ? last.content.map((part) => (part.type === "text" ? part.text : "")).join("") : "";
}

/** A stage whose lead calls code mode with `code` at its first call and replies at every other. */
async function scripted(code: string, more: Partial<Parameters<typeof stage>[0]> = {}): Promise<Stage> {
  return (open = await stage({
    files: { ".agents/lead.md": LEAD },
    switches: ON,
    tools: WORLD,
    answers: [{ pieces: [{ call: "codemode", args: { code }, id: "cm-1" }] }, { pieces: [{ text: "<reply>Fixture.</reply>" }] }, { pieces: [{ text: "<reply>Fixture.</reply>" }] }, { pieces: [{ text: "<reply>Fixture.</reply>" }] }],
    ...more,
  }));
}

/** Whether a record is the start of the call `cm-1`: its script runs from then. */
const scriptStarted = (record: TraceRecord): boolean => record.event.kind === "tool_started" && record.event.callId === "cm-1";

/** How long a turn of another chat of the same harness takes, ms. */
async function otherTurn(s: Stage, session: string): Promise<number> {
  const from = performance.now();
  const { outcome } = await s.turn(request("t1", { lead: "lead", scope: { user: USER, chat: CHAT, session, turn: "t1" } }));
  expect(outcome.status).toBe("released");
  return performance.now() - from;
}

test("a spinning script runs until a stop of its turn ends it at once; while it spins the trace shows it running and another session's turn answers as fast as without it", async () => {
  const s = await scripted(SPIN);
  const stop = new AbortController();
  const turn = s.turn(request("t1", { lead: "lead" }), new WatchedSink(s.clock), stop.signal);
  await s.trace.seen(scriptStarted);
  // Running: started, not ended, and still so a while on.
  await Bun.sleep(300);
  expect(s.trace.of("tool_ended").filter((record) => record.event.callId === "cm-1")).toEqual([]);
  const during = await otherTurn(s, "s2");
  const from = performance.now();
  stop.abort();
  const { outcome } = await turn;
  const ended = performance.now() - from;
  expect(outcome.status).toBe("stopped");
  expect(ended).toBeLessThan(1_000);
  const after = await otherTurn(s, "s3");
  expect(during).toBeLessThan(Math.max(3 * after, after + 500));
}, 30_000);

test("a spinning script is ended at once by a stop of its job", async () => {
  const s = (open = await stage({
    files: { ".agents/keeper.md": "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [codemode]\n---\nFixture keeper: you count.\n" },
    switches: ON,
    answers: [{ pieces: [{ call: "codemode", args: { code: SPIN }, id: "cm-1" }] }],
  }));
  const job = jobOf(await s.harness.jobs!.start(request("t1").scope, { agent: "keeper", brief: "Count the bells." }));
  await s.trace.seen(scriptStarted);
  const from = performance.now();
  await s.harness.jobs!.cancel(USER, job.id);
  await s.trace.seen(() => s.trace.of("job").some((record) => record.event.job.id === job.id && record.event.job.state === "cancelled"));
  expect(performance.now() - from).toBeLessThan(1_000);
}, 30_000);

test("a spinning script is ended by the harness's close, which ends", async () => {
  const s = await scripted(SPIN);
  const turn = s.turn(request("t1", { lead: "lead" }));
  await s.trace.seen(scriptStarted);
  const from = performance.now();
  await s.harness.close();
  await turn;
  expect(performance.now() - from).toBeLessThan(2_000);
  open = undefined;
}, 30_000);

test("a script is ended at the user's time for scripts, and fails past his memory and output, in the shipped words, the harness going on", async () => {
  let s = await scripted(SPIN, { config: "codemode:\n  scriptSeconds: 1\n" });
  const from = performance.now();
  await s.turn(request("t1", { lead: "lead" }));
  expect(performance.now() - from).toBeGreaterThanOrEqual(900);
  // How long it ran is said by the host's clock, which Pi runs on: the rig's, which does not move while the script spins.
  expect(lastResult(s.model.requests[1]?.messages ?? [])).toMatch(/^The script failed after \d+\.\d seconds\.\nOutput:\nWhat ended it:\nThe script did not finish in time\. It was ended after \d+ ms\.\n\nIt had called no tool\.$/);
  await s.close();

  s = await scripted("const kept = []; while (true) kept.push(new Array(1e6).fill(1));", { config: "codemode:\n  heapBytes: 16777216\n" });
  await s.turn(request("t1", { lead: "lead" }));
  expect(lastResult(s.model.requests[1]?.messages ?? [])).toContain("What ended it:\nInternalError: out of memory");
  // The harness goes on: the next turn is answered.
  expect((await s.turn(request("t2", { lead: "lead" }))).outcome.status).toBe("released");
  await s.close();

  s = await scripted('text("a".repeat(5000));', { config: "codemode:\n  outputChars: 1000\n" });
  await s.turn(request("t1", { lead: "lead" }));
  expect(lastResult(s.model.requests[1]?.messages ?? [])).toContain("The script printed more than 1000 characters, or made more than 100000 calls of text(), image() and console.");
}, 30_000);

test("a script's own first line may set less than the user's time and output, never more, and where he sets none it stands alone", async () => {
  /** How long a spinning script with `line` first ran, ms, by its answer, under `config`. */
  const spun = async (line: string, config: string): Promise<number> => {
    const s = await scripted(`${line}\n${SPIN}`, { config });
    await s.turn(request("t1", { lead: "lead" }));
    const ended = /It was ended after (\d+) ms\./.exec(lastResult(s.model.requests[1]?.messages ?? []));
    await s.close();
    return Number(ended?.[1]);
  };
  // Asking more is held to his time; asking less stands; with no time of his, the line alone.
  expect(await spun('// @options: {"timeout_ms": 4000}', "codemode:\n  scriptSeconds: 1\n")).toBeLessThan(1_500);
  expect(await spun('// @options: {"timeout_ms": 300}', "codemode:\n  scriptSeconds: 5\n")).toBeLessThan(1_000);
  expect(await spun('// @options: {"timeout_ms": 300}', "codemode:\n  scriptSeconds: null\n")).toBeLessThan(1_000);

  /** The answer of a script with `line` first that prints 10,000 characters, under `config`. */
  const printed = async (line: string, config: string): Promise<string> => {
    const s = await scripted(`${line}\ntext("a".repeat(10000));`, { config });
    await s.turn(request("t1", { lead: "lead" }));
    const answer = lastResult(s.model.requests[1]?.messages ?? []);
    await s.close();
    return answer;
  };
  expect((await printed('// @options: {"max_output_tokens": 100000}', "codemode:\n  outputTokens: 20\n")).length).toBeLessThan(1_000);
  expect((await printed('// @options: {"max_output_tokens": 20}', "codemode:\n  outputTokens: 100000\n")).length).toBeLessThan(1_000);
  expect((await printed('// @options: {"max_output_tokens": 20}', "codemode:\n  outputTokens: null\n")).length).toBeLessThan(1_000);
  expect(await printed("", "codemode:\n  outputTokens: null\n")).toContain("a".repeat(10000));
}, 60_000);

test("a failed script's answer says what ended it and the calls it made before its output: the agent reads them in a cut answer, and finds them at the start of a long one", async () => {
  const CODE = 'await tools.world_apply({}); while (true) console.log("tide ".repeat(40));';
  /** The answer the agent read, and the whole answer as the call ended with it, under `config`. */
  const failed = async (config: string): Promise<{ read: string; whole: string }> => {
    const s = await scripted(CODE, { config });
    await s.turn(request("t1", { lead: "lead" }));
    // The whole answer, where it is kept: at the path its call's end names.
    const kept = s.trace.of("tool_ended").find((record) => record.event.callId === "cm-1")?.event.result.kept;
    const whole = kept === undefined ? "" : ((await s.env.files.read({ user: USER, chat: CHAT, session: "s1" }, kept)) as { text?: string }).text ?? "";
    const read = lastResult(s.model.requests[1]?.messages ?? []);
    await s.close();
    return { read, whole };
  };
  const before = (text: string) => {
    const tide = text.indexOf("tide");
    expect(text.indexOf("The script printed more than")).toBeGreaterThan(-1);
    expect(text.indexOf("The script printed more than")).toBeLessThan(tide);
    expect(text.indexOf("world_apply (ok)")).toBeGreaterThan(-1);
    expect(text.indexOf("world_apply (ok)")).toBeLessThan(tide);
  };
  // Cut to the user's output for scripts: what the agent reads holds them.
  before((await failed("codemode:\n  outputItems: 5000\n  outputTokens: 300\n")).read);
  // Whole, and laid as any long answer: they stand at its start, and its outline names them first.
  const { read, whole } = await failed("codemode:\n  outputItems: 5000\n");
  before(whole);
  expect(read).toMatch(/\[line 1: The script failed after [\d.]+ seconds\. \(\d+\)\]\n\[line \d+: What ended it: \(\d+\)\]\n\[line \d+: Calls it had made before it failed/);
}, 30_000);

test("a script reaches no file system, socket, timer, module or environment, nor a tool its agent does not hold, and a call that needs the player's word waits for it", async () => {
  // The script asks for a module by import, which the sandbox must refuse: the boundary under test, inside the script's own text.
  const probe = [
    "const kinds = [typeof require, typeof process, typeof fetch, typeof setTimeout, typeof WebAssembly, typeof Bun, typeof Deno].join(\",\");",
    "let imported; try { await import(\"node:fs\"); imported = \"imported\"; } catch { imported = \"refused\"; }",
    "let unheld; try { await tools.lamp_check({}); unheld = \"called\"; } catch (error) { unheld = error.message; }",
    "if (await describeTool('lamp_check') || (await searchTools('lamp_check')).some(t => t.name === 'lamp_check')) throw 1;",
    "try { await tools.LAMP_CHECK({}); throw 2; } catch (error) { if (error === 2) throw error; }",
    "const wrote = await tools.WORLD_APPLY({});",
    "text(`${kinds} | ${imported} | ${unheld} | ${wrote}`);",
  ].join("\n");
  const asked: string[] = [];
  const approvals: ApprovalsPort = { permission: async () => "confirm", asked: async (_scope, ask) => (asked.push(`${ask.tool}:${ask.lane}`), { go: true }), settled: async () => undefined };
  const lamp: string[] = [];
  const s = await scripted(probe, { approvals, tools: { ...WORLD, lamp_check: { tier: "read", description: "Fixture: checks the lamp.", run: async () => (lamp.push("ran"), said("lit")) } } });
  await s.turn(request("t1", { lead: "lead" }));
  const output = lastResult(s.model.requests[1]?.messages ?? []);
  expect(output).toMatch(/^The script finished after [\d.]+ seconds\.\nOutput:\nundefined,undefined,undefined,undefined,undefined,undefined,undefined \| refused \| tools\.lamp_check does not exist\. .* \| recorded$/);
  expect(lamp).toEqual([]);
  expect(s.trace.of("tool_started").filter((record) => record.event.tool === "lamp_check")).toEqual([]);
  expect(asked).toEqual(["world_apply:engine"]);
}, 30_000);

const CLAUDE = { name: "Anthropic", provider: "anthropic", auth: "key", model: "claude-sonnet-4-6" } as const;
const EASEL = { name: "Easel", provider: "openrouter", auth: "key", model: "openai/gpt-4o" } as const;
const FLUX = "black-forest-labs/flux.2-pro";
const PICTURE = png(64, 48);
const B64 = Buffer.from(PICTURE).toString("base64");
const DRAWS = 'const [model] = await models.getAvailableOfType("image");\nlet said;\ntry { const drawn = await models.generateImages(model, { input: [{ type: "text", text: "the harbour at dusk" }] }); image(drawn.output[0]); said = drawn.stopReason; } catch (error) { said = error.message; }\ntext(said);';

/** Pi's ledger of every conversation of the stage's session, read once the harness let it go. */
async function ledgers(s: Stage): Promise<UsageState[]> {
  const file = await s.env.durable!.file({ user: USER, chat: CHAT, session: "s1" });
  await s.restart(true);
  const seat = await Seat.open({ file, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, readOnly: true, report: () => undefined });
  try {
    const found: UsageState[] = [];
    let cursor: Cursor | undefined;
    for (;;) {
      const page = await seat.harness.commit((tx) => tx.scanConversations({}, 500, cursor), BACKGROUND_CONTEXT);
      for (const record of page.items) {
        const usage = await seat.harness.snapshot(UsageDoc, record.id, BACKGROUND_CONTEXT);
        if (usage !== undefined) found.push(usage);
      }
      if (page.next === undefined) break;
      cursor = page.next;
    }
    return found;
  } finally {
    await seat.close();
  }
}

/** A painter folder holding code mode, with the right to draw where `right` is given. */
function painter(right: "yes" | undefined): Record<string, string> {
  return {
    ".agents/painter/agent.yml": 'description: "Fixture painter."\n',
    ".agents/painter/config.yml": 'connection: "default"\n',
    ".agents/painter/tools.yml": 'tools:\n  codemode: "held"\n',
    ...(right !== undefined ? { ".agents/painter/permissions.yml": `draw: "${right}"\n` } : {}),
    ".agents/painter/system-prompt.md": "Fixture painter: you do what you are asked to.\n",
  };
}

/** Anthropic answers the painter (a script at its first call, a reply after); OpenRouter draws `PICTURE` at a billed cost. */
async function drawing(right: "yes" | undefined): Promise<{ s: Stage; chats: Record<string, unknown>[]; images: Record<string, unknown>[] }> {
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
    const events = chats.length === 1 ? anthropicTurn({ tool: { id: "toolu_1", name: "codemode", input: { code: DRAWS } } }) : anthropicTurn({ text: "<reply>Fixture.</reply>" });
    return new Response(anthropicStream(events), { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  const s = (open = await stage({ fetch: Object.assign(fetch, { preconnect: (): void => undefined }), answers: [], switches: ON, files: painter(right), config: `pictures:\n  connection: Easel\n  model: ${FLUX}\n`, durable: true }));
  const claude = await s.harness.models.save(USER, CLAUDE, "sk-ant-api03-fixture-0123456789abcdef");
  await s.harness.models.setDefault(USER, claude.id);
  await s.harness.models.save(USER, EASEL, "sk-or-fixture-easel-0123456789");
  return { s, chats, images };
}

test("a script draws only for an agent that may draw: on the connection named for pictures, counted once in the run's usage, the day's record and Pi's ledger, traced and kept as its own call, and shown to it", async () => {
  const { s, chats, images } = await drawing("yes");
  const { outcome } = await s.turn(request("t1", { lead: "painter" }));
  expect(outcome.status).toBe("released");
  expect(images).toHaveLength(1);
  expect(images[0]).toMatchObject({ model: FLUX, prompt: "the harbour at dusk" });
  const [drawn] = s.trace.of("picture_drawn");
  expect(drawn?.event).toMatchObject({ connection: "Easel", model: FLUX, pictures: 1 });
  const callId = drawn?.event.kind === "picture_drawn" ? drawn.event.callId : "";
  expect(callId).toMatch(/^toolu_1\/c\d+$/);
  const [kept] = s.trace.of("picture_kept");
  const path = kept?.event.kind === "picture_kept" ? (kept.event.kept[0]?.path ?? "") : "";
  const read = await s.env.files.readBytes(request("t1").scope, path);
  expect(read.status === "bytes" ? [...read.data] : read).toEqual([...PICTURE]);
  // Counted once, as the agent's: the two chat calls and the drawing.
  expect(outcome.usage.calls).toBe(3);
  expect(outcome.usage.cost?.total).toBeGreaterThanOrEqual(0.03);
  // The day's record holds it once, beside the chat's two calls.
  const day = await s.harness.usage.day(USER);
  expect(day.calls).toBe(3);
  expect(day.imageOutput).toBe(1024);
  expect(day.cost?.total).toBeCloseTo(outcome.usage.cost?.total ?? 0, 12);
  // Pi's ledger holds it once, under the pictures' model alone: no tool's bucket counts it again, and the chat's connection served only the chat.
  expect(chats).toHaveLength(2);
  const ledger = await ledgers(s);
  expect(ledger.flatMap((usage) => Object.keys(usage.tools))).toEqual([]);
  const drawings = ledger.flatMap((usage) => Object.entries(usage.models).filter(([model]) => model.endsWith(`/${FLUX}`)).map(([, spent]) => spent));
  expect(drawings).toHaveLength(1);
  expect(drawings[0]).toMatchObject({ imageOutput: 1024, cost: { total: 0.03 } });
  // What the script showed reaches the painter, and what it said after.
  const answer = JSON.stringify(chats[1]);
  expect(answer).toContain(B64);
  expect(answer).toContain("stop");
}, 30_000);

test("a script of an agent that may not draw draws nothing and is told so", async () => {
  const { s, chats, images } = await drawing(undefined);
  await s.turn(request("t1", { lead: "painter" }));
  expect(images).toHaveLength(0);
  expect(JSON.stringify(chats[1])).toContain("A script of yours cannot draw. You do not hold the right to draw, or the user has named no connection for pictures.");
}, 30_000);
