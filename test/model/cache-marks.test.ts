// Where a request's cache marks go, and the lifetime each asks (series 1.2's plan, its section 5.1),
// on Anthropic's API: a mark at the end of what the request shares with the one the session's
// previous turn sent, made as pi-ai made its own; under `auto` the long lifetime of every mark but
// the request's last while the chat is in play, and the short one of all of them otherwise; never
// more than the four marks the API takes; the agent's opening a block of its own, apart from the
// prompt's system text pi-ai lays with it; a request that ends on a prefill marked before it; a setting for a connection and for a definition over
// `calls.cacheRetention`; an agent that makes one call asks none unless its definition's own setting
// names a lifetime; and with one lifetime asked and the front's mark switched off, the request as it
// always was. Every text is invented.

import { afterEach, describe, expect, test } from "bun:test";
import type { AssistantMessage, Message, SimpleStreamOptions, Tool } from "@earendil-works/pi-ai";
import type { ConnectionInput } from "../../src/contract";
import type { CacheSetting, LayerOptions } from "../../src/model";
import { fitMarks } from "../../src/model/cache";
import type { Rig, Script } from "./support";
import { anthropicStream, anthropicTurn, bodyOf, call, eventStream, rig, USER } from "./support";

const KEY = "sk-ant-api03-Ilse0123456789abcdefOkoro";
const LOOKUP: Tool = { name: "lookup", description: "Looks a thing up.", parameters: { type: "object", properties: { what: { type: "string" } } } };
const LORE = "The lore of the harbour: three wardens keep it, and the reeve keeps them.";
const EARLIER = "Ilse came down the quay at dusk.";
const NEWEST = "Where is Ilse now?";
const SAID: AssistantMessage = { role: "assistant", content: [{ type: "text", text: "She waits by the nets." }], api: "anthropic-messages", provider: "anthropic", model: "claude-sonnet-4-5", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: 1 };
/** A turn's request: the opening block with its tool, the lore, an earlier exchange, and this turn's message. */
const ASK: Message[] = [
  { role: "system", content: "You narrate a harbour town.", toolsAdded: [LOOKUP], timestamp: 1 },
  { role: "user", content: LORE, timestamp: 1 },
  { role: "user", content: EARLIER, timestamp: 1 },
  SAID,
  { role: "user", content: NEWEST, timestamp: 1 },
];

let r: Rig | undefined;
afterEach(async () => {
  await r?.done();
  r = undefined;
});

const answer: Script = () => eventStream(anthropicStream(anthropicTurn({ text: "At the quay." })));
const claude: ConnectionInput = { name: "Claude", provider: "anthropic", auth: "key", model: "claude-sonnet-4-5" };

/** The body a call sent, the run knowing `cache` of its request, the settings as `global` sets them, the definition's own retention `own`. */
async function bodyFor(cache: LayerOptions["cache"], global?: string, own?: CacheSetting): Promise<Record<string, unknown>> {
  r = rig({ script: answer, ...(global !== undefined ? { global } : {}) });
  const saved = await r.layer.api.save(USER, claude, KEY);
  const agent = await r.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off", ...(own !== undefined ? { cacheRetention: own } : {}) });
  const options: SimpleStreamOptions & LayerOptions = cache !== undefined ? { cache } : {};
  const said = await call(agent, ASK, options);
  expect(said.errorMessage).toBeUndefined();
  return bodyOf(r.sent[0]);
}

interface Block {
  text?: string;
  cache_control?: { type: string; ttl?: string };
}

/** Every mark a request places, in the order the API reads it: where, the text it ends, and its lifetime as written. */
function marksOf(body: Record<string, unknown>): { at: string; text: string; ttl: string | null }[] {
  const out: { at: string; text: string; ttl: string | null }[] = [];
  const take = (at: string, item: Block & { name?: string }): void => {
    if (item.cache_control !== undefined) out.push({ at, text: item.text ?? item.name ?? "", ttl: item.cache_control.ttl ?? null });
  };
  for (const tool of (body.tools ?? []) as (Block & { name?: string })[]) take("tools", tool);
  for (const block of (body.system ?? []) as Block[]) take("system", block);
  for (const message of (body.messages ?? []) as { content: string | Block[] }[]) for (const block of typeof message.content === "string" ? [] : message.content) take("messages", block);
  return out;
}

