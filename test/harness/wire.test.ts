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
// What a request carries of the machine it runs on (its platform, its architecture, the runtime's
// version, which some clients put in their headers) is written in the record as a name in angle
// brackets, and the test checks it is the machine's own: the record holds across machines, and no
// byte of the request is passed over. To make the record again: `RPH_WIRE_RECORD=1 bun test
// test/harness/wire.test.ts`.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ConnectionInput, JsonObject } from "../../src/contract";
import { anthropicStream, anthropicTurn, chatStream, chunk } from "../model/support";
import { LEAD_FILE } from "../lead-file";
import { PROMPT, request, type Stage, stage, USER } from "./support";

const RECORDS = join(import.meta.dir, "fixtures", "wire");
const RECORD = process.env.RPH_WIRE_RECORD === "1";

/** One request as its provider received it. */
interface Wired {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}

/** One answer: a tool call, or text. */
type Step = { call: string; args: JsonObject } | { text: string };

const REPLY = "<reply>The sea is grey and high.</reply>";

/** The lead's note on its list and its reply, the steps of one turn. */
const TURN: readonly Step[] = [{ call: "todo", args: { items: [{ text: "look at the sea", done: false }] } }, { text: REPLY }];

/** The two-step form: the lead hands the narrator a brief, the narrator goes on from the prefilled start, the lead releases it. */
const NARRATED: readonly Step[] = [{ call: "write_reply", args: { brief: "Wren says the boat has not come." } }, { text: " has not come, Wren says." }, { call: "reply_release", args: {} }, { text: "Released." }];

/** An answer as Anthropic's Messages API streams it. */
function anthropicAnswer(step: Step, n: number): string {
  return anthropicStream(anthropicTurn("call" in step ? { tool: { id: `toolu_${n}`, name: step.call, input: step.args } } : { text: step.text }));
}

