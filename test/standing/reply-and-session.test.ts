// RPH 4.48 (RPHarness#13) — The reply by right, part by part; and `session` (another's hand):
// (a) Reply tools reach the active turn's single ReplyWork from any tagged piece holding the right,
//     releasing once from a non-lead standing session and refusing any second release.
// (b) `write_reply` with `beats` forwards `{ part, beats }` to the host (`reply:part(<part>)`),
//     preserves the preset's prefilled assistant start even when the writer isn't given `prompt:*`,
//     and honours `reply.partsAtOnce: 2` concurrent writer sessions vs `partsAtOnce: 1` warm session.
// (c) `reply_release` with `through`: refused with `parts_off` when `reply.releaseParts` is off;
//     when on, streams parts in order, emits `TurnEvents.partReleased` & `part_released`, holds the
//     generation open between parts (receiving thinking and progress lines), refuses edits/writes to
//     already-out parts with `part_out`, and final release closes cleanly with full `output/reply.md`.
// (d) The `session` tool (`read`, `tidy`, `let_go`, `handoff`, `pause`, `stop`) + `own-table`
//     permissions + Pi Durable another's hand (0 model calls, `let_go_by` + `{{#hand}}` notice,
//     `pi.reset` handoff + `keep`, `window {"bring_back": [...]}` recovery whole) + host `SessionsApi`
//     & `LiveApi.tell` (`purpose: "tidy"`) parity.
// Everything here is invented.
import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AttachMoment, ReleasedPart, ThinkingPiece } from "../../src/contract";
import { type Answer, gate, type RecordedRequest } from "../../src/testing/rig";
import { CHARACTER, CHAT, request, said, stage, USER, WatchedSink } from "../harness/support";
import { all, ended, until, whose } from "./support";

const call = (tool: string, args: Record<string, unknown>, id: string): Answer => ({ pieces: [{ call: tool, args: args as never, id }] });
const words = (text: string) => ({ pieces: [{ text }] });

function plainDef(name: string, options: { tools?: string; extra?: string; body?: string } = {}): string {
  const tools = options.tools ?? "";
  const extra = options.extra ?? "";
  const body = options.body ?? `Fixture ${name}: you run the work.`;
  return `---\nname: ${name}\ndescription: Fixture ${name}.\nmodel: default\n${extra}tools: [${tools}]\n---\n${body}\n`;
}

function standingDef(name: string, options: { tools?: string; extra?: string; body?: string } = {}): string {
  const tools = options.tools ?? "";
  const extra = options.extra ?? "";
  const body = options.body ?? `Fixture ${name}: you keep your post.`;
  return `---\nname: ${name}\ndescription: Fixture ${name}.\nmodel: default\nstanding: true\n${extra}tools: [${tools}]\n---\n${body}\n`;
}

function byTag<Tag extends string>(
  identify: (r: RecordedRequest) => Tag,
  scripts: Partial<Record<Tag, Answer[]>>,
  asked: Partial<Record<Tag, RecordedRequest[]>> = {},
): Answer[] {
  const next: Partial<Record<Tag, number>> = {};
  const answer: Answer = (r) => {
    const tag = identify(r);
    (asked[tag] ??= []).push(r);
    const at = next[tag] ?? 0;
    next[tag] = at + 1;
    const script = scripts[tag]?.[at];
    if (script === undefined) throw new Error(`Fixture ${tag} was asked more than its script holds (call ${at + 1}).`);
    return typeof script === "function" ? script(r) : script;
  };
  return Array(96).fill(answer);
}

class ThinkingSink extends WatchedSink {
  readonly thoughts: ThinkingPiece[] = [];
  readonly chunks: string[] = [];

  override content(delta: string): void {
    this.chunks.push(delta);
    super.content(delta);
  }

  thinking(piece: ThinkingPiece): void {
    this.thoughts.push(piece);
  }
}

function toolCalls(s: Awaited<ReturnType<typeof stage>>, tool: string): { callId: string; key: string | undefined; isError: boolean; text: string }[] {
  return s.trace.of("tool_ended").flatMap((record) => {
    if (record.event.tool !== tool) return [];
    return [{ callId: record.event.callId, key: record.agent?.key, isError: record.event.result.error === true, text: record.event.result.content.map((part) => (part.type === "text" ? part.text : "")).join("") }];
  });
}

function folderAgent(name: string, options: { standing?: boolean; writer?: string; tools: readonly string[]; permissions?: string; body: string }): Record<string, string> {
  const held = options.tools.map((t) => `  ${t}: "held"`).join("\n");
  return {
    [`.agents/${name}/agent.yml`]: `description: "Fixture ${name}."\n${options.standing === true ? "standing: true\n" : ""}${options.writer !== undefined ? `writer: "${options.writer}"\n` : ""}`,
    [`.agents/${name}/config.yml`]: `connection: "default"\n`,
    [`.agents/${name}/tools.yml`]: `tools:\n${held}\n`,
    ...(options.permissions !== undefined ? { [`.agents/${name}/permissions.yml`]: options.permissions } : {}),
    [`.agents/${name}/system-prompt.md`]: `${options.body}\n`,
  };
}

