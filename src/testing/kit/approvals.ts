// The kit's part `approvals` (4.84): a call on a lane its user set to Confirm waits for his word, and
// the host keeps the question. It is told the question with RPH's id of it, and keeps it (its
// `asked` answers nothing); told it again by the same id, it still keeps one; the user's word, given
// through the harness by that id, reaches the call, which runs, and the host is told the question is
// settled, answered; a word after that finds it settled, and an id of nothing is unknown. A stop
// while the call waits takes the question down, and the host is told so. Where the host keeps each
// root session's database, a job's question outlives a restart: the user's word after it runs the
// call, and whenever the host is told the question again, it is by the same id. The kit calls the host's own write tool its run names, found
// and called through `tool_use`. Every text is invented.

import { expect } from "bun:test";
import type { KitFactory } from "./context";
import { caseNeeding, type KitGives, type KitPlay, played } from "./play";
import { calls, reply } from "./standing";

const STAMPED = "The stamp is down.";

export function approvalCases(make: KitFactory, gives: KitGives): void {
  /** The clerk's call of the host's write tool, through `tool_use`. */
  const call = () => calls("tool_use", { name: gives.approvals!.tool.name, args: gives.approvals!.tool.args }, "u-1");
  /** The host's write lane set to Confirm for the play's chat. */
  const confirm = (play: KitPlay) => gives.approvals!.set(play.place, play.scope, gives.approvals!.tool.lane, "confirm");

  caseNeeding(gives, ["approvals"], "a question the host keeps: told again by the same id it keeps one; the user's word through the harness runs the call and the host is told it is settled; a second word finds it settled, and an id of nothing is unknown", () =>
    played(make, { "kit-clerk": [call(), reply(STAMPED)] }, async (play) => {
      await confirm(play);
      const turn = play.turn("kit-play-1", "kit-clerk");
      await play.seen((r) => r.event.kind === "approval_asked");
      const [ask] = play.questions.asked;
      expect(ask).toMatchObject({ tool: gives.approvals!.tool.name, lane: gives.approvals!.tool.lane, args: gives.approvals!.tool.args });
      expect(play.of("approval_asked").map((r) => r.event.question)).toEqual([ask!.id]);
      expect(await play.host.env.approvals!.asked(play.scope, ask!)).toBeUndefined();
      expect(await play.harness.approvals.answer(play.scope.user, ask!.id, { go: true })).toEqual({ answered: true });
      expect((await turn).status).toBe("released");
      const ended = play.of("tool_ended").find((r) => r.event.tool === gives.approvals!.tool.name);
      expect(ended?.event.refused).toBeUndefined();
      expect(play.of("approval_answered").map((r) => r.event.question)).toEqual([ask!.id]);
      expect(play.questions.settled).toEqual([[ask!.id, { answered: { go: true } }]]);
      expect((await play.harness.approvals.answer(play.scope.user, ask!.id, { go: true })).answered).toBe(false);
      expect(await play.harness.approvals.answer(play.scope.user, "bm90aGluZw", { go: true })).toEqual({ answered: false, why: "unknown" });
    }),
  );

  caseNeeding(gives, ["approvals"], "a stop while the call waits takes the question down: the host is told it was stopped, and a word after it is not delivered", () =>
    played(make, { "kit-clerk": [call(), reply(STAMPED)] }, async (play) => {
      await confirm(play);
      const stop = new AbortController();
      const turn = play.turn("kit-play-1", "kit-clerk", undefined, stop.signal);
      await play.seen((r) => r.event.kind === "approval_asked");
      stop.abort();
      await turn;
      // The call's own end takes it down, which may come after the turn's.
      await play.until(() => play.questions.settled.length > 0);
      const [ask] = play.questions.asked;
      expect(play.questions.settled).toEqual([[ask!.id, { takenDown: "stopped" }]]);
      expect((await play.harness.approvals.answer(play.scope.user, ask!.id, { go: true })).answered).toBe(false);
    }),
  );

  caseNeeding(gives, ["approvals", "standing"], "a job's question asked before a restart is answered after it, and runs the call; the host is told it by one id throughout", () =>
    played(make, { "kit-clerk": [call(), reply(STAMPED)] }, async (play) => {
      await confirm(play);
      await play.harness.jobs.start(play.scope, { agent: "kit-clerk", brief: "Kit brief: stamp the ledger." });
      await play.seen((r) => r.event.kind === "approval_asked");
      const [ask] = play.questions.asked;
      await play.restart();
      await play.harness.jobs.list({ user: play.scope.user });
      expect(await play.harness.approvals.answer(play.scope.user, ask!.id, { go: true })).toEqual({ answered: true });
      await play.seen((r) => r.event.kind === "job" && r.event.job.state === "done");
      // Whenever the host was told it, before his word or after, it was the one question.
      expect(new Set(play.questions.asked.map((one) => one.id))).toEqual(new Set([ask!.id]));
      expect(play.of("approval_asked").map((r) => r.event.question)).toEqual(play.questions.asked.map((one) => one.id));
      expect(play.of("approval_answered").map((r) => r.event.question)).toEqual([ask!.id]);
      expect(play.of("tool_ended").find((r) => r.event.tool === gives.approvals!.tool.name)?.event.refused).toBeUndefined();
    }),
  );
}
