// What a provider receives when a call fails and is made again (the wire), byte for byte, on an
// Anthropic connection and on an OpenAI-compatible one, the two ways a system message is placed: a
// call the provider turned away as busy, made again; a call that broke after some of the reply was
// shown, made again under the line that says where the reply stands; a call the provider refused
// under its own policy, made again and then carried to the connection for refused calls (the other
// kind); a call a rule cut, gone on under the rule's line; and a request refused as too long, sent
// again once room was made: the session's earlier turns summarized, and, past by far, the run's own older
// calls (4.86, its record made before Pi's compaction takes the job). No request may carry any of Pi's own words
// for a compaction (`wire-record.ts`, `PI_WORDS`). Every request is held to the record beside this file
// (`fixtures/wire-failures/<case>.json`), made on the line where the harness ran its own loop of
// tries (before 4.85), so that what a try made by Pi's means sends shows as the difference it is.
// To make the record again: `RPH_WIRE_RECORD=1 bun test test/harness/wire-failures.test.ts`.
// Keys and words are invented.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import type { ConnectionInput } from "../../src/contract";
import { anthropicStream, anthropicTurn, chatStream, chunk } from "../model/support";
import { PROMPT, request, type Stage, stage, USER } from "./support";
import { callsOf, expectCachedStart } from "./cached-start";
import { heldToRecord, onRecord, type Wired, wired as kept } from "./wire-record";

const RECORDS = join(import.meta.dir, "fixtures", "wire-failures");

/** One answer of the provider's server. */
type Step =
  /** A whole answer of text. */
  | { text: string }
  /** A request turned away with its status and the provider's words. */
  | { status: number; type: string; words: string }
  /** An answer whose stream breaks after this text. */
  | { broken: string }
  /** An answer the provider stopped as refused under its own policy. */
  | { refused: true }
  /** An answer that calls the list tool with one long line (4.86): the run's own work grows by it. */
  | { note: string };

const REPLY = "<reply>The sea is grey and high.</reply>";
const REPLIED: Step = { text: REPLY };
/** No wait between tries, so no clock is moved. */
const NO_WAIT = "calls:\n  retryWaitSeconds: 0\n";
const ANTHROPIC_KEY = "sk-ant-api03-wire-0123456789abcdefghij";

/** The two kinds of connection, each a way a system message is placed. */
const KINDS = {
  anthropic: { name: "Anthropic", provider: "anthropic", auth: "key", model: "claude-sonnet-4-6" },
  compatible: { name: "Harbour", provider: "openai-compatible", auth: "none", baseUrl: "http://127.0.0.1:8080/v1", model: "fixture-model" },
} as const satisfies Record<string, ConnectionInput>;
type Kind = keyof typeof KINDS;

/** The key each kind signs with, where it signs with one. */
const KEYS: Record<Kind, string | undefined> = { anthropic: ANTHROPIC_KEY, compatible: undefined };
/** The kind a case's refused calls are carried to. */
const OTHER: Record<Kind, Kind> = { anthropic: "compatible", compatible: "anthropic" };

/** A failure's body as each API words one. */
function failureBody(anthropic: boolean, step: { type: string; words: string }): string {
  return JSON.stringify(anthropic ? { type: "error", error: { type: step.type, message: step.words } } : { error: { message: step.words, type: step.type } });
}

/** A stream that sends `text` and then breaks, as a connection reset in the middle of an answer does. */
function breaking(text: string): ReadableStream<Uint8Array> {
  let sent = false;
  return new ReadableStream({
    pull(controller) {
      if (sent) {
        controller.error(new Error("socket hang up"));
        return;
      }
      sent = true;
      controller.enqueue(new TextEncoder().encode(text));
    },
  });
}