describe("the mark at the shared front", () => {
  test("goes on the block that ends what the request shares with the turn before, made as pi-ai made its own, between the system prompt's and the last message's", async () => {
    const body = await bodyFor({ front: [EARLIER, LORE] }, "calls:\n  cacheRetention: short\n");
    expect(marksOf(body)).toEqual([
      { at: "tools", text: "lookup", ttl: null },
      { at: "system", text: "You narrate a harbour town.", ttl: null },
      { at: "messages", text: EARLIER, ttl: null },
      { at: "messages", text: NEWEST, ttl: null },
    ]);
  });

  test("a text the request does not hold as a block's end is passed over for the next; with none held, no mark is added", async () => {
    const next = await bodyFor({ front: ["A message the request never held.", LORE] }, "calls:\n  cacheRetention: short\n");
    expect(marksOf(next).map((mark) => mark.text)).toEqual(["lookup", "You narrate a harbour town.", LORE, NEWEST]);
    await r?.done();
    const none = await bodyFor({ front: ["A message the request never held."] }, "calls:\n  cacheRetention: short\n");
    expect(marksOf(none).map((mark) => mark.text)).toEqual(["lookup", "You narrate a harbour town.", NEWEST]);
  });

  test("is not placed with `calls.cacheFront` off, nor where no lifetime is asked: with one lifetime asked and the switch off the request is byte for byte what it was", async () => {
    const plain = await bodyFor(undefined, "calls:\n  cacheRetention: short\n");
    await r?.done();
    const off = await bodyFor({ front: [EARLIER], inPlay: true }, "calls:\n  cacheRetention: short\n  cacheFront: false\n");
    expect(JSON.stringify(off)).toBe(JSON.stringify(plain));
    await r?.done();
    const none = await bodyFor({ front: [EARLIER], inPlay: true }, "calls:\n  cacheRetention: none\n");
    expect(JSON.stringify(none)).not.toContain("cache_control");
  });
});

describe("`auto`, as shipped", () => {
  test("while the chat is in play asks the long lifetime of the tools, the system prompt and the shared front, and the short one of the last message, which moves with every call", async () => {
    const body = await bodyFor({ front: [EARLIER], inPlay: true });
    expect(marksOf(body)).toEqual([
      { at: "tools", text: "lookup", ttl: "1h" },
      { at: "system", text: "You narrate a harbour town.", ttl: "1h" },
      { at: "messages", text: EARLIER, ttl: "1h" },
      { at: "messages", text: NEWEST, ttl: null },
    ]);
  });

  test("with the chat not in play asks the short lifetime of every mark, the front's among them", async () => {
    const body = await bodyFor({ front: [EARLIER] });
    expect(marksOf(body).map((mark) => [mark.text, mark.ttl])).toEqual([
      ["lookup", null],
      ["You narrate a harbour town.", null],
      [EARLIER, null],
      [NEWEST, null],
    ]);
  });

  test("an agent with no shared front, in play, keeps its tools and its system prompt long and its last message short", async () => {
    const body = await bodyFor({ inPlay: true });
    expect(marksOf(body).map((mark) => [mark.at, mark.ttl])).toEqual([
      ["tools", "1h"],
      ["system", "1h"],
      ["messages", null],
    ]);
  });
});

describe("whose setting holds", () => {
  test("a connection's own stands over `calls.cacheRetention`, and the definition's own over both", async () => {
    const onConnection = await bodyFor({ front: [EARLIER] }, "calls:\n  cacheRetention: short\nconnections:\n  Claude:\n    cacheRetention: long\n");
    expect(marksOf(onConnection).map((mark) => mark.ttl)).toEqual(["1h", "1h", "1h", "1h"]);
    await r?.done();
    const own = await bodyFor({ front: [EARLIER] }, "calls:\n  cacheRetention: short\nconnections:\n  Claude:\n    cacheRetention: long\n", "none");
    expect(JSON.stringify(own)).not.toContain("cache_control");
  });

  test("an agent that makes one call asks no cache, whatever its connection and `calls.cacheRetention` say, unless its definition's own setting names a lifetime", async () => {
    const settings = "calls:\n  cacheRetention: long\nconnections:\n  Claude:\n    cacheRetention: long\n";
    const oneCall = await bodyFor({ front: [EARLIER], inPlay: true, oneCall: true }, settings);
    expect(JSON.stringify(oneCall)).not.toContain("cache_control");
    await r?.done();
    const own = await bodyFor({ front: [EARLIER], inPlay: true, oneCall: true }, settings, "short");
    const marks = marksOf(own);
    expect(marks.length).toBeGreaterThan(0);
    expect(marks.every((mark) => mark.ttl === null)).toBe(true);
    await r?.done();
    // Not one call: the settings hold, as before.
    expect(marksOf(await bodyFor({ front: [EARLIER], inPlay: true }, settings)).map((mark) => mark.ttl)).toEqual(["1h", "1h", "1h", "1h"]);
  });
});

