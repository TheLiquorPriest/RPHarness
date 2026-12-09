// An agent's window (series 1.2's plan, its section 7.2), shaken: seeded runs of random steps, each
// the agent's own calls or `window` asking to let go, bring back and hand off by any name (a thing
// it holds, one inside another, a stretch either way round, one it never held), two calls to an
// answer at times, with and without a stand-in compaction that summarizes the older work. Whatever
// is asked, no request parts a call from its result and the opening block stays as it was; the
// ledger says carried only of what the request holds whole, let go only where its line stands, and
// inside or gone only where its line does not; and what an answer says each change spares is what
// the trace's record of it says. Every text is invented; the words are fixtures.
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Message } from "@earendil-works/pi-ai";
import { expect, test } from "bun:test";
import type { JsonObject } from "../../src/contract";
import { type LoopTool, RunTrace } from "../../src/loop";
import type { RequestPoint } from "../../src/loop/types";
import { type Asked, type LedgerRow, type PlacedThing, Window, type WindowAsk, type WindowWords } from "../../src/loop/window";
import { messageText } from "../../src/model/tokens";
import { type Answer, FakeClock, type RecordedRequest, rigAgent, type Rigged, said, scope, terms, TraceRecorder, user } from "./support";

const agent = { id: "scout-1", definition: "scout" };
const LORE = "The drowned bell lies under the harbour; it rings in storms.";
const MAP = "Fixture map: the quay, the lamp room and the stairs.";
const BRIEF = `Fixture brief: find out whether the supply boat came.\n\n${LORE}\n\n${MAP}`;
/** How many seeds each way, without and with the stand-in compaction. */
const SEEDS = 150;

const WORDS: WindowWords = {
  line: (name, fields) => (name === "line" ? `[let go: ${String(fields["name"])}, ${String(fields["tokens"])} tokens]` : name === "note_line" ? `[let go: ${String(fields["name"])}; note: ${String(fields["note"])}]` : undefined),
  kept: (fields) => {
    const things = Array.isArray(fields["things"]) ? (fields["things"] as JsonObject[]) : [];
    const note = typeof fields["note"] === "string" ? [`Note: ${fields["note"]}`] : [];
    return [...note, ...things.map((thing) => `## ${String(thing["name"])}\n\n${String(thing["text"])}`)].join("\n\n");
  },
};

/** A small seeded random (mulberry32): the same seed, the same run. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The run a seed gives: ten to twenty-four answers, each of one call or two, then an answer that ends it. */
function script(seed: number): Answer[] {
  const rand = random(seed);
  const ids: string[] = [];
  const any = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)] as T;
  const name = (): string => {
    const r = rand();
    if (ids.length === 0 || r < 0.08) return "lore:bell";
    if (r < 0.14) return "given:map";
    if (r < 0.2) return "given:brief";
    if (r < 0.23) return "call:nope";
    if (r < 0.6) return `call:${any(ids)}`;
    return `work:${any(ids)}..${any(ids)}`;
  };
  const names = (most: number): string[] => Array.from({ length: 1 + Math.floor(rand() * most) }, name);
  const answers: Answer[] = [];
  const steps = 10 + Math.floor(rand() * 15);
  for (let step = 0; step < steps; step++) {
    const pieces: { call: string; args: JsonObject; id: string }[] = [];
    const count = rand() < 0.25 ? 2 : 1;
    for (let k = 0; k < count; k++) {
      if (rand() < 0.5) {
        pieces.push({ call: rand() < 0.7 ? "look" : "sound", args: {}, id: `c${step}_${k}` });
        continue;
      }
      const what = rand();
      const letGo = (most: number): JsonObject[] => names(most).map((n): JsonObject => (rand() < 0.3 ? { name: n, note: `Fixture note ${step}.` } : { name: n }));
      const args: JsonObject =
        what < 0.45 ? { letGo: letGo(3) } : what < 0.8 ? { bringBack: names(2) } : what < 0.9 ? { letGo: letGo(2), bringBack: names(2) } : { handoff: { note: `Fixture handoff ${step}.`, keep: rand() < 0.2 ? [] : names(3) } };
      pieces.push({ call: "window", args, id: `w${step}_${k}` });
    }
    answers.push({ pieces });
    ids.push(...pieces.map((piece) => piece.id));
  }
  answers.push({ pieces: [{ text: "Done." }] });
  return answers;
}

