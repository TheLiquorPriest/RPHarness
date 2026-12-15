// A talk thread's run when its host stops RPH (`harness.close()`): the run is left where it stands,
// mid-call, parked in its database as a restart leaves it, its message told the application stopped
// (`closed`), and the close does not wait for its answer. At the next start the message, stored
// before the run, reads as unanswered, and the thread's next message's run takes it up. Every text is
// invented.
import { afterEach, expect, test } from "bun:test";
import type { RunScope } from "../../src/contract";
import { createHarness } from "../../src/index";
import { scriptedModel } from "../../src/testing/rig";
import { CHAT, gate, type Stage, stage, USER, WatchedSink } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\n---\nFixture keeper: you answer about the lighthouse.\n";
const THREAD: RunScope = { user: USER, chat: CHAT, session: "talk-1" };

test("a talk's run mid-call when the host stops RPH is left parked, its message told the application stopped, and the close returns without its answer: at the next start its message reads unanswered, and the next message's run takes it up", async () => {
  // The model never answers the first call: only a stop ends it.
  const s = (open = await stage({ durable: true, files: { ".agents/keeper.md": KEEPER }, answers: [{ pieces: [{ hold: gate() }, { text: "Never written." }] }] }));
  const first = new WatchedSink();
  const talking = s.harness.talk!(THREAD, "keeper", "Fixture: is the lamp lit?", first);
  while (s.model.requests.length === 0) await new Promise((done) => setImmediate(done));
  await s.harness.close();
  await talking;
  expect(first.errors.map((error) => error.code)).toEqual(["closed"]);
  expect(s.trace.of("run_ended")).toHaveLength(0);

  const model = scriptedModel([{ pieces: [{ text: "Both: the lamp is lit and the bell rang." }] }], { clock: s.clock });
  let next = 0;
  const again = createHarness(s.env, { models: { agentModel: async () => model.agentModel() }, ids: () => `again-${(next += 1)}` });
  try {
    const read = (await again.talks!.read(THREAD)).entries;
    expect(read.filter((entry) => entry.kind === "user")).toMatchObject([{ text: "Fixture: is the lamp lit?", unanswered: true }]);
    const sink = new WatchedSink();
    await again.talk!(THREAD, "keeper", "Fixture: and the bell?", sink);
    expect(sink.text).toBe("Both: the lamp is lit and the bell rang.");
    const asked = model.requests.at(-1)!.messages.filter((message) => message.role === "user").map((message) => (typeof message.content === "string" ? message.content : message.content.map((part) => (part.type === "text" ? part.text : "")).join("")));
    expect(asked).toEqual(expect.arrayContaining(["Fixture: is the lamp lit?", "Fixture: and the bell?"]));
  } finally {
    await again.close();
  }
});
