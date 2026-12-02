// The reply draft in a turn gone on with (RPH 1.2.1.3.05, its two parts joined): a turn whose lead's
// call was refused after two parts were written is offered to go on with; gone on with at another
// effort, the lead holds its work, the draft its parts, the first write_reply makes a writer given the
// draft as its own earlier text, and reply_release sends every part as one reply; the parts go by
// `reply:<part>` in the lead's window again. Where a live reply had begun to go out and a draft stands
// unsent, a turn gone on with under `shown: "keep"` goes on from the draft, the reply in hand, and says
// so; a run that ends without sending it names it as its own. On a seat and with
// `RPH_TEST_DURABLE=0` alike. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Answer } from "../../src/testing/rig";
import { CHARACTER, CHAT, request, type Stage, stage, textOf } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

// Invented words in the shape of a provider's.
const WORDS = "This request was blocked as it seems to violate the provider's Terms of Service. Fixture words.";
const REFUSED: Answer = { pieces: [{ thinking: "Fixture thought." }], end: { error: WORDS, stop: "refusal" } };
/** No wait between tries, and no plain try again of a refusal, so one refusal ends the run. */
const CONFIG = "calls:\n  retryWaitSeconds: 0\n  refusalRetries: 0\n";
const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [write_reply, reply_edit, reply_release]\ngiven: [prompt:*]\nwriter: scribe\n---\nFixture chief: you run the turn.\n";
const SCRIBE = "---\nname: scribe\ndescription: Fixture writer.\nmodel: default\ntools: []\ngiven: [prompt:*, brief]\n---\nFixture scribe: you write the reply.\n";
const FILES = { ".agents/chief.md": CHIEF, ".agents/scribe.md": SCRIBE };
const DRAFT = "sessions/s1/turns/t1/output/draft/";

const call = (tool: string, id: string, args: Record<string, unknown> = {}): Answer => ({ pieces: [{ call: tool, args: args as never, id }] });
const says = (text: string): Answer => ({ pieces: [{ text }] });

function partFile(s: Stage, name: string): Promise<string> {
  return readFile(join(s.dir, "files", "chats", CHARACTER, CHAT, DRAFT, name), "utf8");
}

test("a turn refused after two parts were written is gone on with at another effort: the lead holds its work, a writer made anew is given the draft as its own, a third part is written, and all three go out as one reply", async () => {
  const s = (open = await stage({
    config: CONFIG,
    files: FILES,
    answers: [
      call("write_reply", "w1", { part: "arrival", brief: "Fixture brief: Wren reaches the quay." }),
      says("Wren reaches the quay."),
      call("write_reply", "w2", { part: "turn", brief: "Fixture brief: the boat is gone." }),
      says("The boat is gone."),
      REFUSED,
      call("write_reply", "w3", { part: "close", brief: "Fixture brief: night falls." }),
      says("Night falls."),
      call("reply_release", "r1"),
      says("Done."),
    ],
  }));

  const first = await s.turn(request("t1", { lead: "chief" }));
  expect(first.outcome).toMatchObject({ status: "failed", error: { code: "provider", broke: { failure: "refused" } } });
  expect(await s.harness.resumable(request("t1").scope)).toMatchObject({ cause: "failed", shown: "" });

  const { outcome, sink } = await s.turn(request("t1", { lead: "chief", resume: { effort: "low" } }));

  expect(outcome).toMatchObject({ status: "released", form: "narrator", reply: "Wren reaches the quay.\n\nThe boat is gone.\n\nNight falls.", resumed: { after: "failed" } });
  expect(sink.text).toBe("Wren reaches the quay.\n\nThe boat is gone.\n\nNight falls.");
  // The lead went on from its work as it stood: both parts' answers are in it.
  const going = s.model.requests[5]!.messages;
  const answers = going.filter((message) => message.role === "toolResult").map((message) => textOf(message));
  expect(answers.some((text) => text.endsWith("It reads:\n\nWren reaches the quay."))).toBe(true);
  expect(answers.some((text) => text.endsWith("It reads:\n\nThe boat is gone."))).toBe(true);
  // The writer of the run gone on with is made anew and given the draft as what it has written.
  const writer = s.model.requests[6]!.messages;
  expect(textOf(writer.at(-1)!)).toBe("## What you have written of this reply so far\n\n### arrival\n\nWren reaches the quay.\n\n### turn\n\nThe boat is gone.\n\n## The part close\n\nFixture brief: night falls.");
  expect(s.trace.of("reply_part").map((record) => [record.event.part, record.event.order, record.event.op])).toEqual([
    ["arrival", 1, "written"],
    ["turn", 2, "written"],
    ["close", 3, "written"],
  ]);
  expect(s.trace.of("released").at(-1)?.event.release).toMatchObject({ form: "narrator", parts: ["arrival", "turn", "close"] });
  expect(await partFile(s, "03-close.md")).toBe("Night falls.");
});

