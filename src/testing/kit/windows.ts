// The kit's part `windows` (release 1.2.2's design, section 6.4): shared windows, named rooms of parts
// with versions, a conversation, members the owner changes and a lock the owner amends with a reason,
// whose life is a turn, a scene or the chat; the reply as the turn's window `reply`, written by the
// reply tools; a window given to an agent by name (`window:<name>`); and every window read whole by
// the host (`Harness.windows.read`), after a restart too, as the line of the turn it is read at
// stands. Every text is invented.

import { expect } from "bun:test";
import type { KitFactory } from "./context";
import { caseNeeding, type KitGives, played, requestText } from "./play";
import { calls, reply, words } from "./standing";

const write = (window: string, part: string, text: string, id: string, reason?: string) => calls("window_write", { window, part, text, ...(reason !== undefined ? { reason } : {}) }, id);

export function windowCases(make: KitFactory, gives: KitGives): void {
  caseNeeding(gives, [], "a turn's window: its owner makes it, a writer writes a new version, the owner locks it and a writer is refused, the owner amends it with a reason and changes its members, and the host reads every version whole", () =>
    played(
      make,
      {
        "kit-chief": [
          calls("window", { make: { name: "kit-log", life: "turn", members: [{ who: "kit-scribe", as: "writer" }], parts: [{ name: "tide", text: "Kit tide: low at dawn." }] } }, "w-1"),
          calls("delegate", { agent: "kit-scribe", brief: "Kit brief: write the tide down." }, "d-1"),
          calls("window", { lock: { name: "kit-log" } }, "w-2"),
          calls("delegate", { agent: "kit-scribe", brief: "Kit brief: write the tide down again." }, "d-2"),
          write("kit-log", "tide", "Kit tide: high at one.", "ww-1", "Kit reason: the almanac was wrong."),
          calls("window", { members: { name: "kit-log", add: [{ who: "@kit-watch", as: "reader" }], remove: ["kit-scribe"] } }, "w-3"),
          reply("The tide is high at one."),
        ],
        "kit-scribe": [write("kit-log", "tide", "Kit tide: high at noon.", "ws-1"), words("Kit scribe: written."), write("kit-log", "tide", "Kit tide: never.", "ws-2"), words("Kit scribe: it is locked.")],
      },
      async (play) => {
        await play.turn("kit-play-1", "kit-chief");
        expect(play.of("tool_ended").find((r) => r.event.callId === "ws-2")?.event.result.error).toBe(true);
        const log = await play.harness.windows.read(play.scope, "kit-log");
        expect(log).toMatchObject({ name: "kit-log", life: "turn", members: { owner: "@kit-chief", writers: [], readers: ["@kit-watch"] }, lock: { by: "kit-chief" }, conversation: [], inside: [] });
        expect(log?.parts.map((part) => [part.name, part.versions.map((v) => [v.version, v.text, v.reason ?? null, v.turn])])).toEqual([
          [
            "tide",
            [
              [1, "Kit tide: low at dawn.", null, "kit-play-1"],
              [2, "Kit tide: high at noon.", null, "kit-play-1"],
              [3, "Kit tide: high at one.", "Kit reason: the almanac was wrong.", "kit-play-1"],
            ],
          ],
        ]);
        expect(log?.parts[0]?.versions.map((v) => v.by)).toEqual(["kit-chief", expect.not.stringMatching(/^kit-chief$/), "kit-chief"]);
        expect(play.of("window_changed").filter((r) => r.event.window === "kit-log").map((r) => r.event.op)).toEqual(["made", "wrote", "locked", "amended", "members"]);
      },
    ),
  );

  caseNeeding(gives, [], "a scene's window and the chat's own window outlive the turn they were made in, and a harness over the host made again reads them whole", () =>
    played(
      make,
      {
        "kit-chief": [
          calls("window", { make: { name: "kit-shore", life: "scene", parts: [{ name: "sky", text: "Kit sky: grey over the harbor." }] } }, "w-1"),
          calls("window", { make: { name: "kit-almanac", life: "chat", parts: [{ name: "tides", text: "Kit tides: two a day." }] } }, "w-2"),
          reply("The sky is grey."),
        ],
      },
      async (play) => {
        await play.turn("kit-play-1", "kit-chief");
        await play.restart();
        // Read at the chat's head: the scope names no turn.
        const { turn: _turn, ...next } = play.scope;
        const shore = await play.harness.windows.read(next, "kit-shore");
        const almanac = await play.harness.windows.read(next, "kit-almanac");
        expect(shore).toMatchObject({ life: "scene", members: { owner: "@kit-chief" } });
        expect(shore?.parts.map((p) => [p.name, p.versions.map((v) => v.text)])).toEqual([["sky", ["Kit sky: grey over the harbor."]]]);
        expect(almanac).toMatchObject({ life: "chat", members: { owner: "@kit-chief" } });
        expect(almanac?.parts.map((p) => [p.name, p.versions.map((v) => v.text)])).toEqual([["tides", ["Kit tides: two a day."]]]);
        expect(await play.harness.windows.read(next, "kit-nowhere")).toBeUndefined();
      },
    ),
  );

  caseNeeding(gives, ["windows"], "the chat's own windows are kept in the host's `Places.windows`, written by RPH as itself", () =>
    played(make, { "kit-chief": [calls("window", { make: { name: "kit-almanac", life: "chat", parts: [{ name: "tides", text: "Kit tides: two a day." }] } }, "w-1"), reply("Noted.")] }, async (play) => {
      await play.turn("kit-play-1", "kit-chief");
      const places = await play.host.env.files.places(play.scope);
      expect(places.windows).toEndWith("/");
      const record = await play.host.env.files.read(play.scope, `${places.windows}kit-almanac/record.jsonl`);
      expect(record.status).toBe("read");
    }),
  );

  caseNeeding(gives, ["line"], "a scene's window is read as the line of the turn it is read at stands: a version written under a swiped turn is off its sibling's line and on its own", () =>
    played(
      make,
      {
        "kit-chief": [
          calls("window", { make: { name: "kit-shore", life: "scene", parts: [{ name: "sky", text: "Kit sky: grey." }] } }, "w-1"),
          reply("Grey."),
          write("kit-shore", "sky", "Kit sky: clear.", "ww-1"),
          reply("Clear."),
          reply("Still grey."),
        ],
      },
      async (play) => {
        await play.turn("kit-play-1", "kit-chief");
        await play.turn("kit-play-2", "kit-chief", "kit-play-1");
        await play.left("kit-play-2");
        await play.turn("kit-play-2b", "kit-chief", "kit-play-1");
        const sky = async (turn: string) => (await play.harness.windows.read({ ...play.scope, turn }, "kit-shore"))?.parts[0]?.versions.map((v) => v.text);
        expect(await sky("kit-play-2b")).toEqual(["Kit sky: grey."]);
        expect(await sky("kit-play-2")).toEqual(["Kit sky: grey.", "Kit sky: clear."]);
      },
    ),
  );

  caseNeeding(gives, [], "the reply is the turn's window `reply`: the writer's part and the lead's mend of it are its versions, read whole by the host", () =>
    played(
      make,
      {
        "kit-editor": [calls("write_reply", { brief: "Kit brief: one line on the harbor.", part: "harbor" }, "r-1"), calls("reply_edit", { part: "harbor", old: "sleeps", new: "wakes" }, "r-2"), calls("reply_release", {}, "r-3"), words("Released.")],
        "kit-writer": [words("Kit line: the harbor sleeps.")],
      },
      async (play) => {
        const outcome = await play.turn("kit-play-1", "kit-editor");
        expect(outcome).toMatchObject({ status: "released", reply: "Kit line: the harbor wakes." });
        const reply = await play.harness.windows.read(play.scope, "reply");
        expect(reply).toMatchObject({ name: "reply", life: "turn", members: { owner: "@kit-editor", writers: expect.arrayContaining(["kit-writer"]), readers: ["*"] } });
        expect(reply?.parts.map((p) => [p.name, p.versions.at(-1)?.text])).toEqual([["harbor", "Kit line: the harbor wakes."]]);
      },
    ),
  );

  caseNeeding(gives, [], "a window given by name (`window:<name>`) is read as the agent given it may read it: a member is handed its parts, an agent that is no member is handed nothing of it", () =>
    played(
      make,
      {
        "kit-chief": [
          calls("window", { make: { name: "kit-chart", life: "turn", members: [{ who: "kit-scribe", as: "reader" }], parts: [{ name: "route", text: "Kit route: past the north buoy." }] } }, "w-1"),
          calls("delegate", { agent: "kit-scribe", brief: "Kit brief: read the chart.", attach: ["window:kit-chart"] }, "d-1"),
          calls("delegate", { agent: "kit-runner", brief: "Kit brief: carry the chart.", attach: ["window:kit-chart/route"] }, "d-2"),
          reply("The route is charted."),
        ],
        "kit-scribe": [words("Kit scribe: past the north buoy.")],
        "kit-runner": [words("Kit runner: I hold nothing.")],
      },
      async (play) => {
        await play.turn("kit-play-1", "kit-chief");
        expect(requestText(play.models["kit-scribe"]!, 0)).toContain("Kit route: past the north buoy.");
        expect(requestText(play.models["kit-runner"]!, 0)).not.toContain("Kit route: past the north buoy.");
      },
    ),
  );
}