// ---------------------------------------------------------------- (a) Reply released by right from a non-lead standing session

test("4.48 (a): a non-lead standing session piece tagged with the open turn writes and releases the reply once, and a second release is refused", async () => {
  const s = await stage({
    durable: true,
    files: {
      ".agents/chief.md": plainDef("chief", { tools: "say, reply_release" }),
      ".agents/narrator.md": plainDef("narrator", { extra: "given:\n  - brief\n", body: "Fixture narrator: write the reply." }),
      ...folderAgent("keeper", {
        standing: true,
        writer: "narrator",
        tools: ["write_reply", "reply_release"],
        permissions: 'windows:\n  reply: "write"\nreply:\n  release: "yes"\n',
        body: "Fixture keeper: you write and release the reply.",
      }),
      ...folderAgent("watcher", {
        standing: true,
        tools: ["reply_release"],
        permissions: 'reply:\n  release: "no"\n',
        body: "Fixture watcher: you cannot release.",
      }),
    },
    answers: byTag(
      (r) => {
        const sys = whose(r);
        if (sys.includes("Fixture keeper:")) return "keeper";
        if (sys.includes("Fixture watcher:")) return "watcher";
        if (sys.includes("Fixture narrator:")) return "narrator";
        return "chief";
      },
      {
        chief: [
          call("say", { to: "@keeper", text: "Write and release the reply.", wait: true }, "s-1"),
          // A second release attempt from the lead MUST be refused with `second_reply`.
          call("reply_release", {}, "r-2"),
          words("Chief done."),
        ],
        keeper: [
          call("write_reply", { part: "opening", brief: "Describe the lamp in the rain." }, "wr-1"),
          call("reply_release", {}, "r-1"),
          words("Keeper released the reply."),
        ],
        narrator: [words("The lighthouse lamp turns in the rain.")],
      },
    ),
  });

  const { outcome, sink } = await s.turn(request("t1", { lead: "chief" }));
  expect(outcome).toMatchObject({ status: "released", form: "narrator", reply: "The lighthouse lamp turns in the rain." });
  expect(sink.text).toBe("The lighthouse lamp turns in the rain.");

  const releases = toolCalls(s, "reply_release");
  expect(releases).toHaveLength(2);
  expect(releases[0]!.key).toBe("keeper");
  expect(releases[0]!.isError).toBe(false);
  expect(releases[0]!.text).toContain("The reply went out.");
  expect(releases[1]!.isError).toBe(true);
  expect(releases[1]!.text).toContain("The reply for this turn has already gone out.");
});

// ---------------------------------------------------------------- (b) `write_reply` beats, prefill preserved without `prompt:*`, and `reply.partsAtOnce`

test("4.48 (b): write_reply forwards { part, beats } to host attachments, preserves prefill without prompt:*, and keeps one warm writer at partsAtOnce: 1", async () => {
  const seenAttachments: { ref: string; reply?: AttachMoment["reply"] }[] = [];
  const asked: Partial<Record<"chief" | "narrator", RecordedRequest[]>> = {};

  const s = await stage({
    durable: true,
    files: {
      ".agents/chief.md": plainDef("chief", { extra: "writer: narrator\n", tools: "write_reply, reply_release" }),
      // Deliberately omits `prompt:*` and asks for `reply:part(<part>)` instead!
      ".agents/narrator.md": `---\nname: narrator\ndescription: Fixture narrator.\nmodel: default\ngiven:\n  - reply:part(<part>)\n  - brief\ntools: []\n---\nFixture narrator: write the requested part.\n`,
    },
    events: (inner) => ({
      ...inner,
      attachments: async (_scope, _agent, refs, moment) => {
        const blocks: { name: string; text: string }[] = [];
        for (const item of refs) {
          seenAttachments.push({ ref: item.ref, ...(moment.reply !== undefined ? { reply: moment.reply } : {}) });
          if (item.ref === "reply:part(opening)") blocks.push({ name: item.ref, text: "Beat notes for opening: arrival + storm." });
          else if (item.ref === "reply:part(closing)") blocks.push({ name: item.ref, text: "Beat notes for closing: remaining beats." });
        }
        return blocks;
      },
    }),
    answers: byTag(
      (r) => (whose(r).includes("Fixture narrator:") ? "narrator" : "chief"),
      {
        chief: [
          call("write_reply", { part: "opening", beats: ["arrival", "storm"], brief: "Open at the pier." }, "wr-1"),
          call("write_reply", { part: "closing", brief: "Close by the hearth." }, "wr-2"),
          call("reply_release", {}, "rr-1"),
          words("Chief finished."),
        ],
        narrator: [
          words("Rain strikes the pier stones."),
          words("Inside, the kettle sings."),
        ],
      },
      asked,
    ),
  });

  const { outcome } = await s.turn(request("t1", { lead: "chief", prefill: "The lantern flickers." }));
  expect(outcome.status).toBe("released");
  expect(outcome.reply).toBe("Rain strikes the pier stones.\n\nInside, the kettle sings.");

  // Host received both `reply:part(opening)` (with explicit `beats`) and `reply:part(closing)` (with `beats` omitted).
  expect(seenAttachments).toContainEqual({ ref: "reply:part(opening)", reply: { part: "opening", beats: ["arrival", "storm"] } });
  expect(seenAttachments).toContainEqual({ ref: "reply:part(closing)", reply: { part: "closing" } });

  // Narrator was called twice on the SAME warm session:
  // 1) First request ended with the prefilled assistant start even though `narrator` did NOT have `prompt:*`!
  expect(asked.narrator).toHaveLength(2);
  const firstLast = asked.narrator![0]!.messages.at(-1);
  expect(firstLast?.role).toBe("assistant");
  expect(all(asked.narrator![0]!)).toContain("The lantern flickers.");
  expect(all(asked.narrator![0]!)).toContain("Beat notes for opening: arrival + storm.");
  // 2) Second request carried the first part's assistant output (same warm writer) AND got `reply:part(closing)`.
  expect(all(asked.narrator![1]!)).toContain("Rain strikes the pier stones.");
  expect(all(asked.narrator![1]!)).toContain("Beat notes for closing: remaining beats.");
});