describe("the four marks the API takes", () => {
  /** A request as a sign-in's goes out: two lines of system prompt, each marked, the tools' mark and the last message's. */
  const signedIn = (): Record<string, unknown> => ({
    system: [
      { type: "text", text: "The sign-in's line.", cache_control: { type: "ephemeral", ttl: "1h" } },
      { type: "text", text: "You narrate a harbour town.", cache_control: { type: "ephemeral", ttl: "1h" } },
    ],
    tools: [{ name: "lookup", cache_control: { type: "ephemeral", ttl: "1h" } }],
    messages: [
      { role: "user", content: LORE },
      { role: "user", content: [{ type: "text", text: NEWEST, cache_control: { type: "ephemeral", ttl: "1h" } }] },
    ],
  });

  test("with the front's mark a fifth, the tools' mark gives way first: the system prompt's stands for it", () => {
    const payload = signedIn();
    fitMarks("anthropic-messages", payload, { front: [LORE], tailShort: true });
    expect(marksOf(payload)).toEqual([
      { at: "system", text: "The sign-in's line.", ttl: "1h" },
      { at: "system", text: "You narrate a harbour town.", ttl: "1h" },
      { at: "messages", text: LORE, ttl: "1h" },
      { at: "messages", text: NEWEST, ttl: null },
    ]);
  });

  test("the opening parted from the prompt's system text in the same block: the texts joined are the block's as it was, and past the four the opening's mark stands where the sign-in's line and the tools' give way", () => {
    const opening = "You narrate a harbour town.";
    const payload = signedIn();
    const system = payload["system"] as Block[];
    system[1]!.text = `${opening}\n\nThe preset: second person, present tense.`;
    const joined = system.map((block) => block.text).join("");
    fitMarks("anthropic-messages", payload, { front: [LORE], tailShort: true, opening });
    expect((payload["system"] as Block[]).map((block) => block.text).join("")).toBe(joined);
    expect(marksOf(payload)).toEqual([
      { at: "system", text: opening, ttl: "1h" },
      { at: "system", text: "\n\nThe preset: second person, present tense.", ttl: "1h" },
      { at: "messages", text: LORE, ttl: "1h" },
      { at: "messages", text: NEWEST, ttl: null },
    ]);
  });

  test("a request that ends on the assistant's prefilled start has its history marked on the last block before the prefill", () => {
    const payload = { system: [{ type: "text", text: "You narrate a harbour town.", cache_control: { type: "ephemeral" } }], messages: [{ role: "user", content: LORE }, { role: "user", content: NEWEST }, { role: "assistant", content: "Ilse" }] };
    fitMarks("anthropic-messages", payload, {});
    expect(marksOf(payload)).toEqual([
      { at: "system", text: "You narrate a harbour town.", ttl: null },
      { at: "messages", text: NEWEST, ttl: null },
    ]);
    // Past the effort pi-ai sets between messages, a system message with no block.
    const effort = { system: [{ type: "text", text: "You narrate a harbour town.", cache_control: { type: "ephemeral" } }], messages: [{ role: "user", content: NEWEST }, { role: "system", content: [], output_config: { effort: "high" } }, { role: "assistant", content: "Ilse" }] };
    fitMarks("anthropic-messages", effort, {});
    expect(marksOf(effort).at(-1)).toEqual({ at: "messages", text: NEWEST, ttl: null });
  });

  test("a request of another API, and one pi-ai placed no mark in, is left as it is", () => {
    const other = signedIn();
    const before = JSON.stringify(other);
    fitMarks("openai-responses", other, { front: [LORE], tailShort: true });
    expect(JSON.stringify(other)).toBe(before);
    const unmarked = { system: [{ type: "text", text: "You narrate a harbour town." }], messages: [{ role: "user", content: LORE }] };
    fitMarks("anthropic-messages", unmarked, { front: [LORE] });
    expect(JSON.stringify(unmarked)).not.toContain("cache_control");
  });
});

