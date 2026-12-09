// The narrator as a standing writer (RPH 4.1), in two whole turns on a scripted model: where the
// definition a lead's `writer:` names stands, `write_reply` is words said to that session with
// `wait`, and its stretch is laid the turn's prompt as sent, with the preset's sampling and prefilled
// start, before its work at each request, kept in neither its conversation nor its record. So the
// second turn's stretch goes on from what the first wrote and holds none of the first turn's prompt;
// holding no tool, it is not one call. A writer that does not stand is made anew each turn, as
// before. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import type { Message } from "@earendil-works/pi-ai";
import type { PromptMessage } from "../../src/contract";
import { CHAT, request, type Stage, stage, textOf, USER } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [write_reply, reply_release]\ngiven: [prompt:*]\nwriter: narrator\n---\nFixture chief: you run the turn.\n";
const narrator = (standing: boolean) => `---\nname: narrator\ndescription: Fixture narrator.\nmodel: default\n${standing ? "standing: true\n" : ""}tools: []\ngiven: [prompt:*, brief]\n---\nFixture narrator: write the reply from the brief.\n`;
const PRESET = { temperature: 0.9, top_p: 0.95 };

const FIRST: PromptMessage[] = [
  { role: "system", content: "Fixture preset: second person, present tense." },
  { role: "user", content: "Fixture turn one: I climb to the lamp room." },
];
const SECOND: PromptMessage[] = [
  { role: "system", content: "Fixture preset: second person, present tense." },
  { role: "user", content: "Fixture turn one, as the chat keeps it." },
  { role: "assistant", content: "The lamp-room door sticks, then gives." },
  { role: "user", content: "Fixture turn two: I look for the supply boat." },
];

const call = (tool: string, id: string, args: Record<string, unknown> = {}) => ({ pieces: [{ call: tool, args: args as never, id }] });
const says = (text: string) => ({ pieces: [{ text }] });
const texts = (messages: readonly Message[]): string[] => messages.map((message) => textOf(message));

const ANSWERS = [
  call("write_reply", "w1", { brief: "Fixture brief one: the door sticks." }),
  says("The lamp-room door sticks, then gives."),
  call("reply_release", "r1"),
  says("Released."),
  call("write_reply", "w2", { brief: "Fixture brief two: the boat is gone." }),
  says("The supply boat is gone from the quay."),
  call("reply_release", "r2"),
  says("Released."),
];

test("two turns written by the standing narrator: the second stretch goes on from what the first kept, laid its own turn's prompt and none of the first's", async () => {
  const s = (open = await stage({ durable: true, files: { ".agents/chief.md": CHIEF, ".agents/narrator.md": narrator(true) }, answers: ANSWERS }));

  const first = await s.turn(request("t1", { lead: "chief", prompt: [...FIRST, { role: "assistant", content: "The lamp" }], prefill: "The lamp", presetSampling: PRESET, replyMaxTokens: 400 }));
  expect(first.outcome).toMatchObject({ status: "released", reply: "The lamp-room door sticks, then gives." });
  const second = await s.turn(request("t2", { lead: "chief", parent: "t1", prompt: SECOND }));
  expect(second.outcome).toMatchObject({ status: "released", reply: "The supply boat is gone from the quay." });

  const [, one, , , , two] = s.model.requests;
  // The first stretch: the prompt as sent, its opening block, its brief as its inbox lays it out, and the prefilled start to go on from; the preset's sampling.
  expect(one!.messages.slice(0, FIRST.length).map((message) => [message.role, textOf(message)])).toEqual(FIRST.map((message) => [message.role, message.content as string]));
  expect(textOf(one!.messages[FIRST.length]!)).toStartWith("Fixture narrator: write the reply from the brief.");
  expect(texts(one!.messages.slice(FIRST.length + 1, -1)).join("\n")).toContain("Fixture brief one: the door sticks.");
  expect(one!.messages.at(-1)).toMatchObject({ role: "assistant" });
  expect(textOf(one!.messages.at(-1)!)).toBe("The lamp");
  expect(one!.options).toMatchObject({ temperature: 0.9, maxTokens: 400 });
  // The second: its own turn's prompt, then its opening block, then its work: what the first kept (its brief and what it wrote) before the new brief; nothing of the first turn's prompt, and no prefilled start where the turn has none.
  expect(two!.messages.slice(0, SECOND.length).map((message) => [message.role, textOf(message)])).toEqual(SECOND.map((message) => [message.role, message.content as string]));
  const work = texts(two!.messages.slice(SECOND.length + 1)).join("\n");
  expect(work).toContain("Fixture brief one: the door sticks.");
  expect(work).toContain("The lamp-room door sticks, then gives.");
  expect(texts(two!.messages)).not.toContain("The lamp");
  expect(texts(two!.messages).join("\n")).not.toContain("Fixture turn one: I climb to the lamp room.");
  expect(work.indexOf("Fixture brief one")).toBeLessThan(work.indexOf("Fixture brief two: the boat is gone."));
  expect(two!.messages.at(-1)?.role).toBe("user");
  // Its session's stretches are read again: holding no tool does not make either one call.
  expect([one, two].map((made) => made!.options.cache?.oneCall)).toEqual([undefined, undefined]);

  // One session, `narrator`, whose two stretches ran under the turns that caused them; each part kept in its turn's draft by that stretch's agent.
  const began = s.trace.of("stretch_began");
  expect(began.map((record) => [record.agent?.key, record.event.stretch.key, record.event.stretch.turn])).toEqual([
    ["narrator", "narrator", "t1"],
    ["narrator", "narrator", "t2"],
  ]);
  const [session] = await s.harness.sessions.standing(USER, CHAT);
  expect(session).toMatchObject({ key: "narrator", definition: "narrator", stretches: 2, last: { turn: "t2", status: "done", words: "The supply boat is gone from the quay." } });
  expect(s.trace.of("reply_part").map((record) => [record.event.part, record.event.by.key])).toEqual([
    ["reply", "narrator"],
    ["reply", "narrator"],
  ]);
});

test("a writer that does not stand is made anew each turn, as before: the second turn's writer holds nothing of the first", async () => {
  const s = (open = await stage({ files: { ".agents/chief.md": CHIEF, ".agents/narrator.md": narrator(false) }, answers: ANSWERS }));

  expect((await s.turn(request("t1", { lead: "chief", prompt: FIRST }))).outcome).toMatchObject({ status: "released", reply: "The lamp-room door sticks, then gives." });
  expect((await s.turn(request("t2", { lead: "chief", parent: "t1", prompt: SECOND }))).outcome).toMatchObject({ status: "released", reply: "The supply boat is gone from the quay." });

  const two = s.model.requests[5]!;
  expect(two.messages.slice(0, SECOND.length).map((message) => [message.role, textOf(message)])).toEqual(SECOND.map((message) => [message.role, message.content as string]));
  expect(texts(two.messages).join("\n")).not.toContain("Fixture brief one");
  expect(s.trace.of("stretch_began")).toEqual([]);
  expect(await s.harness.sessions.standing(USER, CHAT)).toEqual([]);
});
