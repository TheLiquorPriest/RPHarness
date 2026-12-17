// A call on a lane set to Confirm waits for the user's word as a sleep of its own task (4.84): the
// host is told the question with RPH's id of it (`ApprovalsPort.asked`) and keeps it, or answers it
// itself; his word comes through the harness (`ApprovalsApi.answer`), from whichever client he gave
// it in; the host is told when a question it kept no longer waits (`settled`), answered or taken
// down. A lane's setting is read once, as the call first comes to the gate, and kept with it: a lane
// switched while its question waits changes nothing for it. A question is told once in a process,
// though its call wakes. A tool whose one call writes to several lanes says which (`HostTool.lanes`,
// each lane once), and is given each lane's outcome to act on (`ToolCtx.permissions`). Everything
// here is invented.
import { afterEach, expect, test } from "bun:test";
import type { ApprovalAnswer, ApprovalAsk, ApprovalSettled, ApprovalsPort, CallLane, CallPermission, JsonValue, LanePermission, ToolCtx } from "../../src/contract";
import { loadGuidance } from "../../src/files";
import { gate, type HostToolFixture, request, said, type Stage, stage, textOf, WatchedSink } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const LEAD = "---\nname: lead\ndescription: Fixture lead.\nmodel: default\ntools: [ledger_open, harbour_write, delegate]\ngiven: [prompt:*]\n---\nFixture lead: you run the turn.\n";
const HELPER = "---\nname: helper\ndescription: Fixture helper.\nmodel: default\ntools: []\n---\nFixture helper: you look at what you are sent to look at.\n";
const REPLY = { pieces: [{ text: "<reply>The ledger is open.</reply>" }] };

/** The host's port: each lane's setting, what it answers itself (none: it keeps the question), and what it was told. */
function host(lanes: Record<string, LanePermission>, answers: (ask: ApprovalAsk) => ApprovalAnswer | undefined = () => undefined): ApprovalsPort & { told: ApprovalAsk[]; settledWith: [string, ApprovalSettled][]; firstSettled: Promise<void> } {
  const told: ApprovalAsk[] = [];
  const settledWith: [string, ApprovalSettled][] = [];
  const first = Promise.withResolvers<void>();
  return {
    told,
    settledWith,
    firstSettled: first.promise,
    permission: async (_scope, lane) => lanes[lane] ?? "auto",
    asked: async (_scope, ask) => {
      told.push(ask);
      return answers(ask);
    },
    settled: async (_scope, id, how) => {
      settledWith.push([id, how]);
      first.resolve();
    },
  };
}

/** The host's tools: a write to the engine's lane, and one that writes to the lanes `lanesOf` gives, each run recorded with the permissions it was given. */
function tools(ran: { tool: string; permissions?: Readonly<Record<string, CallPermission>> }[], lanesOf?: (args: JsonValue, ctx: ToolCtx) => Promise<readonly CallLane[]>): Record<string, HostToolFixture> {
  return {
    ledger_open: { tier: "write", lane: "engine", description: "Fixture: opens a ledger for a holder.", parameters: { properties: { holder: { type: "string" } }, required: ["holder"] }, run: async () => (ran.push({ tool: "ledger_open" }), said("Ledger opened.")) },
    harbour_write: {
      tier: "write",
      lane: "harbour",
      description: "Fixture: writes the harbour's books.",
      parameters: { properties: { berths: { type: "integer" }, tolls: { type: "integer" }, lights: { type: "integer" } } },
      ...(lanesOf !== undefined ? { lanes: lanesOf } : {}),
      run: async (_args, ctx) => (ran.push({ tool: "harbour_write", ...(ctx.permissions !== undefined ? { permissions: ctx.permissions } : {}) }), said("Written.")),
    },
  };
}

const OPEN_LEDGER = { pieces: [{ call: "ledger_open", args: { holder: "Mira" }, id: "w-1" }] };

