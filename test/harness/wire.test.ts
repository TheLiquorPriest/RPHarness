// What a provider receives (the wire), byte for byte, for every kind of connection: the same two
// turns are played through the model layer on one connection of each kind, over a server answered
// from a script, and every request it sent (its address, method, headers and body, the body as its
// exact text) is held to the record kept beside this file (`fixtures/wire/<case>.json`). The record
// was made from the line before the model layer moved under Pi (4.83), so a change of what a request
// is made of, or of the order of its bytes, shows here as the difference it is: the provider's
// prompt cache keys on those bytes.
//
// One change was made to the record on purpose since: each call now tells pi-ai's clients to wait as
// long as a timer can for a response's headers (its own watch for silence and its caller's signal
// end it), so the Anthropic and OpenAI clients' `x-stainless-timeout` header reads 2147483 seconds,
// where Anthropic's read 600 and OpenAI's was not sent. Nothing else of any request changed when the
// layer moved under Pi.
//
// Another was made with the one count (4.86): each call's model carries the harness's count
// (`Model.estimate`: the connection's characters to a token, else `tokens.charsPerToken`, where pi-ai
// counted at its own 3.5), so pi-ai fits a reply's room to the request as the harness counts it. Four
// records were made again for it, `mistral` and the three of `compaction-run`: in each, the number of
// the reply's room moved on the requests whose room the window bounds, and no other byte of any
// request. When compaction switched onto Pi Durable's `CompactionTask` (4.86), the three
// `compaction-run` records updated the reply ceiling on requests 1 and 2 because the counted mock
// server now reports realistic output tokens for the tool calls so Pi Durable's `estimateContext`
// reflects the tool call's size; requests 0, 3 (save fork), 4 (summary), and 5 (post-compaction)
// remained byte-for-byte identical.
//
// Four of the records of a turn of calls answered every way a call is (4.84) were made again with the
// one count too, `tools-anthropic`, `tools-anthropic-capable`, `tools-openai` and `tools-google`: the
// run's ratio is learned on the characters the one count counts, so the door's line's size of an
// answer read 11 tokens where it read 12, in requests 1 to 11 of each, and no other byte of any
// request moved.
//
// Four cases set numbers of thinking tokens (`calls.thinkingBudgets`, and a connection's own over
// it) on a model that thinks to a number, on Anthropic's API and on Google's: each request carries the
// number as set, one under Anthropic's least among them. Every other case sets none, and its requests
// are as they were.
//
// The turns: the lead notes a line on its list (a tool call), then replies; then a second turn the
// same way, so that the second turn's requests stand on the first's (the cache's front). The prompt
// holds a system message at depth. Two cases play the two-step form, whose narrator continues a
// preset's prefill (Anthropic's own continuation, and DeepSeek's prefix path); one sends its tools as text, one sends headers of its own, one takes one tool call per answer.
// Sign-ins and keys are invented.
//
// The runs' cases hold the requests of each kind of run that moved onto a seat after the lead's
// (4.82): an agent started by `task` or by `delegate`, a judge, a tag check, a compaction's save
// and summary, and a helper a standing session's stretch starts by `task`, each on four kinds of
// connection. Their record was committed in `1f2626d`, made from the code of `bbbde18`, where the
// judge, the tag check and the compaction still ran on pi-agent-core's `Agent`; the stretch's
// helper's was committed in `38ebda3`, made from the code of `fbd7462`, once a standing session's
// records stamped the host's clock (before, its inbox's heading carried the machine's time), where
// the helper still ran on `Agent`. It is never made again for them.
//
// A fork a standing session's stretch asks for by `task` is held too, its record committed in
// `54afc49`, made from the code of `02dc0a5`, the first line where it answers: before, such a fork
// waited on its caller for good and sent no request, so no earlier request of it could exist. It is
// never made again either.
//
// A run compacted in the middle of its work is held too (4.86), on three kinds of connection: the call under the rule at the
// moment before compaction, the summary of the run's older calls, and the request with the summary in their place. Its
// record was made on the line where the harness still made room by a point of its own, before Pi's compaction takes the
// job, so that what moves when it does shows as the difference it is. No case's request may carry any of Pi Durable's own
// words for a compaction (`PI_WORDS`).
//
// Two cases hold the two other shapes that carry Anthropic's cache marks (4.88): OpenRouter's
// Anthropic models over chat completions in Anthropic's convention, and Bedrock's Claude, whose client
// is the AWS SDK's own, over HTTP/2 to a server of the test's that answers in Bedrock's event stream.
// Bedrock's record writes the server's address as `<server>` and the SDK's id of each call as
// `<invocation-id>`, checked to be one.
//
// Two records (`anthropic-prefill` and `deepseek-prefill`) shifted one counter digit when the session
// record moved onto Pi entries (4.90): Pi's `pi.assistant` entries use Pi's own entry ids instead of
// taking two ids from the test's `ids()` counter before `write_reply` names its narrator, so the
// tool result's narrator handle reads `id-6` where it read `id-8`, and no other byte of any request
// across all sixty-two cases moved.
//
// What a request carries of the machine it runs on (its platform, its architecture, the runtime's
// version, the system's release, which some clients put in their headers) is written in the record as
// a name in angle brackets, and the test checks it is the machine's own: the record holds across
// machines, and no byte of the request is passed over. To make the record again: `RPH_WIRE_RECORD=1 bun test
// test/harness/wire.test.ts`.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer, type ServerHttp2Stream } from "node:http2";
import { release } from "node:os";
import { join } from "node:path";
import type { Provider } from "@earendil-works/pi-ai";
import { amazonBedrockProvider } from "@earendil-works/pi-ai/providers/amazon-bedrock";
import type { ApprovalsPort, ConnectionInput, JsonObject, SwitchesPort } from "../../src/contract";
import { anthropicStream, anthropicTurn, chatStream, chunk } from "../model/support";
import { LEAD_FILE } from "../lead-file";
import { CHAT, type HostToolFixture, png, PROMPT, request, type Stage, stage, USER } from "./support";
import { bedrockRefusal, bedrockRefused, bedrockStreamed, type Step as Answer } from "./wire-answers";
import { callsOf, expectCachedStart } from "./cached-start";
import { holdsNoPiWords } from "./wire-record";

