// The turns of one session asked at once are answered one after another, however many (task 4.89, the
// reader's N9): each waits for the end of the one asked before it, then makes its own request; and a
// resume is refused as running only while the turn it would go on with is itself at work. Every text
// is invented.
import { expect, test } from "bun:test";
import { gate } from "../../src/testing/rig";
import { request, stage, WatchedSink } from "./support";

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: []\n---\nFixture keeper: you keep the lamp.\n";

test("three new turns of one session asked in the same moment are each answered, one after another, each with its own request", async () => {
  const held = gate();
  const s = await stage({ files: { ".agents/keeper.md": KEEPER }, answers: [{ pieces: [{ hold: held }, { text: "<reply>Fixture: one.</reply>" }] }, { pieces: [{ text: "<reply>Fixture: two.</reply>" }] }, { pieces: [{ text: "<reply>Fixture: three.</reply>" }] }] });
  const asked = [request("t1", { lead: "keeper" }), request("t2", { lead: "keeper", parent: "t1", carry: "continuing" }), request("t3", { lead: "keeper", parent: "t2", carry: "continuing" })];
  for (const one of asked) await s.host.givePrompt(one.scope, { messages: one.prompt });
  const answered = asked.map((one) => s.harness.answer(one, new WatchedSink(), new AbortController().signal));
  while (s.model.requests.length === 0) await Bun.sleep(5);
  // The second and the third wait for the first: no request of theirs is made while it works.
  await Bun.sleep(50);
  expect(s.model.requests).toHaveLength(1);
  held.open();
  expect((await Promise.all(answered)).map((outcome) => [outcome.status, outcome.reply])).toEqual([
    ["released", "Fixture: one."],
    ["released", "Fixture: two."],
    ["released", "Fixture: three."],
  ]);
  expect(s.model.requests).toHaveLength(3);
});

test("a resume of a turn asked while that turn is at work is refused as running; one asked while another turn of its session works waits its place", async () => {
  const held = gate();
  const s = await stage({ files: { ".agents/keeper.md": KEEPER }, answers: [{ pieces: [{ hold: held }, { text: "<reply>Fixture: one.</reply>" }] }] });
  const first = request("t1", { lead: "keeper" });
  await s.host.givePrompt(first.scope, { messages: first.prompt });
  const going = s.harness.answer(first, new WatchedSink(), new AbortController().signal);
  while (s.model.requests.length === 0) await Bun.sleep(5);
  const again = request("t1", { lead: "keeper", resume: {} });
  expect(await s.harness.answer(again, new WatchedSink(), new AbortController().signal)).toMatchObject({ status: "failed", error: { code: "resume", resume: { refused: "running" } } });
  held.open();
  expect((await going).status).toBe("released");
});
