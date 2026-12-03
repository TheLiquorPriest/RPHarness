// A standing session's stretch that failed for good, begun again at the owner's press while its run
// goes on (`LiveApi.retry`, "again"): a new stretch of it, counted to the same run, from where its
// work stood, told why by `.prompts/notices.md`'s `tried_again`; what it ends with goes to the one
// the failed stretch answered; the run ends only after it. Every text here is invented.
import { afterEach, expect, test } from "bun:test";
import { gate } from "../../src/testing/rig";
import { CHAT, request, type Stage, stage, textOf, USER } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [say]\n---\nFixture chief: you run the turn.\n";
const GM = "---\nname: gm\ndescription: Fixture GM.\nmodel: default\nstanding: true\ntools: []\n---\nFixture GM: rule on what you are asked.\n";

test("the owner's press begins a failed stretch again in its run: it goes on from where it stood, told why, counted to the run, and the run ends after it", async () => {
  const held = gate();
  const s = (open = await stage({
    files: { ".agents/chief.md": CHIEF, ".agents/gm.md": GM },
    answers: [
      { pieces: [{ call: "say", args: { to: "@gm", text: "Fixture words: rule on the bridge.", wait: true }, id: "s-1" }] },
      // The GM's call fails as no try can help: its stretch ends failed for good.
      { pieces: [], end: { error: "401: invalid x-api-key (authentication_error)" } },
      { pieces: [{ hold: held }, { text: "<reply>The bridge holds.</reply>" }] },
      { pieces: [{ text: "Fixture ruling: the bridge holds." }] },
    ],
  }));
  const turn = s.turn(request("t1", { lead: "chief" }));
  await s.trace.seen((record) => record.agent?.key === "gm" && record.event.kind === "agent_ended" && record.event.status === "failed");
  await s.trace.seen((record) => record.agent?.key === "chief" && record.event.kind === "call_started" && record.event.call === 2);
  const run = s.trace.of("stretch_began")[0]!.run;

  expect(await s.harness.live.retry("second-reader", run, "gm")).toBeNull();
  expect(await s.harness.live.retry(USER, run, "nobody")).toBeNull();
  expect(await s.harness.live.retry(USER, run, "gm")).toBe("again");
  expect(await s.harness.live.retry(USER, run, "gm")).toBeNull();
  await s.trace.seen((record) => record.agent?.key === "gm" && record.event.kind === "agent_ended" && record.event.status === "done");
  held.open();
  expect((await turn).outcome).toMatchObject({ status: "released", reply: "The bridge holds." });

  // Counted to the turn's run, its handle the session's second in it, and traced as tried again.
  expect(s.trace.of("stretch_began").map((record) => [record.run, record.agent?.id, record.event.stretch.key])).toEqual([
    [run, "gm", "gm"],
    [run, "gm-2", "gm"],
  ]);
  expect(s.trace.of("tried_again").map((record) => [record.agent?.id, record.event])).toEqual([["gm-2", { kind: "tried_again", call: 1, how: "again" }]]);
  // It goes on from its own work, which holds the words it took, told why.
  const again = s.model.requests[3]!.messages.map((message) => textOf(message)).join("\n");
  expect(again).toContain("Fixture words: rule on the bridge.");
  expect(again).toContain("a model call failed for good after its tries");
  expect(again).toContain("The player asked you to go on from where you stood.");
  expect((await s.harness.sessions.stretches(USER, CHAT, "t1")).map((one) => one.status)).toEqual(["failed", "done"]);
  // The run ended after the stretch begun again.
  const ended = s.trace.of("run_ended").find((record) => record.run === run);
  expect(ended!.seq).toBeGreaterThan(s.trace.records.filter((record) => record.run === run && record.agent?.id === "gm-2").at(-1)!.seq);
});
