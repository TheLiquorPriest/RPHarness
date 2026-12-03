// The player as an address of `say` (`@player`, build 5's steering): the words are put before him and
// traced as every `say` is; with `wait` the call waits in the run's live view (`RunView.asking`) until
// his answer (`LiveApi.answer`), which is traced and given back worded by `.prompts/tool-notices.md`,
// or until its run is stopped, when no answer came. Without `wait` the call answers at once. Every
// text here is invented.
import { afterEach, expect, test } from "bun:test";
import { CHAT, request, type Stage, stage, USER } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [say]\n---\nFixture chief: you run the turn.\n";
const QUIET = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [say]\nspeaks: [\"@gm\"]\n---\nFixture chief: you run the turn.\n";
const ASK = { to: "@player", text: "Fixture ask: shall the storm break tonight?", wait: true };

/** What the call `id` was answered, as the agent reads it. */
function answered(s: Stage, id: string): string {
  const ended = s.trace.of("tool_ended").find((record) => record.event.callId === id);
  return ended?.event.result.content.map((part) => (part.type === "text" ? part.text : "")).join("") ?? "";
}

/** The run going on once one of its agents' asks waits in its view: the ask is listed a step after its `spoke` record. */
async function asking(s: Stage) {
  await s.trace.seen((record) => record.event.kind === "spoke" && record.event.wait);
  for (;;) {
    const run = s.harness.live.running(USER).find((view) => view.asking.length > 0);
    if (run !== undefined) return run;
    const { promise, resolve } = Promise.withResolvers<void>();
    setImmediate(resolve);
    await promise;
  }
}

test("say to @player with wait waits in the run's view until he answers, traces the ask and his answer, and gives the agent his words", async () => {
  const s = (open = await stage({ files: { ".agents/chief.md": CHIEF }, answers: [{ pieces: [{ call: "say", args: ASK, id: "s-1" }] }, { pieces: [{ text: "<reply>The storm breaks.</reply>" }] }] }));
  const turn = s.turn(request("t1", { lead: "chief" }));
  const run = await asking(s);
  expect(run.asking).toMatchObject([{ agent: { definition: "chief" }, call: "s-1", text: ASK.text }]);
  const agent = run.asking[0]!.agent.id;
  // Only his, and only an ask that waits.
  expect(s.harness.live.answer("second-reader", run.run, agent, "s-1", "Yes.")).toBe(false);
  expect(s.harness.live.answer(USER, run.run, agent, "s-2", "Yes.")).toBe(false);
  expect(s.harness.live.answer(USER, run.run, agent, "s-1", "Fixture answer: let it break at midnight.")).toBe(true);
  expect(s.harness.live.answer(USER, run.run, agent, "s-1", "Again.")).toBe(false);
  expect((await turn).outcome).toMatchObject({ status: "released", reply: "The storm breaks." });

  expect(s.trace.of("spoke").map((record) => record.event)).toEqual([{ kind: "spoke", to: "@player", text: ASK.text, wait: true, wake: false, urgent: false, callId: "s-1" }]);
  expect(s.trace.of("player_answered").map((record) => [record.agent?.definition, record.event])).toEqual([["chief", { kind: "player_answered", call: "s-1", text: "Fixture answer: let it break at midnight." }]]);
  expect(answered(s, "s-1")).toContain("Fixture answer: let it break at midnight.");
  expect(s.model.requests[1]!.messages.some((message) => JSON.stringify(message).includes("Fixture answer: let it break at midnight."))).toBe(true);
});

test("his answer with no words is his go on; without wait the call answers at once that the words were put before him", async () => {
  const s = (open = await stage({
    files: { ".agents/chief.md": CHIEF },
    answers: [{ pieces: [{ call: "say", args: { to: "@player", text: "Fixture: the storm is coming." }, id: "s-0" }] }, { pieces: [{ call: "say", args: ASK, id: "s-1" }] }, { pieces: [{ text: "<reply>The storm breaks.</reply>" }] }],
  }));
  const turn = s.turn(request("t1", { lead: "chief" }));
  const run = await asking(s);
  expect(s.harness.live.answer(USER, run.run, run.asking[0]!.agent.id, "s-1", "")).toBe(true);
  expect((await turn).outcome.status).toBe("released");
  expect(answered(s, "s-0")).toBe("Your words were put before the player. The call did not wait for an answer.");
  expect(answered(s, "s-1")).toBe("The player says go on, with no words of their own.");
  expect(s.trace.of("player_answered").map((record) => record.event)).toEqual([{ kind: "player_answered", call: "s-1", text: "" }]);
});

test("an ask its run's stop ends leaves the run's view at once, traces no answer, and holds nothing up: the turn ends stopped", async () => {
  const s = (open = await stage({ files: { ".agents/chief.md": CHIEF }, answers: [{ pieces: [{ call: "say", args: ASK, id: "s-1" }] }, { pieces: [{ text: "Never." }] }] }));
  const stop = new AbortController();
  const turn = s.turn(request("t1", { lead: "chief" }), undefined, stop.signal);
  await asking(s);
  stop.abort();
  expect((await turn).outcome.status).toBe("stopped");
  expect(s.trace.of("player_answered")).toEqual([]);
  expect(s.harness.live.running(USER)).toEqual([]);
});

test("an agent whose definition's speaks: does not name @player does not speak to him", async () => {
  const s = (open = await stage({ files: { ".agents/chief.md": QUIET }, answers: [{ pieces: [{ call: "say", args: ASK, id: "s-1" }] }, { pieces: [{ text: "<reply>Quiet.</reply>" }] }] }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect(answered(s, "s-1")).toContain("You do not speak to @player");
  expect(s.trace.of("spoke")).toEqual([]);
});

test("a standing session's stretch asks the player too: it waits as in any say that waits, its ask listed in the run of the owner's words, and goes on with his answer", async () => {
  const GM = "---\nname: gm\ndescription: Fixture GM.\nmodel: default\nstanding: true\ntools: [say]\n---\nFixture GM: rule on what you are asked.\n";
  const s = (open = await stage({ files: { ".agents/chief.md": CHIEF, ".agents/gm.md": GM }, answers: [{ pieces: [{ text: "<reply>The night is calm.</reply>" }] }, { pieces: [{ call: "say", args: ASK, id: "g-1" }] }, { pieces: [{ text: "Fixture ruling: it breaks at midnight." }] }] }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect(await s.harness.live.tell(USER, CHAT, "@gm", "Fixture words: rule on the storm.")).toBe("woken");
  const run = await asking(s);
  expect(run.what).toBe("stretch");
  expect(run.asking.map((ask) => [ask.agent.key, ask.call])).toEqual([["gm", "g-1"]]);
  expect(run.sessions.map((session) => [session.key, session.state])).toEqual([["gm", "waiting"]]);
  const ended = s.trace.of("run_ended").length;
  expect(s.harness.live.answer(USER, run.run, run.asking[0]!.agent.id, "g-1", "Fixture answer: at midnight.")).toBe(true);
  await s.trace.seen(() => s.trace.of("run_ended").length === ended + 1);
  expect((await s.harness.sessions.standing(USER, CHAT))[0]).toMatchObject({ last: { status: "done", words: "Fixture ruling: it breaks at midnight." } });
  expect(s.trace.of("player_answered").map((record) => [record.agent?.key, record.event.call])).toEqual([["gm", "g-1"]]);
});
