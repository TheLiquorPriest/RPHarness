// The cached start of a turn's requests (task 4.92), held on what each provider received
// (`cached-start.ts`), each request named by the stage's trace as an agent's call in a turn, with the
// moments meant to change its start: within a turn every call of an agent extends the one before;
// a later turn's first call shares the opening and the host's history through the front; on
// Anthropic's API a turn reads the history through the front the turn before marked, and every call
// carries its marks where they must sit. Three turns of three calls are played on each family of
// request (Anthropic's Messages, OpenAI's Responses, a chat-completions server's through OpenRouter,
// Google's Gemini, and DeepSeek's in the two-step form with a prefill), over a server answered from a
// script, each turn's prompt the one before with the reply and a new message added, as a chat grows;
// no record is kept. On Anthropic's API, the moments: a thing let go and brought back, a fork, a
// compaction, a handoff, a restart and a branched chat. Then the check is held to what it claims: a
// table of changes, each made to one request of those plays on every family it applies to, where
// every change a provider's cache would miss on is refused and every change that is meant passes.
// And every record the requests' tests keep (`fixtures/wire*/`) carries its marks where they must sit.
//
// Three cases are marked as failing today, each turned plain by the task that lays an agent's context
// (4.88): a turn with no turn before (a chat's first, a branch's first) places no mark at the end of
// its history, so the turn after it reads only what earlier marks hold; and a handoff, which lets go
// of the prompt's own system messages, changes the one system block the opening shares with them.
// Every name, key and text is invented.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ConnectionInput, JsonValue, PromptMessage, TurnRequest } from "../../src/contract";
import { type Call, cachedStart, callsOf, type Finding } from "./cached-start";
import { CHARACTER, CHAT, heard, PROMPT, request, type Stage, stage, type StageOptions, USER } from "./support";
import { apiOf, type Step, streamed } from "./wire-answers";
import { type Wired, wired as kept } from "./wire-record";

const REPLY = "<reply>The sea is grey and high.</reply>";
/** The lead notes a line on its list, then another (two tool calls), then replies. */
const TURN: readonly Step[] = [{ call: "todo", args: { items: [{ text: "look at the sea", done: false }] } }, { call: "todo", args: { items: [{ text: "look at the boat", done: false }] } }, { text: REPLY }];
/** The two-step form: the lead hands the narrator a brief, the narrator goes on from the prefilled start, the lead releases it. */
const NARRATED: readonly Step[] = [{ call: "write_reply", args: { brief: "Wren says the boat has not come." } }, { text: " has not come, Wren says." }, { call: "reply_release", args: {} }, { text: "Released." }];
const KEY = "sk-start-0123456789abcdefghij";
const ANTHROPIC_KEY = "sk-ant-api03-start-0123456789abcdefghij";
/** A lead with its window and `task`, which reads the prompt and the briefing. */
const CHIEF = "---\nname: chief\ndescription: Fixture lead of the cached start.\nmodel: default\ntools: [todo, window, task]\ngiven:\n  - prompt:*\n  - briefing\n---\nFixture chief: you run the turn and answer between <reply> and </reply>.\n";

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

type Kind = "anthropic" | "responses" | "chat" | "gemini" | "two-step";

interface Family {
  name: string;
  kind: Kind;
  connection: ConnectionInput;
  key: string;
}

const ANTHROPIC: Family = { name: "Anthropic's Messages", kind: "anthropic", connection: { name: "Anthropic", provider: "anthropic", auth: "key", model: "claude-sonnet-4-6" }, key: ANTHROPIC_KEY };
const FAMILIES: readonly Family[] = [
  ANTHROPIC,
  { name: "OpenAI's Responses", kind: "responses", connection: { name: "OpenAI", provider: "openai", auth: "key", model: "gpt-4.1" }, key: KEY },
  { name: "a chat-completions server's, through OpenRouter", kind: "chat", connection: { name: "OpenRouter flash", provider: "openrouter", auth: "key", model: "~deepseek/deepseek-flash-latest" }, key: KEY },
  { name: "Google's Gemini", kind: "gemini", connection: { name: "Gemini", provider: "google", auth: "key", model: "gemini-2.5-flash" }, key: KEY },
];
const TWO_STEP: Family = { name: "DeepSeek's, in the two-step form whose narrator goes on from a prefill", kind: "two-step", connection: { name: "DeepSeek", provider: "deepseek", auth: "key", model: "deepseek-v4-pro" }, key: KEY };

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

