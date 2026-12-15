// RPH 4.49 (RPHarness#14) — Scenarios and rights (`4.01-definitions.md` §§2–5, §8.1–8.2, §9):
// 1. One folder agent with `as.session`, `as.helper`, `for.table`, and `playing.user` (`NamesPort.played`
//    returning `user: true`) lays distinct prompt parts, reads, given, pins, sizes, and declared tools
//    across `DefinitionsApi.list`/`stack`/`declared`/`handed` and live runs.
// 2. Unsectioned runs fall back to general keys, report `no_purpose` to starter when an unknown `for`
//    is named, and are listed by `DefinitionsApi.generalRuns(scope)`.
// 3. Every RPH own shared-state writing/speaking/starting tool declares its `permissions.yml` right;
//    host tools with `right` are hidden from Pi fixed declaration and `tool_search`/`tool_use` when
//    closed, and receive `ToolCtx.right` when open; whole-file definitions holding/reaching record
//    tools retain record rights; folder `DefinitionView` omits `starts`/`speaks` and populates `value`
//    on every `DefinitionKeySource`; played-person invariant blocks `sessions*` even if opened.
// 4. User-closed `speak` and `start` name the user's file and level, with longest pattern match winning over `*`.
// 5. `windows.<name>` (`read`, `write`, `lent`, closed) enforced on shared windows while own window needs no right.
// 6. Host `Environment.jobBound` bounds concurrent jobs by purpose group independently of `jobs.atOnce`.
// 7. `DefinitionsApi.compare` & `compareAll` compare laid context beside `runsOn`, and `Harness.talk`
//    accepts `{ purpose }` resolving `for.<purpose>`.
import { describe, expect, test } from "bun:test";
import { loadGuidance, rightState } from "../../src/files";
import { listedTools, ownTexts } from "../../src/harness/own";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";
import { type Answer, gate, type RecordedRequest } from "../../src/testing/rig";
import { Registry } from "../../src/tools/registry";
import { CHAT, type HostToolFixture, request, said, stage, USER, WatchedSink } from "./support";
import { until, whose } from "../standing/support";

const call = (tool: string, args: Record<string, unknown>, id: string): Answer => ({ pieces: [{ call: tool, args: args as never, id }] });
const words = (text: string): Answer => ({ pieces: [{ text }] });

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

function toolCalls(s: Awaited<ReturnType<typeof stage>>, tool: string): { callId: string; key: string | undefined; isError: boolean; text: string }[] {
  return s.trace.of("tool_ended").flatMap((record) => {
    if (record.event.tool !== tool) return [];
    return [{ callId: record.event.callId, key: record.agent?.key, isError: record.event.result.error === true, text: record.event.result.content.map((part) => (part.type === "text" ? part.text : "")).join("") }];
  });
}

