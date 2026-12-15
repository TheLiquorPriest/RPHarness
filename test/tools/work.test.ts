// §5.delegation. Registry boundaries on the existing search bench and Pi seat.
// These callbacks assert the typed handoff, without running a second coordinator.
import { defineSignal, type Tx } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { expect, test } from "bun:test";
import type { Command, Join, JsonObject, Receipt, Ref, ToolAdmission } from "../../src/contract";
import { Scripts } from "../../src/harness/scripts";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";
import type { LoopTool, LoopToolCtx, LoopToolResult } from "../../src/loop/types";
import { codemodeTool } from "../../src/tools/codemode";
import { Registry } from "../../src/tools/registry";
import { toolSearch, toolUse } from "../../src/tools/search";
import { parkedWork, WORK_TOOLS, workTools, type Handle, type WorkBinding, type WorkCall, type WorkToolDeps } from "../../src/tools/work";
import { rigAgent, user } from "../loop/support";
import { AUTHOR, bench, ctxOf, standIn, textOf } from "./search/support";

const joined = defineSignal({ name: "fixture.join", version: 1, schema: obj({ rev: str() }) });
const texts = new Map(WORK_TOOLS.map(name => [name, { description: name, arguments: { assignment: "A" } }]));
const path = { space: "room", branch: "draft", epoch: "one" };
const ref = (id: string): Ref => ({ space: path.space, kind: "fixture", id, digest: "private", rev: "one" });
const unused = (): never => { throw new Error("unused"); };
const target = { assignment: "a", rev: "r" };

function admit(ctx: LoopToolCtx): LoopToolCtx & { admission: ToolAdmission } {
  const run = ctx.scope.chat === undefined ? { ...ctx.scope, chat: undefined } : ctx.scope;
  return { ...ctx, admission: {
    scope: { ...run, principal: "caller", grant: ref("access"), generation: "g", host: "local", path },
    work: { assignment: "root", attempt: "first", run: ctx.run, job: ctx.agent.job },
    parent: ctx.pi?.api.parent?.callId, invocation: "step", op: "admitted",
    basis: { scope: path, sources: [], contracts: [], reads: [] }, approvals: [], fences: [], intents: [],
  } };
}

function registry(setup: (b: WorkBinding, call: WorkCall) => void) {
  const handles = new Map<string, Handle>();
  const deps: WorkToolDeps = {
    texts, host: "local", joined, limits: { scan: 4, rows: 2, bytes: 8192, inputBytes: 1024 },
    words: async () => key => key, refusal: () => undefined,
    bind: async call => {
      const b: WorkBinding = {
        authorize: async () => ({ kind: "observe" }),
        service: {
          work: { read: unused, list: unused, events: unused, check: unused, details: unused, result: unused },
          inTransaction: unused, continuation: unused, messageDetail: unused, pieceDetail: unused,
        },
        seal(value) {
          const key = "h" + handles.size;
          handles.set(key, value);
          return key;
        },
        open: key => handles.get(key),
        inspect: unused, steer: unused, answer: unused, transfer: unused, cut: unused,
      };
      setup(b, call);
      return b;
    },
  };
  return new Registry(workTools(deps), []);
}

test("preview, discovery, family exclusions and closed arguments", async () => {
  const preview = new Registry(workTools({ texts }), []);
  const tools = preview.all();
  expect(tools).toHaveLength(12);
  expect(tools.filter(t => t.tier === "read").map(t => t.name)).toEqual(["work_list", "work_read", "work_result"]);
  expect(tools.every(t => t.family === "work" && t.parameters.additionalProperties === false)).toBeTrue();
  expect((await tools[0].run({}, ctxOf())).error).toBeTrue();
  const b = await bench();
  try {
    const visible = b.deps(standIn(tools));
    expect((await toolSearch(visible).run({ words: "work_steer", limit: 1 }, ctxOf())).details).toMatchObject({ found: ["work_steer"] });
    const hidden = b.deps(standIn(tools, { outOfReach: ["work"] }));
    expect((await toolSearch(hidden).run({ words: "work_steer" }, ctxOf())).details).toMatchObject({ found: [] });
    expect(await toolUse(hidden).found?.({ name: "work_wait" }, AUTHOR, ctxOf().scope)).toBeUndefined();
    expect((await toolUse(visible).found?.({ name: "work_wait" }, AUTHOR, ctxOf().scope))?.name).toBe("work_wait");
  } finally { await b.close(); }
  let bound = 0;
  const reg = registry(() => { bound++; });
  for (const [name, args] of [
    ["work_list", { session: "other" }], ["work_read", { ...target, grant: {} }],
    ["work_answer", { ...target, piece: "p", question: { ...ref("q") }, text: "x" }],
    ["work_steer", { ...target, piece: "p", recipient: "other", text: "x" }],
    ["work_cancel", { ...target, target: "assignment", op: "bogus" }],
    ["work_wait", { ...target, kind: "named", pieces: ["p", "p"] }],
    ["work_watch", { ...target, mode: "wake", changes: ["partial"], recipient: "other" }],
    ["work_result", { result: "h", from: -1, to: 3 }],
  ] satisfies [string, JsonObject][]) {
    expect(textOf(await reg.hold([name]).tools[0].run(args, admit(ctxOf())))).toBe("invalid");
  }
  expect(bound).toBe(0);
});

