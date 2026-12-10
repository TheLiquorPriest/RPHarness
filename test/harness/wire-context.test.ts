// What a provider receives (the wire), byte for byte, when an agent changes what its requests carry:
// a lead that holds `window` lets go of a call's result, of a stretch of its own work, of an item
// given by name, of a section of the briefing and of what its session carries, and brings each back;
// hands off; is rescued from a request refused as too long; brings back an item given at hand; and
// plays a second turn after a file of its opening changed. Each case is played on four kinds of
// connection, one for each way a request is written (Anthropic's Messages, OpenAI's Responses, a
// chat-completions server's through OpenRouter, Google's Gemini), and every request is held to the
// record beside this file (`fixtures/wire-context/<case>-<kind>.json`). The records were made on the
// line before an agent's context moved onto Pi's (4.88), so a request laid from Pi's record shows as
// the difference it is, where it is one. To make the records again:
// `RPH_WIRE_RECORD=1 bun test test/harness/wire-context.test.ts`. Keys and words are invented.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ConnectionInput, ContextBlock, JsonObject } from "../../src/contract";
import { type Api, apiOf, idOf, type Step, streamed } from "./wire-answers";
import { heldToRecord, onRecord, type Wired, wired as kept } from "./wire-record";
import { request, type Stage, stage, USER, PROMPT } from "./support";
import { callsOf, expectCachedStart } from "./cached-start";

const RECORDS = join(import.meta.dir, "fixtures", "wire-context");

const REPLY = "<reply>The sea is grey and high.</reply>";
const PLACE = "chats/wren-hale/lighthouse/persistent-workspace/";
const LOG = `Fixture log: ${"the lamp was lit at dusk and trimmed at midnight; ".repeat(30)}`.trim();
const TIDES = `Fixture tides: ${"high water at six, low water at noon; ".repeat(30)}`.trim();
const NOTES = "Fixture notes: the supply boat is due on Thursday, weather allowing.";
const LEDGER = `Fixture ledger: ${"every ship that passed the rock, its flag and its hour; ".repeat(150)}`.trim();
const CHART = `Fixture chart: ${"the reef lies a cable east of the rock; ".repeat(20)}`.trim();
const SCENE: ContextBlock = { name: "scene", text: "Fixture scene: a gale from the west, rain by night." };
const BODY = "Fixture keeper: you keep the lighthouse's log and answer between <reply> and </reply>.";

/** The lead of every case: it holds `window` and a file tool, and is given an item by name and one at hand. */
function keeper(body: string): string {
  return `---\nname: keeper\ndescription: Fixture keeper of the light.\nmodel: default\ntools: [window, file_read]\ngiven:\n  - prompt:*\n  - session:carry\n  - briefing\n  - file:persistent-workspace/notes.md\n  - at-hand:file:persistent-workspace/chart.md\n---\n${body}\n`;
}

const FILES: Record<string, string> = {
  ".agents/keeper.md": keeper(BODY),
  [`${PLACE}log.md`]: `${LOG}\n`,
  [`${PLACE}tides.md`]: `${TIDES}\n`,
  [`${PLACE}notes.md`]: `${NOTES}\n`,
  [`${PLACE}chart.md`]: `${CHART}\n`,
  [`${PLACE}ledger.md`]: `${LEDGER}\n`,
};

const READ_LOG: Step = { call: "file_read", args: { path: "persistent-workspace/log.md" } };
const READ_TIDES: Step = { call: "file_read", args: { path: "persistent-workspace/tides.md" } };
/** A call of `window` asking `args`. */
const window = (args: JsonObject): Step => ({ call: "window", args });

/** A request turned away with its status and the provider's words. */
interface Refusal {
  status: number;
  type: string;
  words: string;
}

type Answer = Step | Refusal;

/** The words a provider refuses a request as too long in, as each API words them. */
function tooLong(api: Api): Refusal {
  if (api === "anthropic") return { status: 400, type: "invalid_request_error", words: "prompt is too long: 33037 tokens > 32000 maximum" };
  if (api === "gemini") return { status: 400, type: "INVALID_ARGUMENT", words: "The input token count (33037) exceeds the maximum number of tokens allowed (32000)." };
  return { status: 400, type: "invalid_request_error", words: "This model's maximum context length is 32000 tokens. However, your messages resulted in 33037 tokens." };
}

function refusalBody(api: Api, refusal: Refusal): string {
  if (api === "anthropic") return JSON.stringify({ type: "error", error: { type: refusal.type, message: refusal.words } });
  if (api === "gemini") return JSON.stringify({ error: { code: refusal.status, message: refusal.words, status: refusal.type } });
  return JSON.stringify({ error: { message: refusal.words, type: refusal.type } });
}