test("4.48 (b): reply.partsAtOnce: 2 runs two distinct write_reply parts concurrently in separate writer sessions", async () => {
  const part1Entered = gate();
  const part2Entered = gate();
  let inFlight = 0;
  let peakInFlight = 0;
  const asked: Partial<Record<"chief" | "narrator", RecordedRequest[]>> = {};

  const s = await stage({
    durable: true,
    config: `reply:\n  partsAtOnce: 2\n`,
    files: {
      ".agents/chief.md": plainDef("chief", { extra: "writer: narrator\n", tools: "write_reply, reply_release" }),
      ".agents/narrator.md": plainDef("narrator", { extra: "given:\n  - brief\n", body: "Fixture narrator: write your part." }),
    },
    answers: byTag(
      (r) => (whose(r).includes("Fixture narrator:") ? "narrator" : "chief"),
      {
        chief: [
          // Emit TWO write_reply calls for distinct parts in a single assistant answer!
          {
            pieces: [
              { call: "write_reply", args: { part: "opening", beats: ["b1"], brief: "Part one." } as never, id: "wr-1" },
              { call: "write_reply", args: { part: "closing", beats: ["b2"], brief: "Part two." } as never, id: "wr-2" },
            ],
          },
          call("reply_release", {}, "rr-1"),
          words("Chief done."),
        ],
        narrator: [
          async () => {
            inFlight += 1;
            peakInFlight = Math.max(peakInFlight, inFlight);
            part1Entered.open();
            // Hold until the second writer session ALSO enters concurrently!
            await part2Entered.opened;
            inFlight -= 1;
            return words("Opening parallel prose.");
          },
          async () => {
            inFlight += 1;
            peakInFlight = Math.max(peakInFlight, inFlight);
            part2Entered.open();
            await part1Entered.opened;
            inFlight -= 1;
            return words("Closing parallel prose.");
          },
        ],
      },
      asked,
    ),
  });

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));
  expect(outcome.status).toBe("released");
  expect(peakInFlight).toBe(2);
  expect(outcome.reply).toContain("Opening parallel prose.");
  expect(outcome.reply).toContain("Closing parallel prose.");
});

// ---------------------------------------------------------------- (c) `reply_release` with `through` (part-by-part release)

test("4.48 (c): reply_release with through is refused with parts_off when reply.releaseParts is off", async () => {
  const s = await stage({
    durable: true,
    files: {
      ".agents/chief.md": plainDef("chief", { extra: "writer: narrator\n", tools: "write_reply, reply_release" }),
      ".agents/narrator.md": plainDef("narrator", { extra: "given:\n  - brief\n", body: "Fixture narrator: write." }),
    },
    answers: byTag(
      (r) => (whose(r).includes("Fixture narrator:") ? "narrator" : "chief"),
      {
        chief: [
          call("write_reply", { part: "opening", brief: "Write opening." }, "wr-1"),
          call("reply_release", { through: "opening" }, "rr-1"),
          call("reply_release", {}, "rr-2"),
          words("Done."),
        ],
        narrator: [words("First scene opens.")],
      },
    ),
  });

  const sink = new ThinkingSink();
  const { outcome } = await s.turn(request("t1", { lead: "chief" }), sink);
  expect(outcome.status).toBe("released");
  expect(sink.text).toBe("First scene opens.");
  const releases = toolCalls(s, "reply_release");
  expect(releases).toHaveLength(2);
  expect(releases[0]!.isError).toBe(true);
  expect(releases[0]!.text).toContain("Release part by part is off");
  expect(releases[1]!.isError).toBe(false);
  expect(releases[1]!.text).toContain("The reply went out.");
});

