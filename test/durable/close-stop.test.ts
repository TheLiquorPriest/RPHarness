// RPH's orderly stop racing the owner's stop of a run (task 4.89): a turn's, a talk's or a piece's run
// at work in a tool call, the owner's stop and the harness's close asked at the same moment, in either
// order. His stop stands: started again, nothing waits to be taken up, and a turn is offered to go on
// as one he stopped, its run not parked. Every text is invented.
import { expect, test } from "bun:test";
import type { RunScope } from "../../src/contract";
import { CHAT, type HostToolFixture, request, stage, USER, WatchedSink } from "../harness/support";

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [lamp_check]\n---\nFixture keeper: you look after the lamp.\n";
const WARDEN = "---\nname: warden\ndescription: Fixture warden.\nmodel: default\nstanding: true\ntools: [lamp_check]\n---\nFixture warden: you keep the gate.\n";
const FILES = { ".agents/keeper.md": KEEPER, ".agents/warden.md": WARDEN };
const THREAD: RunScope = { user: USER, chat: CHAT, session: "talk-1" };

for (const what of ["turn", "talk", "piece"] as const) {
  for (const first of ["stop", "close"] as const) {
    test(`the owner's stop of a ${what}'s run and RPH's close, asked at the same moment (${first} first), leave it stopped: started again, nothing waits${what === "turn" ? ", and the turn is offered to go on as one he stopped" : ""}`, async () => {
      const asked = Promise.withResolvers<void>();
      const hangs: HostToolFixture = {
        tier: "read",
        description: "Fixture: checks the lamp.",
        run: () => {
          asked.resolve();
          return new Promise(() => undefined);
        },
      };
      const s = await stage({ durable: true, files: FILES, tools: { lamp_check: hangs }, answers: [{ pieces: [{ call: "lamp_check", args: {}, id: "l-1" }] }] });
      const stop = new AbortController();
      let going: Promise<unknown> = Promise.resolve();
      if (what === "turn") going = s.harness.answer(request("t1", { lead: "keeper" }), new WatchedSink(), stop.signal);
      else if (what === "talk") going = s.harness.talk!(THREAD, "keeper", "Fixture: is the lamp lit?", new WatchedSink());
      else await s.harness.live.tell(USER, CHAT, "@warden", "Fixture words: is the gate shut?");
      await asked.promise;
      const stopping = (): Promise<unknown> => {
        if (what === "turn") {
          stop.abort();
          return Promise.resolve();
        }
        return what === "talk" ? s.harness.talks!.stop(THREAD) : s.harness.live.stopSession(USER, CHAT, "warden");
      };
      const both = first === "stop" ? [stopping(), s.harness.close()] : [s.harness.close(), stopping()];
      expect((await Promise.allSettled(both)).map((one) => one.status)).toEqual(["fulfilled", "fulfilled"]);
      await going;
      await s.restart(true);
      expect(await s.harness.live.waiting(USER, CHAT)).toEqual([]);
      if (what === "turn") expect(await s.harness.resumable(request("t1").scope)).toMatchObject({ cause: "stopped", parked: false });
      expect(await s.harness.live.waiting(USER, CHAT)).toEqual([]);
    });
  }
}
