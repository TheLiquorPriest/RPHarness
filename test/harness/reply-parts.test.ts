// The reply written a part at a time (RPH 1.2.1.3.05), in whole turns on a scripted model: one writer
// serves the turn, its opening and the prompt sent once, each later part going on from what it wrote;
// each part is kept in the turn's reply draft, in the order first asked for, and in the turn's folder;
// a part asked for again is written in its place; `reply_edit` mends a part, answers short, and the
// writer is shown the change when next asked; `reply_release` sends the parts as one reply; the fact
// `reply.parts`. With no part named in the turn, every stretch of the writer, `agent_message` among
// them, is the reply's one part, as before parts; once a part is named, a message to the writer is a
// talk, but the answer to its own question writes the part it left owed. A failed stretch leaves the
// parts written; `live` writes a whole reply on the same writer and leaves the draft unsent; a stop
// leaves the draft in the turn's folder, and the turn gone on with reads it back. The writer's records
// name its definition's tier and lane. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Message } from "@earendil-works/pi-ai";
import type { RuleFiring } from "../../src/contract";
import { CHARACTER, CHAT, request, type Stage, stage, textOf } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [write_reply, reply_edit, reply_release, agent_message]\ngiven: [prompt:*]\nwriter: scribe\n---\nFixture chief: you run the turn.\n";
const SCRIBE = "---\nname: scribe\ndescription: Fixture writer.\nmodel: default\ntools: [ask_author]\ngiven: [prompt:*, brief]\n---\nFixture scribe: you write the reply.\n";
const FILES = { ".agents/chief.md": CHIEF, ".agents/scribe.md": SCRIBE };
const DRAFT = "sessions/s1/turns/t1/output/draft/";

const call = (tool: string, id: string, args: Record<string, unknown> = {}) => ({ pieces: [{ call: tool, args: args as never, id }] });
const says = (text: string) => ({ pieces: [{ text }] });

/** The answer a call got, as the model read it in a later request. */
function answerTo(s: Stage, id: string): string {
  for (const req of s.model.requests) {
    const found = req.messages.find((message) => message.role === "toolResult" && message.toolCallId === id);
    if (found !== undefined) return textOf(found);
  }
  return "";
}

/** The writer's handle this turn, as the trace has it. */
function scribe(s: Stage | undefined): string {
  return s?.trace.of("agent_started").find((record) => record.agent?.definition === "scribe")?.agent?.id ?? "";
}

/** A part's file in the turn's folder, on disk. */
function partFile(s: Stage, name: string): Promise<string> {
  return readFile(join(s.dir, "files", "chats", CHARACTER, CHAT, DRAFT, name), "utf8");
}

const texts = (messages: readonly Message[]): string[] => messages.map((message) => textOf(message));