for (const revoke of [false, true]) {
  test(`a talk's pending write after a restart requires its original grant (revoked: ${revoke})`, async () => {
    let retold = Promise.withResolvers<void>();
    const port = host({ engine: "confirm" }, () => {
      if (port.told.length > 1) retold.resolve();
      return undefined;
    });
    const ran: { tool: string }[] = [];
    const path = ".agents/warden/permissions.yml";
    const s = open = await stage({
      durable: true, approvals: port,
      files: {
        ".agents/warden/agent.yml": 'description: "Fixture lead."\n',
        ".agents/warden/system-prompt.md": "Fixture lead: you run the turn.\n",
        ".agents/warden/tools.yml": 'tools:\n  tool_search: "held"\n  tool_use: "held"\n',
        [path]: 'records:\n  world: "merge"\n',
      },
      tools: { ledger_open: { ...tools(ran).ledger_open!, right: "records.world", rightStates: ["merge"] } },
      answers: [{ pieces: [{ call: "tool_use", args: { name: "ledger_open", args: { holder: "Mira" } } }] }, REPLY],
    });
    const { user, chat, session } = request("t1").scope;
    const talk = () => s.harness.talk!({ user, chat, session }, "warden", "Check the ledger.", new WatchedSink());
    const first = talk();
    await s.trace.seen(record => record.event.kind === "approval_asked");
    await s.clock.idle();
    if (revoke) await Bun.write(`${s.dir}/files/${path}`, 'records:\n  world: "no"\n');
    await s.restart(true);
    await first;
    let resumed = talk();
    await Promise.race([resumed, retold.promise]);
    expect(ran).toEqual([]);
    if (!revoke) {
      expect(port.told[1]).toEqual(port.told[0]);
      await s.clock.idle();
      await s.restart(true);
      await resumed;
      retold = Promise.withResolvers<void>();
      resumed = talk();
      await Promise.race([resumed, retold.promise]);
      expect(port.told[2]).toEqual(port.told[0]);
      expect(await s.harness.approvals.answer(user, port.told[0]!.id, { go: true })).toEqual({ answered: true });
    }
    await resumed;
    expect(port.told).toHaveLength(revoke ? 1 : 3);
    expect(ran).toEqual(revoke ? [] : [{ tool: "ledger_open" }]);
  });
}

for (const next of ["merge", "yes", "no", "withdrawn", "restart", "repurposed"]) {
  test(`a pending merge approval stays bound to its original grant and purpose: ${next}`, async () => {
    const states = ["merge"];
    const retold = Promise.withResolvers<void>();
    const port = host({ engine: "confirm" }, () => {
      if (port.told.length === 2) retold.resolve();
      if (next !== "withdrawn") return;
      states.length = 0;
      return { go: true };
    });
    const previews: (string | undefined)[] = [];
    const ran: (string | undefined)[] = [];
    const path = ".agents/warden/permissions.yml";
    const s = (open = await stage({
      durable: true,
      approvals: port,
      files: {
        ".agents/warden/agent.yml": 'description: "Fixture lead."\n',
        ".agents/warden/system-prompt.md": "Fixture lead: you run the turn.\n",
        ".agents/warden/tools.yml": 'tools:\n  ledger_open: "held"\n',
        [path]: 'records:\n  world: "merge"\n',
      },
      tools: {
        ledger_open: {
          ...tools([]).ledger_open!,
          right: "records.world",
          rightStates: states,
          lanes: async (args, ctx) => {
            previews.push(ctx.right);
            return [{ lane: "engine", args }];
          },
          run: async (_args, ctx) => {
            ran.push(ctx.right);
            return said("");
          },
        },
      },
      answers: [OPEN_LEDGER, REPLY],
    }));
    let turn = s.turn(request("t1", { lead: "warden", purpose: "review" }));
    const restart = next === "restart" || next === "repurposed";
    if (restart) {
      await s.trace.seen((record) => record.event.kind === "approval_asked");
      await s.clock.idle();
      await s.restart(true);
      expect((await turn).outcome).toMatchObject({ status: "failed", error: { code: "closed" } });
      turn = s.turn(request("t1", { lead: "warden", purpose: next === "restart" ? "review" : "edit", resume: {} }));
      await Promise.race([retold.promise, turn]);
      if (port.told.length === 2) {
        expect(port.told[1]!.id).toBe(port.told[0]!.id);
        expect(await s.harness.approvals.answer(request("t1").scope.user, port.told[0]!.id, { go: true })).toEqual({ answered: true });
      }
    } else if (next !== "withdrawn") {
      await s.trace.seen((record) => record.event.kind === "approval_asked");
      await Bun.write(`${s.dir}/files/${path}`, `records:\n  world: "${next}"\n`);
      expect(await s.harness.approvals.answer(request("t1").scope.user, port.told[0]!.id, { go: true })).toEqual({ answered: true });
    }
    expect((await turn).outcome.status).toBe("released");
    const allowed = next === "merge" || next === "restart";
    expect(ran).toEqual(allowed ? ["merge"] : []);
    expect(previews).toEqual(["merge"]);
    expect(port.told).toHaveLength(next === "restart" ? 2 : 1);
    expect(port.settledWith).toHaveLength(next === "withdrawn" ? 0 : 1);
    if (!allowed) expect(s.trace.of("tool_ended")[0]?.event.refused).toEqual({ by: "right", right: "records.world" });
  });
}

