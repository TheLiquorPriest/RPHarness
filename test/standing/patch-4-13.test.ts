// Regression tests for RPH 1.2.2.4.13 standing fixes:
// 3a. Standing `AgentDoc.modelTools` vs `AgentRunner.#own` parity on resumed standing conversations
//     (previously `tool_search`-loaded tool with `dataSchema` executes cleanly on a later stretch,
//     counts in `call_started.tools`, and logs 0 schema misfit warnings; after `handoffWindow` reset,
//     stale pre-handoff `modelTools` are filtered out so Pi never offers an uncallable tool).
// 4. Discarded off-path stopped-turn tool calls (`call:*`, `piece:*`) are excluded from `window()`
//    bring-back candidates (both across `handoffWindow` and after swipe displacement).
// Every name and text is invented.
import { afterEach, expect, test } from "bun:test";
import type { JsonObject, JsonValue, ToolResult } from "../../src/contract";
import type { Answer, RecordedRequest, Reply } from "../../src/testing/rig";
import { CHAT, request, type Stage, stage, textOf, USER } from "../harness/support";
import { all, whose } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const NATIVE = { api: "anthropic-messages" as const, compat: { supportsMidConvoSystemMessages: true, supportsMidConvoToolChanges: true } };

function plainDef(name: string, opts: { tools?: string } = {}): string {
  return `---\nname: ${name}\ndescription: Fixture ${name}.\nmodel: default\ntools: [${opts.tools ?? ""}]\n---\nFixture ${name}: you run the turn.\n`;
}

function standingDef(name: string, opts: { tools?: string; extra?: string } = {}): string {
  return `---\nname: ${name}\ndescription: Fixture ${name}.\nmodel: default\nstanding: true\ntools: [${opts.tools ?? ""}]\n${opts.extra ?? ""}---\nFixture ${name}: you keep your own standing thread.\n`;
}

const call = (name: string, args: JsonObject, id: string): Reply => ({ pieces: [{ call: name, args, id }] });
const words = (text: string): Reply => ({ pieces: [{ text }] });

function byTag<K extends string>(who: (r: RecordedRequest) => K, scripts: Partial<Record<K, Answer[]>>, asked: Partial<Record<K, RecordedRequest[]>> = {}): Answer[] {
  const next: Partial<Record<K, number>> = {};
  const answer: Answer = (r) => {
    const key = who(r);
    (asked[key] ??= []).push(r);
    const at = next[key] ?? 0;
    next[key] = at + 1;
    const script = scripts[key]?.[at];
    if (script === undefined) throw new Error(`Fixture ${key} was asked more than its script holds (${at + 1}).`);
    return typeof script === "function" ? script(r) : script;
  };
  return Array(64).fill(answer);
}

const LORE_SCHEMA = { type: "object", properties: { entries: { type: "array", items: { type: "string" } } }, required: ["entries"] };