test("admission pins caller, role, path and attempt, with a fresh check before returning any material", async () => {
  const checks: string[] = [];
  const tool = registry((b, call) => {
    b.authorize = async phase => {
      checks.push(phase);
      if (phase === "return" && call.callId === "stale") return;
      return { kind: "observe" };
    };
    b.service.work.list = async (s, q) => ({
      generation: s.generation, scope: s.path, epoch: s.path.epoch, asOf: "rev", sourceStore: "private",
      high: "2", oldest: "1", through: "1", watermark: "2", gaps: [], more: true, next: "private",
      items: [{ ...target, status: "active" as const, origin: { root: ref("private") } }].slice(0, q.limit),
    });
  }).hold(["work_list"]).tools[0];
  const ctx = admit(ctxOf());
  for (const denied of [ctxOf(), { ...ctx, run: "another" }, { ...ctx, scope: { ...ctx.scope, session: "another" } },
    { ...ctx, agent: { ...ctx.agent, job: "another" } }, { ...ctx, admission: { ...ctx.admission, parent: "another" } }])
    expect(textOf(await tool.run({}, denied))).toBe("forbidden");
  expect(checks).toBeEmpty();
  const page = await tool.run({ limit: 99 }, ctx);
  expect(page.data).toMatchObject({ items: [{ ...target, status: "active" }], next: "h0" });
  expect(JSON.stringify(page)).not.toContain("private");
  expect(textOf(await tool.run({}, admit(ctxOf("stale"))))).toBe("forbidden");
  expect(checks).toEqual(["admit", "return", "admit", "return"]);
  expect(textOf(await tool.run({ cursor: "private" }, ctx))).toBe("invalid");
});

async function scripted(name: string, args: JsonObject, reg: Registry, nested = false) {
  const results: LoopToolResult[] = [];
  const [held] = reg.hold([name]).tools;
  const tools: LoopTool[] = [{
    ...held, run: async (args, ctx) => {
      const result = await held.run(args, admit(ctx));
      results.push(result);
      return result;
    },
  }];
  const b = nested ? await bench() : undefined;
  const scripts = new Scripts();
  try {
    if (b) tools.push(codemodeTool({
      scripts, guidance: b.guidance, text: undefined, terms: DEFAULT_SETTINGS.codemode,
      searchHits: DEFAULT_SETTINGS.searchHits, ratioOf: () => DEFAULT_SETTINGS.tokens.charsPerToken, models: {},
    }));
    const call = nested ? { call: "codemode", args: { code: `await tools.${name}(${JSON.stringify(args)});` } } : { call: name, args };
    const { runner } = await rigAgent(AUTHOR, [
      { pieces: [{ ...call, id: "model-call" }] }, { pieces: [{ text: "X" }] },
    ], { tools });
    await runner.start({ messages: [user("X")] }).done;
    return results;
  } finally {
    await scripts.close();
    await b?.close();
  }
}

test("a range keeps its exact attempt, version, source and provisional status", async () => {
  const work = { assignment: "a", piece: "p", attempt: "first", session: "private" };
  const result = ref("private");
  const tool = registry((b, call) => {
    b.open = key => key === "token" ? { kind: "result", target: { work, result, provisional: true } } : undefined;
    b.service.work.result = async (scope, target, range) => ({
      ...target, work: call.callId === "changed" ? { ...work, attempt: "next" } : work,
      provisional: true, generation: scope.generation, scope: scope.path, epoch: path.epoch,
      field: "result", revision: result.rev, from: range.from, to: 3, next: 3, cursor: "private", text: "abc", missing: [],
    });
  }).hold(["work_result"]).tools[0];
  const args = { result: "token", from: 0, to: 6 };
  const first = await tool.run(args, admit(ctxOf()));
  expect(textOf(first)).toBe("partial");
  expect(first.data).toMatchObject({ text: "abc", provisional: true, next: 3, cursor: "h0", attempt: "first" });
  expect(JSON.stringify(first.data)).not.toContain("private");
  expect(first.sources?.[0]?.source).toEqual(result);
  const changed = await tool.run(args, admit(ctxOf("changed")));
  expect(textOf(changed)).toBe("unavailable");
  expect(changed.sources).toBeUndefined();
  expect(textOf(await tool.run({ ...args, result: "other" }, admit(ctxOf())))).toBe("forbidden");
});