async function standingWriter(answers: Parameters<typeof stage>[0]["answers"], names?: Parameters<typeof stage>[0]["names"]) {
  const writer = names ? "ensemble" : "warden";
  const retold = Promise.withResolvers<void>();
  const port = host({ engine: "confirm" }, () => {
    if (port.told.length === 2) retold.resolve();
    return undefined;
  });
  const writes: (string | undefined)[] = [];
  const s = (open = await stage({
    durable: true,
    approvals: port,
    ...(names && { names }),
    files: {
      ".agents/lead.md": LEAD.replace("tools: [ledger_open, harbour_write, delegate]", "standing: true\ntools: [say]"),
      [`.agents/${writer}/agent.yml`]: 'description: "Fixture lead."\nstanding: true\n',
      [`.agents/${writer}/system-prompt.md`]: "Fixture lead: you run the turn.\n",
      [`.agents/${writer}/tools.yml`]: 'tools:\n  ledger_open: "held"\n',
      [`.agents/${writer}/permissions.yml`]: 'records:\n  world: "merge"\n',
    },
    tools: {
      ledger_open: {
        ...tools([]).ledger_open!,
        right: "records.world",
        rightStates: ["merge"],
        run: async (_args, ctx) => {
          writes.push(ctx.right);
          return said("");
        },
      },
    },
    answers,
  }));
  return { s, port, writes, retold: retold.promise };
}

for (const [before, after] of [["owed", "review"], ["review", "owed"], ["review", undefined], [undefined, "review"], ["owed", "owed"], [undefined, undefined]] as const) {
  test(`a parked standing write keeps its admitted purpose across restart: ${before} to ${after}`, async () => {
    const { s, port, writes, retold } = await standingWriter([OPEN_LEDGER, REPLY]);
    const lead = (purpose?: string) => request("t1", { lead: "warden", ...(purpose !== undefined ? { purpose } : {}) });
    const original = lead(before);
    const pending = s.turn(original);
    await s.trace.seen((record) => record.event.kind === "approval_asked");
    await s.clock.idle();
    const question = port.told[0]!;
    await s.restart(true);
    expect((await pending).outcome).toMatchObject({ status: "failed", error: { code: "closed" } });
    const answer = () => s.harness.approvals.answer(original.scope.user, question.id, { go: true });
    const delivered = before === "review" && after === "owed";
    if (delivered) expect(await answer()).toEqual({ answered: true });
    let resumed = s.turn({ ...lead(after), resume: {} });
    await Promise.race([resumed, retold]);
    if (before !== after) {
      expect(port.told).toHaveLength(1);
      expect((await resumed).outcome).toMatchObject({ status: "failed", error: { code: "failed" } });
      expect(writes).toEqual([]);
      expect(s.model.requests).toHaveLength(1);
      expect(s.trace.of("approval_answered")).toHaveLength(0);
      expect(port.settledWith).toEqual([]);
      // The failed restart did not spend the old answer or replace the original input.
      resumed = s.turn({ ...original, resume: {} });
      await Promise.race([resumed, retold]);
    }
    if (!delivered) {
      expect(port.told[1]?.id).toBe(question.id);
      expect(await answer()).toEqual({ answered: true });
    }
    expect((await resumed).outcome.status).toBe("released");
    expect(port.told).toHaveLength(delivered ? 1 : 2);
    expect(writes).toEqual(["merge"]);
    expect(s.model.requests).toHaveLength(2);
    expect(port.settledWith).toEqual([[question.id, { answered: { go: true } }]]);
    expect((await answer()).answered).toBe(false);
    expect(writes).toEqual(["merge"]);
  });
}

test("new words cannot take up the standing lead's parked approval", async () => {
  const { s, port, writes, retold } = await standingWriter([OPEN_LEDGER, REPLY]);
  const original = request("t1", { lead: "warden", purpose: "review" });
  const pending = s.turn(original);
  await s.trace.seen((record) => record.event.kind === "approval_asked");
  await s.clock.idle();
  await s.restart(true);
  expect((await pending).outcome.error?.code).toBe("closed");
  const { user, chat, session, turn } = original.scope;
  const status = await s.harness.live.tell(user, chat, "@warden", "Mira", { session, turn, purpose: "edit" });
  if (status === "woken") await Promise.race([retold, s.trace.seen(() => s.trace.of("call_started").length > 1)]);
  await s.clock.idle();
  expect(port.told).toHaveLength(1);
  expect(status).toBe("inbox");
  expect(writes).toEqual([]);
  expect(s.model.requests).toHaveLength(1);
});