/** An answer as a chat-completions server streams it (OpenAI-compatible, OpenRouter, DeepSeek, Groq, and Mistral's own). */
function chatAnswer(step: Step, n: number): string {
  if ("text" in step) return chatStream([chunk({ role: "assistant", content: step.text }), chunk({}, "stop")]);
  return chatStream([chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call_${n}`, type: "function", function: { name: step.call, arguments: JSON.stringify(step.args) } }] }), chunk({}, "tool_calls")]);
}

/** An answer as OpenAI's Responses API streams it. */
function responsesAnswer(step: Step, n: number): string {
  const events: JsonObject[] = [{ type: "response.created", response: { id: `resp_${n}`, object: "response", status: "in_progress", output: [] } }];
  if ("text" in step) {
    const item = { type: "message", id: `msg_${n}`, role: "assistant", status: "completed", content: [{ type: "output_text", text: step.text, annotations: [] }] };
    events.push(
      { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
      { type: "response.output_text.delta", output_index: 0, content_index: 0, item_id: `msg_${n}`, delta: step.text },
      { type: "response.output_item.done", output_index: 0, item },
    );
  } else {
    const item = { type: "function_call", id: `fc_${n}`, call_id: `call_${n}`, name: step.call, arguments: JSON.stringify(step.args), status: "completed" };
    events.push({ type: "response.output_item.added", output_index: 0, item: { ...item, arguments: "", status: "in_progress" } }, { type: "response.function_call_arguments.done", output_index: 0, item_id: `fc_${n}`, arguments: item.arguments }, { type: "response.output_item.done", output_index: 0, item });
  }
  events.push({ type: "response.completed", response: { id: `resp_${n}`, object: "response", status: "completed", output: [], usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 } } });
  return events.map((event) => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`).join("");
}

/** An answer as Google's Gemini API streams it. */
function geminiAnswer(step: Step): string {
  const part = "text" in step ? { text: step.text } : { functionCall: { name: step.call, args: step.args } };
  return `data: ${JSON.stringify({ candidates: [{ content: { role: "model", parts: [part] }, finishReason: "STOP", index: 0 }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 3, totalTokenCount: 13 } })}\r\n\r\n`;
}

/** A provider's server: each request kept as it came, and answered with the next step, in the form its address speaks. */
function server(steps: readonly Step[]): { fetch: typeof globalThis.fetch; wired: Wired[] } {
  const wired: Wired[] = [];
  const answer = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const sent = new Request(input, init);
    const body = sent.method === "GET" ? "" : await sent.text();
    wired.push({ url: sent.url, method: sent.method, headers: Object.fromEntries([...sent.headers].sort(([a], [b]) => a.localeCompare(b))), body });
    const n = wired.length;
    const step = steps[n - 1] ?? { text: REPLY };
    const text = sent.url.includes("/messages") ? anthropicAnswer(step, n) : sent.url.endsWith("/responses") ? responsesAnswer(step, n) : sent.url.includes(":streamGenerateContent") ? geminiAnswer(step) : chatAnswer(step, n);
    return new Response(text, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  return { fetch: Object.assign(answer, { preconnect: (): void => undefined }), wired };
}

/** What a request may carry of the machine it runs on, by the name the record writes it as. */
const MACHINE: readonly [string, string][] = [
  ["<runtime-version>", process.versions.bun ?? ""],
  ["<node-version>", process.version],
  ["<node-version>", process.version.replace(/^v/, "")],
  ["<platform>", process.platform],
  ["<arch>", process.arch],
];

/** What of the machine a header's value names, written as its name: only within a header known to carry it, so no body byte is touched. */
const MACHINE_HEADERS: Readonly<Record<string, true>> = { "user-agent": true, "x-stainless-os": true, "x-stainless-arch": true, "x-stainless-runtime": true, "x-stainless-runtime-version": true, "x-goog-api-client": true };

/** The OS's name as the Stainless clients write it. */
const STAINLESS_OS: Readonly<Record<string, string>> = { darwin: "MacOS", linux: "Linux", win32: "Windows" };

function onRecord(request: Wired): Wired {
  const headers = Object.fromEntries(
    Object.entries(request.headers).map(([name, value]) => {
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
}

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
  { name: "compatible-tools-as-text", connection: { name: "Harbour text", provider: "openai-compatible", auth: "none", baseUrl: "http://127.0.0.1:8083/v1", model: "fixture-model" }, turns: [[{ text: REPLY }]], files: { ".agents/lead.md": LEAD_AS_TEXT } },
];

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

/** Plays the case's turns on its one connection and gives every request its server received. */
async function played(c: Case): Promise<Wired[]> {
  const turns = c.turns ?? [TURN, TURN];
  const { fetch, wired } = server(turns.flat());
  // Every client goes out through the layer's own fetch: the process's own refuses, so a request that went another way fails the case.
  globalThis.fetch = Object.assign(
    async (): Promise<Response> => {
      throw new Error("A request went out through the process's own fetch.");
    },
    { preconnect: (): void => undefined },
  );
  const s = (open = await stage({ fetch, answers: [], ...(c.prefill !== undefined ? { drafted: true } : {}), ...(c.files !== undefined ? { files: c.files } : {}), ...(c.config !== undefined ? { config: c.config } : {}) }));
  if (c.signin !== undefined) await s.env.models.saveSecrets({ user: USER }, { v: 1, keys: {}, signins: { [c.signin.provider]: { type: "oauth", access: c.signin.access, refresh: "wire-refresh", expires: 4_102_444_800_000 } } });
  const saved = await s.harness.models.save(USER, c.connection, c.key);
  await s.harness.models.setDefault(USER, saved.id);
  let parent: string | undefined;
  for (const [at] of turns.entries()) {
    const id = `t${at + 1}`;
    const asked = c.prefill !== undefined ? request(id, { prefill: c.prefill, prompt: [...PROMPT, { role: "assistant", content: c.prefill }] }) : request(id, { lead: "lead", carry: "continuing", ...(parent !== undefined ? { parent } : {}) });
    const outcome = (await s.turn(asked)).outcome;
    expect(outcome.status).toBe("released");
    parent = id;
  }
  expect(wired.length).toBe(turns.flat().length);
  return wired.map(onRecord);
}

for (const c of CASES) {
  test(`the requests of two scripted turns on a connection of ${c.name} are, byte for byte, the record's`, async () => {
    const wired = await played(c);
    const file = join(RECORDS, `${c.name}.json`);
    const text = `${JSON.stringify(wired, null, 2)}\n`;
    if (RECORD) {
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
  });
}