/** One case: each turn's answers, made for the API the case is played on (a step names an earlier call by the id it was given there). */
interface Case {
  name: string;
  turns: (api: Api) => readonly (readonly Answer[])[];
  /** The briefing's blocks of each turn. */
  briefing?: readonly ContextBlock[];
  /** Done between the turns, on the stage's files. */
  between?: (s: Stage) => Promise<void>;
  /** What makes the case the case it is, read from its requests. */
  check?: (requests: readonly Wired[], api: Api) => void;
}

/** What a body holds of `words`, as its JSON text writes them. */
function holds(request: Wired | undefined, words: string): boolean {
  return (request?.body ?? "").includes(JSON.stringify(words).slice(1, -1));
}

const CASES: readonly Case[] = [
  {
    name: "let-go-result",
    turns: (api) => [[READ_LOG, window({ let_go: [{ name: `call:${idOf(api, 1)}` }] }), window({ bring_back: [`call:${idOf(api, 1)}`] }), { text: REPLY }]],
    check: ([, read, letGo, back]) => {
      expect(holds(read, LOG)).toBe(true);
      expect(holds(letGo, LOG)).toBe(false);
      expect(holds(back, LOG)).toBe(true);
    },
  },
  {
    name: "let-go-stretch",
    turns: (api) => [[READ_LOG, READ_TIDES, window({ let_go: [{ name: `work:${idOf(api, 1)}..${idOf(api, 2)}`, note: "Fixture note: the log and the tides are read." }] }), window({ bring_back: [`work:${idOf(api, 1)}..${idOf(api, 2)}`] }), { text: REPLY }]],
    check: ([, , read, letGo, back]) => {
      expect(holds(read, TIDES)).toBe(true);
      expect(holds(letGo, TIDES) || holds(letGo, LOG)).toBe(false);
      expect(holds(back, TIDES) && holds(back, LOG)).toBe(true);
    },
  },
  {
    name: "let-go-given",
    turns: () => [[window({ let_go: [{ name: "given:file:persistent-workspace/notes.md" }] }), window({ bring_back: ["given:file:persistent-workspace/notes.md"] }), { text: REPLY }]],
    check: ([first, letGo, back]) => {
      expect(holds(first, NOTES)).toBe(true);
      expect(holds(letGo, NOTES)).toBe(false);
      expect(holds(back, NOTES)).toBe(true);
    },
  },
  {
    name: "let-go-briefing",
    briefing: [SCENE],
    turns: () => [[window({ let_go: [{ name: "briefing:scene" }] }), window({ bring_back: ["briefing:scene"] }), { text: REPLY }]],
    check: ([first, letGo, back]) => {
      expect(holds(first, SCENE.text)).toBe(true);
      expect(holds(letGo, SCENE.text)).toBe(false);
      expect(holds(back, SCENE.text)).toBe(true);
    },
  },
  {
    name: "let-go-carry",
    turns: () => [[READ_LOG, { text: REPLY }], [window({ let_go: [{ name: "carry" }] }), window({ bring_back: ["carry"] }), { text: REPLY }]],
    check: ([, , first, letGo, back]) => {
      // What the session carries holds the answer of the first turn's call, or its head where it is past `sessions.carriedResultTokens` at the connection's count.
      const head = "Fixture log: the lamp was lit at dusk";
      expect(holds(first, head)).toBe(true);
      expect(holds(letGo, head)).toBe(false);
      expect(holds(back, head)).toBe(true);
    },
  },
  {
    name: "handoff",
    turns: (api) => [[READ_LOG, READ_TIDES, window({ handoff: { note: "Fixture handoff: the log is read; the tides are kept.", keep: [`call:${idOf(api, 2)}`] } }), { text: REPLY }]],
    check: ([, , , after]) => {
      expect(holds(after, "Fixture handoff: the log is read; the tides are kept.")).toBe(true);
      expect(holds(after, TIDES)).toBe(true);
      expect(holds(after, LOG)).toBe(false);
    },
  },
  {
    name: "rescued",
    turns: (api) => [[{ call: "file_read", args: { path: "persistent-workspace/ledger.md", whole: true } }, tooLong(api), { text: REPLY }]],
    check: ([, refused, again]) => {
      expect(holds(refused, LEDGER)).toBe(true);
      expect(holds(again, LEDGER)).toBe(false);
    },
  },
  {
    name: "at-hand",
    turns: () => [[window({ bring_back: ["given:file:persistent-workspace/chart.md"] }), { text: REPLY }]],
    check: ([first, back]) => {
      expect(holds(first, CHART)).toBe(false);
      expect(holds(back, CHART)).toBe(true);
    },
  },
  {
    name: "file-changed",
    turns: () => [[{ text: REPLY }], [{ text: REPLY }]],
    between: async (s) => {
      await writeFile(join(s.dir, "files", ".agents", "keeper.md"), keeper(`${BODY}\n\nFixture change: name the hour in every entry of the log.`), "utf8");
    },
    check: ([first, second]) => {
      expect(holds(first, "Fixture change: name the hour")).toBe(false);
      expect(holds(second, "Fixture change: name the hour")).toBe(true);
    },
  },
];

