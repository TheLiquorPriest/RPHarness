// What the window puts in place over a request, made stored edits of the conversation's entries
// (`src/durable/edits.ts`, 4.88), held against Pi Durable itself: for each change the window makes
// (a result let go and brought back, a stretch of work let go, a text cut inside a placed message, a
// made-up result let go, what it lays after the work), the edits are written to a conversation on
// Pi's memory storage, and the request laid from Pi's context after them is the request the window
// put in place, message for message. Every text is invented.
import { expect, test } from "bun:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels, fauxProvider, type AssistantMessage, type Message, type Tool, type ToolResultMessage } from "@earendil-works/pi-ai";
import { type ContextView, type Conversation, createRegistry, type EntryDraft, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { requestLaid } from "../../src/durable/context";
import { editsOf, replaceAtView, type LaidRequest, type Span } from "../../src/durable/edits";

const TOOL: Tool = { name: "file_read", description: "Fixture: reads a file.", parameters: { type: "object", properties: {} } };
const OPTIONS = { first: true, opening: "Fixture keeper: you keep the log.", keyOf: () => undefined, notices: undefined, words: { unfinished: ({ tool }: { tool: string }) => `Fixture: ${tool} was stopped.`, cutShort: ({ tool }: { tool: string }) => `Fixture: ${tool} was cut short.` } };

const user = (text: string): Message => ({ role: "user", content: text, timestamp: 1 });
const asked = (...calls: string[]): AssistantMessage => ({
  role: "assistant",
  content: calls.map((id) => ({ type: "toolCall" as const, id, name: "file_read", arguments: {} })),
  api: "faux",
  provider: "faux",
  model: "faux-1",
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  stopReason: "toolUse",
  timestamp: 2,
});
const said = (text: string): AssistantMessage => ({ ...asked(), content: [{ type: "text", text }], stopReason: "stop" });
const result = (id: string, text: string): ToolResultMessage => ({ role: "toolResult", toolCallId: id, toolName: "file_read", content: [{ type: "text", text }], isError: false, timestamp: 3 });

/** A conversation on Pi's memory storage holding `drafts` after a baseline of one tool, as Pi writes it. */
async function conversation(drafts: readonly EntryDraft[]): Promise<{ harness: Harness; root: Conversation }> {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const harness = await Harness.open(new MemoryStorage(), { models, registry: createRegistry(), settings: { retry: { enabled: false }, compaction: { enabled: false } } }, context);
  const root = await harness.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
  await root.commit(async (tx) => {
    await tx.appendEntry(root.id, { kind: "rph.input", model: [user("Fixture: read the log.")] });
    await tx.appendEntry(root.id, { kind: "pi.system", model: [{ role: "system", content: "", toolsAdded: [TOOL], timestamp: 0 }] });
    for (const draft of drafts) await tx.appendEntry(root.id, draft);
  }, context);
  return { harness, root };
}

/** The request as it stands now. */
async function laidNow(root: Conversation): Promise<{ laid: LaidRequest; view: ContextView }> {
  const view = await root.context(context);
  return { laid: requestLaid(view, OPTIONS), view };
}

/** The request with the spans put in place, as the window puts them in place. */
function spliced(messages: readonly Message[], spans: readonly Span[]): Message[] {
  const out = [...messages];
  for (const span of [...spans].sort((a, b) => b.from - a.from)) out.splice(span.from, span.to - span.from, ...span.messages);
  return out;
}

/** Puts the spans in place as edits (and what is laid after every entry as an entry of its own), and gives the request laid from Pi's context after them. */
async function putInPlace(root: Conversation, spans: (laid: LaidRequest) => Span[]): Promise<{ expected: Message[]; after: Message[] }> {
  const { laid, view } = await laidNow(root);
  const asked = spans(laid);
  const { edits, appended } = editsOf(view, laid, asked);
  await root.commit(async (tx) => {
    await tx.appendEntry(root.id, { kind: "rph.window", edits, data: {} });
    if (appended.length > 0) await tx.appendEntry(root.id, { kind: "rph.input", model: appended });
  }, context);
  return { expected: spliced(laid.messages, asked), after: [...(await laidNow(root)).laid.messages] };
}

const WORK: EntryDraft[] = [
  { kind: "pi.assistant", model: [asked("c-1")] },
  { kind: "pi.tool-result", model: [result("c-1", "Fixture log: lit at dusk.")] },
  { kind: "pi.assistant", model: [asked("c-2")] },
  { kind: "pi.tool-result", model: [result("c-2", "Fixture log: trimmed at midnight.")] },
  { kind: "pi.assistant", model: [said("Fixture: lit at dusk.")] },
];

test("a result let go is its line in place of the result, and brought back is the result again, in the record", async () => {
  const { harness, root } = await conversation(WORK);
  const { laid: before } = await laidNow(root);
  const at = before.messages.findIndex((message) => message.role === "toolResult" && message.toolCallId === "c-1");
  const line = result("c-1", "Fixture line: the log's first read, 40 tokens.");
  const letGo = await putInPlace(root, () => [{ from: at, to: at + 1, messages: [line] }]);
  expect(letGo.after).toEqual(letGo.expected);
  const back = await putInPlace(root, () => [{ from: at, to: at + 1, messages: [before.messages[at]!] }]);
  expect(back.after).toEqual([...before.messages]);
  await harness.close(context);
});

test("a stretch of work let go is one line in place of every answer and result of it; the opening and what came before stay", async () => {
  const { harness, root } = await conversation(WORK);
  const { laid } = await laidNow(root);
  const from = laid.messages.findIndex((message) => message.role === "assistant");
  const to = laid.messages.findIndex((message) => message.role === "toolResult" && message.toolCallId === "c-2") + 1;
  const { expected, after } = await putInPlace(root, () => [{ from, to, messages: [user("Fixture line: two reads of the log.")] }]);
  expect(after).toEqual(expected);
  expect(after[0]?.role).toBe("system");
  await harness.close(context);
});

test("a text cut inside a placed message, and a second change of the same message later, stand as the newest edit of its entry", async () => {
  const { harness, root } = await conversation(WORK);
  const first = await putInPlace(root, () => [{ from: 1, to: 2, messages: [user("Fixture: read the [log, let go].")] }]);
  expect(first.after).toEqual(first.expected);
  const second = await putInPlace(root, () => [{ from: 1, to: 2, messages: [user("Fixture: [let go whole].")] }]);
  expect(second.after).toEqual(second.expected);
  await harness.close(context);
});

test("two spans of one request, in different entries, are put in place together", async () => {
  const { harness, root } = await conversation(WORK);
  const { expected, after } = await putInPlace(root, (laid) => {
    const one = laid.messages.findIndex((message) => message.role === "toolResult" && message.toolCallId === "c-1");
    const two = laid.messages.findIndex((message) => message.role === "toolResult" && message.toolCallId === "c-2");
    return [
      { from: one, to: one + 1, messages: [result("c-1", "Fixture line 1.")] },
      { from: two, to: two + 1, messages: [result("c-2", "Fixture line 2.")] },
    ];
  });
  expect(after).toEqual(expected);
  await harness.close(context);
});

test("a call whose result Pi makes up (the record holds none) is laid in the runner's words, and let go, its line stands after its answer", async () => {
  const { harness, root } = await conversation([{ kind: "pi.assistant", model: [asked("c-9")] }, { kind: "rph.input", model: [user("Fixture: and the bell?")] }]);
  const { laid } = await laidNow(root);
  const at = laid.messages.findIndex((message) => message.role === "toolResult");
  expect(laid.messages[at]).toMatchObject({ toolCallId: "c-9", content: [{ type: "text", text: "Fixture: file_read was stopped." }], isError: true });
  expect(laid.sources[at]).toEqual({ of: expect.any(Number) });
  const { expected, after } = await putInPlace(root, () => [{ from: at, to: at + 1, messages: [result("c-9", "Fixture line: the cut read.")] }]);
  expect(after).toEqual(expected);
  await harness.close(context);
});

test("what is laid after the work stands after every entry, in an entry of its own", async () => {
  const { harness, root } = await conversation(WORK);
  const { laid } = await laidNow(root);
  const { expected, after } = await putInPlace(root, () => [{ from: laid.messages.length, to: laid.messages.length, messages: [user("Fixture: the harbour's window, opened.")] }]);
  expect(after).toEqual(expected);
  await harness.close(context);
});

test("a span over the opening, which is no part of the record, or over another span, is refused", async () => {
  const { harness, root } = await conversation(WORK);
  const { laid, view } = await laidNow(root);
  expect(() => editsOf(view, laid, [{ from: 0, to: 1, messages: [] }])).toThrow("no part of the record");
  expect(() => editsOf(view, laid, [{ from: 1, to: 3, messages: [] }, { from: 2, to: 4, messages: [] }])).toThrow("over another");
  await harness.close(context);
});

test("only the observed Pi view can replace an entry and identical edits write nothing", async () => {
  const { harness, root } = await conversation([{ kind: "rph.input", model: [user("First.")] }]);
  try {
    const { view, laid } = await laidNow(root);
    const last = laid.messages.length - 1;
    const replace = (text: string) => root.commit((tx) =>
      replaceAtView(tx, root.id, view, laid, [{ from: last, to: last + 1, messages: [user(text)] }]), context);
    expect((await replace("First.")).edits).toEqual([]);
    expect((await replace("Second.")).edits).toHaveLength(1);
    await expect(replace("Third.")).rejects.toThrow("stale");
    expect((await laidNow(root)).laid.messages.at(-1)).toEqual(user("Second."));
    await root.commit((tx) => tx.appendEntry(root.id, { kind: "pi.compaction", head: "self", model: [user("Summary.")] }), context);
    const next = await laidNow(root);
    expect(next.laid.messages).not.toContainEqual(user("Second."));
    await expect(replace("Third.")).rejects.toThrow("stale");
  } finally { await harness.close(context); }
});
