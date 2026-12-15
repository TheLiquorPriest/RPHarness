// The cached start of a turn's requests (task 4.92), held on what each provider received
// (`cached-start.ts`), each request named by the stage's trace as an agent's call in a turn, with the
// moments meant to change its start: within a turn every call of an agent extends the one before;
// a later turn's first call shares the opening and the host's history through the front; on
// Anthropic's API a turn reads the history through the front the turn before marked, and every call
// carries its marks where they must sit. Three turns of three calls are played on each family of
// request (Anthropic's Messages, OpenAI's Responses, a chat-completions server's through OpenRouter,
// Google's Gemini, DeepSeek's in the two-step form with a prefill, OpenRouter's Anthropic models over
// chat completions in Anthropic's convention, and Bedrock's Claude, whose server speaks HTTP/2 and
// answers in Bedrock's event stream), over a server answered from a script, each turn's prompt the
// one before with the reply and a new message added, as a chat grows; no record is kept. On each of
// the three shapes that carry Anthropic's marks, the moments: a thing let go and brought back, a
// fork, a compaction, a handoff, a restart, a branched chat, and the two-step narrator's prefill.
// Then the check is held to what it claims: a
// table of changes, each made to one request of those plays on every family it applies to, where
// every change a provider's cache would miss on is refused and every change that is meant passes.
// And every record the requests' tests keep (`fixtures/wire*/`) carries its marks where they must sit.
//
// A turn with no turn before marks the end of its own history, and a branched chat's first turn finds
// the turn it follows in the chat it was branched from, so the turn after either reads all of it from
// the cache; and the opening is a system block of its own, apart from the prompt's own system text,
// so a handoff, which lets that text go, keeps the opening's cached start.
// Every name, key and text is invented.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type ServerHttp2Stream } from "node:http2";
import { join } from "node:path";
import type { Provider } from "@earendil-works/pi-ai";
import { amazonBedrockProvider } from "@earendil-works/pi-ai/providers/amazon-bedrock";
import type { ConnectionInput, JsonValue, PromptMessage, TurnRequest } from "../../src/contract";
import { type Call, cachedStart, callsOf, type Finding } from "./cached-start";
import { CHARACTER, CHAT, heard, png, PROMPT, request, type Stage, stage, type StageOptions, USER } from "./support";
import { type Api, apiOf, bedrockRefusal, bedrockRefused, bedrockStreamed, idOf, type Step, streamed } from "./wire-answers";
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

type Kind = "anthropic" | "responses" | "chat" | "gemini" | "two-step" | "chat-anthropic" | "bedrock";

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
/** The two shapes besides Anthropic's Messages that carry its marks. */
const OPENROUTER_CLAUDE: Family = { name: "OpenRouter's Anthropic models over chat completions", kind: "chat-anthropic", connection: { name: "OpenRouter Claude", provider: "openrouter", auth: "key", model: "anthropic/claude-sonnet-5:batch" }, key: KEY };
const BEDROCK: Family = { name: "Bedrock's Claude", kind: "bedrock", connection: { name: "Bedrock", provider: "amazon-bedrock", auth: "key", model: "anthropic.claude-haiku-4-5-20251001-v1:0" }, key: "bedrock-api-key-start-0123456789" };
/** The families whose provider keeps only what ends at a mark. */
const MARKED: readonly Family[] = [ANTHROPIC, OPENROUTER_CLAUDE, BEDROCK];
/** The API a family's requests speak, for the ids of the calls its server answers with. */
const API_OF: Record<Kind, Api> = { anthropic: "anthropic", responses: "responses", chat: "chat", gemini: "gemini", "two-step": "chat", "chat-anthropic": "chat", bedrock: "bedrock" };
const TWO_STEP: Family = { name: "DeepSeek's, in the two-step form whose narrator goes on from a prefill", kind: "two-step", connection: { name: "DeepSeek", provider: "deepseek", auth: "key", model: "deepseek-v4-pro" }, key: KEY };