test("a restarted peer keeps its own purpose and cannot be taken up as the lead", async () => {
  const { s, port, writes, retold } = await standingWriter([
    { pieces: [{ call: "say", args: { to: "@warden", text: "Mira", for: "review", wait: true } }] },
    OPEN_LEDGER, { pieces: [{ text: "Mira" }] }, REPLY,
  ]);
  const original = request("t1", { lead: "lead", purpose: "turn" });
  const pending = s.turn(original);
  await s.trace.seen((record) => record.event.kind === "approval_asked");
  await s.clock.idle();
  await s.restart(true);
  expect((await pending).outcome.error?.code).toBe("closed");
  for (const lead of ["lead", "warden"]) {
    const rejected = s.turn({ ...original, lead, purpose: "review", resume: {} });
    await Promise.race([retold, rejected]);
    expect(port.told).toHaveLength(1);
    expect((await rejected).outcome.status).toBe("failed");
    expect(s.model.requests).toHaveLength(2);
    expect(writes).toEqual([]);
  }
  const resumed = s.turn({ ...original, resume: {} });
  await Promise.race([retold, resumed]);
  expect(port.told[1]?.id).toBe(port.told[0]!.id);
  expect(await s.harness.approvals.answer(original.scope.user, port.told[0]!.id, { go: true })).toEqual({ answered: true });
  expect((await resumed).outcome.status).toBe("released");
  expect(writes).toEqual(["merge"]);
  expect(s.model.requests).toHaveLength(4);
});

test("a standing job resumes its own parked approval once", async () => {
  const { s, port, writes, retold } = await standingWriter([OPEN_LEDGER, { pieces: [{ text: "Mira" }] }]);
  const { scope } = request("t1");
  const job = await s.harness.jobs.start(scope, { agent: "warden", brief: "Mira", for: "review" });
  if ("refused" in job) throw new Error(job.refused);
  await s.trace.seen((record) => record.event.kind === "approval_asked");
  await s.clock.idle();
  await s.restart(true);
  await s.harness.jobs.list(scope);
  await retold;
  expect(port.told[1]?.id).toBe(port.told[0]!.id);
  expect(await s.harness.approvals.answer(scope.user, port.told[0]!.id, { go: true })).toEqual({ answered: true });
  await s.trace.seen(({ event }) => event.kind === "job" && event.job.id === job.id && event.job.state === "done");
  expect(writes).toEqual(["merge"]);
  expect(port.settledWith).toHaveLength(1);
  expect(s.model.requests).toHaveLength(2);
});

for (const cast of ["kept", "missing", "recast"] as const) {
  test(`a head-only standing job rechecks the cast when its approval rejoins: ${cast}`, async () => {
    const seen: [string, string | undefined, string, string | undefined][] = [];
    let edited = false;
    let rejoining = false;
    const { s, port, writes, retold } = await standingWriter([REPLY, OPEN_LEDGER, { pieces: [{ text: "Mira" }] }], {
      agent: () => ({}),
      played: async (scope, id, definition) => {
        seen.push([scope.session, scope.turn, id, definition]);
        if (!edited || scope.turn !== undefined || id !== "watch" || definition !== "ensemble") return;
        if (rejoining && cast === "missing") return;
        const current = rejoining && cast === "recast" ? "other" : id;
        return { id: current, name: "Watch", playedBy: { definition, key: `ensemble:${current}` }, membershipRev: "m1" };
      },
    });
    const turn = request("t1", { lead: "lead" });
    expect((await s.turn(turn)).outcome.status).toBe("released");
    edited = true;
    const { user, chat, session } = turn.scope;
    const job = await s.harness.jobs.start({ user, chat, session }, { agent: "ensemble", plays: "watch", brief: "Mira", for: "review" });
    if ("refused" in job) throw new Error(job.refused);
    await s.trace.seen(({ event }) => event.kind === "approval_asked" || (event.kind === "job" && event.job.state === "failed"));
    expect(port.told).toHaveLength(1);
    await s.clock.idle();
    expect(seen).toEqual(Array(5).fill([job.scope.session, undefined, "watch", "ensemble"]));
    seen.length = 0;
    rejoining = true;
    await s.restart(true);
    await s.harness.jobs.list({ user, chat });
    if (cast !== "kept") {
      expect(await s.harness.jobs.get(user, job.id)).toMatchObject({ state: "interrupted", key: "ensemble:watch" });
      expect(seen).toEqual([[job.scope.session, undefined, "watch", "ensemble"]]);
      expect(port.told).toHaveLength(1);
      expect((await s.harness.approvals.answer(user, port.told[0]!.id, { go: true })).answered).toBe(false);
      expect(writes).toEqual([]);
      expect(s.model.requests).toHaveLength(2);
      return;
    }
    await retold;
    expect(port.told[1]?.id).toBe(port.told[0]!.id);
    expect(await s.harness.approvals.answer(user, port.told[0]!.id, { go: true })).toEqual({ answered: true });
    await s.trace.seen(({ event }) => event.kind === "job" && event.job.id === job.id && event.job.state === "done");
    expect(seen).toEqual(Array(2).fill([job.scope.session, undefined, "watch", "ensemble"]));
    expect(writes).toEqual(["merge"]);
    expect(port.settledWith).toHaveLength(1);
    expect(s.model.requests).toHaveLength(3);
    expect(s.trace.of("stretch_began").filter(r => r.event.stretch.key === "ensemble:watch").map(r => r.event.stretch.turn)).toEqual(["t1"]);
  });
}

