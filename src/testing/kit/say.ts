// The kit's part `say` (release 1.2.2's design, section 6.2): agents speak to standing sessions and
// into shared windows. A session of a definition that plays a character is reached by the host's id
// for it, whether the words name the character or the id; words said into a window go to its owner
// and its writers, and a reader is never woken by them and sees them in the window; an answer to a
// `say` that did not wait comes back through `listen`; `speaks:` narrows whom an agent speaks to; a
// one-off helper reaches a session and speaks into a window it is a member of. Every text is
// invented.

import { expect } from "bun:test";
import { HarnessClosed } from "../../helpers";
import type { KitFactory } from "./context";
import { caseNeeding, type KitGives, played, requestText, resultText } from "./play";
import { calls, reply, says, words } from "./standing";

export function sayCases(make: KitFactory, gives: KitGives): void {
  caseNeeding(gives, [], "once close begins a turn is told closed, a job or a message that would start work is refused, and nothing runs", () =>
    played(make, {}, async (play) => {
      const { user, chat } = play.scope;
      const { jobs, live, approvals } = play.harness;
      const refused = async (entry: string, request: Promise<unknown>) => {
        const error = await request.then(() => undefined, (cause: unknown) => cause);
        expect(error).toBeInstanceOf(HarnessClosed);
        expect(error).toMatchObject({ code: "harness_closed", entry });
      };
      const closing = play.harness.close();
      await refused("jobs.start", jobs.start(play.scope, { agent: "kit-chief", brief: "Kit brief: count the boats." }));
      await refused("live.tell", live.tell(user, chat, "@kit-gm", "Kit words: rule on the tide."));
      expect(await play.turn("kit-play-1", "kit-chief")).toMatchObject({ status: "failed", released: false, error: { code: "closed" } });
      expect(await approvals.answer(user, "bm90aGluZw", { go: true })).toEqual({ answered: false, why: "closed" });
      expect(live.say(user, "kit-run", "Kit words: and now?")).toBe(false);
      await closing;
      await refused("jobs.owe", jobs.owe(play.scope, { agent: "kit-gm", brief: "Kit brief: check the count." }));
      await refused("jobs.again", jobs.again(user, "kit-job"));
      await refused("jobs.carryOn", jobs.carryOn(user, "kit-job", { tokens: 100 }));
      await refused("jobs.resume", jobs.resume(user, "kit-job"));
      await refused("jobs.answer", jobs.answer(user, "kit-job", { go: "on" }));
      await refused("jobs.tagCheck", jobs.tagCheck(user, "kit-connection"));
      expect(play.of("run_started")).toEqual([]);
      expect(play.models["kit-chief"]!.requests).toHaveLength(0);
    }),
  );

  caseNeeding(gives, ["standing", "played"], "`@<definition>:<words>` reaches one session, keyed by the host's own id for the character, whether the words name the character or that id; `played` is told the definition", () => {
    // The host keeps its own ids: the character the seed's cast names, as the host's `played` finds it by name.
    let wren: { id: string; name: string } | undefined;
    return played(
      make,
      {
        "kit-chief": [
          says({ to: "@kit-character:Wren Alder", text: "Kit words: what do you see?", wait: true }, "s-1"),
          () => says({ to: `@kit-character:${wren!.id}`, text: "Kit words: and now?", wait: true }, "s-2") as never,
          reply("Wren looks out."),
        ],
        "kit-character": [words("Kit Wren: a sail."), words("Kit Wren: two sails.")],
      },
      async (play) => {
        wren = await play.host.env.names!.played!(play.scope, "Wren Alder", "kit-character");
        expect(wren).toBeDefined();
        await play.turn("kit-play-1", "kit-chief");
        const began = play.of("stretch_began").map((r) => r.event.stretch);
        expect(began.map((s) => s.key)).toEqual([`kit-character:${wren!.id}`, `kit-character:${wren!.id}`]);
        expect(began[1]!.base).toBe(began[0]!.id);
        expect(play.played).toContainEqual({ plays: "Wren Alder", definition: "kit-character" });
        expect(requestText(play.models["kit-character"]!, 0)).toContain(wren!.name);
        expect(resultText(play.of("tool_ended").find((r) => r.event.callId === "s-2"))).toContain("Kit Wren: two sails.");
      },
    );
  });

  caseNeeding(gives, ["standing"], "words said into a window wake its writer, whose words answer the wait; its reader is never woken by them, and sees them when it opens the window", () =>
    played(
      make,
      {
        "kit-chief": [
          calls("window", { make: { name: "kit-table", life: "turn", members: [{ who: "@kit-gm", as: "writer" }, { who: "@kit-watch", as: "reader" }], parts: [{ name: "notes", text: "Nothing ruled yet." }] } }, "w-1"),
          says({ to: "kit-table", text: "Kit words into the table: who crosses first?", wake: true, wait: true }, "s-1"),
          says({ to: "@kit-watch", text: "Kit words: what is on the table?", wait: true }, "s-2"),
          reply("They cross."),
        ],
        "kit-gm": [words("Kit ruling at the table: the smith crosses first.")],
        "kit-watch": [calls("window", { open: ["kit-table"] }, "w-2"), words("Kit watch: the table asks who crosses first.")],
      },
      async (play) => {
        await play.turn("kit-play-1", "kit-chief");
        expect(play.of("stretch_began").map((r) => r.event.stretch.key)).toEqual(["kit-gm", "kit-watch"]);
        expect(resultText(play.of("tool_ended").find((r) => r.event.callId === "s-1"))).toContain("Kit ruling at the table: the smith crosses first.");
        expect(play.of("heard").filter((r) => r.agent?.key === "kit-watch").map((r) => r.event.text)).toEqual(["Kit words: what is on the table?"]);
        const watch = play.models["kit-watch"]!;
        expect(requestText(watch, 0)).not.toContain("Kit words into the table: who crosses first?");
        expect(requestText(watch, 1)).toContain("Kit words into the table: who crosses first?");
        const table = await play.harness.windows.read(play.scope, "kit-table");
        expect(table?.conversation.map((line) => [line.from, line.text])).toContainEqual(["kit-chief", "Kit words into the table: who crosses first?"]);
      },
    ),
  );

  caseNeeding(gives, ["standing"], "an answer to words said without waiting comes back to the speaker through `listen`", () =>
    played(
      make,
      {
        "kit-chief": [says({ to: "@kit-gm", text: "Kit words: count the boats, and tell me after." }, "s-1"), calls("listen", {}, "l-1"), reply("Three boats.")],
        "kit-gm": [words("Kit count: three boats came in.")],
      },
      async (play) => {
        await play.turn("kit-play-1", "kit-chief");
        expect(play.of("stretch_began").map((r) => r.event.stretch.key)).toEqual(["kit-gm"]);
        expect(resultText(play.of("tool_ended").find((r) => r.event.callId === "l-1"))).toContain("Kit count: three boats came in.");
      },
    ),
  );

  caseNeeding(gives, ["standing"], "`speaks:` narrows whom an agent speaks to: a session its header leaves out is answered with whom it speaks to and reached by nothing; one it names is reached", () =>
    played(
      make,
      {
        "kit-herald": [says({ to: "@kit-watch", text: "Kit words: keep watch.", wait: true }, "s-1"), says({ to: "@kit-gm", text: "Kit words: rule on the gate.", wait: true }, "s-2"), reply("The gate stays shut.")],
        "kit-gm": [words("Kit ruling: the gate stays shut.")],
      },
      async (play) => {
        await play.turn("kit-play-1", "kit-herald");
        expect(play.of("stretch_began").map((r) => r.event.stretch.key)).toEqual(["kit-gm"]);
        expect(resultText(play.of("tool_ended").find((r) => r.event.callId === "s-1"))).toContain("@kit-gm");
        expect(resultText(play.of("tool_ended").find((r) => r.event.callId === "s-2"))).toContain("Kit ruling: the gate stays shut.");
      },
    ),
  );

  caseNeeding(gives, ["standing"], "a one-off helper reaches a session, and what it says into a window it is a member of with `wake: false` lands in the window without waking the writer", () =>
    played(
      make,
      {
        "kit-chief": [
          calls("window", { make: { name: "kit-desk", life: "turn", members: [{ who: "kit-scribe", as: "writer" }, { who: "@kit-gm", as: "writer" }] } }, "w-1"),
          calls("delegate", { agent: "kit-scribe", brief: "Kit brief: consult the keeper of rulings and leave it a note." }, "d-1"),
          reply("A note is left."),
        ],
        "kit-scribe": [says({ to: "@kit-gm", text: "Kit scribe to the keeper.", wait: true }, "s-1"), says({ to: "kit-desk", text: "Kit scribe's note: the ledger is short.", wake: false }, "s-2"), words("Kit scribe: done.")],
        "kit-gm": [words("Kit keeper: noted.")],
      },
      async (play) => {
        await play.turn("kit-play-1", "kit-chief");
        expect(play.of("stretch_began").map((r) => r.event.stretch.key)).toEqual(["kit-gm"]);
        expect(resultText(play.of("tool_ended").find((r) => r.event.callId === "s-1"))).toContain("Kit keeper: noted.");
        const desk = await play.harness.windows.read(play.scope, "kit-desk");
        expect(desk?.conversation.map((line) => line.text)).toEqual(["Kit scribe's note: the ledger is short."]);
        const [gm] = await play.harness.sessions.standing(play.scope.user, play.scope.chat);
        expect(gm).toMatchObject({ key: "kit-gm", stretches: 1, waiting: { words: 0, payloads: 0 } });
      },
    ),
  );
}