test("4.48 (c): with reply.releaseParts on, parts go out in order, TurnEvents.partReleased fires, generation stays open between parts, and out parts are immutable", async () => {
  const releasedParts: ReleasedPart[] = [];
  const sink = new ThinkingSink();
  let sinkFinishedCountMidTurn: number | undefined;
  let sinkTextMidTurn: string | undefined;

  const s = await stage({
    durable: true,
    config: `reply:\n  releaseParts: true\n`,
    files: {
      ".agents/chief.md": plainDef("chief", { extra: "writer: narrator\n", tools: "write_reply, reply_edit, window_write, reply_release" }),
      ".agents/narrator.md": plainDef("narrator", { extra: "given:\n  - brief\n", body: "Fixture narrator: write your part." }),
    },
    events: (inner) => ({
      ...inner,
      partReleased: (scope, part) => {
        releasedParts.push(part);
        return inner.partReleased?.(scope, part);
      },
    }),
    answers: byTag(
      (r) => (whose(r).includes("Fixture narrator:") ? "narrator" : "chief"),
      {
        chief: [
          call("write_reply", { part: "opening", beats: ["b1"], brief: "Write opening." }, "wr-1"),
          call("reply_release", { through: "opening" }, "rr-1"),
          // Between parts: check sink is still open, emit thinking, and attempt mutating the already-out part three ways!
          () => {
            sinkFinishedCountMidTurn = sink.finished.length;
            sinkTextMidTurn = sink.text;
            return {
              pieces: [
                { thinking: "Playing the second beat while the reply stays open." },
                { call: "reply_edit", args: { part: "opening", old: "Dawn", new: "Dusk" } as never, id: "re-1" },
                { call: "write_reply", args: { part: "opening", brief: "Rewrite opening." } as never, id: "wr-bad" },
                { call: "window_write", args: { window: "reply", part: "opening", text: "Overwrite opening." } as never, id: "ww-bad" },
              ],
            };
          },
          call("write_reply", { part: "closing", beats: ["b2"], brief: "Write closing." }, "wr-2"),
          call("reply_release", {}, "rr-2"),
          call("reply_release", {}, "rr-3"),
          words("Turn complete."),
        ],
        narrator: [
          words("Dawn breaks over the quay."),
          words("The ferryman casts off."),
        ],
      },
    ),
  });

  const { outcome } = await s.turn(request("t1", { lead: "chief" }), sink);
  expect(outcome.status).toBe("released");
  expect(sinkFinishedCountMidTurn).toBe(0);
  expect(sinkTextMidTurn).toBe("Dawn breaks over the quay.");
  expect(sink.finished.length).toBe(1);
  expect(sink.text).toBe("Dawn breaks over the quay.\n\nThe ferryman casts off.");
  expect(sink.chunks).toEqual(["Dawn breaks over the quay.", "\n\nThe ferryman casts off."]);

  // Generation stayed open for thinking and progress lines between part 1 and part 2!
  expect(sink.thoughts.some((t) => t.text.includes("Playing the second beat"))).toBe(true);
  expect(sink.lines.length).toBeGreaterThan(0);

  // `TurnEvents.partReleased` fired for each part by name with its beats and `final` flag.
  expect(releasedParts).toHaveLength(2);
  expect(releasedParts[0]).toMatchObject({ part: "opening", order: 1, text: "Dawn breaks over the quay.", beats: ["b1"], final: false });
  expect(releasedParts[1]).toMatchObject({ part: "closing", order: 2, text: "The ferryman casts off.", beats: ["b2"], final: true });

  // All three mutation attempts against the already-out `opening` part were refused with `part_out`!
  const edits = toolCalls(s, "reply_edit");
  expect(edits[0]!.isError).toBe(true);
  expect(edits[0]!.text).toContain("The part opening has already gone out");

  const writes = toolCalls(s, "write_reply");
  const badWrite = writes.find((w) => w.text.includes("already gone out"));
  expect(badWrite?.isError).toBe(true);

  const windowWrites = toolCalls(s, "window_write");
  expect(windowWrites[0]!.isError).toBe(true);
  expect(windowWrites[0]!.text).toContain("The part opening has already gone out");

  // `reply_release` answers: `released_through`, then `released`, then `second_reply`.
  const releases = toolCalls(s, "reply_release");
  expect(releases).toHaveLength(3);
  expect(releases[0]!.text).toContain("The reply went out through opening (opening); the reply stays open for the rest.");
  expect(releases[1]!.text).toContain("The reply went out.");
  expect(releases[2]!.isError).toBe(true);
  expect(releases[2]!.text).toContain("The reply for this turn has already gone out.");

  // `output/reply.md` holds the complete combined reply.
  const onDisk = await readFile(join(s.dir, "files", "chats", CHARACTER, CHAT, "sessions/s1/turns/t1/output/reply.md"), "utf8");
  expect(onDisk).toBe("Dawn breaks over the quay.\n\nThe ferryman casts off.");
});