test("a standing restart after a confirmed write keeps its result without replay", async () => {
  const hold = gate();
  const { s, port, writes } = await standingWriter([OPEN_LEDGER, { pieces: [{ hold }] }, REPLY]);
  const original = request("t1", { lead: "warden", purpose: "review" });
  const pending = s.turn(original);
  await s.trace.seen((record) => record.event.kind === "approval_asked");
  expect(await s.harness.approvals.answer(original.scope.user, port.told[0]!.id, { go: true })).toEqual({ answered: true });
  await s.trace.seen(() => s.trace.of("call_started").length === 2);
  await s.clock.idle();
  expect(writes).toEqual(["merge"]);
  await s.restart(true);
  hold.open();
  expect((await pending).outcome.error?.code).toBe("closed");
  expect((await s.turn({ ...original, resume: {} })).outcome.status).toBe("released");
  expect(writes).toEqual(["merge"]);
  expect(port.told).toHaveLength(1);
  expect(port.settledWith).toHaveLength(1);
  expect(s.model.requests.at(-1)?.messages.filter((m) => m.role === "toolResult" && m.toolCallId === "w-1")).toHaveLength(1);
});

test("Pi may resume a parked reader but a world writer consumes its authorization once", async () => {
  const writes: (string | undefined)[] = [];
  let reads = 0;
  const park = { content: [], park: { kind: "sleep" as const, until: 0 } };
  const s = (open = await stage({
    durable: true,
    files: { ".agents/lead.md": LEAD },
    tools: {
      ledger_open: {
        ...tools([]).ledger_open!,
        right: "records.world",
        rightStates: ["merge"],
        run: async (_args, ctx) => writes.push(ctx.right) === 1 ? park : said(""),
      },
      harbour_write: { ...tools([]).harbour_write!, tier: "read", run: async () => ++reads === 1 ? park : said("") },
    },
    answers: [OPEN_LEDGER, { pieces: [{ call: "harbour_write", args: {}, id: "read-1" }] }, REPLY],
  }));
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  expect(writes).toEqual(["yes"]);
  expect(s.trace.of("tool_ended")[0]?.event.refused).toEqual({ by: "right", right: "records.world" });
  expect(reads).toBe(2);
});

async function line(s: Stage, name: string, fields: Record<string, string>): Promise<string> {
  const part = await loadGuidance(s.env.files, request("t1").scope).part("tool-notices");
  return part?.format === "lines" ? (part.line(name, fields) ?? "") : "";
}

function answerTo(s: Stage, callId: string): string {
  for (const req of s.model.requests) {
    const found = req.messages.find((message) => message.role === "toolResult" && message.toolCallId === callId);
    if (found !== undefined) return textOf(found);
  }
  return "";
}

