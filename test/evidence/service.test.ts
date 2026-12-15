// §4.88, §5.delivery and §5.recovery. Invented inputs on the real Pi seat fixtures.
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectRequest, requestLaid } from "../../src/durable/context";
import { Seat } from "../../src/durable/seat";
import { memorySeat } from "../../src/testing/rig/seat";
import { createEvidence } from "../../src/evidence/service";
import { requestHooks, type RequestPlan } from "../../src/evidence/request";
import { readerInput } from "../../src/evidence/reader";
import type { FenceDecision } from "../../src/contract/contracts";
import { recoverTool, toolAdmission } from "../../src/evidence/tools";
import { digest, key, type EvidenceHost } from "../../src/evidence/storage";
import type { Basis, EffectIntent, Ref, TrustedChatScope } from "../../src/contract/evidence";
import type { WorkEvent } from "../../src/contract/work";
import type { LoopTool } from "../../src/loop/types";
import type { HostTool, ToolAdmission } from "../../src/contract/tools";
import { createFacts, rightState } from "../../src/files";
import { TurnGate } from "../../src/harness/gate";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";
import { RunTrace } from "../../src/loop/trace";
import { Registry } from "../../src/tools/registry";
import { FakeClock, scope, user, rigAgent, tool, said, TraceRecorder } from "../loop/support";
import { bench, ctxOf, SCOPE } from "../tools/search/support";

const options = { first: true, keyOf: () => undefined, notices: undefined, words: {} };
const text = "a🌿b水";
const ref = (id: string, value = text): Ref => ({ id, rev: "v1", kind: "part", digest: digest(value), space: "garden" });
const source = ref("gate");
const path = { space: source.space, branch: "east", epoch: "p1", attempt: "first" };
const actor: TrustedChatScope = { ...scope, path, host: "orchard", generation: "g1", principal: "keeper", grant: ref("grant") };
const work = { assignment: "a", attempt: "first" };
const basis: Basis = { scope: path, sources: [source], reads: [], contracts: [] };
const intent: EffectIntent = { op: "write", index: 0, kind: "change", actor: actor.principal, target: source.id, argsDigest: digest("leaf"), basis, origin: work };
const outcome = { state: "committed" as const, resultRefs: [source], changes: [source], prior: [] };

function fixture(seat: Seat) {
  let holds = 0;
  const host: EvidenceHost = {
    async hold() {
      holds++;
      return { seat, close: () => seat.close(), release: () => { holds--; }, letGo: async () => { holds--; } };
    },
    store: () => "local",
    cursorKey: crypto.getRandomValues(new Uint8Array(32)),
    allows: (s) => s.principal === actor.principal,
    current: () => true,
    confirms: () => true,
    limits: () => ({ bytes: 65536, rows: 12, scan: 256, chunk: 2 }),
    now: () => 1,
    lineage: (s) => [{ session: actor.session, author: actor.principal, incarnation: "one", path: s.path }],
    port: {
      async validate() { return { status: "current" }; },
      async resolve(_, refs) { return { status: "resolved", sources: refs.map((source) => ({ source, size: text.length, mode: "required", unit: "utf16" })) }; },
      async publish(_, event) { return { ...event, status: "recorded" }; },
    },
  };
  return { host, service: createEvidence(host), holds: () => holds };
}

test("immutable field slices preserve surrogate pairs, query authority and cancellation", async () => {
  const rig = await memorySeat();
  const { service, host, holds } = fixture(rig.seat);
  try {
    await service.commit(actor, (w) => w.field(source, "body", text));
    await expect(service.commit(actor, (w) => w.field(source, "body", "other"))).rejects.toThrow("conflict");
    const request = { from: 0, to: text.length, scan: 1 };
    const first = await service.api.range(actor, source, "body", request);
    expect(first).toMatchObject({ text: "a🌿", next: 3 });
    const rest = { ...request, scan: 3, from: first.next!, cursor: first.cursor! };
    expect((await service.api.range(actor, source, "body", rest)).text).toBe("b水");
    expect((await service.api.range(actor, source, "other", rest)).unavailable).toBe("stale");
    expect((await service.api.range({ ...actor, grant: ref("new") }, source, "body", rest)).unavailable).toBe("stale");
    expect((await service.api.range(actor, source, "body", { ...request, from: 2 })).unavailable).toBe("unknown");
    expect((await service.api.range(actor, source, "body", { ...request, signal: AbortSignal.abort() })).unavailable).toBe("cancelled");
    host.allows = (_, a) => a.action === "range" && a.field === "public";
    expect((await service.api.range(actor, source, "body", request)).unavailable).toBe("forbidden");
    expect((await service.api.refresh(actor, [source])).unavailable).toBe("forbidden");
    await expect(service.commit(actor, (w) => w.reserve(intent))).rejects.toThrow("forbidden");
    expect(holds()).toBe(0);
  } finally { await rig.close(); }
});

test("an empty query invalidates dependent summaries transitively before paging, never unrelated effects", async () => {
  const rig = await memorySeat();
  const { service } = fixture(rig.seat);
  const collection = ref("inventory");
  const derived = ref("summary");
  const later = ref("later");
  const empty: Basis = { ...basis, sources: [], reads: [{ query: ref("which"), collection, visibility: actor.grant, scope: path }] };
  const stale = { ...intent, basis: { ...basis, sources: [later] } };
  try {
    await service.commit(actor, async (w) => {
      await w.source(derived, empty);
      await w.source(later, { ...basis, sources: [derived] });
      await w.reserve(stale, source);
    });
    const first = await service.api.refresh(actor, [collection], { limit: 1 });
    expect(first.items).toEqual([{ source: collection, status: "held" }]);
    await expect(service.commit(actor, (w) => w.verify(stale.basis))).rejects.toThrow("stale");
    const page = await service.api.refresh(actor, [collection], { cursor: first.next });
    expect(page.items.map((item) => item.source.id)).toEqual(["summary", "later"]);
    const joined = await service.commit(actor, (w) => w.reserve(stale));
    expect(joined.created).toBe(false);
    await expect(service.commit(actor, (w) => w.finish(stale, joined.receipt.seq, outcome))).rejects.toThrow("stale");
    await service.verify(actor, basis);
    await expect(service.commit(actor, (w) => w.reserve({ ...stale, target: "another" }))).rejects.toThrow("conflict");
  } finally { await rig.close(); }
});