// ---------------------------------------------------------------- (d) `session` tool, Pi Durable another's hand, `own-table` referee, and host `SessionsApi` / `LiveApi.tell` parity

test("4.48 (d): session tool read (largest first), tidy (purpose: tidy), let_go & handoff by another's hand (0 model calls, {{#hand}} notice, bring_back whole)", async () => {
  const BIG_LORE = `Harbour ledger: ${"north quay beacon stone ".repeat(40)}END_BIG_LORE`;
  const SMALL_NOTE = "Tide table: high water at dusk. END_SMALL_NOTE";
  const asked: Partial<Record<"chief" | "mara", RecordedRequest[]>> = {};
  let maraCallsBeforeLetGo = 0;
  let maraCallsAfterLetGo = 0;
  let maraCallsBeforeHandoff = 0;
  let maraCallsAfterHandoff = 0;

  const s = await stage({
    durable: true,
    files: {
      ".agents/chief.md": plainDef("chief", { tools: "say, session, reply_release" }),
      ".agents/mara.md": standingDef("mara", { tools: "read_big, read_small, window" }),
    },
    tools: {
      read_big: { tier: "read", description: "Reads the big harbour ledger.", run: async () => said(BIG_LORE) },
      read_small: { tier: "read", description: "Reads the small tide note.", run: async () => said(SMALL_NOTE) },
    },
    answers: byTag(
      (r) => (whose(r).includes("Fixture mara:") ? "mara" : "chief"),
      {
        chief: [
          // 1. Wake Mara so she populates her Pi conversation window with two tool results of different sizes.
          call("say", { to: "@mara", text: "Read the ledger and tide table.", wait: true }, "c-s1"),
          // 2. Read Mara's window -> largest first!
          call("session", { session: "@mara", read: true }, "c-read1"),
          // 3. Let go `call:m-big` by another's hand (NO model called!) + test unknown item refusal (`not_held`).
          () => {
            maraCallsBeforeLetGo = asked.mara?.length ?? 0;
            return {
              pieces: [
                { call: "session", args: { session: "@mara", let_go: [{ name: "call:m-big", note: "harbour map" }], why: "free room" } as never, id: "c-lg1" },
                { call: "session", args: { session: "@mara", let_go: [{ name: "call:does-not-exist" }] } as never, id: "c-lg-bad" },
              ],
            };
          },
          // 4. Verify 0 model calls occurred for let_go, then wake Mara to verify she sees `let_go_by` + `{{#hand}}` and restores `call:m-big` whole!
          () => {
            maraCallsAfterLetGo = asked.mara?.length ?? 0;
            return { pieces: [{ call: "say", args: { to: "@mara", text: "Check your window and bring back the ledger.", wait: true } as never, id: "c-s2" }] };
          },
          // 5. Hand off Mara to a fresh window keeping `call:m-small` (NO model called!).
          () => {
            maraCallsBeforeHandoff = asked.mara?.length ?? 0;
            return {
              pieces: [
                {
                  call: "session",
                  args: { session: "@mara", handoff: { note: "Harbour chapter closed.", keep: ["call:m-small"] }, why: "new scene" } as never,
                  id: "c-ho1",
                },
              ],
            };
          },
          // 6. Verify 0 model calls occurred for handoff, then wake Mara to verify fresh window + `keep` + `{{#hand}}` + `bring_back` of pre-handoff `call:m-big`!
          () => {
            maraCallsAfterHandoff = asked.mara?.length ?? 0;
            return { pieces: [{ call: "say", args: { to: "@mara", text: "Begin the new scene and recall the ledger.", wait: true } as never, id: "c-s3" }] };
          },
          // 7. Ask Mara to tidy herself (`purpose: "tidy"`), wait for her stretch, then read again so `ordered` timestamp appears.
          call("session", { session: "@mara", tidy: "Tidy your notes." }, "c-tidy1"),
          async () => {
            await until(s, () => s.trace.of("agent_ended").filter((r) => r.agent?.key === "mara").length >= 4);
            return { pieces: [{ call: "session", args: { session: "@mara", read: true } as never, id: "c-read2" }] };
          },
          words("<reply>Session stewardship complete.</reply>"),
        ],
        mara: [
          // Piece 1: call read_big and read_small.
          { pieces: [{ call: "read_big", args: {}, id: "m-big" }, { call: "read_small", args: {}, id: "m-small" }] },
          words("Mara read both."),
          // Piece 2 (after let_go): call window bring_back on `call:m-big`.
          call("window", { bring_back: ["call:m-big"] }, "m-bb1"),
          words("Mara brought back the ledger."),
          // Piece 3 (after handoff): call window bring_back on pre-handoff `call:m-big`.
          call("window", { bring_back: ["call:m-big"] }, "m-bb2"),
          words("Mara recalled pre-handoff ledger."),
          // Piece 4 (`tidy` with `purpose: "tidy"`):
          words("Mara tidied up."),
        ],
      },
      asked,
    ),
  });

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));
  expect(outcome.status).toBe("released");
  await s.trace.seen((r) => r.event.kind === "turn_settled" && r.event.turn === "t1");

  // Zero model calls during `let_go` and `handoff`!
  expect(maraCallsAfterLetGo).toBe(maraCallsBeforeLetGo);
  expect(maraCallsAfterHandoff).toBe(maraCallsBeforeHandoff);

  const sessionCalls = toolCalls(s, "session");
  const byId = (id: string) => sessionCalls.find((c) => c.callId === id)!;
  // `read` lists largest item (`call:m-big`) before smaller (`call:m-small`).
  const read1 = byId("c-read1").text;
  expect(read1).toContain("@mara holds");
  expect(read1.indexOf("call:m-big")).toBeGreaterThan(-1);
  expect(read1.indexOf("call:m-small")).toBeGreaterThan(-1);
  expect(read1.indexOf("call:m-big")).toBeLessThan(read1.indexOf("call:m-small"));
  expect(read1).toContain("It is at rest.");

  // `let_go` succeeded and unknown item returned `not_held`.
  expect(byId("c-lg1").isError).toBe(false);
  expect(byId("c-lg1").text).toContain("Let go for @mara: call:m-big");
  expect(byId("c-lg-bad").isError).toBe(true);
  expect(byId("c-lg-bad").text).toContain("call:does-not-exist is not in @mara's window");

  // Piece 2 request 1 saw BOTH `let_go_by` line AND `{{#hand}}` notice, and did NOT contain the raw BIG_LORE body!
  const maraPiece2Req1 = all(asked.mara![2]!);
  expect(maraPiece2Req1).toContain("@chief let this go for you: free room. call:m-big");
  expect(maraPiece2Req1).toContain("A note on it: harbour map");
  expect(maraPiece2Req1).toContain("Done to your window by another");
  expect(maraPiece2Req1).toContain("@chief let these go for you: call:m-big. Why: free room.");
  expect(maraPiece2Req1).not.toContain("END_BIG_LORE");

  // After `window {"bring_back": ["call:m-big"]}`, piece 2 request 2 has BIG_LORE back whole!
  const maraPiece2Req2 = all(asked.mara![3]!);
  expect(maraPiece2Req2).toContain("END_BIG_LORE");

  // `handoff` succeeded keeping `call:m-small`.
  expect(byId("c-ho1").isError).toBe(false);
  expect(byId("c-ho1").text).toContain("@mara goes on in a fresh window");
  expect(byId("c-ho1").text).toContain("with call:m-small whole");

  // Piece 3 request 1 (after Pi `pi.reset` handoff): starts from note + kept `call:m-small` + `{{#hand}}` notice, without `END_BIG_LORE`!
  const maraPiece3Req1 = all(asked.mara![4]!);
  expect(maraPiece3Req1).toContain("Harbour chapter closed.");
  expect(maraPiece3Req1).toContain("END_SMALL_NOTE");
  expect(maraPiece3Req1).toContain("@chief handed you off to a fresh window, with this note: Harbour chapter closed.. Why: new scene.");
  expect(maraPiece3Req1).not.toContain("END_BIG_LORE");

  // After `window {"bring_back": ["call:m-big"]}`, pre-handoff `END_BIG_LORE` comes back whole!
  const maraPiece3Req2 = all(asked.mara![5]!);
  expect(maraPiece3Req2).toContain("END_BIG_LORE");

  // `tidy` woke a piece with `for: "tidy"`, and subsequent `read` reports `It last put itself in order`.
  expect(byId("c-tidy1").text).toContain("@mara was asked to put itself in order.");
  const tidyStart = s.trace.of("agent_started").find((r) => r.agent?.key === "mara" && r.event.for === "tidy");
  expect(tidyStart).toBeDefined();
  expect(byId("c-read2").text).toContain("It last put itself in order");
});

