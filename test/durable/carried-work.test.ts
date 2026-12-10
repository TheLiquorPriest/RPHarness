// An earlier build's work carried once onto Pi's context of its conversation (`src/durable/carried-work.ts`,
// 4.88), held against Pi Durable itself: a talk the published build kept as its records keep it (its
// work in a record of the work, a message given and taken by no request, a call its run was cut in
// with no result) is carried by the drafts written in the commit that begins its next run, and the
// request laid from Pi's context then is the earlier build's request: the work as it stood, the cut
// call answered in the runner's words, the untaken message once, then the new one. Nothing the
// earlier build wrote changes. Every text is invented.
import { expect, test } from "bun:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels, fauxProvider, type AssistantMessage, type Message } from "@earendil-works/pi-ai";
import { createRegistry, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { CARRIED_WORK, carriedDrafts, earlier } from "../../src/durable/carried-work";
import { requestLaid } from "../../src/durable/context";
import { entriesOf } from "../../src/durable/view";

const asked: AssistantMessage = {
  role: "assistant",
  content: [{ type: "toolCall", id: "l-1", name: "lamp_check", arguments: {} }],
  api: "faux",
  provider: "faux",
  model: "faux-1",
  usage: { input: 900, output: 12, cacheRead: 0, cacheWrite: 0, totalTokens: 912, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  stopReason: "toolUse",
  timestamp: 2,
};
const first: Message = { role: "user", content: "Fixture: is the lamp lit?", timestamp: 0 };
const given: Message = { role: "user", content: [{ type: "text", text: "Fixture: and ring the fog bell too." }], timestamp: 0 };
const next: Message = { role: "user", content: "Fixture: and now?", timestamp: 0 };
const WORDS = { unfinished: ({ tool }: { tool: string }) => `${tool} was stopped before it finished. Fixture.` };

test("a talk an earlier build left cut in a tool call, with a message given that no request took, goes on with the same request: the cut call answered in the runner's words, the untaken message once, first", async () => {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const harness = await Harness.open(new MemoryStorage(), { models, registry: createRegistry(), settings: { retry: { enabled: false }, compaction: { enabled: false } } }, context);
  const root = await harness.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
  // As the published build kept it: the talk's message stored, its run's start, the baseline, a record of the work holding the message, the answer whose call was cut, a message given while it worked.
  await root.commit(async (tx) => {
    await tx.appendEntry(root.id, { kind: "rph.queued", data: { id: "q-1", message: first as never, as: "message" } });
    await tx.appendEntry(root.id, { kind: "rph.start", model: [{ role: "user", content: [], timestamp: 1 }] });
    await tx.appendEntry(root.id, { kind: "pi.system", model: [{ role: "system", content: "", toolsAdded: [{ name: "lamp_check", description: "", parameters: { type: "object" } }], timestamp: 1 }] });
    await tx.appendEntry(root.id, { kind: "rph.view", data: { items: [{ m: first as never }], placed: ["q-1"] } });
    await tx.appendEntry(root.id, { kind: "pi.assistant", model: [asked] });
    await tx.appendEntry(root.id, { kind: "rph.queued", data: { id: "q-2", message: given as never } });
  }, context);
  const before = await entriesOf(root, context);
  expect(earlier(await root.context(context))).toBe(true);

  // The commit that begins its next run: the carry, then the run's own input.
  const drafts = carriedDrafts(before);
  await root.commit(async (tx) => {
    for (const draft of drafts) await tx.appendEntry(root.id, draft);
    await tx.appendEntry(root.id, { kind: "rph.input", model: [next] });
  }, context);

  const view = await root.context(context);
  expect(earlier(view)).toBe(false);
  const { messages } = requestLaid(view, { first: true, opening: "Fixture talker: you look after the lamp.", keyOf: () => undefined, notices: undefined, words: WORDS });
  const shown = messages.map((message) => [message.role, typeof message.content === "string" ? message.content : message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("")]);
  expect(shown).toEqual([
    ["system", "Fixture talker: you look after the lamp."],
    ["user", "Fixture: is the lamp lit?"],
    ["assistant", ""],
    ["toolResult", "lamp_check was stopped before it finished. Fixture."],
    ["user", "Fixture: and ring the fog bell too."],
    ["user", "Fixture: and now?"],
  ]);
  // The carried answer counts nothing of a request this build made; nothing the earlier build wrote changed.
  const carried = view.entries.find((entry) => entry.kind === CARRIED_WORK)?.model?.find((message) => message.role === "assistant");
  expect(carried?.role === "assistant" ? carried.usage.input : undefined).toBe(0);
  expect((await entriesOf(root, context)).slice(0, before.length)).toEqual(before);
  await harness.close(context);
});