test("notes belong to the original source and visible reader lineage, with sibling and changed digest isolation", async () => {
  const rig = await memorySeat();
  const { service, host } = fixture(rig.seat);
  try {
    const item = { author: actor.principal, session: actor.session, scope: path, source, note: ref("note") };
    await expect(service.commit(actor, w => w.note("keeper", item, text, "other"))).rejects.toThrow("conflict");
    const through = await service.commit(actor, (w) => w.note("keeper", item, text, text));
    const later = { ...item, note: ref("after") };
    await service.commit(actor, (w) => w.note("keeper", later, text, text));
    const visible = await service.notes(actor, "keeper", [source], {});
    expect(visible.items).toEqual([later]);
    await service.commit(actor, w => w.note("keeper", { ...item, source: ref("other"), note: ref("elsewhere") }, text, text));
    expect((await service.notes(actor, "keeper", [source], {})).asOf).toBe(visible.asOf);
    expect(visible.asOf).not.toBe(through);
    const sibling = { ...actor, path: { ...path, branch: "west" } };
    expect((await service.notes(sibling, "keeper", [source], {})).items).toEqual([]);
    const parents = host.lineage(actor, "keeper");
    host.lineage = () => [...parents];
    expect((await service.notes(sibling, "keeper", [source], {})).unavailable).toBe("unknown");
    host.lineage = () => [{ ...parents[0]!, through }];
    expect((await service.notes(sibling, "keeper", [source, ref("gate", "changed"), ref("else")], {})).items).toEqual([item]);
    expect((await service.notes(actor, "reader", [source], {})).items).toEqual([]);
    await service.api.refresh(actor, [source]);
    expect((await service.notes(actor, "keeper", [source], {})).items).toEqual([]);
  } finally { await rig.close(); }
});

