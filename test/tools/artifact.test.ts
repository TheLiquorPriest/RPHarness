// §5.contracts. The turn and job assemblers supply admission and the protected
// services. Use the same callbacks in a registry and in scripted Pi turns.
import { expect, test } from "bun:test";
import { defineDocFamily } from "@earendil-works/pi-durable";
import { Seats } from "../../src/durable/seats";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";
import { bench, USER } from "../files/support";
import type { ArtifactRevision, Definition, JsonValue, Page, Receipt, ToolAdmission, ToolCtx } from "../../src/contract";
import { parsePart } from "../../src/files/parts";
import { check, dataMisfit } from "../../src/loop/check";
import { CONTRACT_TOOLS, contractTools, type ContractCall, type ContractToolsDeps } from "../../src/tools/artifact";
import { Registry } from "../../src/tools/registry";
import { request, stage, type HostToolFixture } from "../harness/support";

const ref = (id: string, kind = "artifact") => ({ id, kind, space: "arch", rev: "r", digest: "d" });
const workflow = ref("sort", "workflow");
const definition = ref("size", "definition");
const head = { artifact: "bin", definition, expectedRev: "r" };
const parts = [{ key: "tally", value: { amount: 3 }, sources: [ref("base")] }];
const create = { artifact: "bin", definition, parts };
const selection = { workflow, contractDigest: "contract" };
const rebind = { ...selection, comparison: ref("review"), expectedRev: null };
const context: ToolCtx = { scope: { user: USER, chat: undefined, session: "s" }, run: "job",
  callId: "c", agent: { id: "a", definition: "sorter", job: "j" }, signal: new AbortController().signal, onUpdate() {} };

function admit(ctx: ToolCtx, parent?: string): ToolAdmission {
  const path = { branch: "west", epoch: "e", space: "arch", attempt: "a1" };
  const work = { assignment: "private-work", attempt: "a1", session: ctx.scope.session, run: ctx.run, job: ctx.agent.job };
  const scope = { ...ctx.scope, path, host: "h", generation: "g", principal: "agent", grant: ref("private-grant") };
  const basis = { scope: path, sources: [], contracts: [], reads: [] };
  const op = "op-" + ctx.callId;
  return { scope, work, basis, op, invocation: "i-" + ctx.callId, parent, approvals: [], fences: [],
    intents: [{ origin: work, op, basis, index: 0, actor: "agent", target: "bin", kind: "mutate", argsDigest: "private-digest" }] };
}