test("a turn gone on with names the parts of the draft it reads back as the stopped run did: reply:<part> in the lead's window, with the changes made since", async () => {
  const chief = CHIEF.replace("tools: [write_reply", "tools: [window, write_reply");
  const s = (open = await stage({
    config: CONFIG,
    files: { ...FILES, ".agents/chief.md": chief },
    answers: [
      call("write_reply", "w1", { part: "arrival", brief: "Fixture brief: Wren reaches the quay." }),
      says("Wren reaches the quay."),
      call("reply_edit", "e1", { part: "arrival", old: "the quay", new: "the bare quay" }),
      REFUSED,
      call("window", "l1"),
      call("window", "g1", { let_go: [{ name: "reply:arrival" }] }),
      call("reply_release", "r1"),
      says("Done."),
    ],
  }));
  await s.turn(request("t1", { lead: "chief" }));

  const { outcome } = await s.turn(request("t1", { lead: "chief", resume: {} }));

  expect(outcome).toMatchObject({ status: "released", reply: "Wren reaches the bare quay." });
  const answerTo = (id: string): string => textOf(s.trace.of("tool_ended").find((record) => record.event.callId === id)!.event.result);
  expect(answerTo("l1")).toContain("reply:arrival: the result of write_reply, the part arrival of the reply draft whole as it stood before reply_edit changed it (changes since: 1),");
  expect(answerTo("g1")).toContain("reply:arrival is let go from your next call");
});

/** A part written to the draft, then a live reply that broke after it began to go out, then a refusal; then `after`, the resumed run's answers. */
function brokeLive(after: Answer[]): Promise<Stage> {
  return stage({
    config: CONFIG,
    files: FILES,
    answers: [
      call("write_reply", "w1", { part: "arrival", brief: "Fixture brief: Wren reaches the quay." }),
      says("Wren reaches the quay."),
      call("write_reply", "w2", { brief: "Fixture brief: all of it, live.", live: true }),
      { pieces: [{ text: "The boat is gone. The tide is high. The water is grey. The rope" }], end: { error: "400: Fixture: the request was refused." } },
      REFUSED,
      ...after,
    ],
  });
}

test("where a live reply had begun to go out and a draft stands unsent, a turn gone on with under keep goes on from the draft, the reply in hand, and sends it whole", async () => {
  const s = (open = await brokeLive([call("reply_release", "r1"), says("Done.")]));
  const first = await s.turn(request("t1", { lead: "chief" }));
  expect(first.outcome.status).toBe("failed");
  expect((await s.harness.resumable(request("t1").scope))?.shown).toStartWith("The boat is gone.");

  const { outcome, sink } = await s.turn(request("t1", { lead: "chief", resume: { shown: "keep" } }));

  expect(outcome).toMatchObject({ status: "released", form: "narrator", reply: "Wren reaches the quay.", resumed: { after: "failed", from: "draft" } });
  expect(outcome.resumed?.draft).toBeUndefined();
  // The lead was told the draft is the reply in hand, and not to go on from the break.
  const line = textOf(s.model.requests[5]!.messages.at(-1)!);
  expect(line).toContain("The reply's draft stands unsent and is the reply in hand; you go on from it, not from what the player was shown. Its parts: arrival.");
  expect(sink.text).toBe("Wren reaches the quay.");
  expect(s.trace.of("released").at(-1)?.event.release.parts).toEqual(["arrival"]);
});

test("a turn gone on with from its draft that ends without sending it names the draft as its own, still in the turn's folder", async () => {
  const s = (open = await brokeLive([says("<reply>The rope floats loose.</reply>")]));
  await s.turn(request("t1", { lead: "chief" }));

  const { outcome } = await s.turn(request("t1", { lead: "chief", resume: { shown: "keep" } }));

  expect(outcome).toMatchObject({ status: "released", form: "tags", reply: "The rope floats loose.", resumed: { after: "failed", from: "draft", draft: ["arrival"] } });
  expect(await partFile(s, "01-arrival.md")).toBe("Wren reaches the quay.");
});