describe("RPH 4.49 scenarios and rights", () => {
  test("1. two scenarios of one folder agent lay distinct prompt parts, reads, given, pins, sizes, and tools, including playing.user", async () => {
    const castCalls: { who: string; right: string | undefined }[] = [];
    const asked: Partial<Record<"chief" | "pc" | "npc", RecordedRequest[]>> = {};
    const s = await stage({
      durable: true,
      files: {
        ".agents/chief.md": "---\nname: chief\ndescription: Fixture chief.\nmodel: default\ntools: [say]\n---\nFixture chief.\n",
        "WORLD.md": "Fixture WORLD instruction.\n",
        "TURN.md": "Fixture TURN instruction.\n",
        "notes/general.md": "General pin note.\n",
        "notes/session.md": "Session pin note.\n",
        "notes/table.md": "Table pin note.\n",
        ".agents/warden/agent.yml": 'description: "Multi-scenario warden."\nstanding: true\n',
        ".agents/warden/identity.md": "Warden identity.\n",
        ".agents/warden/system-prompt.md": "Warden base prompt.\n",
        ".agents/warden/session-note.md": "Warden session extra part.\n",
        ".agents/warden/user-note.md": "Warden playing user extra part.\n",
        ".agents/warden/config.yml": 'connection: "default"\n',
        ".agents/warden/tools.yml": [
          "tools:",
          '  file_read: "held"',
          '  say: "held"',
          "as:",
          "  session:",
          "    tools:",
          '      delegate: "held"',
          "  helper:",
          "    tools:",
          '      say: "off"',
          "for:",
          "  table:",
          "    tools:",
          '      cast_update: "held"',
          "playing:",
          "  user:",
          "    tools:",
          '      cast_update: "held"',
          "",
        ].join("\n"),
        ".agents/warden/permissions.yml": [
          "speak:",
          '  "*": "yes"',
          "records:",
          '  cast: "no"',
          "as:",
          "  session:",
          "    start:",
          '      "*": "yes"',
          "for:",
          "  table:",
          "    records:",
          '      cast: "perceive"',
          "playing:",
          "  user:",
          "    records:",
          '      cast: "own"',
          "",
        ].join("\n"),
        ".agents/warden/context.yml": [
          "reads:",
          '  WORLD: "on"',
          "given:",
          '  "story:brief": "on"',
          "pins:",
          '  "notes/general.md": "on"',
          "sizes:",
          "  tellTokens: 5000",
          "as:",
          "  session:",
          "    prompt:",
          '      session-note: "on"',
          "    reads:",
          '      TURN: "on"',
          "    pins:",
          '      "notes/session.md": "on"',
          "    sizes:",
          "      tellTokens: 8000",
          "  helper:",
          "    reads:",
          '      WORLD: "off"',
          "    given:",
          '      "world:since": "on"',
          "for:",
          "  table:",
          "    given:",
          '      "*": "off"',
          '      "lore:table": "on"',
          "    pins:",
          '      "notes/table.md": "on"',
          "playing:",
          "  user:",
          "    prompt:",
          '      user-note: "on"',
          "    given:",
          '      "cast:self": "on"',
          "",
        ].join("\n"),
      },
      tools: {
        cast_update: {
          family: "cast",
          tier: "write",
          right: "records.cast",
          description: "Update cast record.",
          run: async (_args, ctx) => {
            castCalls.push({ who: ctx.agent.plays ?? ctx.agent.definition, right: ctx.right });
            return said(`updated as ${ctx.right}`);
          },
        },
      },
      names: {
        agent: (_scope, a) => ({ name: a.definition }),
        played: async (_scope, plays) => {
          if (plays === "Kestrel" || plays === "c-pc") return { id: "c-pc", name: "Kestrel", user: true };
          if (plays === "Dorian" || plays === "c-npc") return { id: "c-npc", name: "Dorian" };
          return undefined;
        },
      },
      answers: byTag(
        (r) => {
          const sys = whose(r);
          if (sys.includes("Warden playing user extra part.")) return "pc";
          if (sys.includes("Warden base prompt.")) return "npc";
          return "chief";
        },
        {
          chief: [
            call("say", { to: "@warden:Kestrel", text: "Act as PC.", for: "table", wait: true }, "s-pc"),
            call("say", { to: "@warden:Dorian", text: "Act as NPC.", for: "table", wait: true }, "s-npc"),
            words("<reply>Both acted.</reply>"),
          ],
          pc: [call("cast_update", {}, "cu-pc"), words("PC done.")],
          npc: [call("cast_update", {}, "cu-npc"), words("NPC done.")],
        },
        asked,
      ),
    });

    const scope = request("t1").scope;
    const guidance = loadGuidance(s.host.files, scope);

    // DefinitionsApi.list, stack, declared, handed, and guidance.pins all respect `run`.
    const sessionRun = { ways: ["session"] as const };
    const helperRun = { ways: ["helper"] as const };
    const tableRun = { ways: ["session"] as const, purpose: "table" };
    const userRun = { ways: ["session"] as const, purpose: "table", playsUser: true as const };

    const [listSession, listHelper, stackSession, stackUser, declHelper, declTable, handedSession, handedHelper] = await Promise.all([
      s.harness.definitions.list(scope, sessionRun),
      s.harness.definitions.list(scope, helperRun),
      s.harness.definitions.stack(scope, "warden", { run: sessionRun }),
      s.harness.definitions.stack(scope, "warden", { run: userRun }),
      s.harness.definitions.declared(scope, "warden", helperRun),
      s.harness.definitions.declared(scope, "warden", tableRun),
      s.harness.definitions.handed(scope, "warden", sessionRun),
      s.harness.definitions.handed(scope, "warden", helperRun),
    ]);

    const viewSession = listSession.find((v) => v.name === "warden")!;
    const viewHelper = listHelper.find((v) => v.name === "warden")!;
    // Folder views omit whole-file `starts`/`speaks`, and every source carries `value`.
    expect(viewSession.starts).toBeUndefined();
    expect(viewSession.speaks).toBeUndefined();
    expect(viewSession.sources?.length).toBeGreaterThan(0);
    for (const src of viewSession.sources ?? []) expect(src.value).toBeDefined();

    // Distinct reads, given, sizes, prompt parts, pins, and declared tools across scenarios:
    expect(viewSession.reads).toContain("TURN");
    expect(viewHelper.reads).not.toContain("WORLD");
    expect(viewHelper.given).toContain("world:since");
    expect(stackSession.some((p) => p.part === "agents/warden/session-note")).toBe(true);
    expect(stackSession.some((p) => p.part === "agents/warden/user-note")).toBe(false);
    expect(stackUser.some((p) => p.part === "agents/warden/user-note")).toBe(true);
    expect(declHelper.tools.map((t) => t.name)).toEqual(["file_read"]);
    expect(declTable.tools.map((t) => t.name)).toContain("cast_update");
    expect(handedSession.tools.list.map((t) => t.name)).toContain("delegate");
    expect(handedHelper.tools.list.map((t) => t.name)).not.toContain("delegate");
    expect((await guidance.definition("warden", sessionRun))?.sizes?.tellTokens).toBe(8000);
    expect((await guidance.definition("warden", helperRun))?.sizes?.tellTokens).toBe(5000);
    expect((await guidance.pins("warden", tableRun)).map((p) => p.file)).toContain("notes/table.md");
    expect((await guidance.pins("warden", helperRun)).map((p) => p.file)).toEqual(["notes/general.md"]);

    // Live run: `playing.user` takes precedence over `for.table` (`ctx.right === "own"` vs `"perceive"`).
    const { outcome } = await s.turn(request("t1", { lead: "chief" }));
    expect(outcome.status).toBe("released");
    expect(castCalls).toEqual([
      { who: "c-pc", right: "own" },
      { who: "c-npc", right: "perceive" },
    ]);
    // Verify PC's Pi request actually declared `cast_update` and included `user-note.md`.
    expect(asked.pc?.[0]?.tools?.map((t) => t.name)).toContain("cast_update");
  });

  test("2. unsectioned folder run falls back to general keys, reports no_purpose, and is listed by DefinitionsApi.generalRuns", async () => {
    const s = await stage({
      files: {
        ".agents/chief.md": "---\nname: chief\ndescription: Fixture chief.\nmodel: default\ntools: [delegate]\n---\nFixture chief.\n",
        ".agents/scout/agent.yml": 'description: "Scout with only as.session."\n',
        ".agents/scout/system-prompt.md": "Fixture scout.\n",
        ".agents/scout/config.yml": 'connection: "default"\neffort: "low"\nas:\n  session:\n    effort: "high"\n',
        ".agents/scout/context.yml": 'given:\n  "story:brief": "on"\n',
      },
      answers: byTag(
        (r) => (whose(r).includes("Fixture scout.") ? "scout" : "chief"),
        {
          chief: [
            call("delegate", { agent: "scout", brief: "Check the dock.", for: "unknown" }, "d-1"),
            call("delegate", { agent: "scout", brief: "Check the pier." }, "d-2"),
            words("<reply>Scout checked.</reply>"),
          ],
          scout: [words("Dock clear."), words("Pier clear.")],
        },
      ),
    });

    const scope = request("t1").scope;
    const { outcome } = await s.turn(request("t1", { lead: "chief" }));
    expect(outcome.status).toBe("released");

    const delCalls = toolCalls(s, "delegate");
    expect(delCalls[0]!.text).toContain("Dock clear.");
    // `no_purpose` line from Carbon's pre-committed `guidance/.prompts/delegation.md` is reported to starter.
    const ended = s.trace.of("tool_ended").find((r) => r.event.callId === "d-1");
    expect(ended?.event.result.reports?.join("\n")).toContain("It was handed what its files give a start that names no purpose.");

    const listed = await s.harness.definitions.generalRuns(scope);
    const scoutRuns = listed.filter((r) => r.agent === "scout");
    expect(scoutRuns).toHaveLength(2);
    expect(scoutRuns[0]).toMatchObject({
      agent: "scout",
      missing: { ways: ["helper"], purpose: "unknown" },
      startedBy: expect.objectContaining({ definition: "chief" }),
    });
    expect(scoutRuns[1]).toMatchObject({
      agent: "scout",
      missing: { ways: ["helper"] },
    });
    expect(scoutRuns[1]!.missing.purpose).toBeUndefined();
  });

  test("3. RPH own tools declare rights; closed host tools hidden from Pi and tool_search/tool_use; whole-file record rights open; played-person blocks sessions", async () => {
    const s = await stage({
      durable: true,
      files: {
        // Folder agent with `records.cast: no` and `tools: [cast_update, tool_search, tool_use]`.
        ".agents/closed/agent.yml": 'description: "Closed cast rights."\n',
        ".agents/closed/system-prompt.md": "Fixture closed.\n",
        ".agents/closed/tools.yml": 'tools:\n  cast_update: "held"\n  tool_search: "held"\n  tool_use: "held"\n',
        ".agents/closed/permissions.yml": 'records:\n  cast: "no"\n',
        // Whole-file agent holding `world_apply` (record right stays open per §8.2).
        ".agents/legacy.md": "---\nname: legacy\ndescription: Fixture legacy.\nmodel: default\ntools: [world_apply]\n---\nFixture legacy.\n",
        // Folder agent playing a character whose `permissions.yml` tries to open `sessions.read: yes` (blocked by played-person invariant).
        ".agents/actor/agent.yml": 'description: "Played actor."\nstanding: true\n',
        ".agents/actor/system-prompt.md": "Fixture actor.\n",
        ".agents/actor/tools.yml": 'tools:\n  session: "held"\n  tool_search: "held"\n  tool_use: "held"\n',
        ".agents/actor/permissions.yml": 'sessions:\n  read: "yes"\n',
        ".agents/chief.md": "---\nname: chief\ndescription: Fixture chief.\nmodel: default\ntools: [say]\n---\nFixture chief.\n",
      },
      tools: {
        cast_update: {
          family: "cast",
          tier: "write",
          right: "records.cast",
          description: "Update cast record.",
          run: async (_args, ctx) => said(`cast:${ctx.right}`),
        },
        world_apply: {
          family: "world",
          tier: "write",
          right: "records.world",
          description: "Apply world patch.",
          run: async (_args, ctx) => said(`world:${ctx.right}`),
        },
      },
      names: {
        agent: (_scope, a) => ({ name: a.definition }),
        played: async (_scope, plays) => (plays === "Mara" || plays === "c-1" ? { id: "c-1", name: "Mara" } : undefined),
      },
      answers: byTag(
        (r) => {
          const sys = whose(r);
          if (sys.includes("Fixture closed.")) return "closed";
          if (sys.includes("Fixture legacy.")) return "legacy";
          if (sys.includes("Fixture actor.")) return "actor";
          return "chief";
        },
        {
          closed: [
            call("tool_search", { query: "cast_update" }, "ts-1"),
            call("tool_use", { name: "cast_update", args: {} }, "tu-1"),
            words("<reply>Closed checked.</reply>"),
          ],
          legacy: [call("world_apply", {}, "wa-1"), words("<reply>Legacy applied.</reply>")],
          chief: [call("say", { to: "@actor:Mara", text: "Try session.", wait: true }, "s-a"), words("<reply>Actor checked.</reply>")],
          actor: [call("tool_search", { query: "session" }, "ts-a"), words("Actor done.")],
        },
        {},
      ),
    });

    // Audit EVERY RPH own tool for `right` declarations (`4.01-definitions.md` §5):
    const guidance = loadGuidance(s.host.files, request("t1").scope);
    const texts = await ownTexts(guidance);
    const settingsWithPictures = {
      ...DEFAULT_SETTINGS,
      model: { ...DEFAULT_SETTINGS.model, pictures: { ...DEFAULT_SETTINGS.model.pictures, connection: "default", model: "pic" } },
    };
    const own = listedTools(s.host, guidance, texts, settingsWithPictures, {} as never);
    const byName = new Map(own.map((t) => [t.name, t]));
    expect(byName.get("write_reply")?.right).toBe("windows.reply");
    expect(byName.get("reply_edit")?.right).toBe("reply.mend");
    expect(byName.get("reply_release")?.right).toBe("reply.release");
    expect(byName.get("session")?.right).toBe("sessions");
    expect(byName.get("picture_draw")?.right).toBe("draw");
    expect(byName.get("say")?.right).toBe("speak");
    expect(byName.get("delegate")?.right).toBe("start");
    expect(byName.get("task")?.right).toBe("start");
    expect(byName.get("job_start")?.right).toBe("start");
    // Own-machinery / per-window / tools.yml-gated tools have no single static right key:
    expect(byName.get("file_write")?.right).toBeUndefined();
    expect(byName.get("window")?.right).toBeUndefined();
    expect(byName.get("window_write")?.right).toBeUndefined();
    expect(byName.get("prompt_map_write")?.right).toBeUndefined();

    // Closed folder agent: `cast_update` is NOT declared to Pi, NOT returned by `tool_search`, and refused by `tool_use`.
    const closedTurn = await s.turn(request("t1", { lead: "closed", scope: { user: USER, chat: CHAT, session: "s-closed", turn: "t1" } }));
    expect(closedTurn.outcome.status).toBe("released");
    const closedReqs = s.model.requests.filter((r) => whose(r).includes("Fixture closed."));
    expect(closedReqs[0]?.tools?.map((t) => t.name)).not.toContain("cast_update");
    expect(toolCalls(s, "tool_search").find((c) => c.callId === "ts-1")?.text).not.toContain("cast_update");
    expect(toolCalls(s, "tool_use").find((c) => c.callId === "tu-1")?.isError).toBe(true);

    // Whole-file agent: `world_apply` stays declared and receives `ctx.right === "yes"`.
    const legacyTurn = await s.turn(request("t2", { lead: "legacy", scope: { user: USER, chat: CHAT, session: "s-legacy", turn: "t2" } }));
    expect(legacyTurn.outcome.status).toBe("released");
    expect(toolCalls(s, "world_apply").find((c) => c.callId === "wa-1")?.text).toContain("world:yes");

    // Played-person invariant: even though `actor/permissions.yml` sets `sessions.read: yes`, `session` is NOT declared and NOT found by `tool_search`.
    const actorTurn = await s.turn(request("t3", { lead: "chief", scope: { user: USER, chat: CHAT, session: "s-actor", turn: "t3" } }));
    expect(actorTurn.outcome.status).toBe("released");
    const actorReqs = s.model.requests.filter((r) => whose(r).includes("Fixture actor."));
    expect(actorReqs[0]?.tools?.map((t) => t.name)).not.toContain("session");
    expect(toolCalls(s, "tool_search").find((c) => c.callId === "ts-a")?.text).not.toContain("session");
  });

  test("records.world merge requires a matching registered host tool and preserves purpose overrides", async () => {
    const ran: (string | undefined)[] = [];
    const previews: (string | undefined)[] = [];
    const s = await stage({
      files: {
        ".agents/warden/agent.yml": 'description: "Multi-scenario warden."\n',
        ".agents/warden/system-prompt.md": "Warden base prompt.\n",
        ".agents/warden/tools.yml": 'tools:\n  ledger_join: "held"\n  tool_search: "held"\n  tool_use: "held"\n',
        ".agents/warden/permissions.yml": [
          "records:",
          '  world: "merge"',
          '  story: "merge"',
          '  cast: "merge"',
          "for:",
          "  table:",
          "    records:",
          '      world: "no"',
          "  edit:",
          "    records:",
          '      world: "yes"',
        ].join("\n"),
      },
      tools: {
        ledger_join: {
          tier: "write",
          right: "records.world",
          rightStates: ["merge"],
          description: "Apply world patch.",
          lanes: async (args, ctx) => {
            previews.push(ctx.right);
            return [{ lane: "ledger", args }];
          },
          run: async (_args, ctx) => {
            ran.push(ctx.right);
            return said("");
          },
        },
      },
      answers: [
        call("ledger_join", {}, "limited"), words("Fixture."),
        call("tool_use", { name: "ledger_join", args: {} }, "closed"), words("Fixture."),
        call("ledger_join", {}, "full"), words("Fixture."),
      ],
    });
    try {
      const scope = request("t1").scope;
      const guidance = loadGuidance(s.host.files, scope);
      const definition = (await guidance.definition("warden"))!;
      const [host] = await s.env.tools.all(scope);
      const registry = new Registry([], [host], [{ ...host, name: "owner_join" }]);
      const [tool, owner] = registry.all();
      expect(rightState(definition, "records.world")).toBeUndefined();
      expect(rightState(definition, "records.world", { registry })).toBeUndefined();
      expect(rightState(definition, "records.world", { tool: host })).toBeUndefined();
      expect(rightState(definition, "records.world", { tool })).toBe("merge");
      expect(owner.rightStates).toBeUndefined();
      expect(rightState(definition, "records.world", { tool: owner })).toBeUndefined();
      expect(rightState(definition, "records.world", { tool: { ...owner, rightStates: ["merge"] } })).toBeUndefined();
      expect(rightState(definition, "records.world", { tool: { ...tool, right: "records.story" } })).toBeUndefined();
      expect(rightState(definition, "records.world", { tool: { ...tool, rightStates: ["yes"] } })).toBeUndefined();
      for (const right of ["records.story", "records.cast"]) {
        expect(definition.keys.key("permissions", right)).toBeUndefined();
        expect(rightState(definition, right, { tool: { ...tool, right } })).toBeUndefined();
      }
      const closed = (await guidance.definition("warden", { purpose: "table" }))!;
      expect(rightState(closed, "records.world", { tool })).toBeUndefined();
      const full = (await guidance.definition("warden", { purpose: "edit" }))!;
      expect(rightState(full, "records.world", { tool })).toBe("yes");
      expect(rightState(full, "records.world", { tool: owner })).toBe("yes");

      // Talk's job runner must resolve the same purpose for discovery and for execution.
      for (const purpose of [undefined, "table", "edit"]) {
        await s.harness.talk!({ user: USER, chat: CHAT, session: purpose ?? "general" }, "warden", "Fixture.", new WatchedSink(), undefined, { purpose });
      }
      expect(toolCalls(s, "tool_use").find((c) => c.callId === "closed")?.isError).toBe(true);
      expect(ran).toEqual(["merge", "yes"]);
      expect(previews).toEqual(ran);
    } finally {
      await s.close();
    }
  });

  test("the gate preserves merge for direct, found and script calls and checks a reopened declaration before lanes", async () => {
    const ran: [string, string | undefined][] = [];
    const previews: [string, string | undefined][] = [];
    const states = ["merge"];
    const record = (name: string, rightStates?: readonly string[]): HostToolFixture => ({
      tier: "write",
      family: "ledger",
      description: "Apply world patch.",
      right: "records.world",
      rightStates,
      lanes: async (_args, ctx) => {
        previews.push([name, ctx.right]);
        return [{ lane: "ledger", args: {} }];
      },
      run: async (_args, ctx) => {
        ran.push([name, ctx.right]);
        return said("");
      },
    });
    const s = await stage({
      durable: true,
      config: "sessions:\n  openingChangedShare: 1\n",
      files: {
        ".agents/warden/agent.yml": 'description: "Multi-scenario warden."\n',
        ".agents/warden/system-prompt.md": "Warden base prompt.\n",
        ".agents/warden/tools.yml": 'tools:\n  ledger_join: "held"\n  ledger_write: "held"\n  ledger_off: "off"\n  tool_search: "held"\n  tool_use: "held"\n  codemode: "held"\n',
        ".agents/warden/permissions.yml": 'records:\n  world: "merge"\n',
      },
      switches: { state: async () => "on" },
      tools: {
        ledger_join: record("join", states),
        ledger_write: record("write"),
        ledger_off: record("off", states),
        ledger_found: record("found", states),
      },
      answers: [
        call("tool_search", { words: "ledger" }, "search"),
        call("tool_use", { name: "ledger_write", args: { rightStates: ["merge"] } }, "closed"),
        call("tool_use", { name: "ledger_off", args: {} }, "off"),
        call("ledger_join", { right: "yes" }, "direct"),
        call("tool_use", { name: "ledger_found", args: {} }, "found"),
        call("codemode", { code: "await tools.ledger_join({});" }, "script"),
        words("<reply>Fixture.</reply>"),
        call("ledger_join", {}, "revoked"),
        call("tool_use", { name: "ledger_found", args: {} }, "revoked-found"),
        words("<reply>Fixture.</reply>"),
      ],
    });
    try {
      expect((await s.turn(request("t1", { lead: "warden" }))).outcome.status).toBe("released");
      const declared = s.model.requests[0]!.tools.map((tool) => tool.name);
      expect(declared).toContain("ledger_join");
      expect(declared).not.toContain("ledger_found");
      expect(declared).not.toContain("ledger_write");
      expect(declared).not.toContain("ledger_off");
      expect(JSON.stringify(s.model.requests[0]!.tools)).not.toContain("rightStates");
      const found = toolCalls(s, "tool_search")[0]!.text;
      expect(found).toContain("ledger_found");
      expect(found).not.toContain("ledger_write");
      expect(found).not.toContain("ledger_off");
      expect(toolCalls(s, "tool_use").filter((c) => c.isError).map((c) => c.callId)).toEqual(["closed", "off"]);
      expect(ran).toEqual([["join", "merge"], ["found", "merge"], ["join", "merge"]]);

      // The opening still declares the tool, but the host has withdrawn its opt-in.
      states.length = 0;
      expect((await s.turn(request("t2", { lead: "warden" }))).outcome.status).toBe("released");
      expect(s.model.requests.at(-1)!.tools.map((tool) => tool.name)).toContain("ledger_join");
      expect(previews).toEqual(ran);
      expect(ran).toHaveLength(3);
      for (const callId of ["revoked", "revoked-found"]) {
        expect(s.trace.of("tool_ended").find((r) => r.event.callId === callId)?.event.refused).toEqual({ by: "right", right: "records.world" });
      }
    } finally {
      await s.close();
    }
  });

  test("4. user-closed speak and start name the user's file and level, with longest pattern match winning over *", async () => {
    const s = await stage({
      durable: true,
      shipped: {
        ".agents/captain/agent.yml": 'description: "Shipped captain."\n',
        ".agents/captain/system-prompt.md": "Fixture captain.\n",
        ".agents/captain/tools.yml": 'tools:\n  say: "held"\n  delegate: "held"\n  job_start: "held"\n',
        ".agents/captain/permissions.yml": 'speak:\n  "*": "yes"\nstart:\n  "*": "yes"\n',
      },
      global: {
        ".agents/captain/permissions.yml": 'start:\n  scout: "no"\n',
        ".agents/scout.md": "---\nname: scout\ndescription: Fixture scout.\nmodel: default\ntools: []\n---\nFixture scout.\n",
        ".agents/character.md": "---\nname: character\ndescription: Fixture character.\nmodel: default\nstanding: true\ntools: []\n---\nFixture character {{plays}}.\n",
      },
      chatFiles: {
        "agents/captain/permissions.yml": 'speak:\n  "@character:*": "no"\n  "@character:mara": "yes"\n',
      },
      names: {
        agent: (_scope, a) => ({ name: a.definition }),
        played: async (_scope, plays) => {
          if (plays === "Mara" || plays === "mara") return { id: "mara", name: "Mara" };
          if (plays === "Tam" || plays === "tam") return { id: "tam", name: "Tam" };
          return undefined;
        },
      },
      answers: byTag(
        (r) => (whose(r).includes("Fixture character") ? "char" : "captain"),
        {
          captain: [
            // `@character:*: no` in chat beats shipped `*: yes` -> closed in chat file.
            call("say", { to: "@character:Tam", text: "Hello Tam." }, "say-tam"),
            // `@character:mara: yes` beats `@character:*: no` (exact / longest match) -> succeeds!
            call("say", { to: "@character:Mara", text: "Hello Mara.", wait: true }, "say-mara"),
            // `scout: no` in global beats shipped `*: yes` -> closed in global file (both delegate and job_start).
            call("delegate", { agent: "scout", brief: "Go." }, "del-scout"),
            call("job_start", { agent: "scout", brief: "Go job." }, "job-scout"),
            words("<reply>Captain done.</reply>"),
          ],
          char: [words("Mara heard you.")],
        },
      ),
    });

    const { outcome } = await s.turn(request("t1", { lead: "captain" }));
    expect(outcome.status).toBe("released");

    const sayTam = toolCalls(s, "say").find((c) => c.callId === "say-tam")!;
    expect(sayTam.isError).toBe(true);
    expect(sayTam.text).toContain("the player has closed whom you may speak to, in agents/captain/permissions.yml (chat)");

    const sayMara = toolCalls(s, "say").find((c) => c.callId === "say-mara")!;
    expect(sayMara.isError).toBe(false);
    expect(sayMara.text).toContain("Mara heard you.");

    const delScout = toolCalls(s, "delegate").find((c) => c.callId === "del-scout")!;
    expect(delScout.isError).toBe(true);
    expect(delScout.text).toContain("the player has closed whom you may start, in @global/.agents/captain/permissions.yml (global)");

    const jobScout = toolCalls(s, "job_start").find((c) => c.callId === "job-scout")!;
    expect(jobScout.isError).toBe(true);
    expect(jobScout.text).toContain("the player has closed whom you may start, in @global/.agents/captain/permissions.yml (global)");
  });

  test("5. windows.<name> (read, write, lent, closed) enforced on shared windows while own window requires no right", async () => {
    const s = await stage({
      durable: true,
      files: {
        // Owner with `windows.council: write` creates `council` with `@reader` as reader, `@borrower` as writer, `@outsider` as reader (but outsider has no `windows.council` right).
        ".agents/owner/agent.yml": 'description: "Window owner."\n',
        ".agents/owner/system-prompt.md": "Fixture owner.\n",
        ".agents/owner/tools.yml": 'tools:\n  window: "held"\n  window_write: "held"\n  say: "held"\n',
        ".agents/owner/permissions.yml": 'speak:\n  "*": "yes"\nwindows:\n  council: "write"\n',
        // Reader with `windows.council: read`.
        ".agents/reader/agent.yml": 'description: "Window reader."\nstanding: true\n',
        ".agents/reader/system-prompt.md": "Fixture reader.\n",
        ".agents/reader/tools.yml": 'tools:\n  window: "held"\n  window_write: "held"\n',
        ".agents/reader/permissions.yml": 'windows:\n  council: "read"\n',
        // Borrower with `windows.council: lent`.
        ".agents/borrower/agent.yml": 'description: "Lent writer."\nstanding: true\n',
        ".agents/borrower/system-prompt.md": "Fixture borrower.\n",
        ".agents/borrower/tools.yml": 'tools:\n  window: "held"\n  window_write: "held"\n',
        ".agents/borrower/permissions.yml": 'windows:\n  council: "lent"\n',
        // Outsider with NO `windows` right at all (still can use own `window`!).
        ".agents/outsider/agent.yml": 'description: "No window rights."\nstanding: true\n',
        ".agents/outsider/system-prompt.md": "Fixture outsider.\n",
        ".agents/outsider/tools.yml": 'tools:\n  window: "held"\n  window_write: "held"\n',
      },
      answers: byTag(
        (r) => {
          const sys = whose(r);
          if (sys.includes("Fixture reader.")) return "reader";
          if (sys.includes("Fixture borrower.")) return "borrower";
          if (sys.includes("Fixture outsider.")) return "outsider";
          return "owner";
        },
        {
          owner: [
            call(
              "window",
              {
                make: {
                  name: "council",
                  life: "turn",
                  members: [
                    { who: "@reader", as: "reader" },
                    { who: "@borrower", as: "writer" },
                    { who: "@outsider", as: "reader" },
                  ],
                  parts: [{ name: "notes", text: "Initial council notes." }],
                },
              },
              "w-make",
            ),
            call("say", { to: "@reader", text: "Check council.", wait: true }, "s-r"),
            call("say", { to: "@borrower", text: "Check council.", wait: true }, "s-b"),
            call("say", { to: "@outsider", text: "Check council.", wait: true }, "s-o"),
            words("<reply>Windows checked.</reply>"),
          ],
          reader: [
            call("window", { open: "council" }, "r-open"),
            call("window_write", { window: "council", part: "notes", text: "Blocked write." }, "r-write"),
            words("Reader done."),
          ],
          borrower: [
            // Cannot create a brand-new shared window under `lent` (only `write` can make):
            call("window", { make: { name: "council2", life: "turn" } }, "b-make"),
            // CAN write to `council` because owner lent writer role:
            call("window_write", { window: "council", part: "notes", text: "Lent write succeeded." }, "b-write"),
            words("Borrower done."),
          ],
          outsider: [
            // Refused reading `council` because `windows.council` is unset (closed):
            call("window", { open: "council" }, "o-open"),
            // Own session window operation (`window` with `{}` / inspect) needs NO right:
            call("window", {}, "o-own"),
            words("Outsider done."),
          ],
        },
      ),
    });

    const { outcome } = await s.turn(request("t1", { lead: "owner" }));
    expect(outcome.status).toBe("released");

    expect(toolCalls(s, "window").find((c) => c.callId === "w-make")?.isError).toBe(false);
    // Reader can open, cannot write:
    expect(toolCalls(s, "window").find((c) => c.callId === "r-open")?.isError).toBe(false);
    expect(toolCalls(s, "window_write").find((c) => c.callId === "r-write")?.isError).toBe(true);
    // Borrower cannot create new window, CAN write to lent `council`:
    expect(toolCalls(s, "window").find((c) => c.callId === "b-make")?.isError).toBe(true);
    expect(toolCalls(s, "window_write").find((c) => c.callId === "b-write")?.isError).toBe(false);
    // Outsider cannot read `council`, CAN use own session window:
    expect(toolCalls(s, "window").find((c) => c.callId === "o-open")?.isError).toBe(true);
    expect(toolCalls(s, "window").find((c) => c.callId === "o-own")?.isError).toBe(false);
  });

  test("6. Environment.jobBound queues a second job of the same purpose group while another purpose runs immediately", async () => {
    const offscreen1 = gate();
    const otherGate = gate();
    let offscreen1Running = false;
    let offscreen2Started = false;
    let otherRunning = false;

    const s = await stage({
      config: "jobs:\n  atOnce: 4\n",
      files: {
        ".agents/worker.md": "---\nname: worker\ndescription: Fixture worker.\nmodel: default\ntools: [work]\n---\nFixture worker.\n",
      },
      tools: {
        work: {
          tier: "read",
          description: "Waits on a gate.",
          run: async (args) => {
            const label = (args as { label?: string }).label ?? "";
            if (label === "off1") {
              offscreen1Running = true;
              await offscreen1.opened;
              return said("off1 done");
            }
            if (label === "off2") {
              offscreen2Started = true;
              return said("off2 done");
            }
            otherRunning = true;
            await otherGate.opened;
            return said("other done");
          },
        },
      },
      jobBound: (_scope, job) => (job.for === "offscreen" ? { group: "offscreen", atOnce: 1 } : undefined),
      answers: byTag(
        (r) => {
          const text = JSON.stringify(r.messages);
          if (text.includes("Offscreen 1")) return "off1";
          if (text.includes("Offscreen 2")) return "off2";
          return "other";
        },
        {
          off1: [call("work", { label: "off1" }, "w-1"), words("Offscreen 1 finished.")],
          off2: [call("work", { label: "off2" }, "w-2"), words("Offscreen 2 finished.")],
          other: [call("work", { label: "other" }, "w-3"), words("Other finished.")],
        },
      ),
    });

    const j1 = await s.harness.jobs.start({ user: USER, chat: CHAT }, { agent: "worker", brief: "Offscreen 1", for: "offscreen" });
    if ("refused" in j1) throw new Error(`j1 refused: ${j1.refused}`);
    await until(s, () => offscreen1Running);

    const j2 = await s.harness.jobs.start({ user: USER, chat: CHAT }, { agent: "worker", brief: "Offscreen 2", for: "offscreen" });
    if ("refused" in j2) throw new Error(`j2 refused: ${j2.refused}`);
    expect(j2.state).toBe("queued");

    // Another purpose runs immediately in parallel because `jobs.atOnce` is 4.
    const j3 = await s.harness.jobs.start({ user: USER, chat: CHAT }, { agent: "worker", brief: "Other task", for: "other" });
    if ("refused" in j3) throw new Error(`j3 refused: ${j3.refused}`);
    await until(s, () => otherRunning);
    expect(offscreen2Started).toBe(false);
    expect((await s.harness.jobs.get(USER, j2.id))?.state).toBe("queued");

    // Once offscreen 1 finishes, offscreen 2 runs and finishes.
    offscreen1.open();
    otherGate.open();
    await until(s, async () => (await s.harness.jobs.get(USER, j2.id))?.state === "done");
    expect(offscreen2Started).toBe(true);
    expect((await s.harness.jobs.get(USER, j1.id))?.state).toBe("done");
    expect((await s.harness.jobs.get(USER, j3.id))?.state).toBe("done");
  });

  test("7. DefinitionsApi.compare & compareAll compare laid context beside runsOn, and Harness.talk accepts { purpose }", async () => {
    const s = await stage({
      durable: true,
      shipped: {
        ".agents/advisor/agent.yml": 'description: "Shipped advisor."\n',
        ".agents/advisor/system-prompt.md": "Advisor base.\n",
        ".agents/advisor/mend-part.md": "Advisor mend-turn instructions.\n",
        ".agents/advisor/config.yml": 'connection: "default"\n',
        ".agents/advisor/context.yml": [
          "reads:",
          '  WORLD: "on"',
          "given:",
          '  "story:brief": "on"',
          "for:",
          "  mend-turn:",
          "    prompt:",
          '      mend-part: "on"',
          "    given:",
          '      "world:since": "on"',
          "",
        ].join("\n"),
      },
      chatFiles: {
        "agents/advisor/context.yml": [
          "reads:",
          '  TURN: "on"',
          "pins:",
          '  "notes/custom.md": "on"',
          "",
        ].join("\n"),
      },
      answers: [words("Mended turn.")],
    });

    const scope = request("t1").scope;
    const compared = await s.harness.definitions.compare(scope, "advisor", { purpose: "mend-turn" });
    expect(compared.today.laid).toEqual({
      enabled: true,
      reads: ["WORLD"],
      opening: [],
      given: ["story:brief"],
      pins: [],
    });
    expect(compared.now.laid).toEqual({
      enabled: true,
      reads: ["WORLD", "TURN"],
      opening: [],
      given: ["story:brief", "world:since"],
      pins: ["notes/custom.md"],
    });
    expect(compared.differ.map((d) => d.key)).toEqual(expect.arrayContaining(["reads", "given", "pins"]));

    const all = await s.harness.definitions.compareAll(scope);
    expect(all.differing.some((one) => one.agent === "advisor" && one.run.purpose === "mend-turn")).toBe(true);

    // `Harness.talk` with `{ purpose: "mend-turn" }` resolves `ways: ["talk"], purpose: "mend-turn"` and lays `mend-part.md`.
    const sink = new WatchedSink();
    await s.harness.talk!({ user: USER, chat: CHAT, session: "talk-1" }, "advisor", "Help mend turn.", sink, undefined, { purpose: "mend-turn" });
    expect(sink.text).toBe("Mended turn.");
    const talkReq = s.model.requests.at(-1);
    expect(whose(talkReq!)).toContain("Advisor mend-turn instructions.");
  });
});
