// The kit's part `standing` (release 1.2.2's design, section 6): a definition whose header says
// `standing: true` is a session of the chat that lives across turns, on a database the host places
// by its session id. Words reach it, wake it, wait for it without waking it, or go before it while it
// works; a stretch that fails shows its cause in the views; a restart loses nothing of it; the owner
// forgets one at rest, its record gone from the host's place, and its next words begin it afresh; and where
// the host keeps the turns the kit plays on its line, a swipe takes back what the session lived under
// the swiped turn and what was said under it, and the turn shown again brings them back. Every text is invented.

import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect } from "bun:test";
import type { Answer } from "../rig/index";
import type { KitFactory } from "./context";
import { caseNeeding, type KitGives, played, requestText, resultText } from "./play";
import { KIT_SEED } from "./seed";

/** A lead's reply, as the reply contract marks it. */
export const reply = (text: string): Answer => ({ pieces: [{ text: `<reply>${text}</reply>` }] });
/** One tool call. */
export const calls = (call: string, args: Record<string, unknown>, id: string): Answer => ({ pieces: [{ call, args: args as never, id }] });
export const says = (args: Record<string, unknown>, id: string): Answer => calls("say", args, id);
export const words = (text: string): Answer => ({ pieces: [{ text }] });

export function standingCases(make: KitFactory, gives: KitGives): void {
  caseNeeding(gives, ["standing"], "a lead's words to a standing session wake its stretch under the turn, its last words answer the wait, and its database is the host's place for its session id", () =>
    played(make, { "kit-chief": [says({ to: "@kit-gm", text: "Kit words: rule on the jump to the far ledge.", wait: true }, "s-1"), reply("She falls short.")], "kit-gm": [words("Kit ruling: the jump fails.")] }, async (play) => {
      const outcome = await play.turn("kit-play-1", "kit-chief");
      expect(outcome).toMatchObject({ status: "released", reply: "She falls short." });
      expect(requestText(play.models["kit-gm"]!, 0)).toContain("Kit words: rule on the jump to the far ledge.");
      expect(resultText(play.of("tool_ended").find((r) => r.event.callId === "s-1"))).toContain("Kit ruling: the jump fails.");
      expect(play.of("stretch_began").map((r) => [r.agent?.key, r.event.stretch.key, r.event.stretch.turn])).toEqual([["kit-gm", "kit-gm", "kit-play-1"]]);
      const [gm] = await play.harness.sessions.standing(play.scope.user, play.scope.chat);
      expect(gm).toMatchObject({ key: "kit-gm", definition: "kit-gm", stretches: 1, state: "idle", last: { turn: "kit-play-1", status: "done", words: "Kit ruling: the jump fails." } });
      expect(existsSync(await play.host.env.durable!.file({ user: play.scope.user, chat: play.scope.chat, session: gm!.session }))).toBe(true);
    }),
  );

  caseNeeding(gives, ["standing"], "a stretch that fails shows its cause whole in the session's view and among its turn's stretches", () =>
    played(make, { "kit-chief": [says({ to: "@kit-gm", text: "Kit words: rule on the jump.", wait: true }, "s-1"), reply("She waits.")], "kit-gm": [{ pieces: [], end: { error: "400: Kit provider error: a bad request." } }] }, async (play) => {
      await play.turn("kit-play-1", "kit-chief");
      const [gm] = await play.harness.sessions.standing(play.scope.user, play.scope.chat);
      expect(gm).toMatchObject({ key: "kit-gm", state: "idle", last: { turn: "kit-play-1", status: "failed", error: "400: Kit provider error: a bad request." } });
      expect(await play.harness.sessions.stretches(play.scope.user, play.scope.chat, "kit-play-1")).toMatchObject([{ key: "kit-gm", status: "failed", error: "400: Kit provider error: a bad request." }]);
    }),
  );

  caseNeeding(gives, ["standing"], "the owner forgets a session at rest: its record leaves the host's place, the payloads that waited are counted, and its next words begin a first stretch with nothing of its earlier work", () =>
    played(
      make,
      {
        "kit-chief": [says({ to: "@kit-gm", text: "Kit words: rule on the jump.", wait: true }, "s-1"), reply("She falls short."), says({ to: "@kit-gm", text: "Kit words: who are you?", wait: true }, "s-2"), reply("A stranger.")],
        "kit-gm": [words("Kit ruling: the jump fails."), words("Kit answer: I begin here.")],
      },
      async (play) => {
        await play.turn("kit-play-1", "kit-chief");
        const { user, chat } = play.scope;
        expect(await play.harness.live.tell(user, chat, "@kit-gm", "Kit payload: the ledge crumbles at dawn.", { wake: false })).toBe("inbox");
        const [gm] = await play.harness.sessions.standing(user, chat);
        const file = await play.host.env.durable!.file({ user, chat, session: gm!.session });
        expect(existsSync(file)).toBe(true);
        // What the host keeps beside the database is the host's: a file and a folder there stay.
        const beside = { file: join(dirname(file), "kit-beside.md"), folder: join(dirname(file), "kit-beside") };
        await writeFile(beside.file, "Kit: kept beside the session's database.\n");
        await mkdir(beside.folder, { recursive: true });
        await writeFile(join(beside.folder, "kept.md"), "Kit: kept in a folder beside it.\n");
        expect(await play.harness.sessions.forget(user, chat, "kit-gm")).toEqual({ forgot: true, letGo: { words: 0, payloads: 1 } });
        expect([file, `${file}-wal`, `${file}-shm`].map((path) => existsSync(path))).toEqual([false, false, false]);
        expect([existsSync(beside.file), existsSync(join(beside.folder, "kept.md"))]).toEqual([true, true]);
        expect(await play.harness.sessions.standing(user, chat)).toEqual([]);
        expect(await play.harness.sessions.forget(user, chat, "kit-gm")).toEqual({ forgot: false, why: "none" });

        await play.turn("kit-play-2", "kit-chief");
        const again = requestText(play.models["kit-gm"]!, 1);
        expect(again).toContain("Kit words: who are you?");
        expect(again).not.toContain("Kit words: rule on the jump.");
        expect(again).not.toContain("Kit payload: the ledge crumbles at dawn.");
        expect(await play.harness.sessions.standing(user, chat)).toMatchObject([{ key: "kit-gm", stretches: 1, last: { turn: "kit-play-2", status: "done" } }]);
      },
    ),
  );

  caseNeeding(gives, ["standing"], "the owner's words to a session: a payload waits in its inbox and wakes nothing, words that wake begin a stretch run of their own, and urgent words go before it at its next request while it works", () => {
    const asked = Promise.withResolvers<void>();
    const go = Promise.withResolvers<void>();
    return played(
      make,
      {
        "kit-chief": [says({ to: "@kit-gm", text: "Kit words: watch the tide.", wait: true }, "s-1"), reply("The tide is low.")],
        "kit-gm": [
          words("Kit ruling: the tide is low."),
          async () => {
            asked.resolve();
            await go.promise;
            return calls("window", {}, "w-1") as never;
          },
          words("Kit ruling: the boat is seen to."),
        ],
      },
      async (play) => {
        await play.turn("kit-play-1", "kit-chief");
        const { user, chat } = play.scope;
        expect(await play.harness.live.tell(user, chat, "@kit-gm", "Kit payload: the ledge crumbles at dawn.", { wake: false })).toBe("inbox");
        expect(play.of("stretch_began")).toHaveLength(1);
        expect(await play.harness.live.tell(user, chat, "@kit-gm", "Kit words: look at the harbor again.")).toBe("woken");
        await asked.promise;
        expect(await play.harness.live.tell(user, chat, "@kit-gm", "Kit urgent: the boat is sinking.", { urgent: true })).toBe("at-work");
        go.resolve();
        const run = play.of("run_started").find((r) => r.event.run === "stretch")?.run;
        expect(run).toBeDefined();
        await play.seen((r) => r.run === run && r.event.kind === "run_ended");

        const gm = play.models["kit-gm"]!;
        expect(requestText(gm, 1)).toContain("Kit payload: the ledge crumbles at dawn.");
        expect(requestText(gm, 1)).toContain("Kit words: look at the harbor again.");
        expect(requestText(gm, 1)).not.toContain("Kit urgent: the boat is sinking.");
        expect(requestText(gm, 2)).toContain("Kit urgent: the boat is sinking.");
        expect(play.of("heard").map((r) => [r.event.text, r.event.from, r.event.wake, r.event.urgent, r.event.taken])).toEqual([
          ["Kit words: watch the tide.", "kit-chief", true, false, "start"],
          ["Kit payload: the ledge crumbles at dawn.", "owner", false, false, "start"],
          ["Kit words: look at the harbor again.", "owner", true, false, "start"],
          ["Kit urgent: the boat is sinking.", "owner", true, true, "request"],
        ]);
        expect(play.of("stretch_began").map((r) => [r.run, r.event.stretch.cause])).toEqual([
          [play.of("run_started").find((r) => r.event.run === "turn")?.run, expect.objectContaining({ turn: "kit-play-1" })],
          [run, { owner: true }],
        ]);
      },
    );
  });

  caseNeeding(gives, ["standing"], "what a stretch is handed is part of its session's work: the next stretch holds what the first was handed, in its place before the words it took, once", () =>
    played(
      make,
      {
        "kit-chief": [says({ to: "@kit-keeper", text: "Kit words: one.", wait: true }, "s-1"), reply("One."), says({ to: "@kit-keeper", text: "Kit words: two.", wait: true }, "s-2"), reply("Two.")],
        "kit-keeper": [words("Kit keeper: one."), words("Kit keeper: two.")],
      },
      async (play) => {
        await play.turn("kit-play-1", "kit-chief");
        await play.turn("kit-play-2", "kit-chief", "kit-play-1");
        const threads = KIT_SEED.files.find((file) => file.path === "persistent-workspace/story/threads.md")!.text.trim();
        const first = requestText(play.models["kit-keeper"]!, 0);
        const second = requestText(play.models["kit-keeper"]!, 1);
        expect(first.split(threads)).toHaveLength(2);
        expect(second.split(threads)).toHaveLength(2);
        expect(second.indexOf(threads)).toBeLessThan(second.indexOf("Kit words: one."));
        expect(second.indexOf("Kit keeper: one.")).toBeLessThan(second.indexOf("Kit words: two."));
      },
    ),
  );

  caseNeeding(gives, ["standing"], "a restart loses nothing: a harness over the host made again finds the session, its inbox and its work, and the next call to its definition goes on from that work", () =>
    played(
      make,
      {
        "kit-chief": [says({ to: "@kit-gm", text: "Kit words: rule on the ledge.", wait: true }, "s-1"), reply("The ledge holds."), calls("delegate", { agent: "kit-gm", brief: "Kit brief: rule on the ledge once more." }, "d-1"), reply("The ledge still holds.")],
        "kit-gm": [words("Kit ruling: the ledge holds for now."), words("Kit ruling: it holds still.")],
      },
      async (play) => {
        await play.turn("kit-play-1", "kit-chief");
        const { user, chat } = play.scope;
        expect(await play.harness.live.tell(user, chat, "@kit-gm", "Kit payload: the ledge cracked overnight.", { wake: false })).toBe("inbox");

        await play.restart();
        const [gm] = await play.harness.sessions.standing(user, chat);
        expect(gm).toMatchObject({ key: "kit-gm", stretches: 1, state: "idle", waiting: { words: 0, payloads: 1 }, last: { turn: "kit-play-1", words: "Kit ruling: the ledge holds for now." } });

        await play.turn("kit-play-2", "kit-chief", "kit-play-1");
        const again = requestText(play.models["kit-gm"]!, 1);
        expect(again).toContain("Kit ruling: the ledge holds for now.");
        expect(again).toContain("Kit payload: the ledge cracked overnight.");
        expect(again).toContain("Kit brief: rule on the ledge once more.");
        const [first, second] = play.of("stretch_began").map((r) => r.event.stretch);
        expect(second).toMatchObject({ key: "kit-gm", turn: "kit-play-2", base: first!.id });
        expect((await play.harness.sessions.stretches(user, chat, "kit-play-2")).map((s) => [s.key, s.status])).toEqual([["kit-gm", "done"]]);
      },
    ),
  );

  caseNeeding(gives, ["standing", "line"], "a swipe takes back what a session lived under the swiped turn and the owner's words said under it; the turn shown again brings both back", () =>
    played(
      make,
      {
        "kit-chief": [1, 2, 3, 4].flatMap((n) => [says({ to: "@kit-gm", text: `Kit words ${n}.`, wait: true }, `s-${n}`), reply(`Kit reply ${n}.`)]),
        "kit-gm": [words("Kit work one."), words("Kit work two."), words("Kit work three."), words("Kit work four.")],
      },
      async (play) => {
        const { user, chat } = play.scope;
        await play.turn("kit-play-1", "kit-chief");
        await play.turn("kit-play-2", "kit-chief", "kit-play-1");
        expect(await play.harness.live.tell(user, chat, "@kit-gm", "Kit payload under the second turn.", { wake: false })).toBe("inbox");

        await play.left("kit-play-2");
        await play.turn("kit-play-2b", "kit-chief", "kit-play-1");
        const swiped = requestText(play.models["kit-gm"]!, 2);
        expect(swiped).toContain("Kit work one.");
        expect(swiped).not.toContain("Kit work two.");
        expect(swiped).not.toContain("Kit payload under the second turn.");

        await play.harness.turnShown({ ...play.scope, turn: "kit-play-2" });
        await play.turn("kit-play-3", "kit-chief", "kit-play-2");
        const shown = requestText(play.models["kit-gm"]!, 3);
        expect(shown).toContain("Kit work two.");
        expect(shown).toContain("Kit payload under the second turn.");
        expect(shown).not.toContain("Kit work three.");
      },
    ),
  );

  caseNeeding(gives, ["source"], "a chat made new has no source to begin its sessions from", () =>
    played(make, {}, async (play) => {
      expect(await play.host.env.chat.source!(play.scope)).toBeUndefined();
    }),
  );
}
