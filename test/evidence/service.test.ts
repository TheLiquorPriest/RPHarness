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
import { toolAdmission } from "../../src/evidence/tools";
import { digest, type EvidenceHost } from "../../src/evidence/storage";
import type { Basis, EffectIntent, Ref, TrustedChatScope } from "../../src/contract/evidence";
import type { WorkEvent } from "../../src/contract/work";
import type { LoopTool } from "../../src/loop/types";
import type { ToolAdmission } from "../../src/contract/tools";
import { scope, user, rigAgent, tool, said } from "../loop/support";

const options = { first: true, keyOf: () => undefined, notices: undefined, words: {} };
const text = "a🌿b水";
const ref = (id: string, value = text): Ref => ({ id, rev: "v1", kind: "part", digest: digest(value), space: "garden" });
const source = ref("gate");
const path = { space: source.space, branch: "east", epoch: "p1", attempt: "first" };
const actor: TrustedChatScope = { ...scope, path, host: "orchard", generation: "g1", principal: "keeper", grant: ref("grant") };
const work = { assignment: "a", attempt: "first" };
const basis: Basis = { scope: path, sources: [source], reads: [], contracts: [] };
const intent: EffectIntent = { op: "write", index: 0, kind: "change", actor: actor.principal, target: "leaf", argsDigest: digest("leaf"), basis, origin: work };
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
    limits: () => ({ bytes: 4096, rows: 12, scan: 16, chunk: 2 }),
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
      await w.reserve(stale);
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
    const through = await service.commit(actor, (w) => w.note("keeper", item, text));
    const later = { ...item, note: ref("after") };
    await service.commit(actor, (w) => w.note("keeper", later, text));
    expect((await service.notes(actor, "keeper", [source], {})).items).toEqual([later]);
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
      const reserved = await w.reserve(intent);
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
    const reversed = await service.commit(actor, (w) => w.finish(intent, saved.seq, { ...outcome, state: "reversed" }));
    expect(await service.commit(actor, (w) => w.finish(intent, saved.seq, { ...outcome, state: "reversed" }))).toEqual(reversed);
    await expect(service.commit(actor, (w) => w.finish(intent, saved.seq, outcome))).rejects.toThrow("conflict");
    expect((await service.commit(actor, (w) => w.reserve(intent))).receipt.state).toBe("reversed");
    expect((await service.commit(actor, (w) => w.reserve({ ...intent, op: "another" }))).created).toBe(true);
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
    await evidence.transport({ messages });
    await evidence.response();
    const first = await service.api.coverage(actor, { ...query, limit: 2 });
    const last = await service.api.coverage(actor, { ...query, cursor: first.next });
    expect(last.items.map((r) => r.status)).toEqual(["request-visible", "transport", "response"]);
    expect(last.items[2]!.acknowledgedSeq).toBeUndefined();
    expect(last.items[1]!.span).toEqual({ ...span, part: "body", digest: source.digest });
    expect((await service.api.coverage(actor, { ...query, recipient: "editor" })).unavailable).toBe("unknown");
    expect((await service.api.coverage(actor, { ...query, request: "other", cursor: first.next })).unavailable).toBe("stale");
    const retry = await evidence.repeat();
    await retry.payload({ messages: [] });
    await retry.transport({ messages });
    const both = await service.api.coverage(actor, { work, recipient: "reader" });
    const tail = both.more ? await service.api.coverage(actor, { work, recipient: "reader", cursor: both.next }) : both;
    expect(tail.items.at(-1)).toMatchObject({ form: "unknown", status: "transport" });
    expect(tail.items.at(-1)?.span).toBeUndefined();
    expect(tail.items.at(-1)?.sentSeq).toBeUndefined();
    const unbound = { ...part, position: { ...part.position, part: "unproven" } };
    await requestHooks(service, actor, async () => ({ ...plan, request: "legacy", parts: [unbound] }))(input);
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
  const { service } = fixture(rig.seat);
  const id = await rig.seat.conversation("writer", rig.seat.own);
  const conversation = (await rig.seat.harness.conversation(id, rig.seat.own))!;
  const admit = toolAdmission(service, actor, {
    async plan() { return { basis, work, approvals: [], fences: [], units: [{ kind: "change", target: "leaf", resolved: {} }] }; },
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
    const outside = tool("web_fetch", async (args, ctx) => {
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
    }, { tier: "external" });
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
            return { work, basis, approvals: [ref("approval")], fences: [], units: tool.name === outside.name
              ? [{ kind: "fetch", target: "private-target", resolved: args }] : [] };
          },
          async replay() { throw new Error("duplicate"); },
        }),
        async result(_, answer, visible) { if (answer.receipts) results.push(visible.length); },
      },
    });
    carry = (args, ctx) => runner.runAs(outside, (args as { args: { note: string } }).args, ctx);
    expect((await clock.settle(runner.start({ messages: [user("Start.")] }).done)).status).toBe("done");
    expect([...seen.keys()]).toEqual(["private-direct", "private-carried", "private-script"]);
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
