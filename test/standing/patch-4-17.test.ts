// Regression tests for RPH 1.2.2.4.17 (RPHarness#25):
// 1. Urgent owner steer (`LiveApi.tell(..., { wake: true, urgent: true })`) immediately wakes a
//    standing session parked in `listen({ from })`, `listen({ until: ["@peer"] })`, and
//    `listen({ until: ["helper"] })` before waited peers/helpers finish, with zero HEARD_SIGNAL ping-pong.
// 2. Standing (`#writeStanding`) and turn (`#writeTurnWriter`) writers calling
//    `window_write(window: "reply", part, prose)` preserve that prose instead of overwriting it
//    with final-message commentary (or empty final text).
// 3. Mid-stretch `rph.said` (`wait: true` / `urgent: true`) + compaction + next stretch +
//    `tool_search` (`toolsAdded`) + `window(let_go)` + legacy `rph.input` empty-content `toolsAdded`
//    entries pass `Seat.laid()` with zero record-vs-work mismatches.
// Every name, word, and text is invented.
import { afterEach, expect, test } from "bun:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { JsonObject, JsonValue, ToolResult } from "../../src/contract";
import { Seat } from "../../src/durable/seat";
import { INPUT } from "../../src/durable/view";
import type { Answer, RecordedRequest, Reply } from "../../src/testing/rig";
import { gate } from "../../src/testing/rig";
import { CHAT, request, type Stage, stage, textOf, USER } from "../harness/support";
import { all, until, whose } from "./support";

async function calling(s: Stage, definition: string, nth: number): Promise<void> {
  await s.trace.seen((r) => r.event.kind === "call_started" && r.agent?.definition === definition && r.event.call === nth);
}

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const NATIVE = { api: "anthropic-messages" as const, compat: { supportsMidConvoSystemMessages: true, supportsMidConvoToolChanges: true } };

const call = (name: string, args: JsonObject, id: string): Reply => ({ pieces: [{ call: name, args, id }] });
const words = (text: string): Reply => ({ pieces: [{ text }] });
const reply = (text: string): Reply => ({ pieces: [{ text: `<reply>${text}</reply>` }] });

function standingDef(name: string, opts: { tools?: string; given?: string; extra?: string } = {}): string {
  return `---\nname: ${name}\ndescription: Fixture ${name}.\nmodel: default\nstanding: true\ntools: [${opts.tools ?? ""}]\n${opts.given !== undefined ? `given: [${opts.given}]\n` : ""}${opts.extra ?? ""}---\nFixture ${name}: you keep your own standing thread.\n`;
}

function plainDef(name: string, opts: { tools?: string; given?: string; extra?: string } = {}): string {
  return `---\nname: ${name}\ndescription: Fixture ${name}.\nmodel: default\ntools: [${opts.tools ?? ""}]\n${opts.given !== undefined ? `given: [${opts.given}]\n` : ""}${opts.extra ?? ""}---\nFixture ${name}: you run the turn.\n`;
}

function byTag<K extends string>(who: (r: RecordedRequest) => K, scripts: Partial<Record<K, Answer[]>>, asked: RecordedRequest[] = []): Answer[] {
  const next: Partial<Record<K, number>> = {};
  const answer: Answer = (r) => {
    asked.push(r);
    const key = who(r);
    const at = next[key] ?? 0;
    next[key] = at + 1;
    const script = scripts[key]?.[at];
    if (script === undefined) throw new Error(`Fixture ${key} was asked more than its script holds (${at + 1}).`);
    return typeof script === "function" ? script(r) : script;
  };
  return Array(64).fill(answer);
}