function fixture() {
  const admission = admit(context);
  const { basis, work } = admission;
  const receipt: Receipt = { op: admission.op, index: 0, attempt: "a1", state: "committed", changes: [],
    resultRefs: [ref("private-receipt")], prior: [], seq: "1" };
  const meta = { generation: "g", epoch: "e", scope: basis.scope };
  const page: Page<never> = { ...meta, asOf: "r", more: false, oldest: null, high: null, through: null, items: [], gaps: [] };
  const schema: Definition = { version: 1, storage: "window", fields: { amount: "number" } };
  const revision: ArtifactRevision = { artifact: "bin", definition, rev: "r", scope: basis.scope, space: "arch", basis,
    parts: [ref("tally", "part")], contentDigest: "d", aclRev: "g", author: "a", audience: ["private-audience"],
    origin: work, state: "draft", at: 1 };
  const mark = { ref: ref("mark"), artifact: ref("bin"), definition, scope: basis.scope, by: "a", role: "sorter",
    kind: "lock" as const, at: 1, op: "private-proof", index: 0, digest: "mark" };
  const committed = { ok: true as const, receipt, revision, affected: [] };
  const calls: unknown[][] = [];
  const phases: string[] = [];
  const access = { granted: true, limit: 4096, fixed: CONTRACT_TOOLS, off: false, allowed: true, writers: 0 };
  const policy = { lane: "engine", actions: ["mutate"] };
  const deps: ContractToolsDeps = {
    host: "h", policy: { artifact_create: policy, artifact_revise: policy, artifact_lock: policy, artifact_amend: policy,
      artifact_sign: policy, artifact_share: policy, artifact_bind: policy, contract_rebind: policy },
    rights: { artifact_sign: "review" },
    texts: new Map(CONTRACT_TOOLS.map(name => [name, { description: name, arguments: { "parts.value": "v" } }])),
    guidance: { as: () => ({ async part(name) {
      const text = "---\nformat: lines\n---\nlist: {{result}}\ncommitted: {{tool}} {{status}} {{result}}";
      return parsePart({ status: "read", level: "global", kind: "yours", text, path: name,
        start: 1, end: 5, lines: 5, bytes: text.length, modified: 0, hash: "h" }, name, "prompts", []).part;
    } }) },
    reach: { async of() {
      return { tools: registry.all(), fixed: access.fixed, outOfReach: access.off ? ["artifact"] : [], canUse: () => access.allowed };
    } },
    fits: (_, args) => JSON.stringify(args).length <= access.limit,
    async authorize(call, phase) {
      phases.push(call.tool + ":" + phase);
      if (call.admission.work.attempt !== "a1") return "stale";
      return access.granted ? "authorized" : "forbidden";
    },
    async workflowSource(_, name) { return name === workflow.id ? workflow : undefined; },
    definitionRef: () => definition,
    artifacts: {
      async list(...args) { calls.push(args); return { ...page, through: "position", items: [revision], more: true, next: "token" }; },
      async history(...args) { calls.push(args); return { ...page, items: [revision] }; },
      async diff(...args) { calls.push(args); return { ...page, items: [{ key: "tally", from: ref("v") }] }; },
      async read(...args) { calls.push(args); return { ...meta, revision: args[2], field: args[3], from: 0, to: 2,
        next: 2, cursor: "resume", missing: [], text: "ab" }; },
      async attestations(...args) { calls.push(args); return { ...page, items: [mark] }; },
      async definitionAt(...args) { calls.push(args); return schema; },
    },
    contracts: {
      async resolve(...args) { calls.push(args); return { status: "resolved", source: workflow, digest: "contract",
        origins: { size: workflow }, effective: { version: 1, definitions: { size: schema }, uses: [] } }; },
      async bindings(...args) { calls.push(args); return { ...page, bindingRev: null }; },
      async check(...args) { calls.push(args); return { action: args[2], work, bindingRev: args[3], status: "approval_needed",
        expected: [], fixers: ["a"], owner: null, source: null, missing: [], checkedAt: 0, fence: "private-fence" }; },
    },
    async withWriter(call, write) {
      access.writers++;
      return write({
        async create(...args) { calls.push(args); return committed; },
        async revise(...args) { calls.push(args); return committed; },
        async lock(...args) { calls.push(args); return { ...committed, attestation: mark }; },
        async amend(...args) { calls.push(args); return committed; },
        async sign(...args) { calls.push(args); return { ok: false, status: "conflict", checks: [], receipt: { ...receipt, state: "conflict" } }; },
        async share(...args) { calls.push(args); return committed; },
        async bind(...args) { calls.push(args); return committed; },
        async rebind(...args) { calls.push(args); return { ok: true, receipt, bindingRev: "b" }; },
      });
    },
  };
  const tools = contractTools(deps);
  const registry = new Registry(tools, []);
  async function run(name: ContractCall["tool"], args: JsonValue, ctx: ToolCtx = { ...context, admission }) {
    const tool = registry.hold([name]).tools[0]!;
    const result = await tool.run(args, ctx);
    expect(dataMisfit(tool.dataSchema!, result.data!)).toBeUndefined();
    expect(JSON.stringify([result.data, result.content])).not.toContain("private-");
    return result;
  }
  return { admission, registry, calls, phases, access, deps, run, receipt, tools, page, revision };
}

test("discovery has no effects and both Pi validation and the handler reject injected authority", async () => {
  const f = fixture();
  expect(f.registry.hold(CONTRACT_TOOLS).tools).toHaveLength(13);
  for (const tool of f.tools) {
    expect(tool.parameters.additionalProperties).toBe(false);
    expect(tool.description).toBe(tool.name);
    if (tool.tier === "write") expect(tool.admission).toEqual({ actions: ["mutate"], recovery: "receipt" });
  }
  const tool = f.registry.hold(["artifact_create"]).tools[0]!;
  expect(JSON.stringify(tool.parameters)).toContain('"description":"v"');
  expect(f.registry.hold(["artifact_sign"]).tools[0]?.right).toBe("review");
  expect(f.phases).toEqual([]);
  for (const args of [{ ...create, op: "x" }, { ...create, definition: { ...definition, scope: "x" } },
    { ...create, parts: [{ ...parts[0]!, actor: "x" }] }]) {
    expect(check(tool.parameters, args)).toHaveProperty("misfits");
    expect((await f.run("artifact_create", args)).data).toEqual({ status: "invalid" });
  }
  expect((await f.run("artifact_list", { cursor: { payload: "x" } })).error).toBe(true);
  expect((await f.run("artifact_read", { artifact: "a", rev: "r", mode: "definition", part: "p" })).error).toBe(true);
  expect((await f.run("contract_rebind", { ...rebind, state: "empty" })).error).toBe(true);
  expect((await f.run("contract_rebind", { ...rebind, state: "declared", requirements: [{ state: "bound", use: "x" }] })).error).toBe(true);
  f.access.limit = 1;
  expect((await f.run("artifact_create", create)).error).toBe(true);
  expect(f.access.writers).toBe(0);
  expect(f.calls).toEqual([]);
});

