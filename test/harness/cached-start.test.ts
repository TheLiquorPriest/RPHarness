// The cached start of a turn's requests (task 4.92), held on what each provider received
// (`cached-start.ts`), where a change that breaks it fails though the requests' own records are made
// again over it: within a turn every call of an agent extends the one before; a later turn's first
// call shares the opening and the host's history through the front, the last message it shares with
// the turn before; on Anthropic's API, which keeps only what ends at a mark, a turn reads the history
// through the front the turn before marked. Three turns are played on each family of request
// (Anthropic's Messages, OpenAI's Responses, a chat-completions server's through OpenRouter, Google's
// Gemini, and DeepSeek's in the two-step form with a prefill), over a server answered from a script,
// each turn's prompt the one before with the reply and a new message added, as a chat grows; no record
// is kept. On Anthropic's API, the moments where the start is meant to change, or where there is no
// turn before to share a front with: a restart, a compaction, a handoff and a branched chat. And every
// record the requests' tests keep (`fixtures/wire*/`) holds each agent's opening in every request.
//
// Three cases are marked as failing today, each turned plain by the task that lays an agent's context
// (4.88): a turn with no turn before (a chat's first, a branch's first) places no mark at the end of
// its history, so the turn after it reads only what earlier marks hold; and a handoff, which lets go
// of the prompt's own system messages, changes the one system block the opening shares with them.
// Every name, key and text is invented.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ConnectionInput, PromptMessage, TurnRequest } from "../../src/contract";
import { cachedStart, type Finding, type Moment } from "./cached-start";
import { CHARACTER, CHAT, PROMPT, request, type Stage, stage, type StageOptions, USER } from "./support";
import { apiOf, type Step, streamed } from "./wire-answers";
import { type Wired, wired as kept } from "./wire-record";

const REPLY = "<reply>The sea is grey and high.</reply>";
/** The lead notes a line on its list (a tool call), then replies. */
const TURN: readonly Step[] = [{ call: "todo", args: { items: [{ text: "look at the sea", done: false }] } }, { text: REPLY }];
/** The two-step form: the lead hands the narrator a brief, the narrator goes on from the prefilled start, the lead releases it. */
const NARRATED: readonly Step[] = [{ call: "write_reply", args: { brief: "Wren says the boat has not come." } }, { text: " has not come, Wren says." }, { call: "reply_release", args: {} }, { text: "Released." }];
const KEY = "sk-start-0123456789abcdefghij";
const ANTHROPIC_KEY = "sk-ant-api03-start-0123456789abcdefghij";

/** The history every turn's prompt begins with, and the player's message of each turn. */
const HISTORY: readonly PromptMessage[] = PROMPT.slice(0, -1);
const ask = (n: number): string => (n === 0 ? String(PROMPT.at(-1)!.content) : `Fixture ask ${n}: I look out at the boat for the ${n + 1}th time.`);

/** Turn `n`'s prompt: the history, then each earlier turn's message and its reply, then its own message. */
function promptOf(n: number): PromptMessage[] {
  const said: PromptMessage[] = [];
  for (let i = 0; i < n; i++) said.push({ role: "user", content: ask(i) }, { role: "assistant", content: `Fixture reply ${i}: the boat is still out.` });
  return [...HISTORY, ...said, { role: "user", content: ask(n) }];
}

/** Each turn's front, and the history it reads: for turn `n` the turn before's message, and the turn before that's (or, after the first turn, the history it was given). */
const FRONTS = [undefined, ...Array.from({ length: 8 }, (_, n) => ask(n))];
const READS = [undefined, String(HISTORY.at(-1)!.content), ...Array.from({ length: 8 }, (_, n) => ask(n))];

interface Family {
  name: string;
  connection: ConnectionInput;
  key: string;
}

const ANTHROPIC: Family = { name: "Anthropic's Messages", connection: { name: "Anthropic", provider: "anthropic", auth: "key", model: "claude-sonnet-4-6" }, key: ANTHROPIC_KEY };
const FAMILIES: readonly Family[] = [
  ANTHROPIC,
  { name: "OpenAI's Responses", connection: { name: "OpenAI", provider: "openai", auth: "key", model: "gpt-4.1" }, key: KEY },
  { name: "a chat-completions server's, through OpenRouter", connection: { name: "OpenRouter flash", provider: "openrouter", auth: "key", model: "~deepseek/deepseek-flash-latest" }, key: KEY },
  { name: "Google's Gemini", connection: { name: "Gemini", provider: "google", auth: "key", model: "gemini-2.5-flash" }, key: KEY },
];

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

/** A provider's server: every request it received, the turn each came in, and the turn now playing. */
interface Server {
  fetch: typeof globalThis.fetch;
  requests: Wired[];
  turns: number[];
  at: { turn: number };
}