test("1a: urgent owner tell immediately wakes standing session parked in listen({ from }) and listen({ until: [@gm] }) before waited peers finish, with zero ping-pong", async () => {
  const directorGate = gate();
  const gmGate = gate();
  const asked: RecordedRequest[] = [];
  let notifyCalls = 0;
  const origNotifyHeard = Seat.prototype.notifyHeard;
  Seat.prototype.notifyHeard = function (this: Seat, options) {
    notifyCalls += 1;
    return origNotifyHeard.call(this, options);
  };
  try {
    const s = (open = await stage({
      durable: true,
      files: {
        ".agents/author.md": standingDef("author", { given: "prompt:*, briefing", tools: "say, listen" }),
        ".agents/director.md": standingDef("director", { tools: "say" }),
        ".agents/gm.md": standingDef("gm", { tools: "say" }),
      },
      answers: byTag(
        (r) => {
          const sys = whose(r);
          if (sys.includes("Fixture director:")) return "director";
          if (sys.includes("Fixture gm:")) return "gm";
          return "author";
        },
        {
          author: [
            {
              pieces: [
                { call: "say", args: { to: "@director", text: "Stage the harbor entrance.", wait: false } as never, id: "say-dir" },
                { call: "say", args: { to: "@gm", text: "Check the harbor tide.", wait: false } as never, id: "say-gm" },
              ],
            },
            // Park in listen({ from: ["@director"] }) while @director is busy.
            call("listen", { from: ["@director"] }, "listen-from"),
            // After waking on urgent owner steer #1, park in listen({ until: ["@gm"] }) while @gm is still busy.
            call("listen", { until: ["@gm"] }, "listen-until"),
            // After waking on urgent owner steer #2, release reply immediately (while @director & @gm are STILL gated!).
            reply("Pivoted immediately on both urgent owner steers."),
          ],
          director: [{ pieces: [{ hold: directorGate }, { text: "Director finished later." }] }],
          gm: [{ pieces: [{ hold: gmGate }, { text: "GM finished later." }] }],
        },
        asked,
      ),
    }));

    const turnPromise = s.turn(request("t1", { lead: "author" }));
    await calling(s, "director", 1);
    await calling(s, "gm", 1);
    await until(s, async () => {
      const views = await s.harness.sessions.standing(USER, CHAT);
      return views.find((v) => v.key === "author")?.state === "listening";
    });
    await Bun.sleep(25);
    const notifyBeforeIdle1 = notifyCalls;
    await Bun.sleep(60);
    // Zero HEARD_SIGNAL ping-pong while parked in listen({ from: ["@director"] }).
    expect(notifyCalls - notifyBeforeIdle1).toBe(0);

    // Send urgent owner steer #1 while @director and @gm are BOTH still gated.
    const steer1 = await s.harness.live.tell(USER, CHAT, "@author", "Urgent steer one: break out of from-director wait.", { wake: true, urgent: true });
    expect(steer1).toBe("at-work");

    // @author wakes immediately and reaches Call 3 (calling listen({ until: ["@gm"] })) while peers are still gated.
    await calling(s, "author", 3);
    await until(s, async () => {
      const views = await s.harness.sessions.standing(USER, CHAT);
      return views.find((v) => v.key === "author")?.state === "listening";
    });
    await Bun.sleep(25);
    const notifyBeforeIdle2 = notifyCalls;
    await Bun.sleep(60);
    // Zero HEARD_SIGNAL ping-pong while parked in listen({ until: ["@gm"] }).
    expect(notifyCalls - notifyBeforeIdle2).toBe(0);

    // Send urgent owner steer #2 while @gm is STILL gated.
    const steer2 = await s.harness.live.tell(USER, CHAT, "@author", "Urgent steer two: break out of until-gm wait.", { wake: true, urgent: true });
    expect(steer2).toBe("at-work");

    // Turn releases BEFORE directorGate or gmGate ever open!
    const t1 = await turnPromise;
    expect(t1.outcome).toMatchObject({ status: "released", reply: "Pivoted immediately on both urgent owner steers." });

    const authorReqs = asked.filter((r) => whose(r).includes("Fixture author:"));
    expect(authorReqs).toHaveLength(4);
    expect(all(authorReqs[2]!)).toContain("Urgent steer one: break out of from-director wait.");
    expect(all(authorReqs[3]!)).toContain("Urgent steer two: break out of until-gm wait.");

    // Now release the gated peers and confirm everything settles cleanly to idle.
    directorGate.open();
    gmGate.open();
    await until(s, async () => {
      const views = await s.harness.sessions.standing(USER, CHAT);
      return views.every((v) => v.state === "idle");
    });
  } finally {
    Seat.prototype.notifyHeard = origNotifyHeard;
  }
});