/** A stand-in for compaction: at some requests, the work's oldest whole groups of calls, one or more, become one summary; the newest group always stays. */
function compaction(seed: number): RequestPoint {
  const rand = random(seed ^ 0x5bd1e995);
  return {
    reserve: 0,
    resend: 0,
    check: (request) => {
      if (rand() >= 0.2) return undefined;
      const work = request.messages.slice(request.context.to);
      const ends: number[] = [];
      const open = new Set<string>();
      work.forEach((message, at) => {
        if (message.role === "assistant") for (const part of message.content) if (part.type === "toolCall") open.add(part.id);
        if (message.role === "toolResult") open.delete(message.toolCallId);
        if (open.size === 0 && at + 1 < work.length) ends.push(at + 1);
      });
      if (ends.length === 0) return undefined;
      const end = ends[Math.floor(rand() * ends.length)]!;
      return [{ from: request.context.to, to: request.context.to + end, messages: [{ role: "user", content: "Fixture summary of the older work.", timestamp: 0 } as AgentMessage] }];
    },
  };
}

/** What the window was asked at a call to it, and what it was as of the request that call answered. */
interface Look {
  ledger: LedgerRow[];
  texts: Map<string, string | undefined>;
  request: RecordedRequest;
}

/** Plays a seed's run over a brief that holds the bell's entry and the map, each inside the brief whole. */
async function play(seed: number, compacting: boolean) {
  const clock = new FakeClock();
  const recorder = new TraceRecorder();
  const trace = new RunTrace(recorder, scope, "run-1", clock);
  const brief = { role: "user", content: BRIEF, timestamp: 0 } as AgentMessage;
  const span = (text: string): [number, number] => [BRIEF.indexOf(text), BRIEF.indexOf(text) + text.length];
  const things: PlacedThing[] = [
    { name: "given:brief", kind: "given", places: [{ message: brief, ranges: [[0, BRIEF.length]] }] },
    { name: "lore:bell", kind: "lore", what: { title: "The drowned bell" }, places: [{ message: brief, ranges: [span(LORE)] }] },
    { name: "given:map", kind: "given", places: [{ message: brief, ranges: [span(MAP)] }] },
  ];
  const window = new Window({ agent, trace, ratio: () => terms.charsPerToken, pictureTokens: () => terms.pictureTokens, weights: () => ({ cached: 0.1, write: 1.25 }), words: async () => WORDS }, [{ message: brief, part: "brief" }], things);
  const answers: Asked[] = [];
  const looks: Look[] = [];
  let rigged: Rigged | undefined;
  const windowTool: LoopTool = {
    name: "window",
    description: "Fixture window.",
    parameters: { type: "object", properties: { letGo: { type: "array" }, bringBack: { type: "array" }, handoff: { type: "object" } } },
    run: async (args, ctx) => {
      const ledger = window.ledger().rows;
      looks.push({ ledger, texts: new Map(ledger.map((row) => [row.name, window.text(row.name)])), request: rigged!.scripted.requests.at(-1)! });
      const given = args as Partial<WindowAsk>;
      answers.push(await window.ask({ letGo: given.letGo ?? [], bringBack: given.bringBack ?? [], ...(given.handoff !== undefined ? { handoff: given.handoff } : {}) }, ctx.callId));
      return said(`Fixture answer to ${ctx.callId}.`);
    },
  };
  const tides = `${"high water at six, low water at noon; ".repeat(10)}`;
  const look: LoopTool = { name: "look", description: "Fixture look.", parameters: { type: "object", properties: {} }, run: async (_args, ctx) => said(`Fixture tide table of ${ctx.callId}: ${tides}`) };
  const sound: LoopTool = { name: "sound", description: "Fixture sounding.", parameters: { type: "object", properties: {} }, run: async (_args, ctx) => ({ ...said(`Fixture sounding of ${ctx.callId}: four fathoms at the bar.`), reports: [`Fixture report of ${ctx.callId}: the lead line is frayed.`] }) };
  rigged = await rigAgent(agent, script(seed), { clock, recorder, trace, instructions: "Fixture opening: you read the harbour's records.", context: [brief], tools: [look, sound, windowTool], point: window.point(compacting ? compaction(seed) : undefined) });
  const outcome = await clock.settle(rigged.runner.start({ messages: [user("Go.")] }).done);
  return { outcome, requests: rigged.scripted.requests, recorder, answers, looks };
}