test("one writer writes two parts, one mended by reply_edit and one written again in its place, and reply_release sends them in their order as one reply", async () => {
  const s = (open = await stage({
    files: { ...FILES, ".rules/parts-two.md": "---\ndescription: Fixture - two parts stand.\nagents: [chief]\nfact: reply.parts > 1\nat: after-message\n---\nFixture rule: two parts stand.\n" },
    answers: [
      call("write_reply", "w1", { part: "arrival", brief: "Fixture brief: Wren reaches the quay. Stop there." }),
      says("Wren reaches the quay."),
      call("write_reply", "w2", { part: "turn", brief: "Fixture brief: the boat is gone." }),
      says("The boat is gone."),
      call("reply_edit", "e1", { part: "arrival", old: "quay", new: "bare quay" }),
      call("write_reply", "w3", { part: "turn", brief: "Fixture brief: the boat is gone, and a rope floats." }),
      says("The boat is gone; only a rope floats."),
      call("reply_release", "r1"),
      says("Done."),
    ],
  }));

  const { outcome, sink } = await s.turn(request("t1", { lead: "chief" }));

  expect(outcome).toMatchObject({ status: "released", form: "narrator", reply: "Wren reaches the bare quay.\n\nThe boat is gone; only a rope floats." });
  expect(sink.text).toBe("Wren reaches the bare quay.\n\nThe boat is gone; only a rope floats.");
  const id = scribe(s);
  // One writer: every stretch is its own, under the call that set it going.
  expect(s.trace.of("agent_started").filter((record) => record.agent?.definition === "scribe").map((record) => [record.agent?.id, record.parent?.call])).toEqual([
    [id, "w1"],
    [id, "w2"],
    [id, "w3"],
  ]);
  const [, first, , second, , , third] = s.model.requests;
  // The second part goes on from the first: the prompt and its opening sent once, its part after them, then the next brief.
  expect(texts(second!.messages.slice(0, first!.messages.length))).toEqual(texts(first!.messages));
  expect(texts(second!.messages).filter((text) => text.includes("Fixture scribe: you write the reply.")).length).toBe(1);
  expect(texts(second!.messages).at(-2)).toBe("Wren reaches the quay.");
  expect(texts(second!.messages).at(-1)).toBe("## The part turn\n\nFixture brief: the boat is gone.");
  // Asked for the part again, it is shown what was changed since it last wrote, and that this part is written again.
  expect(texts(third!.messages).at(-1)).toBe('## What was changed in the draft since you last saw it\n\nIn the part arrival, "quay" now reads "bare quay".\n\n## The part turn, written again\n\nYou wrote this part before. Write it again whole, to the brief below; until then, what you wrote of it, with the changes above, is what stands.\n\nFixture brief: the boat is gone, and a rope floats.');
  // Each answer names the part and holds it; the edit answers short.
  expect(answerTo(s, "w1")).toBe(`scribe, which agent_message reaches as ${id}, wrote the part arrival: part 1 of 1 of this turn's reply draft, kept whole in ${DRAFT}01-arrival.md. It reads:\n\nWren reaches the quay.`);
  expect(answerTo(s, "w3")).toBe(`scribe, which agent_message reaches as ${id}, wrote the part turn again, in its place: part 2 of 2 of this turn's reply draft, kept whole in ${DRAFT}02-turn.md. It reads:\n\nThe boat is gone; only a rope floats.`);
  expect(answerTo(s, "e1")).toBe(`Changed the part arrival: 27 characters now, whole in ${DRAFT}01-arrival.md. Where the change stands, it reads: Wren reaches the bare quay.`);
  // The draft is in the turn's folder as it stands.
  expect(await partFile(s, "01-arrival.md")).toBe("Wren reaches the bare quay.");
  expect(await partFile(s, "02-turn.md")).toBe("The boat is gone; only a rope floats.");
  expect(s.trace.of("reply_part").map((record) => [record.event.part, record.event.order, record.event.op, record.event.by.definition, record.event.callId])).toEqual([
    ["arrival", 1, "written", "scribe", "w1"],
    ["turn", 2, "written", "scribe", "w2"],
    ["arrival", 1, "edited", "chief", "e1"],
    ["turn", 2, "rewritten", "scribe", "w3"],
  ]);
  expect(s.trace.of("released").map((record) => record.event.release)).toEqual([expect.objectContaining({ form: "narrator", parts: ["arrival", "turn"] })]);
  // The fact reply.parts held once the second part stood.
  const firing = s.trace.of("rule_fired").map((record) => record.event.firing as RuleFiring).find((one) => one.rule === "parts-two");
  expect(firing?.fact).toEqual({ name: "reply.parts", value: { count: 2, names: ["arrival", "turn"] } });
});

test("missing parts list the draft once in writing order as it grows, and leave it available for release", async () => {
  const edit = (id: string) => call("reply_edit", id, { part: "harbour", old: "a", new: "b" });
  const through = (id: string) => call("reply_release", id, { through: "harbour" });
  const s = (open = await stage({
    config: "reply:\n  releaseParts: true\n",
    files: FILES,
    answers: [
      edit("e0"), through("r0"),
      call("write_reply", "w1", { part: "quay", brief: "A" }), says("A"),
      edit("e1"), through("r1"),
      call("write_reply", "w2", { part: "boat", brief: "B" }), says("B"),
      call("write_reply", "w3", { part: "lamp", brief: "C" }), says("C"),
      edit("e3"), through("r3"),
      call("reply_release", "release"), says("Done."),
    ],
  }));
  const { outcome } = await s.turn(request("t1", { lead: "chief" }));
  expect(outcome).toMatchObject({ status: "released", reply: "A\n\nB\n\nC" });
  expect(answerTo(s, "e0")).toBe("There is no part harbour in this turn's reply draft; it has none yet.");
  expect(answerTo(s, "r0")).toBe("There is no draft to release yet.");
  for (const id of ["e1", "r1"]) expect(answerTo(s, id)).toBe("There is no part harbour in this turn's reply draft; its parts are quay.");
  for (const id of ["e3", "r3"]) expect(answerTo(s, id)).toBe("There is no part harbour in this turn's reply draft; its parts are quay, boat, lamp.");
});