test("1b: urgent owner tell immediately wakes standing session parked in helper-only listen({ until: [helper] }) before helper finishes, with zero ping-pong", async () => {
  const helperGate = gate();
  const asked: RecordedRequest[] = [];
  let notifyCalls = 0;
  const origNotifyHeard = Seat.prototype.notifyHeard;
  Seat.prototype.notifyHeard = function (this: Seat, options) {
    notifyCalls += 1;
    return origNotifyHeard.call(this, options);
  };
  try {
    const s = (open = await stage({
      durable: true,
      files: {
        ".agents/author.md": standingDef("author", { given: "prompt:*, briefing", tools: "say" }),
        ".agents/co-writer.md": standingDef("co-writer", { tools: "task, listen" }),
      },
      answers: byTag(
        (r) => {
          const sys = whose(r);
          if (sys.includes("Fixture author:")) return "author";
          const firstUser = r.messages.find((m) => m.role === "user");
          if (firstUser !== undefined && textOf(firstUser).includes("Scout the jetty")) return "scout";
          return "co-writer";
        },
        {
          author: [
            call("say", { to: "@co-writer", text: "Spawn scout and wait for it.", wait: true }, "say-co"),
            reply("Co-writer pivoted on urgent owner steer."),
          ],
          "co-writer": [
            call("task", { wait: false, pieces: [{ name: "scout", brief: "Scout the jetty." }] }, "task-scout"),
            call("listen", { until: ["scout"] }, "listen-scout"),
            words("Pivoted on owner steer before scout finished."),
          ],
          scout: [{ pieces: [{ hold: helperGate }, { text: "Jetty report finished later." }] }],
        },
        asked,
      ),
    }));

    const turnPromise = s.turn(request("t1", { lead: "author" }));
    await s.trace.seen((r) => r.event.kind === "call_started" && r.agent?.id === "co-writer-1");
    await until(s, async () => {
      const views = await s.harness.sessions.standing(USER, CHAT);
      return views.find((v) => v.key === "co-writer")?.state === "listening";
    });
    await Bun.sleep(25);
    const notifyBeforeIdle = notifyCalls;
    await Bun.sleep(60);
    // Zero HEARD_SIGNAL ping-pong while parked in helper-only listen({ until: ["scout"] }).
    expect(notifyCalls - notifyBeforeIdle).toBe(0);

    // Send urgent owner steer to @co-writer while helper `scout` is STILL gated.
    const steer = await s.harness.live.tell(USER, CHAT, "@co-writer", "Urgent owner steer: stop waiting on scout.", { wake: true, urgent: true });
    expect(steer).toBe("at-work");

    // @co-writer wakes immediately, finishes its stretch, and @author releases the reply while `scout` is STILL gated!
    const t1 = await turnPromise;
    expect(t1.outcome).toMatchObject({ status: "released", reply: "Co-writer pivoted on urgent owner steer." });

    const coReqs = asked.filter((r) => whose(r).includes("Fixture co-writer:") && !all(r).includes("Scout the jetty"));
    expect(coReqs).toHaveLength(3);
    expect(all(coReqs[2]!)).toContain("Urgent owner steer: stop waiting on scout.");

    // Now release the helper and confirm everything settles cleanly.
    helperGate.open();
    await until(s, async () => {
      const views = await s.harness.sessions.standing(USER, CHAT);
      return views.every((v) => v.state === "idle");
    });
  } finally {
    Seat.prototype.notifyHeard = origNotifyHeard;
  }
});