describe("the other shapes that carry Anthropic's marks", () => {
  const opening = "You narrate a harbour town.";
  const rest = "\n\nThe preset: second person, present tense.";
  const long = { type: "ephemeral", ttl: "1h" };

  test("chat completions in Anthropic's convention: the opening a part of its own in the system message, the front marked, the tools' mark given way past four, and the last mark the short lifetime", () => {
    const payload = {
      tools: [{ type: "function", function: { name: "lookup" }, cache_control: { ...long } }],
      messages: [
        { role: "system", content: [{ type: "text", text: `${opening}${rest}`, cache_control: { ...long } }] },
        { role: "user", content: LORE },
        { role: "assistant", content: "She waits by the nets." },
        { role: "user", content: [{ type: "text", text: NEWEST, cache_control: { ...long } }] },
      ],
    };
    fitMarks("openai-completions", payload, { front: [LORE], tailShort: true, opening });
    expect(payload).toEqual({
      tools: [{ type: "function", function: { name: "lookup" } }],
      messages: [
        { role: "system", content: [{ type: "text", text: opening, cache_control: long }, { type: "text", text: rest, cache_control: long }] },
        { role: "user", content: [{ type: "text", text: LORE, cache_control: long }] },
        { role: "assistant", content: "She waits by the nets." },
        { role: "user", content: [{ type: "text", text: NEWEST, cache_control: { type: "ephemeral" } }] },
      ],
    } as unknown as typeof payload);
  });

  test("chat completions in Anthropic's convention, ending on a prefill: the prefill's mark moves to the last part before it", () => {
    const payload = { messages: [{ role: "system", content: [{ type: "text", text: opening, cache_control: { type: "ephemeral" } }] }, { role: "user", content: NEWEST }, { role: "assistant", content: [{ type: "text", text: "Ilse", cache_control: { type: "ephemeral" } }] }] };
    fitMarks("openai-completions", payload, {});
    expect(payload.messages.slice(1)).toEqual([{ role: "user", content: [{ type: "text", text: NEWEST, cache_control: { type: "ephemeral" } }] }, { role: "assistant", content: [{ type: "text", text: "Ilse" }] }] as unknown as typeof payload.messages);
  });

  test("a chat completion with no mark of pi-ai's, as a provider that takes none is sent, is left as it is", () => {
    const payload = { messages: [{ role: "system", content: `${opening}${rest}` }, { role: "user", content: LORE }, { role: "user", content: NEWEST }] };
    const before = JSON.stringify(payload);
    fitMarks("openai-completions", payload, { front: [LORE], opening });
    expect(JSON.stringify(payload)).toBe(before);
  });

  test("Bedrock's Converse: each mark a point after the block it closes, the opening a block of its own with its point, the front's point, the last point the short lifetime", () => {
    const point = { type: "default", ttl: "1h" };
    const payload = {
      system: [{ text: `${opening}${rest}` }, { cachePoint: { ...point } }],
      toolConfig: { tools: [{ toolSpec: { name: "lookup" } }] },
      messages: [
        { role: "user", content: [{ text: LORE }] },
        { role: "assistant", content: [{ text: "She waits by the nets." }] },
        { role: "user", content: [{ text: NEWEST }, { cachePoint: { ...point } }] },
      ],
    };
    fitMarks("bedrock-converse-stream", payload, { front: [LORE], tailShort: true, opening });
    expect(payload).toEqual({
      system: [{ text: opening }, { cachePoint: point }, { text: rest }, { cachePoint: point }],
      // The tools' point, made and then given way: five past the four.
      toolConfig: { tools: [{ toolSpec: { name: "lookup" } }] },
      messages: [
        { role: "user", content: [{ text: LORE }, { cachePoint: point }] },
        { role: "assistant", content: [{ text: "She waits by the nets." }] },
        { role: "user", content: [{ text: NEWEST }, { cachePoint: { type: "default" } }] },
      ],
    } as unknown as typeof payload);
  });

  test("Bedrock's Converse ending on a prefill: a point after the last block before it; and a request with no point of pi-ai's is left as it is", () => {
    const payload = { system: [{ text: opening }, { cachePoint: { type: "default" } }], toolConfig: { tools: [{ toolSpec: { name: "lookup" } }] }, messages: [{ role: "user", content: [{ text: NEWEST }] }, { role: "assistant", content: [{ text: "Ilse" }] }] };
    fitMarks("bedrock-converse-stream", payload, {});
    expect(payload.messages[0]).toEqual({ role: "user", content: [{ text: NEWEST }, { cachePoint: { type: "default" } }] } as unknown as (typeof payload.messages)[0]);
    // With room among the four, the tools have their point, as pi-ai gives them on the other shapes.
    expect(payload.toolConfig.tools).toEqual([{ toolSpec: { name: "lookup" } }, { cachePoint: { type: "default" } }] as unknown as typeof payload.toolConfig.tools);
    const none = { system: [{ text: `${opening}${rest}` }], messages: [{ role: "user", content: [{ text: LORE }] }, { role: "assistant", content: [{ text: "Ilse" }] }] };
    const before = JSON.stringify(none);
    fitMarks("bedrock-converse-stream", none, { front: [LORE], opening });
    expect(JSON.stringify(none)).toBe(before);
  });
});