test("reply_edit answers why it changed nothing: a part not in the draft, a name no part can have, a passage not there or there twice, nothing asked; with text it answers short", async () => {
  const s = (open = await stage({
    files: FILES,
    answers: [
      call("write_reply", "w1", { part: "arrival", brief: "Fixture brief: the quay twice." }),
      says("The quay is wet. The quay is empty."),
      {
        pieces: [
          { call: "reply_edit", args: { part: "harbour", old: "a", new: "b" }, id: "e1" },
          { call: "reply_edit", args: { part: "two words", text: "x" }, id: "e2" },
          { call: "reply_edit", args: { part: "arrival", old: "boat", new: "skiff" }, id: "e3" },
          { call: "reply_edit", args: { part: "arrival", old: "quay", new: "pier" }, id: "e4" },
          { call: "reply_edit", args: { part: "arrival", old: "quay" }, id: "e5" },
          { call: "reply_edit", args: { part: "arrival", text: "The pier is wet." }, id: "e6" },
        ],
      },
      call("reply_release", "r1"),
      says("Done."),
    ],
  }));

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));

  expect(outcome).toMatchObject({ status: "released", reply: "The pier is wet." });
  expect(answerTo(s, "e1")).toBe("There is no part harbour in this turn's reply draft; its parts are arrival.");
  expect(answerTo(s, "e2")).toBe("two words cannot name a part of the reply: a part's name is letters, digits, - and _.");
  expect(answerTo(s, "e3")).toBe("The part arrival is not changed: the passage in old does not stand in it as written.");
  expect(answerTo(s, "e4")).toBe("The passage in old stands in the part arrival 2 times. Give more of the text around it, or replace them all.");
  expect(answerTo(s, "e5")).toBe("The part arrival is not changed: give old and new, or text.");
  expect(answerTo(s, "e6")).toBe(`The part arrival now holds the text you gave: 16 characters, whole in ${DRAFT}01-arrival.md.`);
});

test("in a turn in which no write_reply names a part, the writer's every stretch is the reply's one part: agent_message sends it back and its answer is what goes out", async () => {
  const s = (open = await stage({
    files: FILES,
    answers: [
      call("write_reply", "w1", { brief: "Fixture brief: the boat is late." }),
      says("The boat is late, and the sea is high, and Wren waits."),
      () => call("agent_message", "m1", { agent: scribe(open), message: "Fixture: shorter." }),
      says("The boat is late."),
      call("reply_release", "r1"),
      says("Done."),
    ],
  }));

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));

  expect(outcome).toMatchObject({ status: "released", form: "narrator", reply: "The boat is late." });
  // The brief went as it was written, with nothing around it.
  expect(texts(s.model.requests[1]!.messages).at(-1)).toBe("Fixture brief: the boat is late.");
  expect(s.trace.of("reply_part").map((record) => [record.event.part, record.event.op, record.event.callId])).toEqual([
    ["reply", "written", "w1"],
    ["reply", "rewritten", "m1"],
  ]);
  expect(await partFile(s, "01-reply.md")).toBe("The boat is late.");
  expect(s.trace.of("released")[0]?.event.release.parts).toEqual(["reply"]);
});

test("once a write_reply names a part, a message to the writer is a talk and changes no part, but the answer to the writer's own question writes the part it left owed", async () => {
  const s = (open = await stage({
    files: FILES,
    answers: [
      call("write_reply", "w1", { part: "arrival", brief: "Fixture brief: Wren reaches the quay." }),
      says("Wren reaches the quay."),
      () => call("agent_message", "m1", { agent: scribe(open), message: "Fixture: why the quay?" }),
      says("Because the boat docks there."),
      call("write_reply", "w2", { part: "weather", brief: "Fixture brief: the weather as she waits." }),
      { pieces: [{ call: "ask_author", args: { question: "Rain, or not?", searched: "the brief" }, id: "a1" }] },
      () => call("agent_message", "m2", { agent: scribe(open), message: "Rain." }),
      says("Rain on the stones."),
      call("reply_release", "r1"),
      says("Done."),
    ],
  }));

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));

  expect(outcome).toMatchObject({ status: "released", reply: "Wren reaches the quay.\n\nRain on the stones." });
  expect(answerTo(s, "m1")).toContain("Because the boat docks there.");
  expect(answerTo(s, "w2")).toContain("Rain, or not?");
  expect(s.trace.of("reply_part").map((record) => [record.event.part, record.event.op, record.event.callId])).toEqual([
    ["arrival", "written", "w1"],
    ["weather", "written", "m2"],
  ]);
});