test("3a: resumed standing session hydrates AgentDoc.modelTools into AgentRunner so a previously tool_search-loaded dataSchema tool runs cleanly with 0 misfit warnings and counts in call_started.tools", async () => {
  const ran: JsonValue[] = [];
  const asked: Partial<Record<"chief" | "keeper", RecordedRequest[]>> = {};
  const s = (open = await stage({
    durable: true,
    speaks: NATIVE,
    files: {
      ".agents/chief.md": plainDef("chief", { tools: "say" }),
      ".agents/keeper.md": standingDef("keeper", { tools: "tool_search, window" }),
    },
    tools: {
      harbor_search: {
        tier: "read",
        family: "harbor",
        description: "Fixture: searches harbor beacon notes.",
        parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
        dataSchema: LORE_SCHEMA,
        run: async (args: JsonValue): Promise<ToolResult> => {
          ran.push(args);
          return { content: [{ type: "text", text: "Beacon entry: North shoal buoy is green." }], data: { entries: ["North shoal buoy is green."] } };
        },
      },
    },
    answers: byTag(
      (r) => (whose(r).includes("Fixture keeper:") ? "keeper" : "chief"),
      {
        chief: [
          call("say", { to: "@keeper", text: "Load harbor_search and check the north shoal.", wait: true }, "say-1"),
          words("<reply>Turn one done.</reply>"),
          call("say", { to: "@keeper", text: "Use harbor_search again for the south shoal.", wait: true }, "say-2"),
          words("<reply>Turn two done.</reply>"),
          call("say", { to: "@keeper", text: "After handoff, confirm what tools you hold.", wait: true }, "say-3"),
          words("<reply>Turn three done.</reply>"),
        ],
        keeper: [
          // Stretch 1 (Turn 1): load harbor_search via tool_search and call it.
          call("tool_search", { words: "harbor" }, "ts-1"),
          call("harbor_search", { query: "north shoal" }, "hs-1"),
          words("North shoal buoy is green."),
          // Stretch 2 (Turn 2): resumed standing conversation calls harbor_search directly without re-searching.
          call("harbor_search", { query: "south shoal" }, "hs-2"),
          words("South shoal checked."),
          // Stretch 3 (Turn 3, after handoffWindow reset): stale pre-handoff harbor_search is NOT offered in modelTools.
          words("Standing fresh after handoff."),
        ],
      },
      asked,
    ),
  }));

  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect((await s.turn(request("t2", { lead: "chief", parent: "t1" }))).outcome.status).toBe("released");

  // Stretch 2 executed harbor_search cleanly (both calls ran, zero "not in your own list" reword, zero schema misfit warnings).
  expect(ran).toEqual([{ query: "north shoal" }, { query: "south shoal" }]);
  const keeperT2After = asked.keeper![4]!;
  const hs2Res = keeperT2After.messages.find((m) => m.role === "toolResult" && m.toolCallId === "hs-2");
  expect(hs2Res === undefined ? "" : textOf(hs2Res)).toContain("Beacon entry: North shoal buoy is green.");
  expect(hs2Res?.role === "toolResult" ? hs2Res.isError : true).toBe(false);
  expect(s.logged.filter((line) => line.level === "warn" && line.message.includes("did not fit the schema"))).toEqual([]);

  // Stretch 2's first call_started.tools includes the hydrated loaded tool (tool_search + window + harbor_search = 3).
  const keeperStarts = s.trace.of("call_started").filter((rec) => rec.agent?.definition === "keeper");
  // Calls 0..2 are Stretch 1 (0 before load = 2 tools, 1..2 after load = 3 tools); Call 3 is Stretch 2 Call 1 -> must be 3 tools!
  expect(keeperStarts[3]?.event.tools).toBe(3);

  // Now run another's-hand handoffWindow reset and verify Stretch 3 does NOT offer stale harbor_search in modelTools.
  const handoff = await s.harness.sessions.handoff(USER, CHAT, "keeper", { note: "Fixture handoff note." });
  expect(handoff).toMatchObject({ ok: true });
  expect((await s.turn(request("t3", { lead: "chief", parent: "t2" }))).outcome.status).toBe("released");
  const keeperT3Req = asked.keeper![5]!;
  expect(keeperT3Req.tools.map((t) => t.name)).not.toContain("harbor_search");
});