let open: Stage | undefined;
const closing: (() => void)[] = [];
afterEach(async () => {
  await open?.close();
  open = undefined;
  for (const close of closing.splice(0)) close();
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

/** Bedrock's server: HTTP/2, each request kept as it came, answered in Bedrock's event stream with the next of `steps`; and a stand-in for pi-ai's Bedrock provider whose models are at its address. */
async function bedrockServer(steps: Step[]): Promise<{ requests: Wired[]; provider: Provider }> {
  const requests: Wired[] = [];
  const h2 = createServer();
  h2.on("stream", (stream: ServerHttp2Stream, headers) => {
    let body = "";
    stream.on("data", (chunk: Buffer) => {
      body += chunk.toString("utf8");
    });
    stream.on("end", () => {
      const named = Object.fromEntries(Object.entries(headers).flatMap(([name, value]) => (name.startsWith(":") ? [] : [[name, String(value)]])));
      requests.push({ url: `${address}${String(headers[":path"])}`, method: String(headers[":method"]), headers: named, body });
      // A request Bedrock's Converse refuses by its rules is refused here as it would be.
      const refused = bedrockRefused(body);
      if (refused !== undefined) {
        const refusal = bedrockRefusal(refused);
        stream.respond({ ":status": refusal.status, ...refusal.headers });
        stream.end(refusal.body);
        return;
      }
      stream.respond({ ":status": 200, "content-type": "application/vnd.amazon.eventstream" });
      stream.end(Buffer.from(bedrockStreamed(steps.shift() ?? { text: REPLY }, requests.length)));
    });
  });
  await new Promise<void>((listening) => h2.listen(0, "127.0.0.1", () => listening()));
  closing.push(() => h2.close());
  const address = `http://127.0.0.1:${(h2.address() as { port: number }).port}`;
  const real = amazonBedrockProvider();
  return { requests, provider: { ...real, getModels: () => real.getModels().map((model) => ({ ...model, baseUrl: address })) } };
}

/** A stage on one connection of `family`, its default, every call answered by `steps`; `played` reads what it sent with the turns' ids in the order they were played. */
async function on(family: Family, steps: Step[], options: Partial<StageOptions> = {}) {
  const bedrock = family.kind === "bedrock" ? await bedrockServer(steps) : undefined;
  const wire = bedrock ?? server(steps);
  const s = (open = await stage({ fetch: "fetch" in wire ? wire.fetch : globalThis.fetch, ...(bedrock !== undefined ? { providers: [bedrock.provider] } : {}), answers: [], ...options }));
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
  for (const family of [...FAMILIES, TWO_STEP, OPENROUTER_CLAUDE, BEDROCK]) {
    test(`on a connection of ${family.name}`, async () => {
      expect(findings(await threeTurns(family))).toEqual([]);
    });
  }
});

for (const MARKS of MARKED) describe(`on ${MARKS.name}, where the provider keeps only what ends at a mark`, () => {
  /** The id of the call the server's `n`th request is answered with, on this family. */
  const id = (n: number): string => idOf(API_OF[MARKS.kind], n);

  test("the second turn of a session reads the first turn's history from the cache: a turn with no turn before marks the end of its own history", async () => {
    expect(findings(await threeTurns(MARKS))).toEqual([]);
  });

  test("a tool that answers with a picture: each request after it keeps one mark at its end, on a part its shape marks, and the opening's block its own", async () => {
    const lead = "---\nname: chief\ndescription: Fixture lead with a camera.\nmodel: default\ntools: [lamp_photo, todo]\ngiven:\n  - prompt:*\n  - briefing\n---\nFixture chief: you run the turn and answer between <reply> and </reply>.\n";
    const picture = { type: "image" as const, data: Buffer.from(png(40, 30)).toString("base64"), mimeType: "image/png" };
    const { play, played } = await on(MARKS, [{ call: "lamp_photo", args: {} }, TURN[0]!, { text: REPLY }, ...TURN], { files: { ".agents/chief.md": lead }, tools: { lamp_photo: { tier: "read", description: "Fixture: a picture of the lamp room.", run: async () => ({ content: [{ type: "text", text: "The lamp room." }, picture] }) } } });
    await play(led("t1", 0, undefined, { lead: "chief" }));
    await play(led("t2", 1, "t1", { lead: "chief" }));
    expect(findings(played())).toEqual([]);
  });

  test("the two-step narrator's request, which ends on its prefilled start, has its history marked before the prefill, and each turn's narrator reads the history the turn before marked", async () => {
    const { play, played } = await on(MARKS, [...NARRATED, ...NARRATED, ...NARRATED], { drafted: true });
    await play(prefilled("t1", 0));
    await play(prefilled("t2", 1, "t1"));
    await play(prefilled("t3", 2, "t2"));
    const sent = played();
    expect(sent.requests).toHaveLength(12);
    expect(findings(sent)).toEqual([]);
  });

  test("a thing let go, then brought back: each call after extends the call before it up to the thing, and the next turn reads the history the turn before marked", async () => {
    const steps: Step[] = [
      { call: "todo", args: { items: [{ text: "look at the sea", done: false }] } },
      { call: "window", args: { let_go: [{ name: `call:${id(1)}` }] } },
      { call: "window", args: { bring_back: [`call:${id(1)}`] } },
      { text: REPLY },
      ...TURN,
      ...TURN,
    ];
    const { play, played } = await on(MARKS, steps, { files: { ".agents/chief.md": CHIEF } });
    await play(led("t1", 0, undefined, { lead: "chief" }));
    await play(led("t2", 1, "t1", { lead: "chief" }));
    await play(led("t3", 2, "t2", { lead: "chief" }));
    const sent = played();
    expect(sent.calls.map((call) => call.moment?.kind)).toEqual([undefined, undefined, "let-go", "bring-back", undefined, undefined, undefined, undefined, undefined, undefined]);
    expect(findings(sent)).toEqual([]);
  });

  test("an at-hand item brought back keeps the entire cached prefix through the work so far untouched and lays the item whole after the work", async () => {
    const chart = `${CHARACTER}/${CHAT}/persistent-workspace/chart.md`;
    const CHART = `Fixture chart: ${"the reef lies a cable east of the rock; ".repeat(20)}`.trim();
    const atHandChief = CHIEF.replace("  - briefing\n", "  - briefing\n  - at-hand:file:persistent-workspace/chart.md\n");
    const steps: Step[] = [
      { call: "todo", args: { items: [{ text: "check the chart", done: false }] } },
      { call: "window", args: { bring_back: ["given:file:persistent-workspace/chart.md"] } },
      { text: REPLY },
      ...TURN,
    ];
    const { play, played } = await on(MARKS, steps, { files: { ".agents/chief.md": atHandChief, [`chats/${chart}`]: `${CHART}\n` } });
    await play(led("t1", 0, undefined, { lead: "chief" }));
    await play(led("t2", 1, "t1", { lead: "chief" }));
    const sent = played();
    expect(sent.requests[2]!.body).toContain("At hand: given:file:persistent-workspace/chart.md");
    expect(sent.requests[2]!.body).toContain(CHART);
    expect(findings(sent)).toEqual([]);
  });

  test("a small edit to an opening file between turns keeps the cached opening block unchanged and sends file_changed after the briefing", async () => {
    const writingChief = CHIEF.replace("tools: [todo, window, task]\n", "tools: [todo, window, task]\nreads: [WRITING]\n");
    const { s, play, played } = await on(MARKS, [...TURN, ...TURN], { files: { ".agents/chief.md": writingChief, "WRITING.md": "# Writing\n\nFixture: keep it brief.\n" } });
    await play(led("t1", 0, undefined, { lead: "chief" }));
    await writeFile(join(s.dir, "files", "WRITING.md"), "# Writing\n\nFixture: keep it brief and clear.\n");
    await play(led("t2", 1, "t1", { lead: "chief" }));
    const sent = played();
    expect(sent.requests[3]!.body).toContain("@global/WRITING.md was changed since this session opened.");
    expect(findings(sent)).toEqual([]);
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
    const made = await on(MARKS, steps, {
      filesPort: ear.wrap,
      tools: { fixture_tide: tide },
      config: "files:\n  watchPolling: true\nstack:\n  pins:\n    - { file: persistent-workspace/plan.md, agent: chief }\n",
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
    expect(
      refused((body) => {
        const system = systemOf(MARKS.kind, body);
        system.blocks[0]!["text"] = `X${String(system.blocks[0]!["text"])}`;
        system.write(system.blocks);
      }).map((finding) => finding.rule),
    ).toContain("opening");
    expect(refused((body) => void messagesOf(MARKS.kind, body).splice(0, 1)).map((finding) => finding.rule)).toContain("extends");
    const leftOut = refused((body) => {
      const messages = messagesOf(MARKS.kind, body);
      messages.splice(messages.findLastIndex((message) => JSON.stringify(message).includes("sail at the second tide")), 1);
    });
    expect(leftOut.map((finding) => finding.detail)).toContain("given:file:persistent-workspace/plan.md is not handed again after all request 0 held");
  });

  test("a pinned file removed in the middle of a run is told once by the line for what could not be found, in the old copy's place; one that comes back after is handed again as new", async () => {
    const plan = `${CHARACTER}/${CHAT}/persistent-workspace/plan.md`;
    const ear = heard();
    let s: Stage | undefined;
    const fixture = (description: string, change: () => Promise<void>) => ({
      tier: "read" as const,
      description,
      run: async () => {
        await ear.until(() => ear.covers("persistent-workspace/plan.md"));
        const heardBefore = ear.paths.length;
        await change();
        await ear.until(() => ear.paths.slice(heardBefore).includes("persistent-workspace/plan.md"));
        return { content: [{ type: "text" as const, text: "Done." }] };
      },
    });
    const at = () => join(s!.dir, "files", "chats", plan);
    const steps: Step[] = [{ call: "fixture_gone", args: {} }, { call: "todo", args: { items: [{ text: "look at the sea", done: false }] } }, { call: "fixture_back", args: {} }, { text: REPLY }];
    const chief = CHIEF.replace("tools: [todo, window, task]", "tools: [todo, window, task, fixture_gone, fixture_back]");
    const made = await on(MARKS, steps, {
      filesPort: ear.wrap,
      tools: { fixture_gone: fixture("Fixture tool: the plan is torn up.", () => rm(at())), fixture_back: fixture("Fixture tool: the plan is written again.", () => writeFile(at(), "Fixture plan: sail at the third tide.\n")) },
      config: "files:\n  watchPolling: true\nstack:\n  pins:\n    - { file: persistent-workspace/plan.md, agent: chief }\n",
      files: { ".agents/chief.md": chief, [`chats/${plan}`]: "Fixture plan: sail at the first tide.\n" },
    });
    s = made.s;
    await made.play(led("t1", 0, undefined, { lead: "chief" }));
    const sent = made.played();
    // Told once where it went, and once where it came back; the request between them hands nothing.
    expect(sent.calls.map((call) => call.moment?.kind)).toEqual([undefined, "replaced", undefined, "replaced"]);
    expect(findings(sent)).toEqual([]);
    expect(sent.requests[1]!.body).not.toContain("sail at the first tide");
    expect(sent.requests[2]!.body).not.toContain("sail at the first tide");
    expect(sent.requests[3]!.body).toContain("sail at the third tide");
  });

  test("a fork's first call is the call that asked for it, whole", async () => {
    const steps: Step[] = [{ call: "task", args: { pieces: [{ brief: "Fixture brief: weigh the sea.", fork: true }] } }, { text: "Fixture fork: the sea is weighed." }, { text: REPLY }];
    const { play, played } = await on(MARKS, steps, { files: { ".agents/chief.md": CHIEF } });
    await play(led("t1", 0, undefined, { lead: "chief" }));
    const sent = played();
    expect(sent.calls.map((call) => call.moment?.kind)).toEqual([undefined, "fork", undefined]);
    expect(findings(sent)).toEqual([]);
  });

  test("after a restart, the next turn reads from the cache the history the turn before marked", async () => {
    const { s, play, played } = await on(MARKS, [...TURN, ...TURN, ...TURN]);
    await play(led("t1", 0));
    await play(led("t2", 1, "t1"));
    await s.restart(true);
    await play(led("t3", 2, "t2"));
    expect(findings(played())).toEqual([]);
  });

  test("after a compaction, the turn's calls keep the opening and the history through the front, and the next turn reads it from the cache", async () => {
    const save = "Fixture save rule: record what should last, then say you are done.";
    const rule = `---\ndescription: Fixture - the lead's call before a compaction.\nagents: [lead]\nat: before-compaction\nrepeat: always\n---\n${save}\n`;
    const { s, play, played } = await on(MARKS, [...TURN, ...TURN, ...TURN, { text: "Saved." }, { text: "Fixture summary." }, ...TURN, ...TURN], { config: "compaction:\n  keepTurns: 2\n", files: { ".rules/fixture-save.md": rule } });
    await play(led("t1", 0));
    await play(led("t2", 1, "t1"));
    await play(led("t3", 2, "t2"));
    await s.harness.sessions!.compact({ user: USER, chat: CHAT, session: "s1" });
    await play(led("t4", 3, "t3"));
    await play(led("t5", 4, "t4"));
    const sent = played();
    expect(sent.calls.filter((call) => call.moment?.kind === "compaction")).toHaveLength(1);
    expect(findings(sent)).toEqual([]);
  });

  /** A turn whose lead notes a line, hands off, then replies, and a turn after it. */
  async function handedOff(): Promise<Play> {
    const handoff: Step = { call: "window", args: { handoff: { note: "Fixture note: the sea was looked at.", keep: [] } } };
    const { play, played } = await on(MARKS, [TURN[0]!, handoff, { text: REPLY }, ...TURN], { files: { ".agents/chief.md": CHIEF } });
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
    expect(findings(await handedOff())).toEqual([]);
  });

  test("a handoff keeps the system's cached start: the opening is a system block of its own, apart from the prompt's own system text, which the handoff lets go", async () => {
    expect(findings(await handedOff()).filter(handoffsSystem)).toEqual([]);
  });

  /** A chat branched from the stage's at its second turn: its first two turns played after the stage's two, its line going on from the turn it was branched at. */
  async function branched(): Promise<Play> {
    const { s, play, played } = await on(MARKS, [...TURN, ...TURN, ...TURN, ...TURN]);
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
    expect(findings(await branched())).toEqual([]);
  });

  test("the second turn of a branched chat reads its first turn's history from the cache: a branch's first turn finds the turn it follows in the chat it was branched from, and marks its front", async () => {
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
  if (kind === "bedrock") return (body["toolConfig"] as Body)["tools"] as JsonValue[];
  const tools = body["tools"] as JsonValue[];
  return kind === "gemini" ? ((tools[0] as Body)["functionDeclarations"] as JsonValue[]) : tools;
}

/** The system's texts as blocks a change edits, and how they are written back. */
function systemOf(kind: Kind, body: Body): { blocks: Body[]; write: (blocks: Body[]) => void } {
  if (kind === "anthropic") return { blocks: body["system"] as Body[], write: (blocks) => (body["system"] = blocks) };
  if (kind === "bedrock") {
    // Each block with the point after it, where it had one.
    const list = body["system"] as Body[];
    const pointAfter = new Map(list.flatMap((block, at) => (block["cachePoint"] === undefined && list[at + 1]?.["cachePoint"] !== undefined ? [[block, list[at + 1]!] as const] : [])));
    return { blocks: list.filter((block) => block["cachePoint"] === undefined), write: (blocks) => (body["system"] = blocks.flatMap((block) => [block, ...(pointAfter.has(block) ? [pointAfter.get(block)!] : [])])) };
  }
  if (kind === "chat-anthropic") {
    const lead = (body["messages"] as Body[])[0]!;
    return { blocks: lead["content"] as Body[], write: (blocks) => (lead["content"] = blocks) };
  }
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
  if (kind === "bedrock") return holders(body["messages"], "toolResult");
  if (kind === "responses") return (body["input"] as Body[]).filter((item) => item["type"] === "function_call_output");
  if (kind === "gemini") return holders(body["contents"], "functionResponse");
  return (body["messages"] as Body[]).filter((message) => message["role"] === "tool");
}

/** A place a mark closes, as its shape writes the mark: on the block (`cache_control`), or as Bedrock's point after it. */
interface Spot {
  marked(): boolean;
  /** The mark it carries; none where it carries none. */
  mark(): Body | undefined;
  set(mark: Body): void;
  drop(): void;
}

function spotsIn(kind: Kind, list: Body[]): Spot[] {
  if (kind === "bedrock") {
    return list
      .filter((block) => block["cachePoint"] === undefined)
      .map((block) => {
        const point = (): Body | undefined => {
          const next = list[list.indexOf(block) + 1];
          return next?.["cachePoint"] !== undefined ? next : undefined;
        };
        return {
          marked: () => point() !== undefined,
          mark: () => point()?.["cachePoint"] as Body | undefined,
          set: (mark) => {
            const at = point();
            if (at !== undefined) at["cachePoint"] = mark;
            else list.splice(list.indexOf(block) + 1, 0, { cachePoint: mark });
          },
          drop: () => {
            const at = point();
            if (at !== undefined) list.splice(list.indexOf(at), 1);
          },
        };
      });
  }
  return list.map((block) => ({
    marked: () => block["cache_control"] !== undefined,
    mark: () => block["cache_control"] as Body | undefined,
    set: (mark) => {
      block["cache_control"] = mark;
    },
    drop: () => {
      delete block["cache_control"];
    },
  }));
}

/** A request's marks on a shape that carries them: its tools', its system blocks' and its messages' blocks', in its provider's order; a message's bare text made its one block. */
function marksOf(kind: Kind, body: Body): { tools: Spot[]; system: Spot[]; blocks: Spot[] } {
  const messages = (kind === "chat-anthropic" ? (body["messages"] as Body[]).slice(1) : (body["messages"] as Body[])).map((message) => {
    if (typeof message["content"] === "string") message["content"] = [{ type: "text", text: message["content"] }];
    return message;
  });
  const tools = kind === "bedrock" ? ((body["toolConfig"] as Body | undefined)?.["tools"] as Body[] | undefined) ?? [] : ((body["tools"] as Body[] | undefined) ?? []);
  const system = kind === "chat-anthropic" ? ((body["messages"] as Body[])[0]!["content"] as Body[]) : (body["system"] as Body[]);
  return { tools: spotsIn(kind, tools), system: spotsIn(kind, system), blocks: messages.flatMap((message) => (Array.isArray(message["content"]) ? spotsIn(kind, message["content"] as Body[]) : [])) };
}

/** The mark a shape writes, of the short lifetime. */
const SHORT = (kind: Kind): Body => (kind === "bedrock" ? { type: "default" } : { type: "ephemeral" });

const onlyAnthropic = (kind: Kind): string | undefined => (kind === "anthropic" || kind === "chat-anthropic" || kind === "bedrock" ? undefined : "no marks on its API");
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
      const key = Object.keys(first).find((name) => ["content", "output", "functionResponse", "toolResult"].includes(name))!;
      const was = first[key]!;
      first[key] = typeof was === "string" ? `${was} Fixture: rewritten.` : Array.isArray(was) ? [...was, { type: "text", text: "Fixture: rewritten." }] : { ...(was as Body), fixture: "rewritten" };
    },
  },
  "the model changed": {
    is: "miss",
    change: (kind, body, request) => {
      if (kind === "bedrock") request.url = request.url.replace(/\/model\/([^/]+)\//, "/model/$1-other/");
      else if (body["model"] === undefined) request.url = request.url.replace(/models\/([^:]+)/, "models/$1-other");
      else body["model"] = `${String(body["model"])}-other`;
    },
  },
  "the thinking asked changed": {
    is: "miss",
    change: (kind, body) => {
      if (kind === "anthropic") body["thinking"] = { type: "enabled", budget_tokens: 1_024 };
      else if (kind === "bedrock") body["additionalModelRequestFields"] = { thinking: { type: "enabled", budget_tokens: 1_024 } };
      else if (kind === "gemini") (body["generationConfig"] as Body)["thinkingConfig"] = { thinkingBudget: 1_024 };
      else body["reasoning"] = { effort: "low" };
    },
  },
  "a tool choice added": {
    is: "miss",
    change: (kind, body) => {
      if (kind === "gemini") body["toolConfig"] = { functionCallingConfig: { mode: "ANY" } };
      else if (kind === "bedrock") (body["toolConfig"] as Body)["toolChoice"] = { any: {} };
      else body["tool_choice"] = kind === "anthropic" ? { type: "any" } : "required";
    },
  },
  "a sampling setting added": { is: "miss", change: (kind, body) => void (kind === "gemini" ? ((body["generationConfig"] as Body)["temperature"] = 0.3) : kind === "bedrock" ? ((body["inferenceConfig"] as Body)["temperature"] = 0.3) : (body["temperature"] = 0.3)) },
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
    change: (kind, body) => {
      if (onlyAnthropic(kind) !== undefined) return onlyAnthropic(kind);
      const { tools, system, blocks } = marksOf(kind, body);
      for (const spot of [...tools, ...system, ...blocks]) spot.drop();
    },
  },
  "the last block's mark dropped": {
    is: "miss",
    change: (kind, body) => onlyAnthropic(kind) ?? void marksOf(kind, body).blocks.at(-1)!.drop(),
  },
  "the last block's mark moved a block earlier": {
    is: "miss",
    change: (kind, body) => {
      if (onlyAnthropic(kind) !== undefined) return onlyAnthropic(kind);
      const { blocks } = marksOf(kind, body);
      const mark = blocks.at(-1)!.mark()!;
      blocks.at(-1)!.drop();
      blocks.at(-2)!.set(mark);
    },
  },
  "the system's mark dropped": {
    is: "miss",
    change: (kind, body) => onlyAnthropic(kind) ?? void marksOf(kind, body).system.at(-1)!.drop(),
  },
  "the tools' mark dropped": {
    is: "miss",
    change: (kind, body) => {
      if (onlyAnthropic(kind) !== undefined) return onlyAnthropic(kind);
      const last = marksOf(kind, body).tools.at(-1)!;
      // Past the four marks the API takes, the tools' mark gives way to the opening's block, which stands for it.
      if (!last.marked()) return "no mark on its tools: the opening's block stands for it";
      last.drop();
    },
  },
  "the opening's block's mark dropped, where the opening is a block of its own": {
    is: "miss",
    change: (kind, body) => {
      if (onlyAnthropic(kind) !== undefined) return onlyAnthropic(kind);
      const { system } = marksOf(kind, body);
      if (system.length < 2) return "the opening is no block of its own";
      system.at(-2)!.drop();
    },
  },
  "the front's mark dropped": {
    is: "miss",
    change: (kind, body) => {
      if (onlyAnthropic(kind) !== undefined) return onlyAnthropic(kind);
      const marked = marksOf(kind, body).blocks.filter((spot) => spot.marked());
      if (marked.length < 2) return "no front's mark: its turn has no turn before";
      marked[0]!.drop();
    },
  },
  "the reply's room changed": {
    is: "meant",
    change: (kind, body) => {
      if (kind === "gemini") (body["generationConfig"] as Body)["maxOutputTokens"] = 1_000;
      else if (kind === "bedrock") (body["inferenceConfig"] as Body)["maxTokens"] = 1_000;
      else body[["max_tokens", "max_output_tokens", "max_completion_tokens"].find((name) => body[name] !== undefined) ?? (kind === "responses" ? "max_output_tokens" : "max_tokens")] = 1_000;
    },
  },
  "the body laid out with other whitespace": { is: "meant", change: () => "laid out" },
  "a mark more, on the first block": {
    is: "meant",
    change: (kind, body) => onlyAnthropic(kind) ?? void marksOf(kind, body).blocks[0]!.set(SHORT(kind)),
  },
  "the system mark's lifetime changed": {
    is: "meant",
    change: (kind, body) => onlyAnthropic(kind) ?? void marksOf(kind, body).system.at(-1)!.set({ ...SHORT(kind), ttl: "1h" }),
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
  for (const family of [...FAMILIES, TWO_STEP, OPENROUTER_CLAUDE, BEDROCK]) {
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
const MISSES: Record<string, string> = {};

describe("every record the requests' tests keep carries its marks where they must sit", () => {
  const fixtures = join(import.meta.dir, "fixtures");
  for (const path of [...new Bun.Glob("wire*/*.json").scanSync(fixtures)].sort()) {
    const why = MISSES[path];
    (why === undefined ? test : test.failing)(why === undefined ? path : `${path} (${why})`, async () => {
      expect(cachedStart(JSON.parse(await readFile(join(fixtures, path), "utf8")) as Wired[])).toEqual([]);
    });
  }
});