test("a stretch of the writer that failed leaves the parts written; the next call goes on with the same writer; live writes a whole reply on it and the draft is not sent", async () => {
  const s = (open = await stage({
    files: FILES,
    answers: [
      call("write_reply", "w1", { part: "arrival", brief: "Fixture brief: Wren reaches the quay." }),
      says("Wren reaches the quay."),
      call("write_reply", "w2", { part: "turn", brief: "Fixture brief: the boat is gone." }),
      { pieces: [{ text: "The boat" }], end: { error: "400: Fixture: the request was refused." } },
      call("write_reply", "w3", { brief: "Fixture brief: all of it, live.", live: true }),
      says("Wren reaches the quay, and the boat is gone."),
      call("reply_release", "r1"),
      says("Done."),
    ],
  }));

  const { outcome, sink } = await s.turn(request("t1", { lead: "chief" }));

  expect(outcome).toMatchObject({ status: "released", form: "narrator-live", reply: "Wren reaches the quay, and the boat is gone." });
  expect(sink.text).toBe("Wren reaches the quay, and the boat is gone.");
  expect(answerTo(s, "w2")).toBe("scribe gave no reply: a call to its model failed.");
  expect(answerTo(s, "r1")).toBe("The reply for this turn has already gone out. Nothing more goes to the chat.");
  expect(new Set(s.trace.of("agent_started").filter((record) => record.agent?.definition === "scribe").map((record) => record.agent?.id)).size).toBe(1);
  // The live stretch went on from the writer's own work: its part is there before the live brief.
  expect(texts(s.model.requests[5]!.messages)).toContain("Wren reaches the quay.");
  expect(s.trace.of("reply_part").map((record) => record.event.part)).toEqual(["arrival"]);
  expect(await partFile(s, "01-arrival.md")).toBe("Wren reaches the quay.");
});

test("a turn stopped leaves its draft in the turn's folder; the turn gone on with reads it back, its writer made anew is given it as its own, and it is sent", async () => {
  const stop = new AbortController();
  const s = (open = await stage({
    files: FILES,
    answers: [
      call("write_reply", "w1", { part: "arrival", brief: "Fixture brief: Wren reaches the quay." }),
      says("Wren reaches the quay."),
      () => {
        stop.abort();
        return call("write_reply", "w2", { part: "turn", brief: "Fixture brief: the boat is gone." });
      },
      call("write_reply", "w3", { part: "turn", brief: "Fixture brief: the boat is gone." }),
      says("The boat is gone."),
      call("reply_release", "r1"),
      says("Done."),
    ],
  }));

  const stopped = await s.turn(request("t1", { lead: "chief" }), undefined, stop.signal);
  expect(stopped.outcome.status).toBe("stopped");
  expect(await partFile(s, "01-arrival.md")).toBe("Wren reaches the quay.");

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));

  expect(outcome).toMatchObject({ status: "released", reply: "Wren reaches the quay.\n\nThe boat is gone." });
  const made = s.model.requests.at(-3)!;
  expect(texts(made.messages).at(-1)).toBe("## What you have written of this reply so far\n\n### arrival\n\nWren reaches the quay.\n\n## The part turn\n\nFixture brief: the boat is gone.");
  expect(s.trace.of("released").at(-1)?.event.release.parts).toEqual(["arrival", "turn"]);
});

test("every record of the writer names its definition's tier and lane, as every agent's do", async () => {
  const placed = SCRIBE.replace("tools: [ask_author]\n", "tools: [ask_author]\ntier: prose\nlane: reply-writing\n");
  const s = (open = await stage({ files: { ...FILES, ".agents/scribe.md": placed }, answers: [call("write_reply", "w1", { brief: "Fixture brief: Wren reaches the quay." }), says("Wren reaches the quay."), call("reply_release", "r1"), says("Done.")] }));

  expect((await s.turn(request("t1", { lead: "chief" }))).outcome).toMatchObject({ status: "released", reply: "Wren reaches the quay." });
  const records = s.trace.records.filter((record) => record.agent?.definition === "scribe");
  expect(records.map((record) => record.event.kind)).toContain("agent_started");
  expect(records.map((record) => record.event.kind)).toContain("call_started");
  expect(records.every((record) => record.agent?.tier === "prose" && record.agent.agentLane === "reply-writing")).toBe(true);
  // The part it wrote is kept by an agent that names them too.
  expect(s.trace.of("reply_part").map((record) => [record.event.by.tier, record.event.by.agentLane])).toEqual([["prose", "reply-writing"]]);
});