test("the host answers yes itself: the call runs, nothing is kept or settled, and the trace has the question and its answer", async () => {
  const ran: { tool: string }[] = [];
  const port = host({ engine: "confirm" }, () => ({ go: true }));
  const s = (open = await stage({ files: { ".agents/lead.md": LEAD }, approvals: port, tools: tools(ran), answers: [OPEN_LEDGER, REPLY] }));
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  expect(ran).toEqual([{ tool: "ledger_open" }]);
  expect(port.told).toHaveLength(1);
  expect(port.settledWith).toEqual([]);
  expect(s.trace.records.map((record) => record.event.kind).filter((kind) => kind === "approval_asked" || kind === "approval_answered")).toEqual(["approval_asked", "approval_answered"]);
  expect(s.trace.of("approval_asked")[0]?.event.question).toBe(port.told[0]!.id);
  expect(s.trace.of("approval_answered")[0]?.event).toMatchObject({ question: port.told[0]!.id, answer: { go: true } });
});

test("the host answers no itself, with a reason: the call is answered as declined with it, its tool never runs, and nothing is settled", async () => {
  const ran: { tool: string }[] = [];
  const port = host({ engine: "confirm" }, () => ({ go: false, reason: "Not tonight." }));
  const s = (open = await stage({ files: { ".agents/lead.md": LEAD }, approvals: port, tools: tools(ran), answers: [OPEN_LEDGER, REPLY] }));
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  expect(ran).toEqual([]);
  expect(answerTo(s, "w-1")).toBe(await line(s, "declined", { tool: "ledger_open", reason: "Not tonight." }));
  expect(port.settledWith).toEqual([]);
});

test("the host keeps the question: the call waits; his word through the harness reaches it, it runs, and the host is told it is settled, once; a second word finds it settled, and an id of nothing is unknown", async () => {
  const ran: { tool: string }[] = [];
  const port = host({ engine: "confirm" });
  const saving = gate();
  const saved = gate();
  const asked = port.asked;
  port.asked = async (scope, ask) => {
    saving.open();
    await saved.opened;
    return asked(scope, ask);
  };
  const s = (open = await stage({ files: { ".agents/lead.md": LEAD }, approvals: port, tools: tools(ran), answers: [OPEN_LEDGER, REPLY] }));
  const turn = s.turn(request("t1", { lead: "lead" }));
  await saving.opened;
  expect(s.trace.of("approval_asked")).toEqual([]);
  saved.open();
  await s.trace.seen((record) => record.event.kind === "approval_asked");
  const [ask] = port.told;
  expect(s.trace.of("approval_asked")[0]?.event.question).toBe(ask!.id);
  // Everything that can happen while he has not answered has happened: the tool has not run.
  await s.clock.idle();
  expect(ran).toEqual([]);
  expect(ask).toMatchObject({ callId: "w-1", tool: "ledger_open", lane: "engine", args: { holder: "Mira" } });
  expect(ask!.id).toMatch(/^[A-Za-z0-9_-]+$/);
  expect(await s.harness.approvals.answer(request("t1").scope.user, ask!.id, { go: true })).toEqual({ answered: true });
  expect((await turn).outcome.status).toBe("released");
  expect(ran).toEqual([{ tool: "ledger_open" }]);
  expect(port.settledWith).toEqual([[ask!.id, { answered: { go: true } }]]);
  // A session kept in a database still knows the question, answered; one in memory keeps nothing once its turn has ended, so nothing knows it.
  expect(await s.harness.approvals.answer(request("t1").scope.user, ask!.id, { go: false })).toEqual({ answered: false, why: s.env.durable !== undefined ? "settled" : "unknown" });
  expect(await s.harness.approvals.answer(request("t1").scope.user, "bm90aGluZw", { go: true })).toEqual({ answered: false, why: "unknown" });
});

test("a question the host failed to keep never appears as an outstanding approval", async () => {
  const port = host({ engine: "confirm" });
  port.asked = async () => { throw new Error("Fixture storage failed."); };
  const ran: { tool: string }[] = [];
  const s = (open = await stage({ files: { ".agents/lead.md": LEAD }, approvals: port, tools: tools(ran), answers: [OPEN_LEDGER, REPLY] }));
  await s.turn(request("t1", { lead: "lead" }));
  expect(s.trace.of("tool_ended").find((record) => record.event.callId === "w-1")?.event.refused).toMatchObject({ by: "unasked" });
  expect(s.trace.of("approval_asked")).toEqual([]);
  expect(s.trace.of("approval_answered")).toEqual([]);
  expect(ran).toEqual([]);
});