/** Where a request parts a call from its result: a result with no call before it, or a call with no one result after it. */
function parted(messages: readonly Message[]): string | undefined {
  const made = new Map<string, number>();
  const answered = new Map<string, number>();
  messages.forEach((message, at) => {
    if (message.role === "assistant") for (const part of message.content) if (part.type === "toolCall") made.set(part.id, at);
    if (message.role === "toolResult") {
      if (!made.has(message.toolCallId)) return void answered.set(message.toolCallId, -1);
      answered.set(message.toolCallId, (answered.get(message.toolCallId) ?? 0) + 1);
    }
  });
  for (const [id, count] of answered) if (count !== 1) return `${id}: ${count < 0 ? "a result with no call before it" : `${count} results`}`;
  for (const id of made.keys()) if (!answered.has(id)) return `${id}: a call with no result`;
  return undefined;
}

/**
 * Where a ledger is untrue of the request it speaks of: what it says carried that the request does
 * not hold whole, let go with no line, or let go, inside or gone with its text or its line there. A
 * text or a line that stands only inside another thing carried (a stretch kept as it stood, the
 * brief brought back whole) is that thing's.
 */
function untrue(look: Look): string[] {
  const held = look.request.messages.map((message) => messageText(message)).join("\n");
  const states = new Map(look.ledger.map((row) => [row.name, row.state]));
  // Longest first, so a text inside another's is taken with it.
  const carried = look.ledger
    .filter((row) => row.state === "carried")
    .map((row) => [row.name, look.texts.get(row.name)?.trim() ?? ""] as const)
    .sort((a, b) => b[1].length - a[1].length);
  return look.ledger.flatMap((row) => {
    const text = look.texts.get(row.name)?.trim() ?? "";
    const outside = carried.reduce((rest, [name, other]) => (name === row.name || other === "" ? rest : rest.split(other).join("\u0000")), held);
    const lined = (within: string): boolean => within.includes(`[let go: ${row.name},`) || within.includes(`[let go: ${row.name};`);
    // The brief whole stands only where nothing inside it is a line.
    const partly = row.name === "given:brief" && (states.get("lore:bell") === "let_go" || states.get("given:map") === "let_go");
    if (row.state === "carried" && !partly && !held.includes(text)) return [`${row.name}: carried, and the request does not hold it whole`];
    if (row.state === "let_go" && !lined(held)) return [`${row.name}: let go, and its line is not in the request`];
    if (row.state === "let_go" && outside.includes(text)) return [`${row.name}: let go, and the request holds it whole`];
    if (row.state === "inside" && (lined(outside) || outside.includes(text))) return [`${row.name}: inside ${row.within}, and the request holds it or its line`];
    if (row.state === "gone" && lined(outside)) return [`${row.name}: gone, and its line is in the request`];
    return [];
  });
}

for (const compacting of [false, true]) {
  test(`random steps of let_go, bring_back and handoff${compacting ? ", with a compaction among them," : ""} part no call from its result, leave the opening block as it was, keep the ledger true of each request, and spare what each answer says (${SEEDS} seeds)`, async () => {
    const broken: string[] = [];
    for (let seed = 1; seed <= SEEDS; seed++) {
      const run = await play(seed, compacting);
      const at = `seed ${seed}${compacting ? " (compacting)" : ""}`;
      if (run.outcome.status !== "done") broken.push(`${at}: the run ended ${run.outcome.status}${run.outcome.error !== undefined ? `: ${run.outcome.error}` : ""}`);
      const opening = JSON.stringify(run.requests[0]?.messages[0]);
      run.requests.forEach((request, index) => {
        if (JSON.stringify(request.messages[0]) !== opening) broken.push(`${at}, request ${index + 1}: the opening block changed`);
        const split = parted(request.messages);
        if (split !== undefined) broken.push(`${at}, request ${index + 1}: ${split}`);
      });
      run.looks.forEach((look, index) => broken.push(...untrue(look).map((why) => `${at}, window call ${index + 1}: ${why}`)));
      // Each change put in place is told once, in the order asked, with what its answer said it spares; a handoff's own answer cannot count the call that asked it.
      const said = run.answers.flatMap((answer) => [
        ...answer.changes.flatMap((change) => (change.ok ? [`${change.op === "let_go" ? (change.note === true ? "note" : "let_go") : "restore"} ${change.name} ${change.spared}`] : [])),
        ...(answer.handoff !== undefined ? ["handoff"] : []),
      ]);
      const told = run.recorder.of("window").map((record) => (record.event.action === "handoff" ? "handoff" : `${record.event.action} ${record.event.items[0]?.id} ${record.event.sparedTokens}`));
      if (JSON.stringify(said) !== JSON.stringify(told)) broken.push(`${at}: the answers said ${JSON.stringify(said)}, the trace was told ${JSON.stringify(told)}`);
    }
    expect(broken).toEqual([]);
    // A run of every seed, each through the rig's provider, takes some three seconds alone: past bun's default of five under a loaded machine.
  }, 30_000);
}