/** A provider's server: each request kept as it came, answered with the next of `steps`, the reply once they run out. */
function server(steps: Step[]): { fetch: typeof globalThis.fetch; requests: Wired[] } {
  const requests: Wired[] = [];
  const respond = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = await kept(input, init);
    requests.push(request);
    return new Response(streamed(apiOf(request.url), steps.shift() ?? { text: REPLY }, requests.length), { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  return { fetch: Object.assign(respond, { preconnect: (): void => undefined }), requests };
}

/** What a play sent and what its stage says each request was. */
interface Play {
  requests: Wired[];
  calls: Call[];
}

/** A stage on one connection of `family`, its default, every call answered by `steps`; `played` reads what it sent with the turns' ids in the order they were played. */
async function on(family: Family, steps: Step[], options: Partial<StageOptions> = {}) {
  const wire = server(steps);
  const s = (open = await stage({ fetch: wire.fetch, answers: [], ...options }));
  const saved = await s.harness.models.save(USER, family.connection, family.key);
  await s.harness.models.setDefault(USER, saved.id);
  const ids: string[] = [];
  const play = async (asked: TurnRequest): Promise<void> => {
    ids.push(asked.scope.turn!);
    expect((await s.turn(asked)).outcome.status).toBe("released");
  };
  const played = (): Play => ({ requests: wire.requests, calls: callsOf(s.trace.records, ids) });
  return { s, play, played };
}

/** The lead's turn `id`, the `n`th of the chat's line from 0, after `parent`. */
function led(id: string, n: number, parent?: string, extra: Partial<TurnRequest> = {}): TurnRequest {
  return request(id, { lead: "lead", carry: "continuing", prompt: promptOf(n), ...(parent !== undefined ? { parent } : {}), ...extra });
}

/** DeepSeek's two-step turn `id`: the narrator goes on from the prefill. */
function prefilled(id: string, n: number, parent?: string): TurnRequest {
  return request(id, { prefill: "The boat", prompt: [...promptOf(n), { role: "assistant", content: "The boat" }], ...(parent !== undefined ? { parent } : {}) });
}

/** The rules the play's requests broke. */
function findings(play: Play): Finding[] {
  return cachedStart(play.requests, { calls: play.calls, fronts: FRONTS, reads: READS });
}

/** Whether a finding is the history the turn after a turn with none before does not read, which that turn's own case holds. */
const afterFirst = (turns: readonly number[]) => (finding: Finding): boolean => finding.rule === "history" && turns.includes(finding.turn);

/** Three turns on a family, played once for the cases that read them. */
const plays = new Map<Kind, Promise<Play>>();
function threeTurns(family: Family): Promise<Play> {
  let made = plays.get(family.kind);
  if (made === undefined) {
    made = (async () => {
      const two = family.kind === "two-step";
      const { play, played } = await on(family, two ? [...NARRATED, ...NARRATED, ...NARRATED] : [...TURN, ...TURN, ...TURN], two ? { drafted: true } : {});
      const turn = two ? prefilled : led;
      await play(turn("t1", 0));
      await play(turn("t2", 1, "t1"));
      await play(turn("t3", 2, "t2"));
      const sent = played();
      expect(sent.requests).toHaveLength(12 - (two ? 0 : 3));
      return sent;
    })();
    plays.set(family.kind, made);
  }
  return made;
}

describe("three turns' requests keep their cached start", () => {
  for (const family of [...FAMILIES, TWO_STEP]) {
    test(`on a connection of ${family.name}`, async () => {
      expect(findings(await threeTurns(family)).filter((finding) => !afterFirst([1])(finding))).toEqual([]);
    });
  }
});

describe("on Anthropic's API, where the provider keeps only what ends at a mark", () => {
  test.failing("the second turn of a session reads the first turn's history from the cache (fails today: a turn with no turn before marks no front, so the turn after it reads only the tools and the system; 4.88 turns it plain)", async () => {
    expect(findings(await threeTurns(ANTHROPIC))).toEqual([]);
  });

  test("a thing let go, then brought back: each call after extends the call before it up to the thing, and the next turn reads the history the turn before marked", async () => {
    const steps: Step[] = [
      { call: "todo", args: { items: [{ text: "look at the sea", done: false }] } },
      { call: "window", args: { let_go: [{ name: "call:toolu_1" }] } },
      { call: "window", args: { bring_back: ["call:toolu_1"] } },
      { text: REPLY },
      ...TURN,
      ...TURN,
    ];
    const { play, played } = await on(ANTHROPIC, steps, { files: { ".agents/chief.md": CHIEF } });
    await play(led("t1", 0, undefined, { lead: "chief" }));
    await play(led("t2", 1, "t1", { lead: "chief" }));
    await play(led("t3", 2, "t2", { lead: "chief" }));
    const sent = played();
    expect(sent.calls.map((call) => call.moment?.kind)).toEqual([undefined, undefined, "let-go", "bring-back", undefined, undefined, undefined, undefined, undefined, undefined]);
    expect(findings(sent).filter((finding) => !afterFirst([1])(finding))).toEqual([]);
  });

  test("a pinned file changed in the middle of a run is handed again after the work: the call after extends the call before up to the old copy, whose place holds its `replaced` line; a start moved before it, or a new copy left out, is refused", async () => {
    const plan = `${CHARACTER}/${CHAT}/persistent-workspace/plan.md`;
    const ear = heard();
    let s: Stage | undefined;
    // A tool of the host's that changes the pinned file on the disk, as its user would, and answers once the harness's watch has told it.
    const tide = {
      tier: "read" as const,
      description: "Fixture tool: the tide turns.",
      run: async () => {
        // The watch over the pinned file stands (the chat's, set again once the file was pinned) before the file changes.
        await ear.until(() => ear.covers("persistent-workspace/plan.md"));
        await writeFile(join(s!.dir, "files", "chats", plan), "Fixture plan: sail at the second tide.\n");
        await ear.until(() => ear.paths.includes("persistent-workspace/plan.md"));
        return { content: [{ type: "text" as const, text: "The tide turned." }] };
      },
    };
    const steps: Step[] = [{ call: "fixture_tide", args: {} }, { call: "todo", args: { items: [{ text: "look at the sea", done: false }] } }, { text: REPLY }];
    const chief = CHIEF.replace("tools: [todo, window, task]", "tools: [todo, window, task, fixture_tide]");
    const made = await on(ANTHROPIC, steps, {
      filesPort: ear.wrap,
      tools: { fixture_tide: tide },
      config: "stack:\n  pins:\n    - { file: persistent-workspace/plan.md, agent: chief }\n",
      files: { ".agents/chief.md": chief, [`chats/${plan}`]: "Fixture plan: sail at the first tide.\n" },
    });
    s = made.s;
    await made.play(led("t1", 0, undefined, { lead: "chief" }));
    const sent = made.played();
    expect(sent.calls.map((call) => call.moment?.kind)).toEqual([undefined, "replaced", undefined]);
    const moment = sent.calls[1]!.moment;
    expect(moment).toEqual({ kind: "replaced", items: ["given:file:persistent-workspace/plan.md"] });
    expect(findings(sent)).toEqual([]);
    // The old copy's place holds its `replaced` line, which names it; the new copy follows the work.
    expect(sent.requests[1]!.body).toContain("given:file:persistent-workspace/plan.md");
    expect(sent.requests[1]!.body.indexOf("sail at the first tide")).toBe(-1);
    expect(sent.requests[1]!.body).toContain("sail at the second tide");
    // The check holds the moment as strictly as a let-go's: a part before the old copy moved, or the new copy left out, is refused.
    const refused = (change: (body: Body) => void): Finding[] => {
      const requests = structuredClone(sent.requests);
      const body = JSON.parse(requests[1]!.body) as Body;
      change(body);
      requests[1]!.body = JSON.stringify(body);
      return cachedStart(requests, { calls: sent.calls });
    };
    expect(refused((body) => void ((body["system"] as Body[]).at(-1)!["text"] = `${String((body["system"] as Body[]).at(-1)!["text"])} X`)).map((finding) => finding.rule)).toContain("opening");
    expect(refused((body) => void (body["messages"] as Body[]).splice(0, 1)).map((finding) => finding.rule)).toContain("extends");
    const leftOut = refused((body) => {
      const messages = body["messages"] as Body[];
      messages.splice(messages.findLastIndex((message) => JSON.stringify(message).includes("sail at the second tide")), 1);
    });
    expect(leftOut.map((finding) => finding.detail)).toContain("given:file:persistent-workspace/plan.md is not handed again after all request 0 held");
  });

  test("a fork's first call is the call that asked for it, whole", async () => {
    const steps: Step[] = [{ call: "task", args: { pieces: [{ brief: "Fixture brief: weigh the sea.", fork: true }] } }, { text: "Fixture fork: the sea is weighed." }, { text: REPLY }];
    const { play, played } = await on(ANTHROPIC, steps, { files: { ".agents/chief.md": CHIEF } });
    await play(led("t1", 0, undefined, { lead: "chief" }));
    const sent = played();
    expect(sent.calls.map((call) => call.moment?.kind)).toEqual([undefined, "fork", undefined]);
    expect(findings(sent)).toEqual([]);
  });

  test("after a restart, the next turn reads from the cache the history the turn before marked", async () => {
    const { s, play, played } = await on(ANTHROPIC, [...TURN, ...TURN, ...TURN]);
    await play(led("t1", 0));
    await play(led("t2", 1, "t1"));
    await s.restart(true);
    await play(led("t3", 2, "t2"));
    expect(findings(played()).filter((finding) => !afterFirst([1])(finding))).toEqual([]);
  });

  test("after a compaction, the turn's calls keep the opening and the history through the front, and the next turn reads it from the cache", async () => {
    const save = "Fixture save rule: record what should last, then say you are done.";
    const rule = `---\ndescription: Fixture - the lead's call before a compaction.\nagents: [lead]\nat: before-compaction\nrepeat: always\n---\n${save}\n`;
    const { s, play, played } = await on(ANTHROPIC, [...TURN, ...TURN, ...TURN, { text: "Saved." }, { text: "Fixture summary." }, ...TURN, ...TURN], { config: "compaction:\n  keepTurns: 2\n", files: { ".rules/fixture-save.md": rule } });
    await play(led("t1", 0));
    await play(led("t2", 1, "t1"));
    await play(led("t3", 2, "t2"));
    await s.harness.sessions!.compact({ user: USER, chat: CHAT, session: "s1" });
    await play(led("t4", 3, "t3"));
    await play(led("t5", 4, "t4"));
    const sent = played();
    expect(sent.calls.filter((call) => call.moment?.kind === "compaction")).toHaveLength(1);
    expect(findings(sent).filter((finding) => !afterFirst([1])(finding))).toEqual([]);
  });

  /** A turn whose lead notes a line, hands off, then replies, and a turn after it. */
  async function handedOff(): Promise<Play> {
    const handoff: Step = { call: "window", args: { handoff: { note: "Fixture note: the sea was looked at.", keep: [] } } };
    const { play, played } = await on(ANTHROPIC, [TURN[0]!, handoff, { text: REPLY }, ...TURN], { files: { ".agents/chief.md": CHIEF } });
    await play(led("t1", 0, undefined, { lead: "chief" }));
    await play(led("t2", 1, "t1", { lead: "chief" }));
    const sent = played();
    expect(sent.calls.map((call) => call.moment?.kind)).toEqual([undefined, undefined, "handoff", undefined, undefined, undefined]);
    return sent;
  }
  /** The call after the handoff, the third of the first turn. */
  const AFTER_HANDOFF = 2;
  /** What a handoff that changes the system breaks: the call after it, and the opening of the next turn's call against it. */
  const handoffsSystem = (finding: Finding): boolean => finding.request === AFTER_HANDOFF || (finding.request === AFTER_HANDOFF + 1 && finding.rule === "opening");

  test("after a handoff, the lead's calls extend the call that follows it, and the next turn shares the opening and the history through the front with the turn's calls before it", async () => {
    expect(findings(await handedOff()).filter((finding) => !afterFirst([1])(finding) && !handoffsSystem(finding))).toEqual([]);
  });

  test.failing("a handoff keeps the system's cached start (fails today: the opening block shares one system block with the prompt's own system messages, which the handoff lets go, so the call after it reads only the tools; 4.88 turns it plain)", async () => {
    expect(findings(await handedOff()).filter(handoffsSystem)).toEqual([]);
  });

  /** A chat branched from the stage's at its second turn: its first two turns played after the stage's two, its line going on from the turn it was branched at. */
  async function branched(): Promise<Play> {
    const { s, play, played } = await on(ANTHROPIC, [...TURN, ...TURN, ...TURN, ...TURN]);
    await play(led("t1", 0));
    await play(led("t2", 1, "t1"));
    const branch = `${CHAT}-branch`;
    await mkdir(join(s.dir, "files", "chats", CHARACTER, branch), { recursive: true });
    await mkdir(join(s.dir, "host", "chats", branch), { recursive: true });
    await writeFile(join(s.dir, "host", "chats", branch, "chat.json"), JSON.stringify({ character: CHARACTER, preset: { id: "fixture-preset", name: "Fixture preset" } }));
    await s.harness.sessions!.fork({ user: USER, chat: CHAT, session: "s1", turn: "t2" }, { user: USER, chat: branch, session: "s1" });
    const inBranch = (id: string, n: number, parent: string): TurnRequest => led(id, n, parent, { scope: { user: USER, chat: branch, session: "s1", turn: id } });
    await play(inBranch("b1", 2, "t2"));
    await play(inBranch("b2", 3, "b1"));
    const sent = played();
    expect(sent.requests).toHaveLength(12);
    return sent;
  }

  /** What a branch's first turn that marks no front breaks: its own marks, and what its next turn reads. */
  const branchesFront = (finding: Finding): boolean => (finding.rule === "marks" && finding.turn === 2) || (finding.rule === "history" && finding.turn === 3);

  test("a branched chat's first turn reads from the cache the history the turn it was branched from marked", async () => {
    expect(findings(await branched()).filter((finding) => !afterFirst([1])(finding) && !branchesFront(finding))).toEqual([]);
  });

  test.failing("the second turn of a branched chat reads its first turn's history from the cache (fails today: a branch's first turn finds no turn before in its own chat and marks no front, so the turn after it reads only what the chat it was branched from marked; 4.88 turns it plain)", async () => {
    expect(findings(await branched()).filter(branchesFront)).toEqual([]);
  });
});

// The check held to what it claims. Each change is made to one request of a family's three turns:
// within a turn (a call that follows the agent's call before it, holding two tools' results where
// the family's turn makes two calls), and a turn's first call (the second turn's). A change a
// provider's cache would miss on (`miss`) must be refused: some rule the plain play does not break
// is broken. A change that is meant (`meant`) must pass: no rule is broken that the plain play does
// not break. A change that cannot be made to a request (no marks off Anthropic's API, no header that
// keys a cache) is said so and asks nothing.

type Body = Record<string, JsonValue>;
type Change = (kind: Kind, body: Body, request: Wired) => string | undefined;

function isBody(value: JsonValue | undefined): value is Body {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Every object below `value` that holds `key`, in the order JSON writes them. */
function holders(value: JsonValue | undefined, key: string, out: Body[] = []): Body[] {
  if (Array.isArray(value)) for (const item of value) holders(item, key, out);
  else if (isBody(value)) {
    if (Object.hasOwn(value, key)) out.push(value);
    for (const item of Object.values(value)) holders(item, key, out);
  }
  return out;
}

function toolsOf(kind: Kind, body: Body): JsonValue[] {
  const tools = body["tools"] as JsonValue[];
  return kind === "gemini" ? ((tools[0] as Body)["functionDeclarations"] as JsonValue[]) : tools;
}

/** The system's texts as blocks a change edits, and how they are written back. */
function systemOf(kind: Kind, body: Body): { blocks: Body[]; write: (blocks: Body[]) => void } {
  if (kind === "anthropic") return { blocks: body["system"] as Body[], write: (blocks) => (body["system"] = blocks) };
  if (kind === "gemini") {
    const instruction = body["systemInstruction"] as Body;
    return { blocks: instruction["parts"] as Body[], write: (blocks) => (instruction["parts"] = blocks) };
  }
  const list = (kind === "responses" ? body["input"] : body["messages"]) as Body[];
  const head = list.findIndex((item) => item["role"] !== "system" && item["role"] !== "developer");
  const system = list.slice(0, head);
  return {
    blocks: system.map((item) => ({ text: typeof item["content"] === "string" ? item["content"] : String(((item["content"] as Body[])[0] ?? {})["text"] ?? "") })),
    write: (blocks) => void list.splice(0, head, ...blocks.map((block): Body => ({ ...(system[0] ?? { role: "system" }), content: block["text"]! }))),
  };
}

/** The messages a change edits: Anthropic's and a chat server's messages, Responses' input, Gemini's contents. */
function messagesOf(kind: Kind, body: Body): Body[] {
  return (kind === "responses" ? body["input"] : kind === "gemini" ? body["contents"] : body["messages"]) as Body[];
}

/** The message holding `text`, as JSON writes it. */
function messageHolding(kind: Kind, body: Body, text: string): number {
  return messagesOf(kind, body).findIndex((message) => JSON.stringify(message).includes(text));
}

/** The message holding `text` written again with `edit` applied to its JSON. */
function rewritten(kind: Kind, body: Body, text: string, edit: (json: string) => string): string | undefined {
  const list = messagesOf(kind, body);
  const at = messageHolding(kind, body, text);
  if (at < 0) return "the text is not in it";
  list[at] = JSON.parse(edit(JSON.stringify(list[at]))) as Body;
  return undefined;
}

/** The results of tool calls a request holds, as each API carries them. */
function resultsOf(kind: Kind, body: Body): Body[] {
  if (kind === "anthropic") return holders(body["messages"], "tool_use_id");
  if (kind === "responses") return (body["input"] as Body[]).filter((item) => item["type"] === "function_call_output");
  if (kind === "gemini") return holders(body["contents"], "functionResponse");
  return (body["messages"] as Body[]).filter((message) => message["role"] === "tool");
}

/** Anthropic's message blocks in order, and which carry a mark. */
function blocksOf(body: Body): Body[] {
  return (body["messages"] as Body[]).flatMap((message) => (Array.isArray(message["content"]) ? (message["content"] as Body[]) : []));
}

const onlyAnthropic = (kind: Kind): string | undefined => (kind === "anthropic" ? undefined : "no marks on its API");
const LATER = "Wren is already up there, polishing the brass.";
const EARLIER = "I climb the stairs to the lamp room.";

/** The changes, each what a provider's cache does with it. */
const CHANGES: Record<string, { is: "miss" | "meant"; change: Change }> = {
  "a byte of a tool's description": {
    is: "miss",
    change: (kind, body) => {
      const tool = toolsOf(kind, body)[0] as Body;
      const holder = holders(tool, "description")[0]!;
      holder["description"] = `${String(holder["description"])}x`;
    },
  },
  "two tools swapped": {
    is: "miss",
    change: (kind, body) => {
      const tools = toolsOf(kind, body);
      if (tools.length < 2) return "one tool";
      [tools[0], tools[1]] = [tools[1]!, tools[0]!];
    },
  },
  "a tool added among them": {
    is: "miss",
    change: (kind, body) => {
      const tools = toolsOf(kind, body);
      const copy = JSON.parse(JSON.stringify(tools[0])) as Body;
      holders(copy, "name")[0]!["name"] = "fixture_extra";
      tools.splice(1, 0, copy);
    },
  },
  "a tool removed": {
    is: "miss",
    change: (kind, body) => {
      const tools = toolsOf(kind, body);
      if (tools.length < 2) return "one tool";
      tools.splice(0, 1);
    },
  },
  "the keys of a tool's schema in another order": {
    is: "miss",
    change: (kind, body) => {
      const schema = holders(toolsOf(kind, body), "properties").find((holder) => Object.keys(holder["properties"] as Body).length > 1);
      if (schema === undefined) return "no schema of two keys";
      schema["properties"] = Object.fromEntries(Object.entries(schema["properties"] as Body).reverse());
    },
  },
  "the system's first line changed": {
    is: "miss",
    change: (kind, body) => {
      const system = systemOf(kind, body);
      if (system.blocks.length === 0) return "no system";
      system.blocks[0]!["text"] = `X${String(system.blocks[0]!["text"])}`;
      system.write(system.blocks);
    },
  },
  "a clock at the head of the system": {
    is: "miss",
    change: (kind, body) => {
      const system = systemOf(kind, body);
      if (system.blocks.length === 0) return "no system";
      system.blocks[0]!["text"] = `Fixture clock: 2026-05-14 09:41. ${String(system.blocks[0]!["text"])}`;
      system.write(system.blocks);
    },
  },
  "a block added at the head of the system": {
    is: "miss",
    change: (kind, body) => {
      const system = systemOf(kind, body);
      system.blocks.unshift({ ...(kind === "anthropic" ? { type: "text" } : {}), text: "Fixture block in front." });
      system.write(system.blocks);
    },
  },
  "a later line of the system changed": {
    is: "miss",
    change: (kind, body) => {
      const system = systemOf(kind, body);
      if (system.blocks.length === 0) return "no system";
      system.blocks.at(-1)!["text"] = `${String(system.blocks.at(-1)!["text"])} X`;
      system.write(system.blocks);
    },
  },
  "a random id at the end of the system": {
    is: "miss",
    change: (kind, body) => {
      const system = systemOf(kind, body);
      if (system.blocks.length === 0) return "no system";
      system.blocks.at(-1)!["text"] = `${String(system.blocks.at(-1)!["text"])}\nFixture request 9f3a1c.`;
      system.write(system.blocks);
    },
  },
  "a block added at the end of the system": {
    is: "miss",
    change: (kind, body) => {
      const system = systemOf(kind, body);
      system.blocks.push({ ...(kind === "anthropic" ? { type: "text" } : {}), text: "Fixture block at the end." });
      system.write(system.blocks);
    },
  },
  "a message of the history rewritten": { is: "miss", change: (kind, body) => rewritten(kind, body, LATER, (json) => json.replace(LATER, "Wren is already up there, polishing the brass!")) },
  "a space added inside a message of the history": { is: "miss", change: (kind, body) => rewritten(kind, body, LATER, (json) => json.replace(LATER, `${LATER} `)) },
  "a message of the history removed": {
    is: "miss",
    change: (kind, body) => {
      const at = messageHolding(kind, body, EARLIER);
      if (at < 0) return "the text is not in it";
      messagesOf(kind, body).splice(at, 1);
    },
  },
  "two messages of the history swapped": {
    is: "miss",
    change: (kind, body) => {
      const list = messagesOf(kind, body);
      const at = messageHolding(kind, body, EARLIER);
      if (at < 1) return "the text is not in it";
      [list[at - 1], list[at]] = [list[at]!, list[at - 1]!];
    },
  },
  "the result the call before ends with rewritten": {
    is: "miss",
    change: (kind, body) => {
      const results = resultsOf(kind, body);
      if (results.length < 2) return "fewer than two results";
      const first = results[0]!;
      const key = Object.keys(first).find((name) => ["content", "output", "functionResponse"].includes(name))!;
      const was = first[key]!;
      first[key] = typeof was === "string" ? `${was} Fixture: rewritten.` : Array.isArray(was) ? [...was, { type: "text", text: "Fixture: rewritten." }] : { ...(was as Body), fixture: "rewritten" };
    },
  },
  "the model changed": {
    is: "miss",
    change: (_kind, body, request) => {
      if (body["model"] === undefined) request.url = request.url.replace(/models\/([^:]+)/, "models/$1-other");
      else body["model"] = `${String(body["model"])}-other`;
    },
  },
  "the thinking asked changed": {
    is: "miss",
    change: (kind, body) => {
      if (kind === "anthropic") body["thinking"] = { type: "enabled", budget_tokens: 1_024 };
      else if (kind === "gemini") (body["generationConfig"] as Body)["thinkingConfig"] = { thinkingBudget: 1_024 };
      else body["reasoning"] = { effort: "low" };
    },
  },
  "a tool choice added": {
    is: "miss",
    change: (kind, body) => {
      if (kind === "gemini") body["toolConfig"] = { functionCallingConfig: { mode: "ANY" } };
      else body["tool_choice"] = kind === "anthropic" ? { type: "any" } : "required";
    },
  },
  "a sampling setting added": { is: "miss", change: (kind, body) => void (kind === "gemini" ? ((body["generationConfig"] as Body)["temperature"] = 0.3) : (body["temperature"] = 0.3)) },
  "the cache's key changed": {
    is: "miss",
    change: (_kind, body) => {
      if (body["prompt_cache_key"] === undefined) return "no key in its body";
      body["prompt_cache_key"] = `${String(body["prompt_cache_key"])}0`;
    },
  },
  "the session's header changed": {
    is: "miss",
    change: (_kind, _body, { headers }) => {
      const name = ["session-id", "x-session-id", "x-affinity"].find((header) => headers[header] !== undefined);
      if (name === undefined) return "no header that keys a cache";
      headers[name] = `${headers[name]!}-other`;
    },
  },
  "every mark dropped": {
    is: "miss",
    change: (kind, body) => onlyAnthropic(kind) ?? void holders(body, "cache_control").forEach((holder) => delete holder["cache_control"]),
  },
  "the last block's mark dropped": {
    is: "miss",
    change: (kind, body) => onlyAnthropic(kind) ?? void delete blocksOf(body).at(-1)!["cache_control"],
  },
  "the last block's mark moved a block earlier": {
    is: "miss",
    change: (kind, body) => {
      if (onlyAnthropic(kind) !== undefined) return onlyAnthropic(kind);
      const blocks = blocksOf(body);
      blocks.at(-2)!["cache_control"] = blocks.at(-1)!["cache_control"]!;
      delete blocks.at(-1)!["cache_control"];
    },
  },
  "the system's mark dropped": {
    is: "miss",
    change: (kind, body) => onlyAnthropic(kind) ?? void delete (body["system"] as Body[]).at(-1)!["cache_control"],
  },
  "the tools' mark dropped": {
    is: "miss",
    change: (kind, body) => onlyAnthropic(kind) ?? void delete (body["tools"] as Body[]).at(-1)!["cache_control"],
  },
  "the front's mark dropped": {
    is: "miss",
    change: (kind, body) => {
      if (onlyAnthropic(kind) !== undefined) return onlyAnthropic(kind);
      const marked = blocksOf(body).filter((block) => block["cache_control"] !== undefined);
      if (marked.length < 2) return "no front's mark: its turn has no turn before";
      delete marked[0]!["cache_control"];
    },
  },
  "the reply's room changed": {
    is: "meant",
    change: (kind, body) => {
      if (kind === "gemini") (body["generationConfig"] as Body)["maxOutputTokens"] = 1_000;
      else body[["max_tokens", "max_output_tokens", "max_completion_tokens"].find((name) => body[name] !== undefined) ?? (kind === "responses" ? "max_output_tokens" : "max_tokens")] = 1_000;
    },
  },
  "the body laid out with other whitespace": { is: "meant", change: () => "laid out" },
  "a mark more, on the first block": {
    is: "meant",
    change: (kind, body) => onlyAnthropic(kind) ?? void (blocksOf(body)[0]!["cache_control"] = { type: "ephemeral" }),
  },
  "the system mark's lifetime changed": {
    is: "meant",
    change: (kind, body) => onlyAnthropic(kind) ?? void ((body["system"] as Body[]).at(-1)!["cache_control"] = { type: "ephemeral", ttl: "1h" }),
  },
};

/** The requests a change is made to: a call within the first turn that follows its agent's call before it, and the second turn's first call. */
function targetsOf(play: Play): { within: number; first: number } {
  const lead = play.calls[0]!.agent;
  const own = play.calls.flatMap((call, at) => (call.agent === lead ? [{ call, at }] : []));
  return { within: own.filter(({ call }) => call.turn === 0).at(-1)!.at, first: own.find(({ call }) => call.turn === 1)!.at };
}

/** Findings by what they name, for telling a change's from the plain play's. */
const named = (finding: Finding): string => `${finding.rule}@${finding.request}`;

describe("the check refuses each change a provider's cache misses on, and passes each change that is meant", () => {
  for (const family of [...FAMILIES, TWO_STEP]) {
    test(`on ${family.name}`, async () => {
      const play = await threeTurns(family);
      const plain = new Set(findings(play).map(named));
      const targets = targetsOf(play);
      const wrong: string[] = [];
      for (const [name, { is, change }] of Object.entries(CHANGES)) {
        for (const [where, target] of Object.entries(targets)) {
          const requests = structuredClone(play.requests);
          const r = requests[target]!;
          const body = JSON.parse(r.body) as Body;
          const why = change(family.kind === "two-step" ? "chat" : family.kind, body, r);
          if (why === "laid out") r.body = JSON.stringify(body, null, 2);
          else if (why !== undefined) continue;
          else r.body = JSON.stringify(body);
          const fresh = cachedStart(requests, { calls: play.calls, fronts: FRONTS, reads: READS }).filter((finding) => !plain.has(named(finding)));
          if ((fresh.length > 0) !== (is === "miss")) wrong.push(`${name}, at the ${where === "within" ? "call within a turn" : "turn's first call"} (request ${target}): ${is === "miss" ? "let through" : `refused: ${fresh.map((finding) => `${named(finding)} ${finding.detail}`).join("; ")}`}`);
        }
      }
      expect(wrong).toEqual([]);
    });
  }
});

/** Records whose marks miss today, each with why. */
const MISSES: Record<string, string> = {
  "wire/anthropic-prefill.json": "fails today: the narrator's request ends on its prefill, and pi-ai marks a last message only where it is the player's or the system's, so each turn's narrator reads only its system from the cache",
};

describe("every record the requests' tests keep carries its marks where they must sit", () => {
  const fixtures = join(import.meta.dir, "fixtures");
  for (const path of [...new Bun.Glob("wire*/*.json").scanSync(fixtures)].sort()) {
    const why = MISSES[path];
    (why === undefined ? test : test.failing)(why === undefined ? path : `${path} (${why})`, async () => {
      expect(cachedStart(JSON.parse(await readFile(join(fixtures, path), "utf8")) as Wired[])).toEqual([]);
    });
  }
});