test("2a: standing writer calling window_write(window: reply, part) preserves written prose instead of overwriting with summary or empty final text, while direct-prose parts keep working", async () => {
  const YARD_PROSE = "Rain ticked against the brass lantern glass as Mara crossed the cobbled yard and lifted the iron latch.";
  const YARD_REVISED = "Cold drizzle beaded on the brass lantern glass as Mara crossed the cobbled yard and eased the iron latch open.";
  const HARBOR_PROSE = "Below the seawall, two skiffs knocked quietly against tarred pilings.";
  const asked: RecordedRequest[] = [];

  const s = (open = await stage({
    durable: true,
    files: {
      ".agents/lead.md": plainDef("lead", { given: "prompt:*, briefing", tools: "write_reply, reply_release", extra: "writer: narrator\n" }),
      ".agents/narrator.md": standingDef("narrator", { tools: "window_write" }),
    },
    answers: byTag(
      (r) => (whose(r).includes("Fixture narrator:") ? "narrator" : "lead"),
      {
        lead: [
          call("write_reply", { part: "yard", brief: "Write the yard opening.", beats: ["lantern", "latch"] }, "wr-1"),
          call("write_reply", { part: "yard", brief: "Revise the yard opening.", beats: ["drizzle"] }, "wr-2"),
          call("write_reply", { part: "harbor", brief: "Write the harbor closing directly." }, "wr-3"),
          call("reply_release", {}, "rel-1"),
          words("Turn complete."),
        ],
        narrator: [
          // Call 1 (part: yard): writes real prose via window_write, then finishes with meta-summary commentary.
          call("window_write", { window: "reply", part: "yard", text: YARD_PROSE }, "ww-1"),
          words("Meta-summary: I wrote the yard part into window reply with the lantern and latch beats."),
          // Call 2 (part: yard rewrite): updates prose via window_write, then finishes with whitespace-only empty text.
          call("window_write", { window: "reply", part: "yard", text: YARD_REVISED }, "ww-2"),
          words("   "),
          // Call 3 (part: harbor): returns prose directly without calling window_write.
          words(HARBOR_PROSE),
        ],
      },
      asked,
    ),
  }));

  const turn = await s.turn(request("t1", { lead: "lead" }));
  expect(turn.outcome.status).toBe("released");
  expect(turn.outcome.reply).toBe(`${YARD_REVISED}\n\n${HARBOR_PROSE}`);
  expect(turn.outcome.reply).not.toContain("Meta-summary");

  // Draft files on disk hold the real prose, never the meta-summary.
  const t1Scope = request("t1", { lead: "lead" }).scope;
  const yardFile = await s.env.files.read(t1Scope, "sessions/s1/turns/t1/output/draft/01-yard.md");
  const harborFile = await s.env.files.read(t1Scope, "sessions/s1/turns/t1/output/draft/02-harbor.md");
  expect(yardFile).toMatchObject({ status: "read", text: YARD_REVISED });
  expect(harborFile).toMatchObject({ status: "read", text: HARBOR_PROSE });

  // Lead's write_reply tool results carried the preserved prose (not commentary) so reply:<part> holds prose whole.
  const leadReqs = asked.filter((r) => whose(r).includes("Fixture lead:"));
  const wr1Result = leadReqs[1]!.messages.find((m) => m.role === "toolResult" && m.toolCallId === "wr-1");
  const wr2Result = leadReqs[2]!.messages.find((m) => m.role === "toolResult" && m.toolCallId === "wr-2");
  expect(wr1Result !== undefined ? textOf(wr1Result) : "").toContain(YARD_PROSE);
  expect(wr1Result !== undefined ? textOf(wr1Result) : "").not.toContain("Meta-summary");
  expect(wr2Result !== undefined ? textOf(wr2Result) : "").toContain(YARD_REVISED);

  // reply_part trace events recorded written + rewritten with the preserved prose lengths.
  const partEvents = s.trace.of("reply_part").map((r) => ({ part: r.event.part, op: r.event.op, length: r.event.length }));
  expect(partEvents).toEqual([
    { part: "yard", op: "written", length: YARD_PROSE.length },
    { part: "yard", op: "rewritten", length: YARD_REVISED.length },
    { part: "harbor", op: "written", length: HARBOR_PROSE.length },
  ]);
});