test("SQLite reopen after lost publish ack rejoins exactly one intake and returns the reversed receipt", async () => {
  const dir = await mkdtemp(join(tmpdir(), "evidence-"));
  const open = () => Seat.open({ file: join(dir, "fixture.db"), restartLimit: 3, progressMs: 0, persistWithinMs: 0, report: () => undefined });
  let seat = await open();
  try {
    const f = fixture(seat);
    const saved = await f.service.commit(actor, async (w) => {
      const reserved = await w.reserve(intent, source);
      await w.field(source, "body", text);
      return w.finish(intent, reserved.receipt.seq, outcome);
    });
    let count = 0;
    const sent: WorkEvent[] = [];
    f.host.port.publish = async (s, event) => {
      sent.push(event);
      await f.service.commit(s, (w) => w.receive(event, async () => { count++; }));
      throw new Error("interrupted");
    };
    await expect(f.service.flush(actor)).rejects.toThrow("interrupted");
    expect(f.holds()).toBe(0);
    await seat.close();
    seat = await open();
    const { service, host } = fixture(seat);
    host.port.publish = async (s, event) => {
      sent.push(event);
      return service.commit(s, (w) => w.receive(event, async () => { count++; }));
    };
    expect(await service.flush(actor)).toBe(1);
    expect(sent[1]).toEqual(sent[0]);
    expect(count).toBe(1);
    expect(await service.flush(actor)).toBe(0);
    expect((await service.api.range(actor, source, "body", { from: 0, to: text.length })).text).toBe(text);
    await expect(service.commit(actor, (w) => w.receive({ ...sent[0]!, id: "changed" }, async () => {}))).rejects.toThrow("conflict");
    host.confirms = (_, proof) => !("event" in proof);
    await expect(service.commit(actor, w => w.receive({ ...sent[0]!, sourceStore: "unverified" }, async () => {}))).rejects.toThrow("forbidden");
    await expect(service.commit(actor, w => w.receive({ ...sent[0]!, audience: ["other"] }, async () => {}))).rejects.toThrow("conflict");
    await expect(service.commit(actor, w => w.receive({ ...sent[0]!, seq: "-1" }, async () => {}))).rejects.toThrow("conflict");
    const reversed = await service.commit(actor, (w) => w.finish(intent, saved.seq, { ...outcome, state: "reversed" }));
    expect(await service.commit(actor, (w) => w.finish(intent, saved.seq, { ...outcome, state: "reversed" }))).toEqual(reversed);
    await expect(service.commit(actor, (w) => w.finish(intent, saved.seq, outcome))).rejects.toThrow("conflict");
    expect((await service.commit(actor, (w) => w.reserve(intent))).receipt.state).toBe("reversed");
    expect((await service.commit(actor, (w) => w.reserve({ ...intent, op: "another" }, source))).created).toBe(true);
  } finally {
    await seat.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("the Pi request, transformed payload and transport have distinct coverage for each attempt and recipient", async () => {
  const { seat, close } = await memorySeat();
  const { service, host, holds } = fixture(seat);
  try {
    const id = await seat.conversation("reader", seat.own);
    const conversation = (await seat.harness.conversation(id, seat.own))!;
    const entry = await conversation.commit((tx) => tx.appendEntry(id, { kind: "rph.input", model: [user(text)] }), seat.own);
    const view = await conversation.context(seat.own);
    const span = { from: 0, to: text.length };
    const part = {
      id: "first",
      material: { source, size: text.length, unit: "utf16" as const, mode: "required" as const },
      position: { entry: Number(entry.id), message: 0, part: "body", block: 0, span, form: "whole" as const, digest: source.digest },
      wire: { path: ["messages", 0, "content"], span },
    };
    await service.commit(actor, (w) => w.part(id, entry.id, "body", part.material, text));
    const plan: RequestPlan = {
      projection: projectRequest(view, options), work, request: "request", conversation: id, recipient: "reader", basis, parts: [part],
    };
    const begin = requestHooks(service, actor, async () => plan);
    const input = { call: 1, messages: view.messages, fallback: false };
    const evidence = await begin(input);
    const messages = input.messages;
    await expect(begin(input)).rejects.toThrow("uncertain");
    const query = { work, recipient: "reader", request: "request" };
    await evidence.payload({ messages });
    expect((await service.api.coverage(actor, query)).items.map((r) => r.status)).toEqual(["offered", "admitted", "request-visible"]);
    const body = JSON.stringify({ messages });
    await evidence.check(body);
    await evidence.transport(body);
    await evidence.response();
    const first = await service.api.coverage(actor, { ...query, limit: 2 });
    const last = await service.api.coverage(actor, { ...query, cursor: first.next });
    expect(last.items.map((r) => r.status)).toEqual(["request-visible", "transport", "response"]);
    expect(last.items[2]!.acknowledgedSeq).toBeUndefined();
    expect(last.items[1]!.span).toEqual({ ...span, part: "body", digest: source.digest });
    expect((await service.api.coverage(actor, { ...query, recipient: "editor" })).unavailable).toBe("unknown");
    expect((await service.api.coverage(actor, { ...query, request: "other", cursor: first.next })).unavailable).toBe("stale");
    const retry = await evidence.repeat();
    await expect(retry.payload({ messages: [] })).rejects.toThrow("unknown");
    const opaque = await evidence.repeat();
    await opaque.payload({ messages });
    await expect(opaque.check()).rejects.toThrow("unknown");
    const optional = { ...part, material: { ...part.material, mode: "reference" as const } };
    const alternate = await requestHooks(service, actor, async () => ({ ...plan, request: "optional", parts: [optional] }))(input);
    await alternate.payload({ messages: [] });
    await alternate.check();
    await alternate.transport(undefined);
    const tail = await service.api.coverage(actor, { ...query, request: "optional" });
    expect(tail.items.at(-1)).toMatchObject({ form: "unknown", status: "transport" });
    expect(tail.items.at(-1)?.span).toBeUndefined();
    expect(tail.items.at(-1)?.sentSeq).toBeUndefined();
    const unbound = { ...part, position: { ...part.position, part: "unproven" } };
    await expect(requestHooks(service, actor, async () => ({ ...plan, request: "legacy", parts: [unbound] }))(input)).rejects.toThrow("unknown");
    const legacy = await service.api.coverage(actor, { ...query, request: "legacy" });
    expect(legacy.items.map((r) => r.status)).toEqual(["offered", "unknown"]);
    expect(legacy.items.at(-1)?.visibleSeq).toBeUndefined();
    await conversation.commit((tx) => tx.appendEntry(id, { kind: "rph.input", model: [user("Steer.")] }), seat.own);
    await expect(retry.check()).rejects.toThrow("stale");
    await service.api.refresh(actor, [source]);
    await expect(service.verify(actor, basis)).rejects.toThrow("stale");
    host.port.resolve = async () => ({ status: "forbidden" });
    const filtered = await service.api.coverage(actor, { ...query, scan: 1 });
    expect(filtered).toMatchObject({ items: [], more: true, through: "1" });
    expect(holds()).toBe(0);
  } finally { await close(); }
});

test("a real Pi tool task persists the operation before dispatch and keeps host metadata out of traces", async () => {
  const rig = await memorySeat({ progressMs: 0, persistWithinMs: 0 });
  const { service, host } = fixture(rig.seat);
  const id = await rig.seat.conversation("writer", rig.seat.own);
  const conversation = (await rig.seat.harness.conversation(id, rig.seat.own))!;
  let decision: FenceDecision | undefined;
  host.decide = async (_, fence, committed, tx) => {
    expect(fence.pinned).toEqual([source]);
    expect(tx).toBeDefined();
    decision = committed;
  };
  const admit = toolAdmission(service, actor, {
    async plan() { return { basis, work, approvals: [], units: [{ kind: "change", action: "change", bindingRev: "one", target: source, resolved: {} }] }; },
    async prepare(s, intent, action) {
      const bindingRev = "one";
      const id = key(s, intent, action, bindingRev);
      const prior = await service.commit(s, w => w.reserve(intent));
      expect(prior.created).toBe(false);
      return { prepared: true, checks: [{ action, work, bindingRev, expected: [source], actual: [source], owner: null,
        fixers: [], source, missing: [], status: "satisfied", checkedAt: 1, fence: id }], fence: { id, action, bindingRev, scope: s.path, basis, grant: s.grant,
        op: intent.op, index: intent.index, pinned: [source] } };
    },
    async reconcile(_, intent, action, id) {
      expect(id).toBe(key(actor, intent, action, "one"));
      return decision!;
    },
    async replay() { throw new Error("unexpected"); },
  });
  let recorded = 0;
  let receiptCount = 0;
  try {
    const update = tool("update", async (_, ctx) => {
      const one = ctx.admission!.intents[0]!;
      const prior = await service.commit(actor, (w) => w.reserve(one));
      if (!prior.created && prior.receipt.state === "pending") recorded++;
      const receipt = await service.commit(actor, (w) => w.finish(one, prior.receipt.seq, outcome));
      const result = { ...said("Changed."), receipts: [receipt] };
      ctx.onUpdate(result);
      return result;
    }, { admission: { actions: ["change"], recovery: "receipt" } });
    const { runner, recorder, clock } = await rigAgent({ id: "writer", definition: "writer" }, [
      { pieces: [{ call: "update", id: "c1", args: {} }] }, { pieces: [{ text: "Done." }] },
    ], {
      loop: await rig.seat.loop(id, { fresh: true }, rig.seat.own), tools: [update],
      evidence: {
        begin: requestHooks(service, actor, async ({ call }) => ({
          projection: projectRequest(await conversation.context(rig.seat.own), options), request: String(call), conversation: id,
          basis, work, recipient: "writer", parts: [],
        })),
        admit,
        async result(_, result) { receiptCount += result.receipts?.length ?? 0; },
      },
    });
    expect((await clock.settle(runner.start({ messages: [user("Change.")] }).done)).status).toBe("done");
    expect(recorded).toBe(1);
    expect(receiptCount).toBe(1);
    expect(JSON.stringify(recorder.records)).not.toContain("receipts");
  } finally { await rig.close(); }
});

test("only an unambiguous host registration supplies a frozen action policy", async () => {
  const policy: NonNullable<HostTool["admission"]> = { actions: ["private-action"], recovery: "reconcile" };
  const plain: HostTool = { ...tool("update", async () => said("")), family: "fixture", tier: "write" };
  const registered = { ...plain, admission: policy };
  const registry = new Registry([], [registered], [{ ...registered, name: "other" }]);
  const [held, owner] = registry.hold(["update", "other"]).tools;
  expect(owner?.admission).toBeUndefined();
  expect(held?.admission).toEqual(policy);
  expect(held?.admission).not.toBe(policy);
  expect(held?.admission?.actions).not.toBe(policy.actions);
  expect(Object.isFrozen(held?.admission)).toBe(true);
  expect(Object.isFrozen(held?.admission?.actions)).toBe(true);
  await expect(held!.run({}, ctxOf())).rejects.toThrow("forbidden");
  policy.recovery = "receipt";
  expect(held?.admission?.recovery).toBe("reconcile");
  const repeated = { ...registered, admission: { ...policy, actions: ["a", "a"] } };
  const blank = { ...registered, admission: { ...policy, actions: [" "] } };
  for (const tools of [[plain, registered], [registered, plain], [registered, registered], [repeated], [blank]]) {
    const ambiguous = new Registry([], tools, [plain, { ...plain, name: "alias", formerly: ["update"] }]);
    expect(ambiguous.has("update")).toBe(false);
    expect(ambiguous.all().map(t => t.name)).toEqual(["alias"]);
  }
});

test("the live world gate and Pi admission use the registered policy and exact preview once", async () => {
  const b = await bench({
    ".agents/warden/agent.yml": 'description: "Fixture lead."\n',
    ".agents/warden/permissions.yml": 'records:\n  world: "merge"\n',
    ".agents/warden/tools.yml": 'tools:\n  update: "held"\n',
  });
  const rig = await memorySeat({ progressMs: 0, persistWithinMs: 0 });
  try {
    const bound = { ...actor, ...SCOPE };
    const { service } = fixture(rig.seat);
    const agent = { id: "warden", definition: "warden" };
    const scenario = { purpose: "review" };
    const definition = (await b.guidance.definition(agent.definition, scenario))!;
    const clock = new FakeClock(), recorder = new TraceRecorder();
    const trace = new RunTrace(recorder, SCOPE, "run-1", clock);
    const id = await rig.seat.conversation(agent.id, rig.seat.own);
    const conversation = (await rig.seat.harness.conversation(id, rig.seat.own))!;
    const actions = ["private-action"];
    const previews: unknown[] = [], asks: unknown[] = [], dispatched: unknown[] = [], planned: unknown[] = [];
    const calls: ToolAdmission[] = [];
    let replays = 0;
    const update: HostTool = {
      name: "update", family: "fixture", tier: "write", description: "",
      parameters: { type: "object", properties: { note: { type: "string" }, omitted: { type: "string" } } },
      right: "records.world", rightStates: ["merge"], admission: { actions, recovery: "receipt" },
      async lanes(args, ctx) {
        previews.push([ctx.callId, args, ctx.right, ctx.admission]);
        return [{ lane: "engine", args }];
      },
      async run(args, ctx) {
        const admission = ctx.admission!;
        calls.push(admission);
        dispatched.push([ctx.callId, args, ctx.right, ctx.permissions?.engine?.answer?.go]);
        const one = admission.intents[0]!;
        await service.commit(bound, async w => {
          const prior = await w.reserve(one);
          await w.finish(one, prior.receipt.seq, outcome);
        });
        return ctx.callId === "park" ? { content: [], park: { kind: "sleep" as const, until: 0 } } : said("");
      },
    };
    const hostTools = { all: async () => [update] };
    const registry = new Registry([], await hostTools.all());
    const { tools } = registry.opened(["update"], {
      update: { description: "", parameters: { type: "object", properties: { note: { type: "string" } } }, leftOut: ["omitted"] },
    }, async () => { throw new Error("unexpected"); });
    const gate = new TurnGate({
      scope: SCOPE, agent, clock, trace, files: b.host.files, log: b.host.log, hostTools,
      tools: new Map(registry.all().map(t => [t.name, t])),
      runAs: () => scenario, resolveRight: async tool => rightState(definition, tool.right!, { tool }),
      places: await b.host.files.places(SCOPE), words: b.notices, reader: false,
      rules: await b.guidance.ruleRun({ facts: createFacts(b.host.facts, () => ({})), patternTime: DEFAULT_SETTINGS.patternTime }),
      pictureTokens: DEFAULT_SETTINGS.tokens.pictureTokens, ratio: () => DEFAULT_SETTINGS.tokens.charsPerToken,
      reaches: name => registry.has(name), takes: async (_, arg) => arg === "note",
      approvals: {
        permission: async () => "confirm",
        asked: async (_, ask) => {
          asks.push([ask.callId, ask.args]);
          if (ask.callId === "changed") actions[0] = "private-replacement";
          return { go: true };
        },
        settled: async () => undefined,
      },
    });
    const ids = ["direct", "park", "changed"];
    const { runner, scripted } = await rigAgent(agent, [
      ...ids.map(id => ({ pieces: [{ call: "update", id, args: { note: id, omitted: "x" } }] })),
      { pieces: [{ text: "Done." }] },
    ], {
      clock, recorder, trace, gate, tools, loop: await rig.seat.loop(id, { fresh: true }, rig.seat.own),
      evidence: {
        begin: requestHooks(service, bound, async ({ call }) => ({
          projection: projectRequest(await conversation.context(rig.seat.own), options), request: String(call), conversation: id,
          basis, work, recipient: agent.id, parts: [],
        })),
        admit: toolAdmission(service, bound, {
          async plan({ tool, args, ctx }) {
            planned.push([ctx.callId, args, tool.admission]);
            return { basis, work, approvals: [], units: [{ action: "private-action", kind: "change", target: source, resolved: args }] };
          },
          async replay() { replays++; return said(""); },
        }),
      },
    });
    expect((await runner.start({ messages: [user("Change.")] }).done).status).toBe("done");
    expect(previews).toEqual(ids.map(id => [id, { note: id }, "merge", undefined]));
    expect(asks).toEqual(ids.map(id => [id, { note: id }]));
    expect(planned).toEqual(ids.slice(0, 2).map(id => [id, { note: id }, { actions: ["private-action"], recovery: "receipt" }]));
    expect(dispatched).toEqual(ids.slice(0, 2).map(id => [id, { note: id }, "merge", true]));
    expect(calls.map(call => call.intents[0]?.actor)).toEqual([actor.principal, actor.principal]);
    expect(new Set(calls.map(call => call.invocation)).size).toBe(2);
    expect(replays).toBe(0);
    expect(recorder.of("tool_ended").filter(r => r.event.refused?.by === "right").map(r => r.event.callId)).toEqual(["park", "changed"]);
    const visible = JSON.stringify([recorder.records, recorder.deltas, scripted.requests]);
    expect(visible).not.toContain("private-");
    expect(visible).not.toContain('"admission"');
    for (const call of calls) {
      expect(visible).not.toContain(call.op);
      expect(visible).not.toContain(call.invocation);
    }
    // Neither a stale registration nor a different handler may reuse the old context.
    const prior = { ...ctxOf("direct", agent), admission: calls[0] };
    await expect(tools[0]!.run({}, prior)).rejects.toThrow("forbidden");
    actions[0] = "private-action";
    update.run = async () => said("");
    await expect(tools[0]!.run({}, prior)).rejects.toThrow("forbidden");
    const seen: unknown[] = [];
    const [owner] = new Registry([], [], [{ ...update, run: async (_, ctx) => (seen.push(ctx.admission), said("")) }]).all();
    await owner!.run({}, prior);
    expect(seen).toEqual([undefined]);
  } finally {
    await rig.close();
    await b.close();
  }
});

test("a world grant withdrawn during Pi admission settles the reservation without dispatching the writer", async () => {
  const rig = await memorySeat({ progressMs: 0, persistWithinMs: 0 });
  const { service } = fixture(rig.seat);
  try {
    const id = await rig.seat.conversation("writer", rig.seat.own);
    const conversation = (await rig.seat.harness.conversation(id, rig.seat.own))!;
    const order: string[] = [];
    let current = true;
    const update = tool("update", async () => {
      order.push("run");
      return said("");
    }, { from: "host", tier: "write", right: "records.world", admission: { actions: ["change"], recovery: "receipt" } });
    const { runner, recorder, clock } = await rigAgent({ id: "writer", definition: "writer" }, [
      { pieces: [{ call: "update", id: "c1", args: {} }] }, { pieces: [{ text: "Done." }] },
    ], {
      loop: await rig.seat.loop(id, { fresh: true }, rig.seat.own), tools: [update],
      gate: {
        before: async () => ({ remind: [], right: "merge", recheck: async (_, ctx) => {
          order.push("check");
          return current && ctx.right === "merge";
        } }),
        after: async (_, result) => ({ result, remind: [] }),
      },
      evidence: {
        begin: requestHooks(service, actor, async ({ call }) => ({
          projection: projectRequest(await conversation.context(rig.seat.own), options), request: String(call), conversation: id,
          basis, work, recipient: "writer", parts: [],
        })),
        admit: toolAdmission(service, actor, {
          async plan() {
            order.push("plan");
            current = false;
            return { basis, work, approvals: [], units: [{ kind: "change", action: "change", target: source, resolved: {} }] };
          },
          async aborted() { order.push("aborted"); return true; },
          async replay() { throw new Error("unexpected"); },
        }),
      },
    });
    expect((await clock.settle(runner.start({ messages: [user("Change.")] }).done)).status).toBe("done");
    expect(order).toEqual(["check", "plan", "check", "aborted"]);
    expect(recorder.of("tool_ended")[0]?.event.refused).toEqual({ by: "right", right: "records.world" });
    expect(JSON.stringify(recorder.records)).not.toContain("receipts");
  } finally { await rig.close(); }
});

test("a stale source is held until a replacement commits with its Pi edit, and only a completed cut carries", async () => {
  const { seat, close } = await memorySeat();
  const { service } = fixture(seat);
  try {
    const id = await seat.conversation("reader", seat.own);
    const conversation = (await seat.harness.conversation(id, seat.own))!;
    const entry = await conversation.commit((tx) => tx.appendEntry(id, { kind: "rph.input", model: [user(text)] }), seat.own);
    const view = await conversation.context(seat.own);
    const laid = requestLaid(view, options);
    await service.commit(actor, (w) => w.part(id, entry.id, "body", { source, size: text.length, unit: "utf16", mode: "required" }, text));
    const next = { ...ref("gate", "New."), rev: "v2" };
    expect((await service.api.refresh(actor, [source])).items[0]?.status).toBe("held");
    await service.commit(actor, (w) => w.source(next, { ...basis, sources: [] }));
    await expect(service.commit(actor, (w) => w.replace(source, next, id, view, laid, 0, "Other."))).rejects.toThrow("unknown");
    await service.commit(actor, (w) => w.replace(source, next, id, view, laid, 0, "New."));
    const restored = (await conversation.context(seat.own)).messages;
    expect(restored).toHaveLength(1);
    expect(restored[0]).toMatchObject({ role: "user", content: "New.", timestamp: view.messages[0]!.timestamp });
    expect((await service.api.range(actor, next, "body", { from: 0, to: 4 })).text).toBe("New.");
    expect((await service.api.refresh(actor, [source])).items[0]?.status).toBe("replaced");
    await expect(service.verify(actor, basis)).rejects.toThrow("stale");
    const high = await service.commit(actor, (w) => w.high());
    const cut = { scope: path, prepare: "open", lead: "reader", high, windows: [], parts: [next],
      sessions: [{ key: "reader", incarnation: "one", conversation: id, entry: entry.id, inbox: "unread" }] };
    await expect(service.commit(actor, (w) => w.release({ ...cut, state: "prepared" }))).rejects.toThrow("stale");
    cut.sessions[0]!.entry = (await conversation.context(seat.own)).entries.at(-1)!.id;
    await service.commit(actor, (w) => w.release({ ...cut, state: "prepared" }));
    expect(await service.completeCut(actor, cut.prepare)).toBeUndefined();
    const complete = { ...cut, state: "complete" as const, completion: "closed" };
    await expect(service.commit(actor, (w) => w.release({ ...complete, high: "2" }))).rejects.toThrow("conflict");
    await service.commit(actor, (w) => w.release(complete));
    expect(await service.completeCut(actor, cut.prepare)).toEqual(complete);
    await service.api.refresh(actor, [next]);
    expect(await service.completeCut(actor, cut.prepare)).toBeUndefined();
  } finally { await close(); }
});

test("a reader sees inline or bounded indexed material, with no whole fallback on a miss or a withdrawal", async () => {
  const { seat, close } = await memorySeat();
  const { service } = fixture(seat);
  try {
    await service.commit(actor, (w) => w.field(source, "body", text));
    const input = [{ name: "leaf", text, material: { source, mode: "reference" as const, unit: "utf16" as const, size: text.length } }];
    const signal = new AbortController().signal;
    let inline = true;
    let end = 0;
    const select = readerInput(service, actor, {
      recipient: "reader", limits: () => ({ bytes: 2048, rows: 2, scan: 8 }), inline: () => inline,
      async search(_, refs) {
        expect(refs[0]).not.toHaveProperty("text");
        return {
          basis: { ...basis, reads: [{ query: ref("find"), scope: path, collection: ref("index"), visibility: actor.grant }] },
          hits: end ? [{ index: 0, field: "body", name: "excerpt", form: "range", from: 0, to: end }] : [],
        };
      },
    });
    expect(await select("q", input, signal)).toEqual(input);
    inline = false;
    expect(await select("q", input, signal)).toEqual([]);
    end = text.length;
    await expect(select("q", input, signal)).rejects.toThrow("forbidden");
    end = 3;
    expect((await select("q", input, signal))[0]?.text).toBe("a🌿");
    await service.api.refresh(actor, [ref("index")]);
    await expect(select("q", input, signal)).rejects.toThrow("stale");
  } finally { await close(); }
});

test("Pi gives direct, carried and program tool tasks separate parent, invocation and operation identities before execution", async () => {
  const rig = await memorySeat({ progressMs: 0, persistWithinMs: 0 });
  const { seat } = rig;
  const { service } = fixture(seat);
  try {
    const id = await seat.conversation("caller", seat.own);
    const conversation = (await seat.harness.conversation(id, seat.own))!;
    const seen = new Map<string, ToolAdmission>();
    const parents = new Map<string, ToolAdmission>();
    const external = tool("web_fetch", async (args, ctx) => {
      const note = (args as { note: string }).note;
      seen.set(note, ctx.admission!);
      const intent = ctx.admission!.intents[0]!;
      const receipt = await service.commit(actor, async (w) => {
        const prior = await w.reserve(intent);
        if (prior.created) throw new Error("late");
        return w.finish(intent, prior.receipt.seq, outcome);
      });
      const result = { ...said("private-output"), receipts: [receipt], details: { item: "private-detail" } };
      ctx.onUpdate(result);
      return result;
    });
    const policy = { actions: ["fetch"], recovery: "receipt" as const };
    const registry = new Registry([], [{ ...external, family: "fixture", tier: "external", admission: policy }]);
    const outside = registry.hold([external.name]).tools[0]!;
    const policies: HostTool["admission"][] = [];
    let carry: LoopTool["run"];
    const carrier: LoopTool = {
      ...tool("tool_use", async () => said("")), carrier: true,
      parameters: { type: "object", properties: { name: { type: "string" }, args: { type: "object", properties: { note: { type: "string" } } } } },
      async run(args, ctx) {
        parents.set("carrier", ctx.admission!);
        return carry(args, ctx);
      },
    };
    const program: LoopTool = {
      ...tool("codemode", async () => said("")), takesNoPlace: true,
      async run(_, ctx) {
        parents.set("program", ctx.admission!);
        const pi = ctx.pi!;
        const child = await pi.api.executeTool(outside.name, { note: "private-script" }, pi.context, { key: "c1" });
        return { ...said("private-summary"), ...(child.isError ? { error: true as const } : {}) };
      },
    };
    const results: number[] = [];
    const { runner, recorder, clock } = await rigAgent({ id: "caller", definition: "caller" }, [
      { pieces: [{ call: outside.name, id: "c1", args: { note: "private-direct" } }] },
      { pieces: [{ call: carrier.name, id: "c2", args: { name: outside.name, args: { note: "private-carried" } } }] },
      { pieces: [{ call: program.name, id: "c3", args: { note: "private-code" } }] },
      { pieces: [{ text: "Done." }] },
    ], {
      loop: await seat.loop(id, { fresh: true }, seat.own), tools: [outside, carrier, program],
      evidence: {
        begin: requestHooks(service, actor, async ({ call }) => ({
          projection: projectRequest(await conversation.context(seat.own), options), request: String(call),
          conversation: id, basis, work, recipient: "caller", parts: [],
        })),
        admit: toolAdmission(service, actor, {
          async plan({ tool, args }) {
            if (tool.name === outside.name) policies.push(tool.admission);
            return { work, basis, approvals: [ref("approval")], units: tool.name === outside.name
              ? [{ kind: "fetch", action: "fetch", target: source, resolved: { args, target: "private-target" } }] : [] };
          },
          async replay() { throw new Error("duplicate"); },
        }),
        async result(_, answer, visible) { if (answer.receipts) results.push(visible.length); },
      },
    });
    carry = (args, ctx) => runner.runAs(outside, (args as { args: { note: string } }).args, ctx);
    expect((await clock.settle(runner.start({ messages: [user("Start.")] }).done)).status).toBe("done");
    expect([...seen.keys()]).toEqual(["private-direct", "private-carried", "private-script"]);
    expect(policies).toEqual([policy, policy, policy]);
    expect(parents.size).toBe(2);
    const all = [...seen.values(), ...parents.values()];
    expect(new Set(all.map((a) => a.op)).size).toBe(5);
    expect(new Set(all.map((a) => a.invocation)).size).toBe(5);
    expect(seen.get("private-direct")?.parent).toBeUndefined();
    expect(seen.get("private-carried")?.parent).toBe(parents.get("carrier")!.invocation);
    expect(seen.get("private-script")?.parent).toBe(parents.get("program")!.invocation);
    expect(results).toEqual([1, 1, 0]);
    expect(JSON.stringify(recorder.records)).not.toContain("private-");
  } finally { await rig.close(); }
});

test("a late local parent extends existing reverse indexes and current predicate checks", async () => {
  const rig = await memorySeat();
  const { host, service } = fixture(rig.seat);
  const parent = ref("parent"), child = ref("child"), leaf = ref("child-of-child");
  const collection = ref("all"), read = { query: ref("empty"), visibility: ref("acl"), collection, scope: path };
  const of = (...sources: Ref[]): Basis => ({ ...basis, sources });
  try {
    await service.commit(actor, async w => {
      await w.source(child, of(parent));
      await w.source(leaf, of(child));
      await w.source(source, { ...of(), reads: [read] });
      await w.source(parent, of(source));
    });
    await service.verify(actor, of(leaf));
    host.current = (_, proof) => !proof.reads.length;
    await expect(service.verify(actor, of(leaf))).rejects.toThrow("stale");
    host.current = () => true;
    await expect(service.verify(actor, { ...basis, reads: [{ ...read, scope: { ...path, epoch: "other" } }] })).rejects.toThrow("stale");
    const result = await service.api.refresh(actor, [collection, source, collection]);
    expect(result.items.map(item => item.source.id).sort()).toEqual(["all", "child", "child-of-child", "gate", "parent"]);
    await expect(service.verify(actor, of(leaf))).rejects.toThrow("stale");
    for (const change of [{ epoch: "p2" }, { reality: "other" }, { attempt: "other" }]) {
      const sibling = { ...actor, path: { ...path, ...change } };
      await service.verify(sibling, { ...of(leaf), scope: sibling.path });
    }
    const limits = host.limits(actor);
    host.limits = () => ({ ...limits, scan: 7 });
    await expect(service.verify(actor, of(leaf))).rejects.toThrow("overloaded");
    const oversized = await service.api.coverage(actor, { work, recipient: "keeper", cursor: "0".repeat(limits.bytes + 1) });
    expect(oversized.unavailable).toBe("overloaded");
    host.lineage = () => Array.from({ length: 5 }, (_, n) => ({
      path, author: actor.principal, incarnation: String(n), session: actor.session, through: "0" as const,
    }));
    expect((await service.notes(actor, "keeper", [parent, leaf], {})).unavailable).toBe("overloaded");
  } finally { await rig.close(); }
});

test("receipts require the exact positional target and late retries cannot observe a different outcome", async () => {
  const rig = await memorySeat();
  const { host, service } = fixture(rig.seat);
  const target = { ...source, part: "span" };
  const result = { ...outcome, changes: [], resultRefs: [target] };
  try {
    const prior = await service.commit(actor, w => w.reserve(intent, target));
    const finish = (o: typeof outcome & { destinationRef?: Ref }) => service.commit(actor, w => w.finish(intent, prior.receipt.seq, o));
    for (const other of [source, { ...target, rev: "v2" }, { ...target, space: "else" }, ref("other")]) {
      await expect(finish({ ...result, destinationRef: other })).rejects.toThrow("conflict");
      await expect(finish({ ...result, resultRefs: [other] })).rejects.toThrow("conflict");
    }
    await expect(finish({ ...result, resultRefs: [] })).rejects.toThrow("conflict");
    await expect(service.commit(actor, w => w.finish(intent, prior.receipt.seq, { ...result, state: "reversed" }))).rejects.toThrow("conflict");
    await expect(service.commit({ ...actor, grant: ref("expired") }, w => w.reserve(intent))).rejects.toThrow("conflict");
    host.confirms = () => false;
    await expect(finish(result)).rejects.toThrow("conflict");
    host.confirms = () => true;
    const first = await finish(result);
    expect(await finish(result)).toEqual(first);
    await service.commit(actor, w => w.finish(intent, first.seq, { ...result, state: "reversed" }));
    await expect(finish(result)).rejects.toThrow("conflict");
  } finally { await rig.close(); }
});

test("required parts need the exact immutable field, alternative, role, source anchors and final body", async () => {
  const rig = await memorySeat();
  const { seat } = rig;
  const { host, service } = fixture(seat);
  try {
    const id = await seat.conversation("recipient", seat.own);
    const conversation = (await seat.harness.conversation(id, seat.own))!;
    const shown = "🌿";
    const entry = await conversation.commit(tx => tx.appendEntry(id, { kind: "rph.input", model: [user(shown)] }), seat.own);
    const view = await conversation.context(seat.own);
    const requiredBy = ref("rule"), recoveryRef = ref("recovery");
    const material = { source, size: text.length, unit: "utf16" as const, mode: "required" as const, requiredBy, recoveryRef };
    await service.commit(actor, w => w.part(id, entry.id, "body", material, text));
    const span = { from: 0, to: 2 };
    const position = { entry: Number(entry.id), message: 0, block: 0, part: "body", form: "range" as const,
      digest: digest(shown), span, sourceSpan: { from: 1, to: 3 } };
    const input = { call: 2, fallback: true, messages: view.messages };
    const start = (request: string, at?: import("../../src/evidence/request").RequestPart["position"]) =>
      requestHooks(service, actor, async () => ({
        projection: projectRequest(view, options), conversation: id, recipient: "recipient", request, work, basis,
        parts: [{ id: "leaf", material, position: at, wire: { path: ["body"], span } }],
      }))(input);
    await expect(start("missing")).rejects.toThrow("unknown");
    await expect(start("bad", { ...position, sourceSpan: span })).rejects.toThrow("unknown");
    await expect(start("outline", { ...position, form: "outline" })).rejects.toThrow("unknown");
    await expect(start("superseded", { ...position, form: "superseded" })).rejects.toThrow("unknown");
    host.confirms = (_, proof) => !("alternative" in proof);
    await expect(start("forged", { ...position, form: "outline", alternative: ref("alt", shown) })).rejects.toThrow("unknown");
    const first = await start("valid", position);
    await first.payload({ body: shown });
    await expect(first.check(JSON.stringify({ other: shown }))).rejects.toThrow("unknown");
    const second = await first.repeat();
    await second.payload({ body: shown });
    await service.api.refresh(actor, [recoveryRef]);
    await expect(second.check(JSON.stringify({ body: shown }))).rejects.toThrow("stale");
    const query = { work, recipient: "recipient", request: "valid" };
    const history = await service.api.coverage(actor, query);
    expect(history.items.at(-1)).toMatchObject({ status: "request-visible", form: "range", span });
    const old = host.port.resolve;
    host.port.resolve = async (...args) => {
      host.allows = (_, access) => access.action !== "delivery";
      return old(...args);
    };
    expect((await service.api.coverage(actor, query)).items).toEqual([]);
  } finally { await rig.close(); }
});

test("SQLite recovery can find a chatless reservation by its Pi task and cancel before dispatch after rights change", async () => {
  const dir = await mkdtemp(join(tmpdir(), "evidence-"));
  const open = () => Seat.open({ file: join(dir, "fixture.db"), restartLimit: 3, progressMs: 0, persistWithinMs: 0, report: () => undefined });
  let seat = await open();
  try {
    const s = { ...actor, chat: undefined, turn: undefined };
    const conversation = await seat.conversation("chatless", seat.own);
    const task = 9;
    const invocation = key(s, conversation, task);
    const admission = { invocation, scope: s, op: intent.op, work, basis, approvals: [], intents: [intent], fences: [] };
    await fixture(seat).service.commit(s, w => w.invocation({
      admission, phase: "reserved", started: 0,
      fact: { task, conversation, identity: key(invocation), call: "c", tool: "update", argsDigest: key({}) },
      targets: [{ action: "change", target: source, bindingRev: "p" }],
    }));
    await seat.close();
    seat = await open();
    const { service, host } = fixture(seat);
    host.allows = (_, access) => access.action === "recover";
    const op = await service.taskOperation(s, conversation, task);
    expect(op).toBe(intent.op);
    await expect(service.taskOperation(actor, conversation, task)).rejects.toThrow("forbidden");
    const refuse = async (): Promise<never> => { throw new Error("unexpected"); };
    const hooks = { plan: refuse, prepare: refuse, reconcile: refuse, replay: refuse };
    await recoverTool(service, s, hooks, op!);
    await recoverTool(service, s, hooks, op!);
    await expect(service.commit(s, w => w.reserve(intent))).rejects.toThrow("forbidden");
    host.allows = () => true;
    const prior = await service.commit(s, w => w.reserve(intent));
    expect(prior.receipt.state).toBe("refused");
    await expect(service.commit(s, w => w.finish(intent, prior.receipt.seq, outcome))).rejects.toThrow("conflict");
  } finally {
    await seat.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("lost paired replies, negative prepares, verification refusal and rollback settle through the owning coordinator", async () => {
  const rig = await memorySeat({ progressMs: 0, persistWithinMs: 0 });
  const { seat } = rig;
  const { host, service } = fixture(seat);
  try {
    const id = await seat.conversation("paired", seat.own);
    const conversation = (await seat.harness.conversation(id, seat.own))!;
    const calls: EffectIntent[] = [];
    const decisions = new Map<string, FenceDecision>();
    let plans = 0, executions = 0, finishLost = true, prepareLost = true, replayed = 0;
    const hooks: import("../../src/evidence/tools").ToolEvidence = {
      async plan() {
        plans++;
        return { work, basis, approvals: [], units: [{ kind: "change", action: "change", target: source, resolved: {}, bindingRev: "one" }] };
      },
      async prepare(s, i, action) {
        calls.push(i);
        const bindingRev = "one";
        const fence = key(s, i, action, bindingRev);
        if (calls.length === 2) return { prepared: false, checks: [] };
        decisions.set(fence, { state: "unresolved", fence });
        if (calls.length === 1) throw new Error("lost");
        if (calls.length === 3) host.port.validate = async () => ({ status: "unknown", cause: "expired" });
        return { prepared: true, checks: [{ action, work, bindingRev, expected: [source], owner: null, fixers: [],
          source, missing: [], status: "satisfied", checkedAt: 1 }], fence: {
          id: calls.length === 4 ? "forged" : fence, action, op: i.op, index: i.index, grant: s.grant,
          scope: s.path, basis: i.basis, bindingRev, pinned: [ref("private-pin")],
        } };
      },
      async reconcile(s, i, action, fence, mode) {
        expect(key(s, i, action, "one")).toBe(fence);
        const prior = decisions.get(fence)!;
        if (prior.state === "committed") {
          if (finishLost) { finishLost = false; throw new Error("lost-finish"); }
          return prior;
        }
        if (i.op === calls[0]?.op && prepareLost) {
          prepareLost = false;
          return prior;
        }
        expect(mode === "cancel" || calls[4]?.op === i.op).toBe(true);
        const answer = { state: "aborted" as const, cause: "refused", fence };
        decisions.set(fence, answer);
        return answer;
      },
      async replay() { replayed++; return said(""); },
    };
    host.decide = async (_, fence, answer) => {
      if (executions === 1) throw new Error("rollback");
      decisions.set(fence.id, answer);
    };
    const admit = toolAdmission(service, actor, hooks);
    const update = tool("update", async (_, ctx) => {
      executions++;
      const i = ctx.admission!.intents[0]!;
      await service.commit(actor, async w => {
        const pending = await w.reserve(i);
        await w.field(ref("effect"), "body", String(executions));
        await w.finish(i, pending.receipt.seq, outcome);
      });
      return said("");
    }, { admission: { actions: ["change"], recovery: "receipt" } });
    const { runner, clock } = await rigAgent({ id: "paired", definition: "paired" }, [
      ...Array.from({ length: 6 }, (_, i) => ({ pieces: [{ call: "update", id: "paired-" + i, args: {} }] })),
      { pieces: [{ text: "Done." }] },
    ], {
      loop: await seat.loop(id, { fresh: true }, seat.own), tools: [update], evidence: {
        begin: requestHooks(service, actor, async ({ call }) => {
          host.port.validate = async () => ({ status: "current" });
          return { projection: projectRequest(await conversation.context(seat.own), options),
            request: String(call), conversation: id, work, basis, recipient: "paired", parts: [] };
        }),
        admit,
      },
    });
    expect((await clock.settle(runner.start({ messages: [user("Start.")] }).done)).status).toBe("done");
    expect([plans, executions, replayed, decisions.size]).toEqual([6, 2, 0, 5]);
    expect((await service.api.range(actor, ref("effect"), "body", { from: 0, to: 1 })).text).toBe("2");
    const first = calls[0]!, last = calls.at(-1)!;
    expect((await service.commit(actor, w => w.reserve(first))).receipt.state).toBe("pending");
    expect((await service.commit(actor, w => w.reserve(last))).receipt.state).toBe("committed");
    host.allows = (_, access) => access.action === "recover";
    for (const i of calls) await recoverTool(service, actor, hooks, i.op);
    expect([...decisions.values()].map(d => d.state)).toEqual(["aborted", "aborted", "aborted", "aborted", "committed"]);
    expect([plans, executions, replayed]).toEqual([6, 2, 0]);
  } finally { await rig.close(); }
});