test("4: off-path stopped-turn tool calls and pieces are excluded from window() bring-back candidates after swipe displacement and handoffWindow", async () => {
  const asked: Partial<Record<"chief" | "keeper", RecordedRequest[]>> = {};
  const badCallStarted = Promise.withResolvers<void>();
  const s = (open = await stage({
    durable: true,
    chat: [
      { id: "t1", role: "user", name: "Traveler", text: "Turn one at the pier." },
      { id: "t_bad", role: "user", name: "Traveler", text: "Bad swipe turn." },
    ],
    files: {
      ".agents/chief.md": plainDef("chief", { tools: "say" }),
      ".agents/keeper.md": standingDef("keeper", { tools: "window, harbor_read, slow_probe" }),
    },
    tools: {
      harbor_read: {
        tier: "read",
        family: "harbor",
        description: "Fixture: reads a harbor note.",
        parameters: { type: "object", properties: { label: { type: "string" } }, required: ["label"] },
        run: async (args: JsonValue) => {
          const label = typeof args === "object" && args !== null && !Array.isArray(args) ? String(args["label"] ?? "") : "";
          return { content: [{ type: "text", text: `Harbor note (${label}): lanterns lit.` }] };
        },
      },
      slow_probe: {
        tier: "read",
        family: "harbor",
        description: "Fixture: blocks until stopped.",
        parameters: { type: "object", properties: {} },
        run: async (_args, ctx) => {
          badCallStarted.resolve();
          await new Promise<void>((resolve) => {
            if (ctx.signal.aborted) return resolve();
            ctx.signal.addEventListener("abort", () => resolve(), { once: true });
          });
          return { content: [{ type: "text", text: "Stopped probe." }] };
        },
      },
    },
    answers: byTag(
      (r) => (whose(r).includes("Fixture keeper:") ? "keeper" : "chief"),
      {
        chief: [
          // Turn t1 (good, stays on path)
          call("say", { to: "@keeper", text: "Read good-1.", wait: true }, "say-t1"),
          words("<reply>Pier settled.</reply>"),
          // Turn t_bad (will be stopped mid-turn and then displaced off-path by swipe to t2)
          call("say", { to: "@keeper", text: "Read bad-1 then run slow_probe.", wait: true }, "say-bad"),
          // Turn t2 (replaces t_bad on active path: ["t1", "t2"])
          call("say", { to: "@keeper", text: "Check window() and try bringing back call:bad-1.", wait: true }, "say-t2"),
          words("<reply>Swipe clean.</reply>"),
        ],
        keeper: [
          // Turn t1: good call
          call("harbor_read", { label: "good-1" }, "good-1"),
          words("Read good-1."),
          // Turn t_bad: completes call:bad-1, then blocks in slow_probe until turn is stopped
          call("harbor_read", { label: "bad-1" }, "bad-1"),
          call("slow_probe", {}, "bad-slow"),
          // Turn t2 (after handoffWindow while t_bad was tip, then t_bad displaced off-path by t2): inspect window()
          call("window", {}, "win-check"),
          call("window", { bring_back: ["call:bad-1"] }, "win-try-bad"),
          words("Window checked."),
        ],
      },
      asked,
    ),
  }));

  // 1. Run on-path Turn t1 cleanly.
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");

  // 2. Run Turn t_bad, wait for slow_probe to start (after call:bad-1 completed), then stop t_bad.
  const badTurn = s.turn(request("t_bad", { lead: "chief", parent: "t1" }));
  await badCallStarted.promise;
  await s.harness.live.stopTurn(USER, CHAT, "t_bad");
  expect((await badTurn).outcome.status).toBe("stopped");

  // 3. Perform handoffWindow while t_bad was the tip (recording call:good-1 and call:bad-1 into rph.window as gone).
  const handoff = await s.harness.sessions.handoff(USER, CHAT, "keeper", { note: "Fixture housekeeping handoff." });
  expect(handoff).toMatchObject({ ok: true });

  // 4. Swipe displaces t_bad off the active path in favor of t2 (active path is now ["t1", "t2"]).
  await s.host.turnLeft({ user: USER, chat: CHAT, session: "s1", turn: "t_bad" });
  expect((await s.turn(request("t2", { lead: "chief", parent: "t1" }))).outcome.status).toBe("released");

  // Inspect keeper's window() output on t2: call:good-1 is kept as bring-back candidate, while off-path call:bad-1 and piece:t_bad are excluded!
  const keeperReqs = asked.keeper!;
  const afterWin = keeperReqs.find((r) => r.messages.some((m) => m.role === "toolResult" && m.toolCallId === "win-check"))!;
  const winText = textOf(afterWin.messages.find((m) => m.role === "toolResult" && m.toolCallId === "win-check")!);
  expect(winText).toContain("call:good-1");
  expect(winText).not.toContain("call:bad-1");
  expect(winText).not.toContain("call:bad-slow");
  expect(winText).not.toContain("piece:t_bad");

  // Attempting window(bring_back: ["call:bad-1"]) is cleanly refused as unknown/not in window.
  const afterTry = keeperReqs.find((r) => r.messages.some((m) => m.role === "toolResult" && m.toolCallId === "win-try-bad"))!;
  const tryText = textOf(afterTry.messages.find((m) => m.role === "toolResult" && m.toolCallId === "win-try-bad")!);
  expect(tryText).not.toContain("Harbor note (bad-1)");
  expect(all(afterTry)).not.toContain("Harbor note (bad-1)");
});