test("2b: non-standing turn writer calling window_write(window: reply, part) preserves written prose instead of overwriting with commentary", async () => {
  const DECK_PROSE = "Salt crusted the taffrail while the watch lantern swung over dark water.";
  const s = (open = await stage({
    durable: true,
    files: {
      ".agents/lead.md": plainDef("lead", { given: "prompt:*, briefing", tools: "write_reply, reply_release", extra: "writer: scribe\n" }),
      ".agents/scribe.md": plainDef("scribe", { tools: "window_write" }),
    },
    answers: byTag(
      (r) => (whose(r).includes("Fixture scribe:") ? "scribe" : "lead"),
      {
        lead: [
          call("write_reply", { part: "deck", brief: "Write the deck scene." }, "wr-deck"),
          call("reply_release", {}, "rel-deck"),
          words("Done."),
        ],
        scribe: [
          call("window_write", { window: "reply", part: "deck", text: DECK_PROSE }, "ww-deck"),
          words("Meta-commentary: deck scene saved in reply:deck."),
        ],
      },
    ),
  }));

  const turn = await s.turn(request("t1", { lead: "lead" }));
  expect(turn.outcome.status).toBe("released");
  expect(turn.outcome.reply).toBe(DECK_PROSE);
  expect(turn.outcome.reply).not.toContain("Meta-commentary");
});

