// Standing-lead parity in two-step reply mode (`src/harness/turn.ts`): a standing lead writing its
// own `intent_file` via `file_write` emits both `intent_began` and `intent` trace events (and tells
// the host's `events.intent`), matching a non-standing lead. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { request, type Stage, stage } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const STANDING_LEAD = "---\nname: author\ndescription: Fixture standing lead.\nstanding: true\nmodel: default\ntools: [file_write, write_reply, reply_release]\ngiven: [prompt:*, briefing]\nwriter: scribe\n---\nFixture author: write your intent file, draft with write_reply, and release.\n";
const SCRIBE = "---\nname: scribe\ndescription: Fixture writer.\nmodel: default\ntools: []\ngiven: [prompt:*, brief]\n---\nFixture scribe: write the reply.\n";

test("standing lead in two-step mode emits intent_began and intent trace events and notifies host.events.intent on intent_file write", async () => {
  const intents: string[] = [];
  const s = (open = await stage({
    durable: true,
    config: "reply:\n  form: two-step\n",
    files: {
      ".agents/author.md": STANDING_LEAD,
      ".agents/scribe.md": SCRIBE,
    },
    answers: [
      { pieces: [{ call: "file_write", args: { path: "sessions/s1/turns/t1/scratch/intent.md", op: "write", text: "Wants: watch the harbor. Engine lane: quiet." }, id: "fw-1" }] },
      { pieces: [{ call: "write_reply", args: { brief: "Fixture: Wren looks out at the calm sea." }, id: "wr-1" }] },
      { pieces: [{ text: "Wren looks out at the calm sea." }] },
      { pieces: [{ call: "reply_release", args: {}, id: "rr-1" }] },
      { pieces: [{ text: "Done." }] },
    ],
  }));

  const origIntent = s.env.events.intent.bind(s.env.events);
  s.env.events.intent = async (scope, text) => {
    intents.push(text);
    return origIntent(scope, text);
  };

  const { outcome } = await s.turn(request("t1", { lead: "author" }));
  expect(outcome).toMatchObject({ status: "released", reply: "Wren looks out at the calm sea." });

  const began = s.trace.of("intent_began");
  const recorded = s.trace.of("intent");
  expect(began.length).toBeGreaterThanOrEqual(1);
  expect(recorded.length).toBeGreaterThanOrEqual(1);
  expect(began[0]!.agent?.definition).toBe("author");
  expect(recorded[0]!.agent?.definition).toBe("author");
  expect(recorded[0]!.event.text).toBe("Wants: watch the harbor. Engine lane: quiet.");
  expect(began[0]!.at).toBeLessThanOrEqual(recorded[0]!.at);
  expect(intents).toEqual(["Wants: watch the harbor. Engine lane: quiet."]);
});