const RECORDS = join(import.meta.dir, "fixtures", "wire");
const RECORD = process.env.RPH_WIRE_RECORD === "1";

/** One request as its provider received it. */
interface Wired {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}

/** One answer: a tool call (`id`, its own id where the stream carries one the model gave: Gemini's, whose calls pi-ai otherwise names by the clock), one whose arguments are the text given as it is (not JSON, where `raw` is), or text. */
type Step = { call: string; args: JsonObject; id?: string } | { call: string; raw: string } | { text: string };

const REPLY = "<reply>The sea is grey and high.</reply>";

/** The lead's note on its list and its reply, the steps of one turn. */
const TURN: readonly Step[] = [{ call: "todo", args: { items: [{ text: "look at the sea", done: false }] } }, { text: REPLY }];

/** The two-step form: the lead hands the narrator a brief, the narrator goes on from the prefilled start, the lead releases it. */
const NARRATED: readonly Step[] = [{ call: "write_reply", args: { brief: "Wren says the boat has not come." } }, { text: " has not come, Wren says." }, { call: "reply_release", args: {} }, { text: "Released." }];

/** An answer as Anthropic's Messages API streams it. */
function anthropicAnswer(step: Step, n: number, input?: number, output = 5): string {
  const usage = input !== undefined ? { usage: { input, output } } : {};
  if (!("call" in step)) return anthropicStream(anthropicTurn({ text: step.text, ...usage }));
  const events = anthropicTurn({ tool: { id: `toolu_${n}`, name: step.call, input: "args" in step ? step.args : {} }, ...usage });
  // Arguments sent as text the model wrote that is not JSON: the stream's one piece of them is that text.
  if ("raw" in step) for (const event of events) if ((event.delta as { type?: string } | undefined)?.type === "input_json_delta") event.delta = { type: "input_json_delta", partial_json: step.raw };
  return anthropicStream(events);
}