test("a stop while the call waits: the host is told the question was taken down, stopped, and a word after it finds it settled", async () => {
  const port = host({ engine: "confirm" });
  const s = (open = await stage({ files: { ".agents/lead.md": LEAD }, approvals: port, tools: tools([]), answers: [OPEN_LEDGER, REPLY] }));
  const stop = new AbortController();
  const turn = s.turn(request("t1", { lead: "lead" }), undefined, stop.signal);
  await s.trace.seen((record) => record.event.kind === "approval_asked");
  stop.abort();
  await turn;
  // The call's own end takes it down, which may come after the turn's.
  await port.firstSettled;
  const [ask] = port.told;
  expect(port.settledWith).toEqual([[ask!.id, { takenDown: "stopped" }]]);
  expect((await s.harness.approvals.answer(request("t1").scope.user, ask!.id, { go: true })).answered).toBe(false);
});

test("a tool that gives its lanes, Auto, Never and Confirm declined with a reason: the Confirm lane alone is asked, with its own arguments; the tool runs once, given each lane's outcome, and its end lists them in order; nothing is refused", async () => {
  const ran: { tool: string; permissions?: Readonly<Record<string, CallPermission>> }[] = [];
  const port = host({ a: "auto", b: "never", c: "confirm" }, () => ({ go: false, reason: "Not the lights." }));
  const lanes = async (): Promise<readonly CallLane[]> => [
    { lane: "a", args: { berths: 2 } },
    { lane: "b", args: { tolls: 3 } },
    { lane: "c", args: { lights: 4 } },
  ];
  const s = (open = await stage({ files: { ".agents/lead.md": LEAD }, approvals: port, tools: tools(ran, lanes), answers: [{ pieces: [{ call: "harbour_write", args: { berths: 2, tolls: 3, lights: 4 }, id: "h-1" }] }, REPLY] }));
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  expect(port.told.map((ask) => [ask.lane, ask.args])).toEqual([["c", { lights: 4 }]]);
  const permissions: Record<string, CallPermission> = { a: { lane: "a", setting: "auto" }, b: { lane: "b", setting: "never" }, c: { lane: "c", setting: "confirm", answer: { go: false, reason: "Not the lights." } } };
  expect(ran).toEqual([{ tool: "harbour_write", permissions }]);
  const ended = s.trace.of("tool_ended").find((record) => record.event.callId === "h-1")?.event;
  expect(ended?.permissions).toEqual([permissions.a, permissions.b, permissions.c]);
  expect(ended?.refused).toBeUndefined();
});

test("a tool's lanes, and each lane's setting, are asked once per call, though the call wakes while its Confirm lane waits; the host is told the question once in the process", async () => {
  const ran: { tool: string; permissions?: Readonly<Record<string, CallPermission>> }[] = [];
  const port = host({ c: "confirm" });
  let asked = 0;
  let settings = 0;
  const permission = port.permission;
  port.permission = (scope, lane) => ((settings += 1), permission(scope, lane));
  const lanes = async (): Promise<readonly CallLane[]> => (asked += 1, [{ lane: "c", args: { lights: 4 } }]);
  // The tool calls out, so the gate asks the host's switches of it at every pass: how many passes the call had.
  let passes = 0;
  const switches = { state: async () => ((passes += 1), "on" as const) };
  const harbour = { ...tools(ran, lanes).harbour_write!, switchable: { kind: "command-tool" as const, name: "harbour", target: "harbour --write" } };
  const helped = gate();
  const s = (open = await stage({
    files: { ".agents/lead.md": LEAD, ".agents/helper.md": HELPER },
    approvals: port,
    switches,
    tools: { ...tools(ran, lanes), harbour_write: harbour },
    answers: [
      { pieces: [{ call: "harbour_write", args: { lights: 4 }, id: "h-1" }, { call: "delegate", args: { agent: "helper", brief: "Fixture brief: look at the lights." }, id: "d-1" }] },
      // The helper's agent begins its work while the write waits, which changes what the seat has installed: the waiting call wakes, and is asked about again.
      async () => (helped.open(), { pieces: [{ text: "Fixture: the lights are lit." }] }),
      REPLY,
    ],
  }));
  const turn = s.turn(request("t1", { lead: "lead" }));
  await helped.opened;
  await s.trace.seen((record) => record.event.kind === "tool_ended" && record.event.callId === "d-1");
  await s.clock.idle();
  expect(ran).toEqual([]);
  // The call woke while it waited, and the host was told its question once.
  expect(passes).toBeGreaterThan(1);
  expect(port.told).toHaveLength(1);
  expect(await s.harness.approvals.answer(request("t1").scope.user, port.told[0]!.id, { go: true })).toEqual({ answered: true });
  expect((await turn).outcome.status).toBe("released");
  expect(asked).toBe(1);
  expect(settings).toBe(1);
  expect(ran).toEqual([{ tool: "harbour_write", permissions: { c: { lane: "c", setting: "confirm", answer: { go: true } } } }]);
  expect(s.trace.of("approval_asked")).toHaveLength(1);
});