test("4b: unreleased in-flight turn (ChatPort.line returns null until release) keeps Stretch 1 call:* and piece:* visible in holding() and Stretch 2 window(), while filtering earlier stopped off-path turn calls", async () => {
  const asked: Partial<Record<"chief" | "keeper", RecordedRequest[]>> = {};
  const stoppedProbeStarted = Promise.withResolvers<void>();
  const midStretchEntered = Promise.withResolvers<void>();
  const midStretchRelease = Promise.withResolvers<void>();
  const betweenStretchesEntered = Promise.withResolvers<void>();
  const betweenStretchesRelease = Promise.withResolvers<void>();

  // Simulates a host whose ChatPort.line only knows committed/released turns (and returns null
  // for unreleased in-flight turns until release, as well as for displaced stopped turns).
  const committedPath: string[] = ["t-prev", "t-stopped"];
  const s = (open = await stage({
    durable: true,
    around: (env) => ({
      ...env,
      chat: {
        ...env.chat,
        line: async (_scope, turns) =>
          turns.map((t) => {
            const idx = committedPath.indexOf(t);
            return idx >= 0 ? idx : null;
          }),
      },
    }),
    files: {
      ".agents/chief.md": plainDef("chief", { tools: "say, pause_gate" }),
      ".agents/keeper.md": standingDef("keeper", { tools: "window, harbor_read, slow_probe, stretch_gate" }),
    },
    tools: {
      harbor_read: {
        tier: "read",
        family: "harbor",
        description: "Fixture: reads a harbor note.",
        parameters: { type: "object", properties: { label: { type: "string" } }, required: ["label"] },
        run: async (args: JsonValue) => {
          const label = typeof args === "object" && args !== null && !Array.isArray(args) ? String(args["label"] ?? "") : "";
          return { content: [{ type: "text", text: `Harbor note (${label}): foghorn clear.` }] };
        },
      },
      slow_probe: {
        tier: "read",
        family: "harbor",
        description: "Fixture: blocks until stopped.",
        parameters: { type: "object", properties: {} },
        run: async (_args, ctx) => {
          stoppedProbeStarted.resolve();
          await new Promise<void>((resolve) => {
            if (ctx.signal.aborted) return resolve();
            ctx.signal.addEventListener("abort", () => resolve(), { once: true });
          });
          return { content: [{ type: "text", text: "Stopped probe." }] };
        },
      },
      stretch_gate: {
        tier: "read",
        family: "harbor",
        description: "Fixture: holds mid-stretch so holding() can inspect an active working stretch.",
        parameters: { type: "object", properties: {} },
        run: async () => {
          midStretchEntered.resolve();
          await midStretchRelease.promise;
          return { content: [{ type: "text", text: "Stretch gate released." }] };
        },
      },
      pause_gate: {
        tier: "read",
        family: "harbor",
        description: "Fixture: holds chief between Stretch 1 and Stretch 2 of the unreleased turn.",
        parameters: { type: "object", properties: {} },
        run: async () => {
          betweenStretchesEntered.resolve();
          await betweenStretchesRelease.promise;
          return { content: [{ type: "text", text: "Chief pause released." }] };
        },
      },
    },
    answers: byTag(
      (r) => (whose(r).includes("Fixture keeper:") ? "keeper" : "chief"),
      {
        chief: [
          // Turn t-prev (released)
          call("say", { to: "@keeper", text: "Read prev-1.", wait: true }, "say-prev"),
          words("<reply>Prev turn done.</reply>"),
          // Turn t-stopped (will be stopped mid-turn and displaced off-path)
          call("say", { to: "@keeper", text: "Read stopped-1 then probe.", wait: true }, "say-stopped"),
          // Turn t-inflight (unreleased; ChatPort.line returns null for t-inflight throughout!)
          call("say", { to: "@keeper", text: "Stretch 1: read inflight-1 and pause.", wait: true }, "say-inflight-1"),
          call("pause_gate", {}, "chief-pause"),
          call("say", { to: "@keeper", text: "Stretch 2: check window() and try bringing back stopped-1.", wait: true }, "say-inflight-2"),
          words("<reply>Inflight turn done.</reply>"),
        ],
        keeper: [
          // Turn t-prev
          call("harbor_read", { label: "prev-1" }, "prev-1"),
          words("Read prev-1."),
          // Turn t-stopped
          call("harbor_read", { label: "stopped-1" }, "stopped-1"),
          call("slow_probe", {}, "stopped-slow"),
          // Turn t-inflight Stretch 1: call harbor_read, then hold in stretch_gate while working
          call("harbor_read", { label: "inflight-1" }, "inflight-1"),
          call("stretch_gate", {}, "inflight-gate"),
          words("Finished inflight Stretch 1."),
          // Turn t-inflight Stretch 2 (still unreleased!): inspect window()
          call("window", {}, "win-inflight"),
          call("window", { bring_back: ["call:stopped-1"] }, "try-stopped"),
          words("Finished inflight Stretch 2."),
        ],
      },
      asked,
    ),
  }));

  // 1. Run released turn t-prev cleanly.
  expect((await s.turn(request("t-prev", { lead: "chief" }))).outcome.status).toBe("released");

  // 2. Run t-stopped, stop it after call:stopped-1 completes, handoff while t-stopped is tip, then displace t-stopped off-path.
  const stoppedTurn = s.turn(request("t-stopped", { lead: "chief", parent: "t-prev" }));
  await stoppedProbeStarted.promise;
  await s.harness.live.stopTurn(USER, CHAT, "t-stopped");
  expect((await stoppedTurn).outcome.status).toBe("stopped");
  expect(await s.harness.sessions.handoff(USER, CHAT, "keeper", { note: "Fixture pre-swipe handoff." })).toMatchObject({ ok: true });

  // Displace t-stopped off the committed path; only t-prev is committed now (t-inflight is unreleased -> null!).
  committedPath.splice(committedPath.indexOf("t-stopped"), 1);
  await s.harness.turnLeft({ user: USER, chat: CHAT, session: "s1", turn: "t-stopped" });
  await s.host.turnLeft({ user: USER, chat: CHAT, session: "s1", turn: "t-stopped" });

  // 3. Start unreleased in-flight turn t-inflight (ChatPort.line returns null for t-inflight!).
  const inflightTurn = s.turn(request("t-inflight", { lead: "chief", parent: "t-prev" }));

  // 3a. Mid-Stretch-1 while keeper's stretch is `working` on t-inflight: holding() MUST include call:inflight-1 and exclude call:stopped-1.
  await midStretchEntered.promise;
  const holdingDuringWorking = await s.harness.sessions.holding(USER, CHAT, "keeper");
  expect(holdingDuringWorking).toBeDefined();
  expect(holdingDuringWorking!.atWork).toBe(true);
  expect(holdingDuringWorking!.items.map((item) => item.name)).toContain("call:inflight-1");
  expect(holdingDuringWorking!.items.map((item) => item.name)).not.toContain("call:stopped-1");
  midStretchRelease.resolve();

  // 3b. Between Stretch 1 and Stretch 2 (keeper idle, chief still running unreleased t-inflight): holding() MUST still include call:inflight-1 and exclude call:stopped-1.
  await betweenStretchesEntered.promise;
  const holdingBetweenStretches = await s.harness.sessions.holding(USER, CHAT, "keeper");
  expect(holdingBetweenStretches).toBeDefined();
  expect(holdingBetweenStretches!.items.map((item) => item.name)).toContain("call:inflight-1");
  expect(holdingBetweenStretches!.items.map((item) => item.name)).not.toContain("call:stopped-1");
  betweenStretchesRelease.resolve();

  // 3c. Stretch 2 runs on the same unreleased t-inflight and the turn releases.
  expect((await inflightTurn).outcome.status).toBe("released");

  // Inspect Stretch 2's window() output: Stretch 1's call:inflight-1 and piece:t-inflight MUST remain visible, while t-stopped's call:stopped-1 and piece:t-stopped are filtered out!
  const keeperReqs = asked.keeper!;
  const afterWin = keeperReqs.find((r) => r.messages.some((m) => m.role === "toolResult" && m.toolCallId === "win-inflight"))!;
  const winText = textOf(afterWin.messages.find((m) => m.role === "toolResult" && m.toolCallId === "win-inflight")!);
  expect(winText).toContain("call:inflight-1");
  expect(winText).toContain("piece:t-inflight");
  expect(winText).toContain("call:prev-1");
  expect(winText).not.toContain("call:stopped-1");
  expect(winText).not.toContain("piece:t-stopped");

  const afterTry = keeperReqs.find((r) => r.messages.some((m) => m.role === "toolResult" && m.toolCallId === "try-stopped"))!;
  const tryText = textOf(afterTry.messages.find((m) => m.role === "toolResult" && m.toolCallId === "try-stopped")!);
  expect(tryText).not.toContain("Harbor note (stopped-1)");
  expect(all(afterTry)).not.toContain("Harbor note (stopped-1)");
});