test("reads preserve cuts and signed continuations and project only disclosed revision and check fields", async () => {
  const f = fixture();
  const q = { at: "r", limit: 2, cursor: "token" };
  const pinned = { artifact: "bin", rev: "r" };
  const list = await f.run("artifact_list", { ...q, definition });
  expect(list.data).toMatchObject({ status: "list", through: "position", next: "token", items: [{ digest: "d", aclRev: "g" }] });
  expect(list.content).toEqual([{ type: "text", text: JSON.stringify(list.data) }]);
  expect(f.calls[0]).toEqual([f.admission.scope, { ...q, definition, signal: context.signal }]);
  expect((await f.run("artifact_history", { artifact: "bin", ...q })).data).toMatchObject({ status: "history" });
  expect((await f.run("artifact_diff", { ...pinned, compare: "r2", ...q })).data).toMatchObject({ status: "diff" });
  expect(f.calls.at(-1)?.slice(1, 4)).toEqual(["bin", "r", "r2"]);
  const part = { ...pinned, mode: "part", part: "tally", from: 0, to: 7, cursor: "resume" };
  expect((await f.run("artifact_read", part)).data).toMatchObject({ text: "ab", next: 2, cursor: "resume" });
  expect(f.calls.at(-1)?.at(-1)).toEqual({ from: 0, to: 7, cursor: "resume", signal: context.signal });
  expect((await f.run("artifact_read", { ...pinned, mode: "definition" })).data).toMatchObject({ definition: { storage: "window" } });
  expect(f.calls.at(-1)).toEqual([f.admission.scope, "bin", "r"]);
  expect((await f.run("artifact_read", { ...pinned, mode: "attestations", digest: "d" })).data).toMatchObject({ items: [{ kind: "lock" }] });
  expect(f.calls.at(-1)?.[1]).toEqual(ref("bin"));
  expect((await f.run("contract_check", { mode: "resolve", name: "sort" })).data).toMatchObject({
    ...selection, definitions: [{ definition, origin: workflow, name: "size" }] });
  expect((await f.run("contract_check", { mode: "resolve", name: "lost" })).data).toEqual({ status: "unresolved" });
  expect((await f.run("contract_check", { mode: "bindings", ...q })).data).toMatchObject({ bindingRev: null });
  expect(f.calls.at(-1)?.slice(0, 2)).toEqual([f.admission.scope, f.admission.work]);
  expect((await f.run("contract_check", { mode: "check", action: "weigh", bindingRev: "b" })).data).toMatchObject({ status: "approval_needed" });
  f.deps.contracts.resolve = async () => ({ status: "invalid", source: { ...workflow, rev: "different" }, errors: [] });
  expect((await f.run("contract_check", { mode: "resolve", name: "sort" })).data).toEqual({ status: "unresolved" });
  f.deps.contracts.bindings = async () => ({ ...f.page, bindingRev: null, unavailable: "stale" });
  expect((await f.run("contract_check", { mode: "bindings", ...q })).data).toEqual({ status: "unavailable", unavailable: "stale" });
  f.deps.artifacts.definitionAt = async () => { throw Object.assign(new Error("private-failure"), { status: "forbidden" }); };
  expect((await f.run("artifact_read", { ...pinned, mode: "definition" })).data).toEqual({ status: "forbidden" });
});