test("a tool whose lanes are none: it runs at once, given no permissions, asked nothing", async () => {
  const ran: { tool: string; permissions?: Readonly<Record<string, CallPermission>> }[] = [];
  const port = host({ harbour: "confirm" });
  const s = (open = await stage({ files: { ".agents/lead.md": LEAD }, approvals: port, tools: tools(ran, async () => []), answers: [{ pieces: [{ call: "harbour_write", args: {}, id: "h-1" }] }, REPLY] }));
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  expect(ran).toEqual([{ tool: "harbour_write", permissions: {} }]);
  expect(port.told).toEqual([]);
});

test("a tool whose lanes throw: the call is answered as failed, refused as not asked, and its tool never runs", async () => {
  const ran: { tool: string }[] = [];
  const port = host({ harbour: "confirm" });
  const s = (open = await stage({
    files: { ".agents/lead.md": LEAD },
    approvals: port,
    tools: tools(ran, async () => {
      throw new Error("Fixture: the books are locked.");
    }),
    answers: [{ pieces: [{ call: "harbour_write", args: {}, id: "h-1" }] }, REPLY],
  }));
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  expect(ran).toEqual([]);
  expect(answerTo(s, "h-1")).toBe(await line(s, "failed", { tool: "harbour_write" }));
  expect(s.trace.of("tool_ended").find((record) => record.event.callId === "h-1")?.event.refused).toMatchObject({ by: "unasked" });
});

test("a tool without lanes on a lane set to Never: refused in the file's words, as ever", async () => {
  const ran: { tool: string }[] = [];
  const s = (open = await stage({ files: { ".agents/lead.md": LEAD }, approvals: host({ engine: "never" }), tools: tools(ran), answers: [OPEN_LEDGER, REPLY] }));
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  expect(ran).toEqual([]);
  expect(answerTo(s, "w-1")).toBe(await line(s, "never", { tool: "ledger_open", lane: "engine" }));
});

for (const to of ["auto", "never"] as const) {
  test(`a lane switched to ${to === "auto" ? "Auto" : "Never"} while its question waits changes nothing for that question: his word answers it, the call goes as he said, and the host is told it answered with his word`, async () => {
    const ran: { tool: string }[] = [];
    const lanes: Record<string, LanePermission> = { engine: "confirm" };
    const port = host(lanes);
    const s = (open = await stage({ files: { ".agents/lead.md": LEAD }, approvals: port, tools: tools(ran), answers: [OPEN_LEDGER, REPLY] }));
    const turn = s.turn(request("t1", { lead: "lead" }));
    await s.trace.seen((record) => record.event.kind === "approval_asked");
    lanes["engine"] = to;
    const [ask] = port.told;
    expect(await s.harness.approvals.answer(request("t1").scope.user, ask!.id, { go: true })).toEqual({ answered: true });
    expect((await turn).outcome.status).toBe("released");
    expect(ran).toEqual([{ tool: "ledger_open" }]);
    expect(port.settledWith).toEqual([[ask!.id, { answered: { go: true } }]]);
    expect(s.trace.of("tool_ended").find((record) => record.event.callId === "w-1")?.event.permission).toEqual({ lane: "engine", setting: "confirm", answer: { go: true } });
  });
}

test("a tool whose lanes name one lane twice: the call is answered as failed, refused as not asked, its tool never runs, and nothing is asked", async () => {
  const ran: { tool: string }[] = [];
  const port = host({ c: "confirm" });
  const twice = async (): Promise<readonly CallLane[]> => [
    { lane: "c", args: { lights: 1 } },
    { lane: "c", args: { lights: 2 } },
  ];
  const s = (open = await stage({ files: { ".agents/lead.md": LEAD }, approvals: port, tools: tools(ran, twice), answers: [{ pieces: [{ call: "harbour_write", args: {}, id: "h-1" }] }, REPLY] }));
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  expect(ran).toEqual([]);
  expect(port.told).toEqual([]);
  expect(answerTo(s, "h-1")).toBe(await line(s, "failed", { tool: "harbour_write" }));
  expect(s.trace.of("tool_ended").find((record) => record.event.callId === "h-1")?.event.refused).toMatchObject({ by: "unasked" });
});