test("3: mid-stretch rph.said + compaction + next stretch + tool_search toolsAdded + window(let_go) + legacy rph.input toolsAdded pass Seat.laid() with zero mismatch", async () => {
  const holdLookup = Promise.withResolvers<void>();
  const lookupStarted = Promise.withResolvers<void>();
  const asked: RecordedRequest[] = [];
  const compactSummaries: string[] = [];
  const bigNote = "Fixture harbor watch chronicle entry: ".repeat(140);

  const s = (open = await stage({
    durable: true,
    speaks: NATIVE,
    // Threshold compaction triggers during Stretch 2 while keeping recent entries (including mid-stretch rph.said).
    contextWindow: 64_000,
    config: "compaction:\n  reserveTokens: 60500\n  keepRecentTokens: 900\n  backgroundTokens: 0\n",
    files: {
      ".agents/chief.md": plainDef("chief", { tools: "say" }),
      ".agents/co-writer.md": standingDef("co-writer", {
        tools: "tool_search, window, harbor_note",
        extra: "hears_at_work: true\n",
      }),
    },
    tools: {
      harbor_note: {
        tier: "read",
        family: "harbor",
        description: "Fixture: returns a long harbor log entry.",
        parameters: { type: "object", properties: { label: { type: "string" } }, required: ["label"] },
        run: async (args: JsonValue): Promise<ToolResult> => {
          const label = typeof args === "object" && args !== null && !Array.isArray(args) ? String(args["label"] ?? "") : "";
          return { content: [{ type: "text", text: `[${label}] ${bigNote}` }] };
        },
      },
      beacon_lookup: {
        tier: "read",
        family: "beacon",
        description: "Fixture: looks up a lighthouse beacon signal.",
        parameters: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
        run: async (args: JsonValue): Promise<ToolResult> => {
          const name = typeof args === "object" && args !== null && !Array.isArray(args) ? String(args["name"] ?? "") : "";
          if (name === "north") {
            lookupStarted.resolve();
            await holdLookup.promise;
          }
          return { content: [{ type: "text", text: `Beacon ${name}: amber flash every ten seconds.` }] };
        },
      },
    },
    answers: byTag(
      (r) => {
        const sys = whose(r);
        if (sys.includes("Fixture chief:")) return "chief";
        if (sys.includes("Fixture co-writer:")) return "co-writer";
        return "summarizer";
      },
      {
        chief: [
          call("say", { to: "@co-writer", text: "Load beacon_lookup, read the harbor notes, and check the north beacon.", wait: true }, "say-1"),
          words("<reply>Turn one done.</reply>"),
          call("say", { to: "@co-writer", text: "Second turn: check the south beacon after compaction and tidy your window.", wait: true }, "say-2"),
          words("<reply>Turn two done.</reply>"),
        ],
        "co-writer": [
          // Stretch 1: load beacon_lookup via tool_search, read two big harbor notes, then call gated beacon_lookup("north") during which a mid-stretch urgent steer arrives.
          call("tool_search", { words: "beacon" }, "ts-1"),
          call("harbor_note", { label: "watch-1" }, "hn-1"),
          call("harbor_note", { label: "watch-2" }, "hn-2"),
          call("beacon_lookup", { name: "north" }, "bl-1"),
          // After mid-stretch urgent owner steer is adopted into Stretch 1, let go of hn-1 and finish Stretch 1.
          call("window", { let_go: [{ name: "call:hn-1" }] }, "win-1"),
          words("North beacon checked and urgent steer noted."),
          // Stretch 2 (after threshold compaction keeps mid-stretch rph.said after firstKept!): call beacon_lookup("south") and finish cleanly.
          call("beacon_lookup", { name: "south" }, "bl-2"),
          words("South beacon checked cleanly after compaction."),
        ],
        summarizer: [
          (r) => {
            compactSummaries.push(all(r));
            return words("Summary: co-writer loaded beacon_lookup, checked watch notes, and checked the north beacon.");
          },
          (r) => {
            compactSummaries.push(all(r));
            return words("Summary two: co-writer continued checking beacons.");
          },
        ],
      },
      asked,
    ),
  }));

  // Turn 1: while @co-writer is in gated beacon_lookup("north"), deliver an urgent owner steer (rph.said placed mid-stretch!).
  const t1Promise = s.turn(request("t1", { lead: "chief" }));
  await lookupStarted.promise;
  const steer = await s.harness.live.tell(USER, CHAT, "@co-writer", "Mid-stretch urgent note: confirm amber interval.", { wake: true, urgent: true });
  expect(steer).toBe("at-work");
  holdLookup.resolve();

  const t1 = await t1Promise;
  expect(t1.outcome).toMatchObject({ status: "released", reply: "Turn one done." });

  // Verify the mid-stretch steer reached @co-writer in Stretch 1 formatted with inbox wrapper.
  const coReqsAfterT1 = asked.filter((r) => whose(r).includes("Fixture co-writer:"));
  expect(all(coReqsAfterT1[4]!)).toContain("Mid-stretch urgent note: confirm amber interval.");

  // Inject a legacy pre-4.17 `rph.input` empty-content `toolsAdded` system entry directly onto @co-writer's conversation
  // before Turn 2 so Turn 2 exercises BOTH legacy `rph.input` toolsAdded AND compaction keeping mid-stretch `rph.said`!
  const dbFile = await s.env.durable!.file({ user: USER, chat: CHAT, session: "s1" });
  await s.harness.close();
  const liveSeat = await Seat.open({ file: dbFile, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
  try {
    const convId = await liveSeat.find("standing:co-writer", BACKGROUND_CONTEXT);
    expect(convId).toBeDefined();
    const handle = await liveSeat.harness.conversation(convId!, BACKGROUND_CONTEXT);
    expect(handle).toBeDefined();
    await handle!.commit(async (tx) => {
      await tx.appendEntry(handle!.id, {
        kind: INPUT,
        model: [
          {
            role: "system",
            content: "",
            toolsAdded: [
              {
                name: "beacon_lookup",
                description: "Fixture: looks up a lighthouse beacon signal.",
                parameters: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } as never,
              },
            ],
            timestamp: Date.now(),
          },
        ],
        data: { laid: true },
      });
    }, BACKGROUND_CONTEXT);
  } finally {
    await liveSeat.close();
  }

  // Restart to reopen with the injected legacy entry, then run Turn 2 (triggering compaction + Seat.laid()).
  await s.restart(true);
  const t2 = await s.turn(request("t2", { lead: "chief", parent: "t1" }));
  expect(t2.outcome).toMatchObject({ status: "released", reply: "Turn two done." });

  // Compaction ran, kept the mid-stretch rph.said formatted with the inbox heading after firstKept,
  // and ZERO Seat.laid() / record-vs-work mismatch errors occurred!
  expect(compactSummaries.length).toBeGreaterThan(0);
  const coReqsAll = asked.filter((r) => whose(r).includes("Fixture co-writer:"));
  const stretch2Req = coReqsAll.at(-1)!;
  expect(all(stretch2Req)).toContain("## Said to you since you last worked");
  expect(all(stretch2Req)).toContain("Mid-stretch urgent note: confirm amber interval.");
  expect(all(stretch2Req)).toContain("Summary two: co-writer continued checking beacons.");
  const errors = s.logged.filter((line) => line.level === "error" && line.message.includes("differs from the agent's work"));
  expect(errors).toEqual([]);
  expect(s.trace.of("agent_ended").filter((r) => r.event.status === "failed")).toEqual([]);
});