/** An answer as a chat-completions server streams it (OpenAI-compatible, OpenRouter, DeepSeek, Groq, and Mistral's own). */
function chatAnswer(step: Step, n: number, input?: number, output = 3): string {
  const usage = input !== undefined ? [{ choices: [], usage: { prompt_tokens: input, completion_tokens: output, total_tokens: input + output } }] : [];
  if ("text" in step) return chatStream([chunk({ role: "assistant", content: step.text }), chunk({}, "stop"), ...usage]);
  return chatStream([chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call_${n}`, type: "function", function: { name: step.call, arguments: "raw" in step ? step.raw : JSON.stringify(step.args) } }] }), chunk({}, "tool_calls"), ...usage]);
}

/** An answer as OpenAI's Responses API streams it. */
function responsesAnswer(step: Step, n: number, input = 10, output = 3): string {
  const events: JsonObject[] = [{ type: "response.created", response: { id: `resp_${n}`, object: "response", status: "in_progress", output: [] } }];
  if ("text" in step) {
    const item = { type: "message", id: `msg_${n}`, role: "assistant", status: "completed", content: [{ type: "output_text", text: step.text, annotations: [] }] };
    events.push(
      { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
      { type: "response.output_text.delta", output_index: 0, content_index: 0, item_id: `msg_${n}`, delta: step.text },
      { type: "response.output_item.done", output_index: 0, item },
    );
  } else {
    const item = { type: "function_call", id: `fc_${n}`, call_id: `call_${n}`, name: step.call, arguments: "raw" in step ? step.raw : JSON.stringify(step.args), status: "completed" };
    events.push({ type: "response.output_item.added", output_index: 0, item: { ...item, arguments: "", status: "in_progress" } }, { type: "response.function_call_arguments.done", output_index: 0, item_id: `fc_${n}`, arguments: item.arguments }, { type: "response.output_item.done", output_index: 0, item });
  }
  events.push({ type: "response.completed", response: { id: `resp_${n}`, object: "response", status: "completed", output: [], usage: { input_tokens: input, output_tokens: output, total_tokens: input + output } } });
  return events.map((event) => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`).join("");
}

/** An answer as Google's Gemini API streams it. */
function geminiAnswer(step: Step, input = 10): string {
  // Gemini's calls carry their arguments as an object: no case sends it text that is not JSON.
  if ("raw" in step) throw new Error("Gemini's stream carries no arguments that are not JSON.");
  const part = "text" in step ? { text: step.text } : { functionCall: { name: step.call, args: step.args, ...(step.id !== undefined ? { id: step.id } : {}) } };
  return `data: ${JSON.stringify({ candidates: [{ content: { role: "model", parts: [part] }, finishReason: "STOP", index: 0 }], usageMetadata: { promptTokenCount: input, candidatesTokenCount: 3, totalTokenCount: input + 3 } })}\r\n\r\n`;
}

/**
 * A provider's server: each request kept as it came, and answered in the form its address speaks.
 * A request whose body holds the marker of one of `classes` (the first that matches) takes that
 * class's next step; any other takes the next of `steps`. A list run out answers with the reply.
 * `counted`: the tokens the server reports each request came to, as a provider counts them; absent, the fixed few.
 */
function server(steps: readonly Step[], classes: readonly StepClass[] = [], counted?: (body: string) => number): { fetch: typeof globalThis.fetch; wired: Wired[] } {
  const wired: Wired[] = [];
  const taken = new Map<StepClass | undefined, number>();
  const answer = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const sent = new Request(input, init);
    const body = sent.method === "GET" ? "" : await sent.text();
    wired.push({ url: sent.url, method: sent.method, headers: Object.fromEntries([...sent.headers].sort(([a], [b]) => a.localeCompare(b))), body });
    const n = wired.length;
    const owner = classes.find((one) => body.includes(one.marker));
    const at = taken.get(owner) ?? 0;
    taken.set(owner, at + 1);
    const step = (owner?.steps ?? steps)[at] ?? { text: REPLY };
    const reported = counted?.(body);
    const stepText = "text" in step ? step.text : "raw" in step ? step.raw : JSON.stringify(step.args);
    const outTokens = reported !== undefined ? Math.max(5, Math.ceil(stepText.length / 4)) : undefined;
    const text = sent.url.includes("/messages") ? anthropicAnswer(step, n, reported, outTokens) : sent.url.endsWith("/responses") ? responsesAnswer(step, n, reported, outTokens) : sent.url.includes(":streamGenerateContent") ? geminiAnswer(step, reported) : chatAnswer(step, n, reported, outTokens);
    return new Response(text, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  return { fetch: Object.assign(answer, { preconnect: (): void => undefined }), wired };
}

/** The steps of the requests whose body holds `marker`: another agent's than the turn's lead (a helper, a judge, a save). */
interface StepClass {
  marker: string;
  steps: readonly Step[];
}

/** What a request may carry of the machine it runs on, by the name the record writes it as. */
const MACHINE: readonly [string, string][] = [
  ["<runtime-version>", process.versions.bun ?? ""],
  ["<node-version>", process.version],
  ["<node-version>", process.version.replace(/^v/, "")],
  ["<platform>", process.platform],
  ["<arch>", process.arch],
  ["<os-release>", release()],
];

/** What of the machine a header's value names, written as its name: only within a header known to carry it, so no body byte is touched. */
const MACHINE_HEADERS: Readonly<Record<string, true>> = { "user-agent": true, "x-amz-user-agent": true, "x-stainless-os": true, "x-stainless-arch": true, "x-stainless-runtime": true, "x-stainless-runtime-version": true, "x-goog-api-client": true };

/** The OS's name as the Stainless clients write it. */
const STAINLESS_OS: Readonly<Record<string, string>> = { darwin: "MacOS", linux: "Linux", win32: "Windows" };

/** The form of the AWS SDK's id of a call, which it makes afresh for each. */
const INVOCATION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function onRecord(request: Wired): Wired {
  const headers = Object.fromEntries(
    Object.entries(request.headers).map(([name, value]) => {
      if (name === "amz-sdk-invocation-id") {
        expect(value).toMatch(INVOCATION);
        return [name, "<invocation-id>"];
      }
      if (!Object.hasOwn(MACHINE_HEADERS, name)) return [name, value];
      let named = name === "x-stainless-os" ? value.replace(STAINLESS_OS[process.platform] ?? process.platform, "<os>") : value;
      for (const [label, actual] of MACHINE) if (actual !== "") named = named.split(actual).join(label);
      return [name, named];
    }),
  );
  return { ...request, headers };
}

interface Case {
  name: string;
  connection: ConnectionInput;
  /** Its key, where it signs with one. */
  key?: string;
  /** A sign-in kept for its provider before the layer first reads the secrets. */
  signin?: { provider: "anthropic" | "openai"; access: string };
  /** Each turn's steps; two turns of a call and a reply when absent. */
  turns?: readonly (readonly Step[])[];
  /** The two-step form, with the drafted guidance, the lead RPE's (`author`), and the preset's prefilled start at the prompt's end. */
  prefill?: string;
  files?: Record<string, string>;
  /** The global config file. */
  config?: string;
  /** The turns' lead; `lead` when absent. */
  lead?: string;
  /** The steps of the other agents' requests, by a marker of their body. */
  classes?: readonly StepClass[];
  /** What is played after the turns (a compaction, a job), on the case's connection. */
  after?: (s: Stage, connection: string) => Promise<void>;
  /** How many requests are made, where more than the turns' steps. */
  requests?: number;
  /** The host gives each root session a database whatever the mode the file runs in: a standing session has its record there alone. */
  durable?: true;
  /** The window the user enters for the connection's model, in tokens, where the case needs a small one. */
  window?: number;
  /** The server reports each request at a token for every four characters of its body, as a provider counts, where the fixed few would make every count tiny. */
  counted?: true;
  /** The host's own tools, by name. */
  tools?: Record<string, HostToolFixture>;
  /** The player's settings by lane and his word. */
  approvals?: ApprovalsPort;
  /** The host's switches. */
  switches?: SwitchesPort;
  /** Bedrock's: its client, the AWS SDK's own, reaches an HTTP/2 server of the test's, answered in Bedrock's event stream. */
  bedrock?: true;
}

// The agents of the cases that hold each kind of run this patch moves onto a seat (4.82): an agent
// started by `task` or by `delegate`, a judge of a `question:` rule, a tag check, a compaction's
// save and summary, and a standing session's stretch's helper. Each is played on four kinds of connection, one of each
// way a request is written (Anthropic's Messages, OpenAI's Responses, a chat-completions server's
// through OpenRouter, Google's Gemini): what a run's path hands the provider (its session, its
// effort, its identity, its messages) reaches the wire through those writers alone. The kinds the
// lead's cases add over these write the same bodies with another sign-in, address or listing.
const CHIEF = (tools: string) => `---\nname: chief\ndescription: Fixture lead of the wire's runs.\nmodel: default\ntools: [${tools}]\ngiven:\n  - prompt:*\n  - briefing\n---\nFixture chief: you run the turn and answer between <reply> and </reply>.\n`;
const SCRIBE = "---\nname: scribe\ndescription: Fixture reader of logs.\nmodel: default\ntools: []\n---\nFixture scribe: read what you are handed.\n";
const GM = "---\nname: gm\ndescription: Fixture keeper of the harbour's log.\nmodel: default\nstanding: true\ntools: [task]\n---\nFixture GM: rule on what you are asked.\n";
const GM_STEPS: StepClass = { marker: "Fixture GM: rule on what you are asked.", steps: [{ call: "task", args: { agent: "scribe", pieces: [{ brief: "Fixture brief: read the log." }] } }, { text: "Fixture ruling: the log is kept." }] };
const SCRIBE_SAYS: StepClass = { marker: "Fixture scribe: read what you are handed.", steps: [{ text: "The log is kept." }] };
// The GM and its fork share its definition's words: their requests take these steps in the order they come (the GM's call, its fork's answer, the GM's ruling).
const GM_FORKS: StepClass = { marker: "Fixture GM: rule on what you are asked.", steps: [{ call: "task", args: { pieces: [{ brief: "Fixture brief: weigh the log.", fork: true }] } }, { text: "Fixture fork: the log is kept." }, { text: "Fixture ruling: the log is kept." }] };
const QUESTION = "Does it promise a reward?";
const JUDGED = `---\ndescription: Fixture - a reward promised.\nagents: [chief]\nscope: [text]\nquestion: ${QUESTION}\ninterrupt: always\n---\nFixture rule: no reward is promised here.\n`;
const SAVE_TEXT = "Fixture save rule: record what should last, then say you are done.";
const SAVE = `---\ndescription: Fixture - the lead's call before a compaction.\nagents: [lead]\nat: before-compaction\nrepeat: always\n---\n${SAVE_TEXT}\n`;
const TAG_TURNS = "---\ndescription: Fixture turns of a tag check.\nformat: lines\n---\nask: Fixture ask: keep the tags.\nfirst: Fixture turn: the boat is late.\n";
// A run compacted in the middle of its work (4.86): the chief notes three long lines on its list, its fourth request
// past its model's window less the reserve, so its call under the rule at the moment before compaction is made, then the
// summary of its older calls, then that request with the summary in their place. Recorded on the line before Pi's
// compaction takes the job, so that what moves when it does shows as the difference it is.
const LONG_NOTE = "Fixture note: the harbour wall has a crack below the third bollard, the tide gauge reads high, the keeper wants a mason. ".repeat(40);
const NOTED: Step = { call: "todo", args: { items: [{ text: LONG_NOTE, done: false }] } };
const CHIEF_SAVE = SAVE.replace("agents: [lead]", "agents: [chief]");
const SUMMARY_SAYS: StepClass = { marker: "Write what this session must still have", steps: [{ text: "Fixture summary: three notes on the harbour wall were made." }] };

/** The runs' cases, each played on every kind of `RUN_KINDS` it does not leave out. */
const RUN_CASES: { name: string; run: Omit<Case, "name" | "connection" | "key">; without?: readonly string[] }[] = [
  { name: "task", run: { lead: "chief", files: { ".agents/chief.md": CHIEF("task"), ".agents/scribe.md": SCRIBE }, turns: [[{ call: "task", args: { agent: "scribe", pieces: [{ brief: "Fixture brief: read the log." }] } }, { text: REPLY }]], classes: [SCRIBE_SAYS], requests: 3 } },
  { name: "delegate", run: { lead: "chief", files: { ".agents/chief.md": CHIEF("delegate"), ".agents/scribe.md": SCRIBE }, turns: [[{ call: "delegate", args: { agent: "scribe", brief: "Fixture brief: read the log." } }, { text: REPLY }]], classes: [SCRIBE_SAYS], requests: 3 } },
  { name: "judge", run: { lead: "chief", files: { ".agents/chief.md": CHIEF("todo"), ".rules/fixture-reward.md": JUDGED }, turns: [[{ text: "<reply>A reward awaits whoever climbs.</reply>" }]], classes: [{ marker: QUESTION, steps: [{ text: "No." }] }], requests: 2 } },
  {
    name: "tag-check",
    run: {
      files: { ".prompts/tag-check.md": TAG_TURNS },
      config: "reply:\n  check:\n    turns: 1\n",
      turns: [],
      requests: 1,
      after: async (s, connection) => {
        const view = await s.harness.jobs.tagCheck(USER, connection);
        if (!("id" in view)) throw new Error(`The tag check was refused: ${JSON.stringify(view)}`);
        await s.trace.seen(() => s.trace.of("job").some((record) => record.event.job.id === view.id && record.event.job.state === "done"));
      },
    },
  },
  {
    name: "compaction",
    run: {
      files: { ".rules/fixture-save.md": SAVE },
      config: "compaction:\n  keepTurns: 2\n",
      turns: [TURN, TURN, TURN],
      classes: [{ marker: SAVE_TEXT, steps: [{ text: "Saved." }] }],
      requests: 9,
      // Asked for, the compaction is made at the start of the session's next turn: the lead's save, the summary, then the turn's own call.
      after: async (s) => {
        await s.harness.sessions!.compact({ user: USER, chat: CHAT, session: "s1" });
        expect((await s.turn(request("t4", { lead: "lead", carry: "continuing", parent: "t3" }))).outcome.status).toBe("released");
      },
    },
  },
  {
    name: "compaction-run",
    // Not on Gemini: its calls take their ids from the process's clock and a count of the process, and the answer of the
    // third call, cut to the room left in the window, names the file it is kept in after that id, so its bytes move between runs.
    without: ["google"],
    run: {
      lead: "chief",
      files: { ".agents/chief.md": CHIEF("todo"), ".rules/fixture-save.md": CHIEF_SAVE },
      config: "compaction:\n  reserveTokens: 2000\n  keepRecentTokens: 1000\n",
      window: 6_500,
      counted: true,
      turns: [[NOTED, NOTED, NOTED, { text: REPLY }]],
      classes: [{ marker: SAVE_TEXT, steps: [{ text: "Saved." }] }, SUMMARY_SAYS],
      requests: 6,
    },
  },
  // The lead says to the GM, which stands, and waits; the GM's stretch starts a scribe by `task`, which answers it.
  {
    name: "stretch-helper",
    run: {
      lead: "chief",
      durable: true,
      files: { ".agents/chief.md": CHIEF("say"), ".agents/gm.md": GM, ".agents/scribe.md": SCRIBE },
      turns: [[{ call: "say", args: { to: "@gm", text: "Fixture words: is the log kept?", wait: true } }, { text: REPLY }]],
      classes: [SCRIBE_SAYS, GM_STEPS],
      requests: 5,
    },
  },
  // The same, the GM's stretch asking for a fork of itself instead.
  {
    name: "stretch-fork",
    run: {
      lead: "chief",
      durable: true,
      files: { ".agents/chief.md": CHIEF("say"), ".agents/gm.md": GM },
      turns: [[{ call: "say", args: { to: "@gm", text: "Fixture words: is the log kept?", wait: true } }, { text: REPLY }]],
      classes: [GM_FORKS],
      requests: 5,
    },
  },
];

/** The kinds of connection the runs' cases are played on. */
const RUN_KINDS: readonly Pick<Case, "name" | "connection" | "key">[] = [
  { name: "anthropic", connection: { name: "Anthropic", provider: "anthropic", auth: "key", model: "claude-sonnet-4-6" }, key: "sk-ant-api03-wire-0123456789abcdefghij" },
  { name: "openai", connection: { name: "OpenAI", provider: "openai", auth: "key", model: "gpt-4.1" }, key: "sk-wire-0123456789abcdefghij" },
  { name: "openrouter-completions", connection: { name: "OpenRouter flash", provider: "openrouter", auth: "key", model: "~deepseek/deepseek-flash-latest" }, key: "sk-wire-0123456789abcdefghij" },
  { name: "google", connection: { name: "Gemini", provider: "google", auth: "key", model: "gemini-2.5-flash" }, key: "sk-wire-0123456789abcdefghij" },
];

const KEY = "sk-wire-0123456789abcdefghij";
const LEAD_AS_TEXT = LEAD_FILE.replace("effort: max\n", "effort: max\ntools_as: text\n");

const CASES: readonly Case[] = [
  { name: "anthropic", connection: { name: "Anthropic", provider: "anthropic", auth: "key", model: "claude-sonnet-4-6" }, key: "sk-ant-api03-wire-0123456789abcdefghij" },
  { name: "anthropic-signin", connection: { name: "Anthropic sign-in", provider: "anthropic", auth: "signin", model: "claude-sonnet-4-6" }, signin: { provider: "anthropic", access: "sk-ant-oat01-wire-0123456789abcdefghij" } },
  { name: "anthropic-compatible", connection: { name: "Claude proxy", provider: "anthropic-compatible", auth: "key", baseUrl: "http://127.0.0.1:8081", model: "claude-haiku-4-5" }, key: KEY },
  { name: "openai", connection: { name: "OpenAI", provider: "openai", auth: "key", model: "gpt-4.1" }, key: KEY },
  { name: "openai-signin", connection: { name: "OpenAI sign-in", provider: "openai", auth: "signin", model: "gpt-4.1" }, signin: { provider: "openai", access: "wire-chatgpt-access-0123456789" } },
  { name: "google", connection: { name: "Gemini", provider: "google", auth: "key", model: "gemini-2.5-flash" }, key: KEY },
  { name: "openrouter-messages", connection: { name: "OpenRouter", provider: "openrouter", auth: "key", model: "anthropic/claude-fable-5" }, key: KEY },
  { name: "openrouter-completions", connection: { name: "OpenRouter flash", provider: "openrouter", auth: "key", model: "~deepseek/deepseek-flash-latest" }, key: KEY },
  { name: "deepseek-prefill", connection: { name: "DeepSeek", provider: "deepseek", auth: "key", model: "deepseek-v4-pro" }, key: KEY, prefill: "The boat", turns: [NARRATED] },
  { name: "anthropic-prefill", connection: { name: "Anthropic", provider: "anthropic", auth: "key", model: "claude-sonnet-4-6" }, key: "sk-ant-api03-wire-0123456789abcdefghij", prefill: "The boat", turns: [NARRATED] },
  { name: "deepseek-flash", connection: { name: "DeepSeek flash", provider: "deepseek", auth: "key", model: "deepseek-flash" }, key: KEY },
  { name: "xai", connection: { name: "xAI", provider: "xai", auth: "key", model: "grok-4.3" }, key: KEY },
  { name: "groq-serial", connection: { name: "Groq", provider: "groq", auth: "key", model: "openai/gpt-oss-20b", serialTools: true }, key: KEY },
  { name: "mistral", connection: { name: "Mistral", provider: "mistral", auth: "key", model: "ministral-14b-latest" }, key: KEY },
  { name: "compatible-completions-headers", connection: { name: "Harbour", provider: "openai-compatible", auth: "none", baseUrl: "http://127.0.0.1:8080/v1", model: "fixture-model", headers: { "x-gateway-token": "wire-gateway-0123456789" } } },
  { name: "compatible-responses", connection: { name: "Harbour responses", provider: "openai-compatible", auth: "key", baseUrl: "http://127.0.0.1:8082/v1", api: "openai-responses", model: "fixture-model" }, key: KEY },
  { name: "anthropic-budget", connection: { name: "Anthropic", provider: "anthropic", auth: "key", model: "claude-haiku-4-5" }, key: "sk-ant-api03-wire-0123456789abcdefghij", config: "calls:\n  thinkingBudgets:\n    high: 6000\n" },
  { name: "anthropic-budget-connection", connection: { name: "Anthropic", provider: "anthropic", auth: "key", model: "claude-haiku-4-5" }, key: "sk-ant-api03-wire-0123456789abcdefghij", config: "calls:\n  thinkingBudgets:\n    high: 6000\nconnections:\n  Anthropic:\n    thinkingBudgets:\n      high: 900\n" },
  { name: "google-budget", connection: { name: "Gemini", provider: "google", auth: "key", model: "gemini-2.5-flash" }, key: KEY, config: "calls:\n  thinkingBudgets:\n    high: 3000\n" },
  { name: "google-budget-connection", connection: { name: "Gemini", provider: "google", auth: "key", model: "gemini-2.5-flash" }, key: KEY, config: "calls:\n  thinkingBudgets:\n    high: 3000\nconnections:\n  Gemini:\n    thinkingBudgets:\n      high: 700\n" },
  { name: "openrouter-anthropic-completions", connection: { name: "OpenRouter Claude", provider: "openrouter", auth: "key", model: "anthropic/claude-sonnet-5:batch" }, key: KEY },
  { name: "bedrock", connection: { name: "Bedrock", provider: "amazon-bedrock", auth: "key", model: "anthropic.claude-haiku-4-5-20251001-v1:0" }, key: "bedrock-api-key-wire-0123456789", bedrock: true },
  { name: "compatible-tools-as-text", connection: { name: "Harbour text", provider: "openai-compatible", auth: "none", baseUrl: "http://127.0.0.1:8083/v1", model: "fixture-model" }, turns: [[{ text: REPLY }]], files: { ".agents/lead.md": LEAD_AS_TEXT } },
];

/** Each run's case on each kind of connection, its record `fixtures/wire/<run>-<kind>.json`. */
const RUN_ON: readonly { run: string; c: Case }[] = RUN_CASES.flatMap(({ name, run, without }) => RUN_KINDS.filter((kind) => !(without ?? []).includes(kind.name)).map((kind) => ({ run: name, c: { ...run, ...kind, name: `${name}-${kind.name}` } })));

// The calls' cases (4.84): what a request carries of a lead's calls and of how each was answered,
// held as every other case is before the tools move onto Pi's own (each a tool of Pi's, the gate in
// Pi's hooks), so that the move shows here as the difference it is. One turn, one call an answer:
// a reading tool's answer past its door; arguments that do not fit; a tool the lead does not hold;
// a call a rule on its arguments holds; a write the player declines; a tool that calls out,
// switched off; a write whose answer is cut to the owner's bound; a search and the tool it found,
// called through `tool_use`; the found tool called by its own name; an answer with a picture
// wider than any model takes. Then the reply. Played on one connection of each way a request is
// written, on DeepSeek (whose models take no tool added in the middle of a conversation), and on
// an Anthropic model that takes one (`tools-anthropic-capable`), whose record is expected to
// change where the found tool becomes the lead's own. Their record was made from the code of
// `99b9065`, the line before the move. The cases of arguments that are not JSON are played where a
// stream can carry such text (Anthropic's, a chat-completions server's).

const WARDEN = "---\nname: warden\ndescription: Fixture keeper of the light.\nmodel: default\ntools: [tide_table, ledger_open, bell_toll, dice_roll, log_write, lamp_photo, todo, tool_search, tool_use]\ngiven:\n  - prompt:*\n---\nFixture warden: you keep the light and answer between <reply> and </reply>.\n";
const NIGHT = "---\ndescription: Fixture - the bell is not tolled at night.\nagents: all\nscope: [arguments:bell_toll]\ncondition: night\nhold: true\n---\nFixture rule: the bell stays silent at night.\n";
const TIDES = Array.from({ length: 60 }, (_, at) => `Tide line ${at + 1}: high water at ${(at % 12) + 1} o'clock, low water six hours on, the bar covered by four feet.`).join("\n");
const LOG = Array.from({ length: 30 }, (_, at) => `Log entry ${at + 1}: the watch was kept, the lamp trimmed and the glass cleaned twice before dawn.`).join("\n");
/** The host's tools of the calls' cases. */
const HARBOUR: Record<string, HostToolFixture> = {
  tide_table: { tier: "read", family: "tides", reading: true, description: "Fixture: gives the tide table for a day.", parameters: { properties: { day: { type: "integer" } }, required: ["day"] }, run: async () => ({ content: [{ type: "text", text: TIDES }] }) },
  ledger_open: { tier: "write", lane: "engine", family: "money", description: "Fixture: opens a ledger for a holder.", parameters: { properties: { holder: { type: "string" } }, required: ["holder"] }, run: async () => ({ content: [{ type: "text", text: "Ledger opened." }] }) },
  bell_toll: { tier: "read", family: "bells", description: "Fixture: tolls the drowned bell.", parameters: { properties: { when: { type: "string" } }, required: ["when"] }, run: async () => ({ content: [{ type: "text", text: "The bell tolls." }] }) },
  dice_roll: { tier: "external", family: "dice", description: "Fixture: rolls dice on the dice tower.", parameters: { properties: { formula: { type: "string" } }, required: ["formula"] }, switchable: { kind: "mcp-server", name: "dice-tower", target: "dice-tower --stdio" }, run: async () => ({ content: [{ type: "text", text: "17" }] }) },
  log_write: { tier: "write", lane: "story", family: "log", description: "Fixture: writes the night's log and gives it back.", parameters: { properties: { text: { type: "string" } }, required: ["text"] }, run: async () => ({ content: [{ type: "text", text: LOG }] }) },
  lamp_photo: { tier: "read", family: "lamp", description: "Fixture: takes a picture of the lamp room.", run: async () => ({ content: [{ type: "text", text: "The lamp room." }, { type: "image", data: Buffer.from(png(2100, 1)).toString("base64"), mimeType: "image/png" }] }) },
  anchor_drop: { tier: "read", family: "harbour", description: "Fixture: says how deep the anchor would hold at a depth.", parameters: { properties: { depth: { type: "integer" } }, required: ["depth"] }, run: async () => ({ content: [{ type: "text", text: "It holds." }] }) },
};
/** The player's word: the ledger's lane waits for it, and he says no. */
const DECLINES: ApprovalsPort = {
  permission: async (_scope, lane) => (lane === "engine" ? "confirm" : "auto"),
  asked: async () => ({ go: false, reason: "Not tonight." }),
  settled: async () => undefined,
};
/** The host's switches: the dice tower is off. */
const TOWER_OFF: SwitchesPort = { state: async () => "off" };
/**
 * The owner's bound on what the model reads of one call; the tide table's own door; and an outline
 * short enough that the door's line comes within the bound. A door of real size never opens here:
 * the scripted servers say every request took about ten tokens, so the connection learns that a
 * token is some thousands of characters, and no answer comes to a hundred tokens by that count. The
 * door is set at none, so that the tide table's answer is past it whatever the ratio learned, and
 * its line is in the record.
 */
const BOUNDS = "results:\n  clipChars: 2000\n  doorOutlineLines: 3\n  door:\n    tide_table: 0\n";
const CALLS: readonly Step[] = [
  { call: "tide_table", args: { day: 3 }, id: "w-1" },
  { call: "tide_table", args: { day: "the third" }, id: "w-2" },
  { call: "compass_read", args: {}, id: "w-3" },
  { call: "bell_toll", args: { when: "at night" }, id: "w-4" },
  { call: "ledger_open", args: { holder: "Mira" }, id: "w-5" },
  { call: "dice_roll", args: { formula: "1d20" }, id: "w-6" },
  { call: "log_write", args: { text: "the watch" }, id: "w-7" },
  { call: "tool_search", args: { words: "anchor" }, id: "w-8" },
  { call: "tool_use", args: { name: "anchor_drop", args: { depth: 4 } }, id: "w-9" },
  { call: "anchor_drop", args: { depth: 4 }, id: "w-10" },
  { call: "lamp_photo", args: {}, id: "w-11" },
  { text: REPLY },
];
const UNPARSED: readonly Step[] = [{ call: "tide_table", raw: '{"day": 3,' }, { text: REPLY }];
const CALLS_RUN: Omit<Case, "name" | "connection" | "key"> = { lead: "warden", files: { ".agents/warden.md": WARDEN, ".rules/fixture-night.md": NIGHT }, config: BOUNDS, tools: HARBOUR, approvals: DECLINES, switches: TOWER_OFF };
const CALL_KINDS: readonly Pick<Case, "name" | "connection" | "key">[] = [
  ...RUN_KINDS,
  { name: "deepseek", connection: { name: "DeepSeek flash", provider: "deepseek", auth: "key", model: "deepseek-flash" }, key: KEY },
  { name: "anthropic-capable", connection: { name: "Anthropic", provider: "anthropic", auth: "key", model: "claude-sonnet-5-5" }, key: "sk-ant-api03-wire-0123456789abcdefghij" },
];
const CALL_CASES: readonly Case[] = [
  ...CALL_KINDS.map((kind) => ({ ...CALLS_RUN, ...kind, name: `tools-${kind.name}`, turns: [CALLS] })),
  ...CALL_KINDS.filter((kind) => kind.name === "anthropic" || kind.name === "openrouter-completions").map((kind) => ({ ...CALLS_RUN, ...kind, name: `tools-unparsed-${kind.name}`, turns: [UNPARSED] })),
];

let open: Stage | undefined;
const closing: (() => void)[] = [];
const realFetch = globalThis.fetch;
beforeEach(() => {
  globalThis.fetch = realFetch;
});
afterEach(async () => {
  globalThis.fetch = realFetch;
  await open?.close();
  open = undefined;
  for (const close of closing.splice(0)) close();
});

/** Bedrock's server: HTTP/2, each request kept as it came (its address as `<server>`), answered in Bedrock's event stream with the next of `steps`; and pi-ai's Bedrock provider with its models at the server's address. */
async function bedrockServer(steps: readonly Step[]): Promise<{ wired: Wired[]; provider: Provider }> {
  const wired: Wired[] = [];
  const h2 = createServer();
  h2.on("stream", (stream: ServerHttp2Stream, headers) => {
    let body = "";
    stream.on("data", (chunk: Buffer) => {
      body += chunk.toString("utf8");
    });
    stream.on("end", () => {
      const named = Object.entries(headers).flatMap(([name, value]) => (name.startsWith(":") ? [] : [[name, String(value)] as const]));
      wired.push({ url: `<server>${String(headers[":path"])}`, method: String(headers[":method"]), headers: Object.fromEntries(named.sort(([a], [b]) => a.localeCompare(b))), body });
      // A request Bedrock's Converse refuses by its rules is refused here as it would be.
      const refused = bedrockRefused(body);
      if (refused !== undefined) {
        const refusal = bedrockRefusal(refused);
        stream.respond({ ":status": refusal.status, ...refusal.headers });
        stream.end(refusal.body);
        return;
      }
      stream.respond({ ":status": 200, "content-type": "application/vnd.amazon.eventstream" });
      // Its turns are a call and a reply: no step of a raw answer or an id of its own.
      stream.end(Buffer.from(bedrockStreamed((steps[wired.length - 1] ?? { text: REPLY }) as Answer, wired.length)));
    });
  });
  await new Promise<void>((listening) => h2.listen(0, "127.0.0.1", () => listening()));
  closing.push(() => h2.close());
  const address = `http://127.0.0.1:${(h2.address() as { port: number }).port}`;
  const real = amazonBedrockProvider();
  return { wired, provider: { ...real, getModels: () => real.getModels().map((model) => ({ ...model, baseUrl: address })) } };
}

/** Plays the case's turns on its one connection, then what follows them, and gives every request its server received. */
async function played(c: Case): Promise<Wired[]> {
  const turns = c.turns ?? [TURN, TURN];
  const { fetch, wired } = server(turns.flat(), c.classes, c.counted === true ? (body) => Math.ceil(body.length / 4) : undefined);
  const bedrock = c.bedrock === true ? await bedrockServer(turns.flat()) : undefined;
  const sent = bedrock?.wired ?? wired;
  // Every client goes out through the layer's own fetch: the process's own refuses, so a request that went another way fails the case.
  globalThis.fetch = Object.assign(
    async (): Promise<Response> => {
      throw new Error("A request went out through the process's own fetch.");
    },
    { preconnect: (): void => undefined },
  );
  const s = (open = await stage({ fetch, ...(bedrock !== undefined ? { providers: [bedrock.provider] } : {}), answers: [], ...(c.durable === true ? { durable: true } : {}), ...(c.prefill !== undefined ? { drafted: true } : {}), ...(c.files !== undefined ? { files: c.files } : {}), ...(c.config !== undefined ? { config: c.config } : {}), ...(c.tools !== undefined ? { tools: c.tools } : {}), ...(c.approvals !== undefined ? { approvals: c.approvals } : {}), ...(c.switches !== undefined ? { switches: c.switches } : {}) }));
  if (c.signin !== undefined) await s.env.models.saveSecrets({ user: USER }, { v: 1, keys: {}, signins: { [c.signin.provider]: { type: "oauth", access: c.signin.access, refresh: "wire-refresh", expires: 4_102_444_800_000 } } });
  const saved = await s.harness.models.save(USER, c.window !== undefined ? { ...c.connection, limits: { [c.connection.model ?? ""]: { contextWindow: c.window } } } : c.connection, c.key);
  await s.harness.models.setDefault(USER, saved.id);
  let parent: string | undefined;
  const ids: string[] = [];
  for (const [at] of turns.entries()) {
    const id = `t${at + 1}`;
    ids.push(id);
    const asked = c.prefill !== undefined ? request(id, { prefill: c.prefill, prompt: [...PROMPT, { role: "assistant", content: c.prefill }] }) : request(id, { lead: c.lead ?? "lead", carry: "continuing", ...(parent !== undefined ? { parent } : {}) });
    const outcome = (await s.turn(asked)).outcome;
    expect(outcome.status).toBe("released");
    parent = id;
  }
  await c.after?.(s, saved.id);
  expect(sent.length).toBe(c.requests ?? turns.flat().length);
  for (const record of s.trace.records) {
    if (record.event.kind === "run_started" && record.event.run === "turn" && record.scope.turn !== undefined && !ids.includes(record.scope.turn)) ids.push(record.scope.turn);
  }
  const fronts = ids.map((_, at) => (at === 0 ? undefined : String(PROMPT.at(-1)!.content)));
  const reads = ids.map((_, at) => (at === 0 ? undefined : String(PROMPT.at(-2)!.content)));
  expectCachedStart({ requests: sent, calls: callsOf(s.trace.records, ids), fronts, reads });
  return sent.map(onRecord);
}

/** The case played, held to its record byte for byte. `again`: `RPH_WIRE_RECORD=1` makes its record again; else only a record that is not there yet is made. */
async function held(c: Case, again: boolean): Promise<void> {
  const wired = await played(c);
  holdsNoPiWords(wired);
  const file = join(RECORDS, `${c.name}.json`);
  const text = `${JSON.stringify(wired, null, 2)}\n`;
  if (RECORD && (again || !existsSync(file))) {
    await mkdir(RECORDS, { recursive: true });
    await writeFile(file, text, "utf8");
  }
  expect(existsSync(file)).toBe(true);
  const kept = JSON.parse(await readFile(file, "utf8")) as Wired[];
  expect(wired.length).toBe(kept.length);
  for (const [at, request] of wired.entries()) {
    const was = kept[at];
    expect(request.url).toBe(was?.url ?? "");
    expect(request.method).toBe(was?.method ?? "");
    expect(request.headers).toEqual(was?.headers ?? {});
    // The body as text, so that a byte that moved shows as well as one that changed.
    expect(request.body).toBe(was?.body ?? "");
  }
}

for (const c of CASES) {
  test(`the requests of two scripted turns on a connection of ${c.name} are, byte for byte, the record's`, () => held(c, true));
}

// A run's record is made once, at the line before its run moved: never again.
for (const { run, c } of RUN_ON) {
  test(`the requests of a turn whose ${run} runs, on a connection of ${c.name.slice(run.length + 1)}, are, byte for byte, the record's`, () => held(c, false));
}

// A call's record is made once, at the line before the tools moved onto Pi's own: never again but
// where its commit says the move changes it on purpose.
for (const c of CALL_CASES) {
  test(`the requests of a turn of calls answered every way a call is, on a connection of ${c.name.slice("tools-".length)}, are, byte for byte, the record's`, () => held(c, false));
}