test("each write takes operation, work and basis from admission, keeping receipts out of answer data", async () => {
  const f = fixture();
  const { scope, op, work, basis } = f.admission;
  const start = await f.run("artifact_create", create);
  expect(start.receipts).toEqual([f.receipt]);
  expect(start.content).toEqual([{ type: "text", text: "artifact_create committed " + JSON.stringify(start.data) }]);
  expect(f.calls[0]).toEqual([scope, { ...create, op, basis, expectedRev: null }]);
  expect((await f.run("artifact_revise", { ...head, parts })).data).toMatchObject({ status: "committed" });
  expect((await f.run("artifact_lock", { ...head, role: "sorter", parts: [ref("tally")] })).data)
    .toMatchObject({ attestation: { role: "sorter", kind: "lock" } });
  const amend = { ...head, parts, reasonRef: ref("why"), lock: ref("mark"), relock: true };
  await f.run("artifact_amend", amend);
  expect(f.calls.at(-1)).toEqual([scope, { ...amend, op, basis }]);
  const signed = await f.run("artifact_sign", { ...head, role: "sorter", decision: "decline" });
  expect(signed).toMatchObject({ error: true, data: { status: "conflict" }, receipts: [{ state: "conflict" }] });
  const revoke = { ...head, aclRev: "g", recipient: "b", rights: [] };
  await f.run("artifact_share", revoke);
  expect(f.calls.at(-1)).toEqual([scope, { ...revoke, op, basis }]);
  await f.run("artifact_bind", { ...head, ...selection, digest: "d", bindingRev: "b", use: "weigh" });
  expect(f.calls.at(-1)).toEqual([scope, { ...head, op, basis, bindingRev: "b",
    selection: { ...selection, work, basis, use: "weigh", state: "bound", artifact: ref("bin") } }]);
  const requirements: JsonValue[] = [{ state: "bound", use: "weigh", artifact: ref("bin") }, { state: "pending", use: "seal" }];
  expect((await f.run("contract_rebind", { ...rebind, state: "declared", requirements })).data).toEqual({ status: "committed", bindingRev: "b" });
  expect(f.calls.at(-1)).toEqual([scope, op, null, { ...selection, comparison: ref("review"), basis, work, state: "declared", requirements }]);
  await f.run("contract_rebind", { ...rebind, expectedRev: "b", state: "empty", proof: ref("none") });
  expect(f.calls.at(-1)).toEqual([scope, op, "b", { ...selection, comparison: ref("review"), basis, work, state: "empty", proof: ref("none") }]);
  expect(f.access.writers).toBe(9);
  expect(f.phases.filter(p => p.endsWith(":effect"))).toHaveLength(9);
  f.receipt.op = "other";
  expect(await f.run("artifact_create", create)).not.toHaveProperty("receipts");
});

test("job scope, child reach, role, current attempt and live grants gate entry, the writer and disclosure", async () => {
  const f = fixture();
  const a = admit(context, "parent");
  const run = (admission: ToolAdmission) => f.run("artifact_create", create, { ...context, admission });
  expect((await f.run("artifact_create", create, context)).error).toBe(true);
  expect((await run({ ...a, intents: [] })).error).toBe(true);
  expect((await run({ ...a, scope: { ...a.scope, session: "x" } })).error).toBe(true);
  expect((await run({ ...a, op: "x" })).error).toBe(true);
  expect((await run({ ...a, work: { ...a.work, job: "x" } })).error).toBe(true);
  const stale = { ...a.work, attempt: "old" };
  expect((await run({ ...a, work: stale, intents: [{ ...a.intents[0]!, origin: stale }] })).data).toEqual({ status: "stale" });
  f.access.allowed = false;
  expect((await run(a)).error).toBe(true);
  f.access.allowed = true;
  f.access.fixed = ["tool_use", "tool_search"];
  f.access.off = true;
  expect((await run(a)).error).toBe(true);
  f.access.off = false;
  expect(f.access.writers).toBe(0);
  const writer = f.deps.withWriter;
  f.deps.withWriter = (call, write) => {
    f.access.granted = false;
    return writer(call, write);
  };
  expect((await run(a)).data).toEqual({ status: "forbidden" });
  expect(f.access.writers).toBe(1);
  expect(f.calls).toEqual([]);
  f.access.granted = true;
  f.deps.artifacts.list = async () => {
    f.access.granted = false;
    return { ...f.page, items: [f.revision] };
  };
  expect((await f.run("artifact_list", {})).data).toEqual({ status: "forbidden" });
  f.access.granted = true;
  f.deps.withWriter = writer;
  f.deps.authorize = async (_, phase) => phase === "disclosure" ? "forbidden" : "authorized";
  expect(await run(a)).toMatchObject({ error: true, data: { status: "forbidden" }, receipts: [f.receipt] });
});

// Only a fixture marker for the caller's own transaction. No artifact store.
const applied = defineDocFamily<{ count: number }, null>({
  kind: "fixture.artifact-call", version: 1, scope: "session", family: true,
  initial: () => ({ count: 0 }), checkpointWhen: () => true,
});

