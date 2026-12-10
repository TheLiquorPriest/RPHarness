// The kit's part `waits` (task 4.89): parked waits across a restart over a host's own ports.
// Where a host keeps the chat's database (`durable`), closing and reopening leaves a run parked in
// the database rather than stopping it: a turn's pending approval is asked again by the same id and
// runs once on the owner's yes; a turn cut mid-call is offered as `resumable` with `parked: true`,
// listed in `live.waiting()`, and taken up whole on resume; a session paused by the owner stays held
// after a restart until let go; and a lead's `say` waiting on a standing session is answered by that
// session's piece across a restart. Every text is invented.

import { expect } from "bun:test";
import { gate } from "../rig/index";
import type { KitFactory } from "./context";
import { caseNeeding, type KitGives, type KitPlay, played, requestText } from "./play";
import { calls, reply, says, words } from "./standing";

const STAMPED = "Kit reply: the stamp is down.";
const CARRIED = "Kit reply: carried on whole.";
const GM_RULING = "Kit ruling: the crossing holds.";
const CROSSING = "Kit reply: she crosses safely.";

export function waitsCases(make: KitFactory, gives: KitGives): void {
  const call = () => calls("tool_use", { name: gives.approvals!.tool.name, args: gives.approvals!.tool.args }, "u-1");
  const confirm = (play: KitPlay) => gives.approvals!.set(play.place, play.scope, gives.approvals!.tool.lane, "confirm");

  caseNeeding(gives, ["approvals", "standing"], "a turn's approval kept across a restart: asked again with the same id on resume, and on the owner's yes the call runs once and the turn releases", () =>
    played(make, { "kit-clerk": [call(), reply(STAMPED)] }, async (play) => {
      await confirm(play);
      const first = play.turn("kit-play-1", "kit-clerk");
      await play.seen((r) => r.event.kind === "approval_asked");
      const [ask] = play.questions.asked;
      expect(ask).toBeDefined();
      await play.restart();
      expect(await first).toMatchObject({ status: "failed", released: false, error: { code: "closed" } });

      const askedBefore = play.questions.asked.length;
      const going = play.resume("kit-play-1", "kit-clerk");
      await play.until(() => play.questions.asked.length > askedBefore);
      expect(play.questions.asked.at(-1)?.id).toBe(ask!.id);
      expect(await play.harness.approvals.answer(play.scope.user, ask!.id, { go: true })).toEqual({ answered: true });
      expect((await going).status).toBe("released");

      const ended = play.of("tool_ended").filter((r) => r.event.tool === gives.approvals!.tool.name);
      expect(ended).toHaveLength(1);
      expect(ended[0]?.event.refused).toBeUndefined();
      expect(play.questions.settled.at(-1)).toEqual([ask!.id, { answered: { go: true } }]);
    }),
  );

  caseNeeding(gives, ["standing"], "a turn cut by a restart stays parked: offered as resumable with parked true, shown in live.waiting, and taken up whole on resume", () => {
    const hold = gate();
    return played(make, { "kit-chief": [{ pieces: [{ hold }, { text: "never reached" }] }, reply(CARRIED)] }, async (play) => {
      const first = play.turn("kit-play-1", "kit-chief");
      await play.seen((r) => r.event.kind === "call_started");
      await play.restart();
      expect(await first).toMatchObject({ status: "failed", released: false, error: { code: "closed" } });

      const resumable = await play.harness.resumable({ ...play.scope, turn: "kit-play-1" });
      expect(resumable).toMatchObject({ cause: "restart", whole: true, parked: true });
      expect(await play.harness.live.waiting(play.scope.user, play.scope.chat)).toEqual([
        expect.objectContaining({ what: "turn", wait: { on: "taken-up" } }),
      ]);

      const going = await play.resume("kit-play-1", "kit-chief");
      expect(going).toMatchObject({ status: "released", reply: CARRIED });
      expect(await play.harness.live.waiting(play.scope.user, play.scope.chat)).toEqual([]);
    });
  });

  caseNeeding(gives, ["standing"], "a session's pause outlives a restart: words after the restart wait held with no model call and show in live.waiting until let go", () =>
    played(
      make,
      {
        "kit-chief": [says({ to: "@kit-gm", text: "Kit words: wake once.", wait: true }, "s-1"), reply("Kit reply: awake.")],
        "kit-gm": [words("Kit ruling: awake."), words("Kit ruling: let go.")],
      },
      async (play) => {
        await play.turn("kit-play-1", "kit-chief");
        const { user, chat } = play.scope;
        expect(await play.harness.live.pauseSession(user, chat, "kit-gm")).toBe(true);
        await play.restart();

        await play.harness.live.tell(user, chat, "@kit-gm", "Kit words: wait until let go.");
        await play.seen((r) => r.agent?.key === "kit-gm" && r.event.kind === "paused");
        expect(play.models["kit-gm"]!.requests).toHaveLength(1);
        expect(await play.harness.live.waiting(user, chat)).toEqual([
          expect.objectContaining({ what: "stretch", agent: expect.objectContaining({ key: "kit-gm" }), wait: { on: "hold", reason: "paused" } }),
        ]);

        expect(await play.harness.live.letGoSession(user, chat, "kit-gm")).toBe(true);
        await play.until(() => play.of("agent_ended").filter((r) => r.agent?.key === "kit-gm").length === 2);
        expect(play.models["kit-gm"]!.requests).toHaveLength(2);
        expect(await play.harness.live.waiting(user, chat)).toEqual([]);
      },
    ),
  );

  caseNeeding(gives, ["standing"], "a lead's say with wait, cut by a restart while the standing session works, is answered by that session's piece once taken up and resumed", () => {
    const hold = gate();
    return played(
      make,
      {
        "kit-chief": [says({ to: "@kit-gm", text: "Kit words: rule on the crossing.", wait: true }, "s-1"), reply(CROSSING)],
        "kit-gm": [{ pieces: [{ hold }, { text: "never reached" }] }, words(GM_RULING)],
      },
      async (play) => {
        const first = play.turn("kit-play-1", "kit-chief");
        await play.seen((r) => r.agent?.key === "kit-gm" && r.event.kind === "call_started");
        await play.restart();
        expect(await first).toMatchObject({ status: "failed", released: false, error: { code: "closed" } });

        const { user, chat } = play.scope;
        await play.harness.live.tell(user, chat, "@kit-gm", "Kit words: go on.");
        await play.seen((r) => r.agent?.key === "kit-gm" && r.event.kind === "agent_ended");

        const going = await play.resume("kit-play-1", "kit-chief");
        expect(going).toMatchObject({ status: "released", reply: CROSSING });
        expect(requestText(play.models["kit-chief"]!, 1)).toContain(GM_RULING);
      },
    );
  });
}