test("4.48 (d): referee with own-table permissions pauses, resumes, and stops a member of its own shared window while refused on non-members and tidy", async () => {
  const maraGate1 = gate();
  const maraGate2 = gate();
  let maraSecondCallStarted = false;

  const s = await stage({
    durable: true,
    files: {
      ...folderAgent("referee", {
        tools: ["window", "say", "listen", "session"],
        permissions: 'speak:\n  "@mara": "yes"\nwindows:\n  duel: "write"\nsessions:\n  read: "own-table"\n  pause: "own-table"\n  stop: "own-table"\n  tidy: "no"\n',
        body: "Fixture referee: you hold the table.",
      }),
      ".agents/mara.md": standingDef("mara", { tools: "hold_one, hold_two" }),
      ".agents/tam.md": standingDef("tam", { tools: "" }),
    },
    tools: {
      hold_one: {
        tier: "read",
        description: "Waits on gate 1.",
        run: async () => {
          await maraGate1.opened;
          return said("gate 1 open");
        },
      },
      hold_two: {
        tier: "read",
        description: "Waits on gate 2.",
        run: async (_args, ctx) => {
          await new Promise<void>((resolve) => {
            if (ctx.signal.aborted) return resolve();
            ctx.signal.addEventListener("abort", () => resolve(), { once: true });
            void maraGate2.opened.then(resolve);
          });
          return said("gate 2 done");
        },
      },
    },
    answers: byTag(
      (r) => {
        const sys = whose(r);
        if (sys.includes("Fixture mara:")) return "mara";
        if (sys.includes("Fixture tam:")) return "tam";
        return "referee";
      },
      {
        referee: [
          // Create shared window `duel` owned by referee with `@mara` as writer (`@tam` is NOT a member).
          call("window", { make: { name: "duel", life: "turn", members: [{ who: "@mara", as: "writer" }] } }, "r-w1"),
          // Refusals: `@tam` is not in any window owned by referee; `let_go` is `tidy: no`.
          {
            pieces: [
              { call: "session", args: { session: "@tam", pause: true } as never, id: "r-tam-p" },
              { call: "session", args: { session: "@mara", let_go: ["call:x"] } as never, id: "r-mara-lg" },
            ],
          },
          // Start Mara piece 1 (she will block in `hold_one`).
          call("say", { to: "@mara", text: "Begin duel round 1.", wait: false }, "r-s1"),
          // Wait until Mara is inside `hold_one`, then pause her!
          async () => {
            await until(s, () => s.trace.of("tool_started").some((r) => r.agent?.key === "mara" && r.event.tool === "hold_one"));
            return { pieces: [{ call: "session", args: { session: "@mara", pause: true } as never, id: "r-p1" }] };
          },
          // Open gate 1, wait briefly to prove Mara stays held before her next request, then resume her!
          async () => {
            maraGate1.open();
            await new Promise((r) => setTimeout(r, 60));
            expect(maraSecondCallStarted).toBe(false);
            return { pieces: [{ call: "session", args: { session: "@mara", pause: false } as never, id: "r-res1" }] };
          },
          // Wait for Mara piece 1 to finish, then start piece 2 and stop it mid-flight!
          async () => {
            await until(s, () => s.trace.of("agent_ended").filter((r) => r.agent?.key === "mara").length >= 1);
            return { pieces: [{ call: "say", args: { to: "@mara", text: "Begin duel round 2.", wait: false } as never, id: "r-s2" }] };
          },
          async () => {
            await until(s, () => s.trace.of("tool_started").some((r) => r.agent?.key === "mara" && r.event.tool === "hold_two"));
            return { pieces: [{ call: "session", args: { session: "@mara", stop: true } as never, id: "r-stop2" }] };
          },
          words("<reply>Duel refereed.</reply>"),
        ],
        mara: [
          call("hold_one", {}, "m-h1"),
          () => {
            maraSecondCallStarted = true;
            return words("Mara round 1 done.");
          },
          call("hold_two", {}, "m-h2"),
          words("Mara round 2 should be stopped before this."),
        ],
        tam: [],
      },
    ),
  });

  const { outcome } = await s.turn(request("t1", { lead: "referee" }));
  expect(outcome.status).toBe("released");
  await until(s, () => s.trace.of("agent_ended").filter((r) => r.agent?.key === "mara").length >= 2);
  expect(maraSecondCallStarted).toBe(true);

  const sessionCalls = toolCalls(s, "session");
  const pauseTam = sessionCalls.find((c) => c.text.includes("@tam"));
  const letGoMara = sessionCalls.find((c) => c.text.includes("let_go"));
  const pauseMara = sessionCalls.find((c) => c.text.includes("held before its next request"));
  const resumeMara = sessionCalls.find((c) => c.text.includes("goes on"));
  const stopMara = sessionCalls.find((c) => c.text.includes("is stopped"));
  // pause @tam -> refused with `not_yours` (`members: true`)
  expect(pauseTam?.isError).toBe(true);
  expect(pauseTam?.text).toContain("you hold pause and stop for the members of the shared windows you own, and @tam is not one of them");
  // let_go @mara -> refused with `not_yours` (no right in files)
  expect(letGoMara?.isError).toBe(true);
  expect(letGoMara?.text).toContain("your own files give you no such right over another session");
  // pause @mara -> paused
  expect(pauseMara?.isError).toBe(false);
  expect(pauseMara?.text).toContain("@mara is held before its next request.");
  // resume @mara -> resumed
  expect(resumeMara?.isError).toBe(false);
  expect(resumeMara?.text).toContain("@mara goes on.");
  // stop @mara -> stopped
  expect(stopMara?.isError).toBe(false);
  expect(stopMara?.text).toContain("The piece of work @mara was doing is stopped.");

  const maraEnds = s.trace.of("agent_ended").filter((r) => r.agent?.key === "mara").map((r) => r.event.status);
  expect(maraEnds).toEqual(["done", "stopped"]);
});