/** The kinds of connection every case is played on, one for each way a request is written. */
const KINDS: readonly { name: string; connection: ConnectionInput; key: string }[] = [
  { name: "anthropic", connection: { name: "Anthropic", provider: "anthropic", auth: "key", model: "claude-sonnet-4-6" }, key: "sk-ant-api03-wire-0123456789abcdefghij" },
  { name: "openai", connection: { name: "OpenAI", provider: "openai", auth: "key", model: "gpt-4.1" }, key: "sk-wire-0123456789abcdefghij" },
  { name: "openrouter-completions", connection: { name: "OpenRouter flash", provider: "openrouter", auth: "key", model: "~deepseek/deepseek-flash-latest" }, key: "sk-wire-0123456789abcdefghij" },
  { name: "google", connection: { name: "Gemini", provider: "google", auth: "key", model: "gemini-2.5-flash" }, key: "sk-wire-0123456789abcdefghij" },
];

/** The API a kind of connection's requests speak. */
const API: Readonly<Record<string, Api>> = { anthropic: "anthropic", openai: "responses", "openrouter-completions": "chat", google: "gemini" };

/** A provider's server: each request kept as it came, and answered with the next answer, in the form its address speaks. */
function server(answers: readonly Answer[]): { fetch: typeof globalThis.fetch; wired: Wired[] } {
  const wired: Wired[] = [];
  const respond = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = await kept(input, init);
    wired.push(request);
    const n = wired.length;
    const api = apiOf(request.url);
    const step = answers[n - 1] ?? { text: REPLY };
    if ("status" in step) return new Response(refusalBody(api, step), { status: step.status, headers: { "content-type": "application/json" } });
    return new Response(streamed(api, step, n), { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  return { fetch: Object.assign(respond, { preconnect: (): void => undefined }), wired };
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

/** Plays the case's turns on one kind of connection and gives every request its server received. */
async function played(c: Case, kind: (typeof KINDS)[number]): Promise<Wired[]> {
  const turns = c.turns(API[kind.name] ?? "chat");
  const { fetch, wired } = server(turns.flat());
  // Every client goes out through the layer's own fetch: the process's own refuses.
  globalThis.fetch = Object.assign(
    async (): Promise<Response> => {
      throw new Error("A request went out through the process's own fetch.");
    },
    { preconnect: (): void => undefined },
  );
  const s = (open = await stage({ fetch, answers: [], files: FILES, config: "calls:\n  retryWaitSeconds: 0\n" }));
  const saved = await s.harness.models.save(USER, kind.connection, kind.key);
  await s.harness.models.setDefault(USER, saved.id);
  let parent: string | undefined;
  const ids: string[] = [];
  for (const [at] of turns.entries()) {
    if (at > 0) await c.between?.(s);
    const id = `t${at + 1}`;
    ids.push(id);
    const outcome = (await s.turn(request(id, { lead: "keeper", carry: "continuing", ...(c.briefing !== undefined ? { briefing: [...c.briefing] } : {}), ...(parent !== undefined ? { parent } : {}) }))).outcome;
    expect(outcome.status).toBe("released");
    parent = id;
  }
  expect(wired.length).toBe(turns.flat().length);
  const fronts = turns.map((_, at) => (at === 0 ? undefined : String(PROMPT.at(-1)!.content)));
  const reads = turns.map((_, at) => (at === 0 ? undefined : String(PROMPT.at(-2)!.content)));
  expectCachedStart({ requests: wired, calls: callsOf(s.trace.records, ids), fronts, reads });
  return wired.map(onRecord);
}

for (const c of CASES) {
  for (const kind of KINDS) {
    test(`the requests of a lead's window, ${c.name}, on a connection of ${kind.name}, are byte for byte the record's`, async () => {
      const requests = await played(c, kind);
      c.check?.(requests, API[kind.name] ?? "chat");
      await heldToRecord(RECORDS, `${c.name}-${kind.name}`, requests);
    });
  }
}