/** A provider's server: each request kept as it came, with the turn it came in, and answered with the next of `steps`, the reply once they run out. */
function server(steps: Step[]): Server {
  const requests: Wired[] = [];
  const turns: number[] = [];
  const at = { turn: 0 };
  const respond = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = await kept(input, init);
    requests.push(request);
    turns.push(at.turn);
    return new Response(streamed(apiOf(request.url), steps.shift() ?? { text: REPLY }, requests.length), { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  return { fetch: Object.assign(respond, { preconnect: (): void => undefined }), requests, turns, at };
}

/** A stage on one connection of `family`, its default, every call answered by `steps`. */
async function on(family: Family, steps: Step[], options: Partial<StageOptions> = {}) {
  const wire = server(steps);
  const s = (open = await stage({ fetch: wire.fetch, answers: [], ...options }));
  const saved = await s.harness.models.save(USER, family.connection, family.key);
  await s.harness.models.setDefault(USER, saved.id);
  /** Plays `asked` as the turn numbered `n` from 0, which ends released. */
  const play = async (n: number, asked: TurnRequest): Promise<void> => {
    wire.at.turn = n;
    expect((await s.turn(asked)).outcome.status).toBe("released");
  };
  return { s, wire, play };
}

/** The lead's turn `id`, the `n`th of the chat's line from 0, after `parent`. */
function led(id: string, n: number, parent?: string, extra: Partial<TurnRequest> = {}): TurnRequest {
  return request(id, { lead: "lead", carry: "continuing", prompt: promptOf(n), ...(parent !== undefined ? { parent } : {}), ...extra });
}

/** The rules the play's requests broke. */
function findings(wire: Server, changed?: ReadonlyMap<number, Moment>): Finding[] {
  return cachedStart(wire.requests, { turns: wire.turns, fronts: FRONTS, reads: READS, ...(changed !== undefined ? { changed } : {}) });
}

/** Whether a finding is the history the turn after a turn with none before does not read, which that turn's own case holds. */
const afterFirst = (turns: readonly number[]) => (finding: Finding): boolean => finding.rule === "history" && turns.includes(finding.turn);

describe("three turns' requests keep their cached start", () => {
  for (const family of FAMILIES) {
    test(`on a connection of ${family.name}`, async () => {
      const { wire, play } = await on(family, [...TURN, ...TURN, ...TURN]);
      await play(0, led("t1", 0));
      await play(1, led("t2", 1, "t1"));
      await play(2, led("t3", 2, "t2"));
      expect(wire.requests).toHaveLength(6);
      expect(findings(wire).filter((finding) => !afterFirst([1])(finding))).toEqual([]);
    });
  }

  test("on a connection of DeepSeek's, in the two-step form whose narrator goes on from a prefill", async () => {
    const family: Family = { name: "DeepSeek", connection: { name: "DeepSeek", provider: "deepseek", auth: "key", model: "deepseek-v4-pro" }, key: KEY };
    const { wire, play } = await on(family, [...NARRATED, ...NARRATED, ...NARRATED], { drafted: true });
    const prefilled = (id: string, n: number, parent?: string): TurnRequest => request(id, { prefill: "The boat", prompt: [...promptOf(n), { role: "assistant", content: "The boat" }], ...(parent !== undefined ? { parent } : {}) });
    await play(0, prefilled("t1", 0));
    await play(1, prefilled("t2", 1, "t1"));
    await play(2, prefilled("t3", 2, "t2"));
    expect(wire.requests).toHaveLength(12);
    expect(findings(wire)).toEqual([]);
  });
});

describe("on Anthropic's API, where the provider keeps only what ends at a mark", () => {
  test.failing("the second turn of a session reads the first turn's history from the cache (fails today: a turn with no turn before marks no front, so the turn after it reads only the tools and the system; 4.88 turns it plain)", async () => {
    const { wire, play } = await on(ANTHROPIC, [...TURN, ...TURN]);
    await play(0, led("t1", 0));
    await play(1, led("t2", 1, "t1"));
    expect(findings(wire)).toEqual([]);
  });

  test("after a restart, the next turn reads from the cache the history the turn before marked", async () => {
    const { s, wire, play } = await on(ANTHROPIC, [...TURN, ...TURN, ...TURN]);
    await play(0, led("t1", 0));
    await play(1, led("t2", 1, "t1"));
    await s.restart(true);
    await play(2, led("t3", 2, "t2"));
    expect(findings(wire).filter((finding) => !afterFirst([1])(finding))).toEqual([]);
  });

  test("after a compaction, the turn's calls keep the opening and the history through the front, and the next turn reads it from the cache", async () => {
    const save = "Fixture save rule: record what should last, then say you are done.";
    const rule = `---\ndescription: Fixture - the lead's call before a compaction.\nagents: [lead]\nat: before-compaction\nrepeat: always\n---\n${save}\n`;
    const { s, wire, play } = await on(ANTHROPIC, [...TURN, ...TURN, ...TURN, { text: "Saved." }, { text: "Fixture summary." }, ...TURN, ...TURN], { config: "compaction:\n  keepTurns: 2\n", files: { ".rules/fixture-save.md": rule } });
    await play(0, led("t1", 0));
    await play(1, led("t2", 1, "t1"));
    await play(2, led("t3", 2, "t2"));
    await s.harness.sessions!.compact({ user: USER, chat: CHAT, session: "s1" });
    await play(3, led("t4", 3, "t3"));
    await play(4, led("t5", 4, "t4"));
    // The fourth turn: the lead's save, the summary (whose request holds no history of the host's), then the lead's own calls, the first of which follows the compaction.
    const summary = wire.requests.findIndex((sent, at) => wire.turns[at] === 3 && !sent.body.includes(ask(0)));
    expect(summary).toBeGreaterThan(0);
    expect(findings(wire, new Map([[summary + 1, "compaction"]])).filter((finding) => !afterFirst([1])(finding))).toEqual([]);
  });

  /** A turn whose lead notes a line, hands off, then replies, and a turn after it. */
  async function handedOff(): Promise<Server> {
    const chief = "---\nname: chief\ndescription: Fixture lead of the cached start.\nmodel: default\ntools: [todo, window]\ngiven:\n  - prompt:*\n  - briefing\n---\nFixture chief: you run the turn and answer between <reply> and </reply>.\n";
    const handoff: Step = { call: "window", args: { handoff: { note: "Fixture note: the sea was looked at.", keep: [] } } };
    const { wire, play } = await on(ANTHROPIC, [TURN[0]!, handoff, { text: REPLY }, ...TURN], { files: { ".agents/chief.md": chief } });
    await play(0, led("t1", 0, undefined, { lead: "chief" }));
    await play(1, led("t2", 1, "t1", { lead: "chief" }));
    expect(wire.requests).toHaveLength(5);
    return wire;
  }
  /** The call after the handoff, the third of the first turn. */
  const AFTER_HANDOFF = 2;
  const HANDOFF = new Map<number, Moment>([[AFTER_HANDOFF, "handoff"]]);

  test("after a handoff, the lead's calls extend the call that follows it, and the next turn shares the opening and the history through the front with the turn's calls before it", async () => {
    const wire = await handedOff();
    expect(findings(wire, HANDOFF).filter((finding) => !afterFirst([1])(finding) && !(finding.rule === "opening" && finding.request === AFTER_HANDOFF))).toEqual([]);
  });

  test.failing("a handoff keeps the system's cached start (fails today: the opening block shares one system block with the prompt's own system messages, which the handoff lets go, so the call after it reads only the tools; 4.88 turns it plain)", async () => {
    const wire = await handedOff();
    expect(findings(wire, HANDOFF).filter((finding) => finding.request === AFTER_HANDOFF)).toEqual([]);
  });

  /** A chat branched from the stage's at its second turn: its first two turns played after the stage's two, its line going on from the turn it was branched at. */
  async function branched(): Promise<Server> {
    const { s, wire, play } = await on(ANTHROPIC, [...TURN, ...TURN, ...TURN, ...TURN]);
    await play(0, led("t1", 0));
    await play(1, led("t2", 1, "t1"));
    const branch = `${CHAT}-branch`;
    await mkdir(join(s.dir, "files", "chats", CHARACTER, branch), { recursive: true });
    await mkdir(join(s.dir, "host", "chats", branch), { recursive: true });
    await writeFile(join(s.dir, "host", "chats", branch, "chat.json"), JSON.stringify({ character: CHARACTER, preset: { id: "fixture-preset", name: "Fixture preset" } }));
    await s.harness.sessions!.fork({ user: USER, chat: CHAT, session: "s1", turn: "t2" }, { user: USER, chat: branch, session: "s1" });
    const inBranch = (id: string, n: number, parent: string): TurnRequest => led(id, n, parent, { scope: { user: USER, chat: branch, session: "s1", turn: id } });
    await play(2, inBranch("b1", 2, "t2"));
    await play(3, inBranch("b2", 3, "b1"));
    expect(wire.requests).toHaveLength(8);
    return wire;
  }

  test("a branched chat's first turn reads from the cache the history the turn it was branched from marked", async () => {
    const wire = await branched();
    expect(findings(wire).filter((finding) => !afterFirst([1, 3])(finding))).toEqual([]);
  });

  test.failing("the second turn of a branched chat reads its first turn's history from the cache (fails today: a branch's first turn finds no turn before in its own chat and marks no front, so the turn after it reads only what the chat it was branched from marked; 4.88 turns it plain)", async () => {
    const wire = await branched();
    expect(findings(wire).filter((finding) => finding.turn === 3)).toEqual([]);
  });
});

describe("every record the requests' tests keep holds each agent's opening in every request", () => {
  const fixtures = join(import.meta.dir, "fixtures");
  for (const path of [...new Bun.Glob("wire*/*.json").scanSync(fixtures)].sort()) {
    test(path, async () => {
      expect(cachedStart(JSON.parse(await readFile(join(fixtures, path), "utf8")) as Wired[])).toEqual([]);
    });
  }
});