/** One answer, in the form the address speaks; `input`, the tokens an Anthropic answer reports its request came to, where not the fixed few. */
function answer(step: Step, anthropic: boolean, input?: number): Response {
  const stream = (text: string | ReadableStream<Uint8Array>): Response => new Response(text, { status: 200, headers: { "content-type": "text/event-stream" } });
  if ("status" in step) return new Response(failureBody(anthropic, step), { status: step.status, headers: { "content-type": "application/json" } });
  if ("refused" in step) {
    if (!anthropic) return stream(chatStream([chunk({ role: "assistant", content: "" }), chunk({}, "content_filter")]));
    const events = anthropicTurn({});
    return stream(anthropicStream(events.map((event) => (event.type === "message_delta" ? { ...event, delta: { stop_reason: "refusal" } } : event))));
  }
  if ("broken" in step) {
    if (!anthropic) return stream(breaking(`data: ${JSON.stringify(chunk({ role: "assistant", content: step.broken }))}\n\n`));
    const begun = anthropicTurn({ text: step.broken }).filter((event) => event.type === "message_start" || event.type === "content_block_start" || event.type === "content_block_delta");
    return stream(breaking(anthropicStream(begun)));
  }
  const usage = input !== undefined ? { usage: { input, output: 5 } } : {};
  if ("note" in step) {
    const args = { items: [{ text: step.note, done: false }] };
    return stream(anthropic ? anthropicStream(anthropicTurn({ tool: { id: `toolu_${step.note.length}_${step.note.slice(-2)}`, name: "todo", input: args }, ...usage })) : chatStream([chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call_${step.note.slice(-2)}`, type: "function", function: { name: "todo", arguments: JSON.stringify(args) } }] }), chunk({}, "tool_calls")]));
  }
  return stream(anthropic ? anthropicStream(anthropicTurn({ text: step.text, ...usage })) : chatStream([chunk({ role: "assistant", content: step.text }), chunk({}, "stop")]));
}

/**
 * A provider's server for every connection of the case: each request kept as it came, and answered with the next step.
 * `counted`: an Anthropic answer reports its request at a token for every four characters of its body, as a provider counts.
 */
function server(steps: readonly Step[], counted = false): { fetch: typeof globalThis.fetch; wired: Wired[] } {
  const wired: Wired[] = [];
  const respond = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = await kept(input, init);
    wired.push(request);
    const step = steps[wired.length - 1] ?? REPLIED;
    return answer(step, request.url.includes("/messages"), counted ? Math.ceil(request.body.length / 4) : undefined);
  };
  return { fetch: Object.assign(respond, { preconnect: (): void => undefined }), wired };
}

/** The lead's answer for turn `n`: an intent record, which a compaction summarizes, and a reply. */
function noted(n: number): Step {
  return { text: `<intent>Intent ${n}.</intent><reply>Reply ${n}.</reply>` };
}

interface Case {
  name: string;
  kind: Kind;
  /** Each turn's answers, in order; each turn ends released. */
  turns: readonly (readonly Step[])[];
  /** The global config file. */
  config: string;
  /** A second connection, saved beside the case's own: the one for refused calls. */
  spare?: Kind;
  files?: Record<string, string>;
  /** Its answers report their requests as a provider counts them (`server`), where the fixed few would make every count tiny. */
  counted?: true;
}

const RULE = { ".rules/no-guessing.md": "---\ndescription: Fixture rule.\nagents: [lead]\nscope: [text]\ncondition: 'I might guess'\n---\nFixture: do not guess at a name.\n" };

/** A long line on the lead's list, its last two characters telling the calls apart. */
function long(n: number): Step {
  return { note: `${"Fixture note: the harbour wall has a crack below the third bollard, the keeper wants a mason. ".repeat(30)}n${n}` };
}

function cases(kind: Kind): Case[] {
  const tooLong = kind === "anthropic" ? { status: 400, type: "invalid_request_error", words: "prompt is too long: 33037 tokens > 32000 maximum" } : { status: 400, type: "invalid_request_error", words: "This model's maximum context length is 8192 tokens. However, your messages resulted in 9000 tokens." };
  // Past by far, so the run's own older calls are summarized (4.86).
  const farTooLong = kind === "anthropic" ? { status: 400, type: "invalid_request_error", words: "prompt is too long: 90000 tokens > 32000 maximum" } : { status: 400, type: "invalid_request_error", words: "This model's maximum context length is 8192 tokens. However, your messages resulted in 30000 tokens." };
  return [
    { name: `${kind}-busy`, kind, config: NO_WAIT, turns: [[{ status: 503, type: "overloaded_error", words: "Overloaded" }, REPLIED]] },
    { name: `${kind}-broken-after-shown`, kind, config: NO_WAIT, turns: [[{ broken: "<reply>The sea is grey" }, { text: "<reply> and high.</reply>" }]] },
    { name: `${kind}-refused-carried`, kind, config: `${NO_WAIT}  refusalFallback: ${KINDS[OTHER[kind]].name}\n`, spare: OTHER[kind], turns: [[{ refused: true }, { refused: true }, REPLIED]] },
    { name: `${kind}-rule-cut`, kind, config: NO_WAIT, files: RULE, turns: [[{ text: "I might guess the keeper's name." }, REPLIED]] },
    { name: `${kind}-too-long`, kind, config: `${NO_WAIT}compaction:\n  keepTurns: 2\n`, turns: [[noted(1)], [noted(2)], [noted(3)], [tooLong, { text: "Fixture summary: the sea was watched." }, noted(4)]] },
    { name: `${kind}-too-long-run`, kind, config: `${NO_WAIT}compaction:\n  keepRecentTokens: 500\n`, counted: true, turns: [[long(1), long(2), long(3), farTooLong, { text: "Fixture summary: three lines on the wall were noted." }, REPLIED]] },
  ];
}

let open: Stage | undefined;
const realFetch = globalThis.fetch;
beforeEach(() => {
  globalThis.fetch = realFetch;
});
afterEach(async () => {
  globalThis.fetch = realFetch;
  await open?.close();
  open = undefined;
});

/** Plays the case's turns and gives every request its servers received. */
async function played(c: Case): Promise<Wired[]> {
  const { fetch, wired } = server(c.turns.flat(), c.counted === true);
  // Every client goes out through the layer's own fetch: the process's own refuses.
  globalThis.fetch = Object.assign(
    async (): Promise<Response> => {
      throw new Error("A request went out through the process's own fetch.");
    },
    { preconnect: (): void => undefined },
  );
  const s = (open = await stage({ fetch, answers: [], config: c.config, ...(c.files !== undefined ? { files: c.files } : {}) }));
  const saved = await s.harness.models.save(USER, KINDS[c.kind], KEYS[c.kind]);
  await s.harness.models.setDefault(USER, saved.id);
  if (c.spare !== undefined) await s.harness.models.save(USER, KINDS[c.spare], KEYS[c.spare]);
  let parent: string | undefined;
  const ids: string[] = [];
  for (const [at] of c.turns.entries()) {
    const id = `t${at + 1}`;
    ids.push(id);
    const outcome = (await s.turn(request(id, { lead: "lead", carry: "continuing", ...(parent !== undefined ? { parent } : {}) }))).outcome;
    expect(outcome.status).toBe("released");
    parent = id;
  }
  expect(wired.length).toBe(c.turns.flat().length);
  const fronts = c.turns.map((_, at) => (at === 0 ? undefined : String(PROMPT.at(-1)!.content)));
  const reads = c.turns.map((_, at) => (at === 0 ? undefined : String(PROMPT.at(-2)!.content)));
  expectCachedStart({ requests: wired, calls: callsOf(s.trace.records, ids), fronts, reads });
  return wired.map(onRecord);
}

/** What a body holds of `words`, as its JSON text writes them. */
function holds(request: Wired | undefined, words: string): boolean {
  return (request?.body ?? "").includes(JSON.stringify(words).slice(1, -1));
}

/** What makes each case the case it is, read from its requests, so that a record made wrong cannot stand. */
const CHECKS: Readonly<Record<string, (requests: readonly Wired[]) => void>> = {
  busy: ([first, second]) => expect(second?.body).toBe(first?.body ?? ""),
  "broken-after-shown": ([first, second]) => {
    expect(holds(first, "The sea is grey")).toBe(false);
    expect(holds(second, "The sea is grey")).toBe(true);
  },
  "refused-carried": ([first, , carried]) => expect(new URL(carried?.url ?? "").host).not.toBe(new URL(first?.url ?? "").host),
  "rule-cut": ([first, second]) => {
    expect(holds(first, "Fixture: do not guess at a name.")).toBe(false);
    expect(holds(second, "Fixture: do not guess at a name.")).toBe(true);
  },
  "too-long": (requests) => {
    const [refused, summary, again] = requests.slice(-3);
    expect(holds(refused, "Fixture summary: the sea was watched.")).toBe(false);
    expect(summary?.body).not.toBe(refused?.body ?? "");
    expect(holds(again, "Fixture summary: the sea was watched.")).toBe(true);
  },
  // The run's own older calls at a refusal (4.86): summarized, and the request made again with the summary in their place.
  "too-long-run": (requests) => {
    const [refused, summary, again] = requests.slice(-3);
    expect(holds(summary, "Write what this session must still have")).toBe(true);
    expect(holds(refused, "Fixture summary: three lines on the wall were noted.")).toBe(false);
    expect(holds(again, "Fixture summary: three lines on the wall were noted.")).toBe(true);
  },
};

for (const c of [...cases("anthropic"), ...cases("compatible")]) {
  test(`the requests of a failed call made again, ${c.name}, are byte for byte the record's`, async () => {
    const requests = await played(c);
    CHECKS[c.name.slice(c.kind.length + 1)]?.(requests);
    await heldToRecord(RECORDS, c.name, requests);
  });
}