for (const durable of [false, true]) {
  test("protected writer joins the caller transaction and a thrown refusal rolls it back, durable=" + durable, async () => {
    const f = fixture();
    const b = await bench();
    const settings = DEFAULT_SETTINGS.durable;
    const open = () => new Seats(durable ? b.host.durable : undefined, b.host.log, settings);
    let seats = open();
    const owner = { user: USER, session: context.scope.session };
    const writer = f.deps.withWriter;
    let rollback = true;
    try {
      f.deps.withWriter = async (call, write) => {
        const held = await seats.hold(owner, settings);
        try {
          const { seat } = held;
          return await seat.harness.commit(async tx => {
            const output = await writer(call, api => write({
              ...api, async create(...args) {
                const marker = await tx.doc(applied, "calls", null);
                marker.count++;
                if (rollback) throw Object.assign(new Error("private-tx"), { status: "changed_definition" });
                return api.create(...args);
              },
            }));
            if (output.receipt) expect(output.receipt.op).toBe(call.admission.op);
            return output;
          }, seat.own);
        } finally {
          held.release();
        }
      };
      expect((await f.run("artifact_create", create)).data).toEqual({ status: "refused", reason: "changed_definition" });
      rollback = false;
      expect((await f.run("artifact_create", create)).data).toMatchObject({ status: "committed" });
      if (durable) {
        await seats.close();
        expect(seats.size).toBe(0);
        seats = open();
      }
      const held = await seats.hold(owner, settings);
      try {
        expect(held.seat.kept).toBe(durable);
        expect(await held.seat.harness.snapshot(applied, "calls", held.seat.own)).toEqual({ count: 1 });
      } finally {
        held.release();
      }
    } finally {
      try { await seats.close(); } finally { await b.close(); }
    }
  });
  test("scripted direct, tool_use and Code Mode calls share the same admission checks, durable=" + durable, async () => {
    const f = fixture();
    f.access.fixed = ["codemode", "artifact_list", "artifact_create", "tool_use", "tool_search"];
    const authorize = f.deps.authorize;
    f.deps.authorize = async (call, phase) => {
      const grant = await authorize(call, phase);
      return phase === "effect" ? "stale" : grant;
    };
    function host(name: string): HostToolFixture {
      const held = f.registry.hold([name]).tools[0]!;
      return {
        tier: held.tier, lane: held.lane, family: held.family, parameters: held.parameters,
        description: held.description, dataSchema: held.dataSchema,
        run: (args, ctx) => held.run(args, { ...ctx, admission: admit(ctx) }),
      };
    }
    const s = await stage({
      durable, switches: { state: async () => "on" },
      files: { ".agents/lead.md": "---\nname: lead\ndescription: x\nmodel: default\ntools: [codemode, artifact_list, artifact_create, tool_use, tool_search]\ngiven: [prompt:*]\n---\nx\n" },
      tools: { artifact_list: host("artifact_list"), artifact_create: host("artifact_create") },
      answers: [
        { pieces: [{ call: "artifact_list", args: {}, id: "direct" }] },
        { pieces: [{ call: "tool_use", args: { name: "artifact_list", args: { limit: 1 } }, id: "nested" }] },
        { pieces: [{ call: "codemode", args: { code: "text((await tools.artifact_list({limit:2})).items[0].digest)" }, id: "script" }] },
        { pieces: [{ call: "artifact_create", args: create, id: "stale" }] },
        { pieces: [{ call: "tool_use", args: { name: "artifact_create", args: create }, id: "stale-use" }] },
        { pieces: [{ call: "codemode", args: { code: "await tools.artifact_create(" + JSON.stringify(create) + ")" }, id: "stale-script" }] },
        { pieces: [{ text: "<reply>x</reply>" }] },
        { pieces: [{ call: "artifact_list", args: {}, id: "denied" }] },
        { pieces: [{ call: "tool_use", args: { name: "artifact_list" }, id: "deny-use" }] },
        { pieces: [{ call: "codemode", args: { code: "await tools.artifact_list({})" }, id: "deny-script" }] },
        { pieces: [{ text: "<reply>y</reply>" }] },
      ],
    });
    try {
      expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
      expect(f.calls.map(call => call[1])).toMatchObject([{}, { limit: 1 }, { limit: 2 }]);
      expect(s.model.requests[3]?.messages.at(-1)).toMatchObject({ role: "toolResult", content: [{}, { text: "d" }] });
      expect(JSON.stringify(s.model.requests)).not.toContain("private-");
      expect(f.access.writers).toBe(3);
      expect(f.phases.filter(p => p === "artifact_create:effect")).toHaveLength(3);
      f.access.granted = false;
      if (durable) await s.restart(true);
      expect((await s.turn(request("t2", { lead: "lead" }))).outcome.status).toBe("released");
      expect(f.calls).toHaveLength(3);
      expect(f.phases.filter(p => p === "artifact_list:admission")).toHaveLength(6);
    } finally {
      await s.close();
    }
  }, 30_000);
}