test("4.48 (d): host SessionsApi (holding, letGo, handoff) and LiveApi.tell (purpose: tidy) work as the player with 0 model calls on letGo/handoff", async () => {
  const SECRET_LOG = `Watch log: ${"south shoal marker buoy ".repeat(30)}END_WATCH_LOG`;
  const asked: Partial<Record<"chief" | "mara", RecordedRequest[]>> = {};

  const s = await stage({
    durable: true,
    files: {
      ".agents/chief.md": plainDef("chief", { tools: "say" }),
      ".agents/mara.md": standingDef("mara", { tools: "read_log, window" }),
    },
    tools: {
      read_log: { tier: "read", description: "Reads the watch log.", run: async () => said(SECRET_LOG) },
    },
    answers: byTag(
      (r) => (whose(r).includes("Fixture mara:") ? "mara" : "chief"),
      {
        chief: [
          call("say", { to: "@mara", text: "Read the watch log.", wait: true }, "c-s1"),
          words("<reply>Chief ready.</reply>"),
        ],
        mara: [
          call("read_log", {}, "m-log"),
          words("Mara read the watch log."),
          // Woken by player's `live.tell(..., { purpose: "tidy" })`:
          words("Mara tidied for the player."),
          // Woken by player's second tell after `sessions.handoff`:
          call("window", { bring_back: ["call:m-log"] }, "m-bb"),
          words("Mara brought back watch log after player handoff."),
        ],
      },
      asked,
    ),
  });

  await s.turn(request("t1", { lead: "chief" }));
  await s.trace.seen((r) => r.event.kind === "turn_settled" && r.event.turn === "t1");

  // 1. Host `sessions.holding` reads Mara's window items largest first.
  const holding = await s.harness.sessions.holding(USER, CHAT, "mara");
  expect(holding).toBeDefined();
  expect(holding!.items.some((i) => i.name === "call:m-log")).toBe(true);
  expect(holding!.atWork).toBe(false);

  // 2. Host `sessions.letGo` lets `call:m-log` go as "The player" with ZERO model calls!
  const callsBeforeLetGo = asked.mara?.length ?? 0;
  const lg = await s.harness.sessions.letGo(USER, CHAT, "mara", [{ name: "call:m-log", note: "old watch" }], { why: "player cleanup" });
  expect(lg).toMatchObject({ ok: true, key: "mara", names: ["call:m-log"] });
  expect(asked.mara?.length ?? 0).toBe(callsBeforeLetGo);

  // 3. Host `live.tell` with `purpose: "tidy"` wakes Mara; she sees "The player let this go for you" + `{{#hand}}` notice!
  const told = await s.harness.live.tell(USER, CHAT, "@mara", "Please tidy your window.", { purpose: "tidy" });
  expect(told).toBe("woken");
  await until(s, () => s.trace.of("agent_ended").filter((r) => r.agent?.key === "mara").length >= 2);
  const afterPlayerLetGo = all(asked.mara![2]!);
  expect(afterPlayerLetGo).toContain("The player let this go for you: player cleanup. call:m-log");
  expect(afterPlayerLetGo).toContain("A note on it: old watch");
  expect(afterPlayerLetGo).toContain("The player let these go for you: call:m-log. Why: player cleanup.");
  expect(afterPlayerLetGo).not.toContain("END_WATCH_LOG");
  expect(s.trace.of("agent_started").some((r) => r.agent?.key === "mara" && r.event.for === "tidy")).toBe(true);

  // 4. Host `sessions.handoff` hands Mara off as "The player" with ZERO model calls; next piece recovers `call:m-log` whole!
  const callsBeforeHandoff = asked.mara?.length ?? 0;
  const ho = await s.harness.sessions.handoff(USER, CHAT, "mara", { note: "Chapter two begins.", why: "new act" });
  expect(ho).toEqual({ ok: true, key: "mara", kept: [] });
  expect(asked.mara?.length ?? 0).toBe(callsBeforeHandoff);

  await s.harness.live.tell(USER, CHAT, "@mara", "Recall the watch log.");
  await until(s, () => s.trace.of("agent_ended").filter((r) => r.agent?.key === "mara").length >= 3);
  expect(all(asked.mara![3]!)).toContain("The player handed you off to a fresh window, with this note: Chapter two begins.. Why: new act.");
  expect(all(asked.mara![4]!)).toContain("END_WATCH_LOG");
});