test("direct and Code Mode calls recheck the live grant inside the writer before touching any material", async () => {
  for (const nested of [false, true]) {
    const phases: string[] = [];
    let parent: string | undefined;
    const reg = registry((b, call) => {
      parent = call.parent?.key;
      b.authorize = async (phase, tx) => {
        phases.push(phase);
        if (tx) return;
        return { kind: "supervise" };
      };
    });
    const [answer] = await scripted("work_steer", { ...target, piece: "p", text: "x", urgent: true }, reg, nested);
    expect(textOf(answer)).toBe("forbidden");
    expect(!!parent).toBe(nested);
    expect(phases).toEqual(["admit", "write"]);
  }
});

test("an observer and a changed owner mandate cannot admit a decision", async () => {
  for (const observer of [true, false]) {
    const phases: string[] = [];
    const reg = registry(b => {
      b.authorize = async phase => {
        phases.push(phase);
        return observer ? { kind: "observe" } : { kind: "control", intent: ref(phase) };
      };
    });
    const [answer] = await scripted("work_answer", { ...target, piece: "p", question: "q", text: "x" }, reg);
    expect(textOf(answer)).toBe("forbidden");
    expect(phases).toEqual(observer ? ["admit"] : ["admit", "write"]);
  }
});

for (const outcome of ["urgent", "revoked", "wrong-rev", "wrong-proof"] as const)
test("Pi retains an early signal and ends one continuation without rejoining: " + outcome, async () => {
  const receipt: Receipt = { op: "admitted", seq: "2", attempt: "first", state: "committed",
    index: 0, changes: [], prior: [], resultRefs: [] };
  const join: Join = { ...target, id: "wait", checkpoint: "step", generation: "g", detail: ref("detail"),
    caller: { assignment: "root", attempt: "first" }, state: "waiting", selector: "any", watermark: "2", ready: 0, pending: 1 };
  const commands: (Command & { same: boolean; selector: string })[] = [];
  let task: WorkCall["task"];
  let writer: Tx | undefined;
  let reads = 0;
  const reg = registry((b, call) => {
    task = call.task;
    if (call.resuming && outcome === "wrong-proof") b.open = () => undefined;
    b.authorize = async (_, tx) => {
      writer = tx;
      const kind = call.resuming && outcome !== "urgent" ? "continuation" : "supervise";
      return { kind, waiter: { task: call.task!, checkpoint: "step" } };
    };
    b.service.inTransaction = tx => ({ writes: {
      cancel: unused, subscribe: unused, unsubscribe: unused, steer: unused, answer: unused,
      transfer: unused, retry: unused, resume: unused, detach: unused,
      join: async (_s, cmd, selector) => {
        commands.push({ same: writer === tx, ...cmd, selector: selector.kind });
        await tx.signal(call.task!, joined, join.id, { rev: outcome === "wrong-rev" ? "other" : "next" });
        return { ok: true, join, receipt };
      },
    } });
    b.service.continuation = async tx => {
      if (writer !== tx) return unused();
      if (!reads++) return join;
      if (outcome !== "urgent") return { rev: "next", state: "interrupted", interrupt: "revoked" };
      return { ...join, rev: "next", state: "interrupted", interrupt: "urgent" };
    };
    b.service.work.read = async () => ({ unavailable: "unknown" });
  });
  const results = await scripted("work_wait", { ...target, kind: "any" }, reg);
  expect(results).toHaveLength(2);
  const [parked, answer] = results;
  expect(parked.park?.kind).toBe("sleep");
  expect(parkedWork(task!, parked.park?.checkpoint)).toMatchObject({ task, assignment: "a", join: "wait", invocation: "step" });
  expect(parkedWork(task!, { assignment: "a", join: "wait" })).toBeUndefined();
  expect(parked.content).toBeEmpty();
  if (outcome === "urgent") {
    expect(answer.data).toMatchObject({ join: { state: "interrupted", interrupt: "urgent" }, unavailable: "unknown" });
    expect(answer.receipts).toEqual([receipt]);
  } else {
    expect(answer.receipts).toBeUndefined();
    expect(answer.park).toBeUndefined();
    expect(answer.sources).toBeUndefined();
    if (outcome === "revoked") expect(answer.data).toEqual({ state: "interrupted", rev: "next", interrupt: "revoked" });
    else {
      expect(answer.error).toBeTrue();
      expect(answer.data).toEqual({});
    }
  }
  expect(JSON.stringify(answer.data)).not.toContain("private");
  expect(commands).toEqual([{ same: true, assignment: "a", expectedRev: "r", op: "admitted", selector: "any" }]);
  expect(reads).toBe(outcome === "wrong-proof" ? 1 : 2);
});
