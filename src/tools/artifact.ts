// §5.contracts. Pi Schema supplies the strict validators and inferred types.
// RPH's registry supplies reach, per-definition wording and ordered dispatch.
// Only the authenticated service may interpret references or write Pi documents.
import { copyJson, isJsonValue } from "@earendil-works/chord/json";
import { arr, bool, compile, equal, int, nullable, obj, oneOf, opt, str, unknown,
  type Schema, type Static } from "@earendil-works/pi-schema";
import type { ArtifactsApi, ContractsApi, Definition, HostTool, JsonObject, JsonValue, PartChange,
  Ref, Selection, ToolAdmission, ToolCtx, TrustedRunScope } from "../contract";
import type { Guidance } from "../files/api";
import { linesOf } from "./base/deps";
import { answer, argumentsOf, type OwnTool, type ToolText } from "./kit";
import { reachableName, type ToolReach } from "./search/reach";
import { resultSchema, attestation, binding, data, diagnostic, failed, outcome, page, range, reference, revision, type Output } from "./artifact-results";

const id = str({ pattern: "\\S" });
const cursor = opt(str({ pattern: "^[A-Za-z0-9_-]+$" }));
const limit = opt(int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }));
const at = opt(id);
const position = opt(int({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }));
const ref = obj({ space: id, kind: id, id, rev: id, digest: id, part: opt(id) });
const paging = { cursor, limit, at };
const artifact = { artifact: id, definition: ref };
const head = { ...artifact, expectedRev: id };
const change = obj({ key: id, value: unknown(), sources: arr(ref) });
const parts = arr(change, { minItems: 1 });
const choice = obj({ state: oneOf(["bound", "pending"]), use: id, artifact: opt(ref) });
const selection = { workflow: ref, contractDigest: id };
const reads = {
  artifact_list: obj({ ...paging, definition: opt(ref) }),
  artifact_read: obj({ artifact: id, rev: id, mode: oneOf(["part", "definition", "attestations"]),
    part: opt(id), from: position, to: position, digest: opt(id), cursor, limit }),
  artifact_history: obj({ artifact: id, ...paging }),
  artifact_diff: obj({ artifact: id, rev: id, compare: id, ...paging }),
  contract_check: obj({ mode: oneOf(["bindings", "resolve", "check"]), name: opt(id), action: opt(id), bindingRev: opt(id), ...paging }),
};
const writes = {
  artifact_create: obj({ ...artifact, parts: arr(change) }),
  artifact_revise: obj({ ...head, parts }),
  artifact_lock: obj({ ...head, parts: arr(ref), role: id }),
  artifact_amend: obj({ ...head, parts, lock: ref, reasonRef: ref, relock: opt(bool()) }),
  artifact_sign: obj({ ...head, role: id, decision: oneOf(["approve", "decline"]) }),
  artifact_share: obj({ ...head, aclRev: id, recipient: id,
    rights: arr(oneOf(["read", "write", "lock", "sign", "interpret", "share", "bind"]), { uniqueItems: true }) }),
  artifact_bind: obj({ ...head, digest: id, bindingRev: id, ...selection, use: id }),
  contract_rebind: obj({ expectedRev: nullable(id), ...selection, comparison: ref,
    state: oneOf(["declared", "empty"]), proof: opt(ref), requirements: opt(arr(choice, { minItems: 1 })) }),
};
type WriteName = keyof typeof writes;
type Name = keyof typeof reads | WriteName;
function writing(name: Name): name is WriteName {
  return Object.hasOwn(writes, name);
}
export const CONTRACT_TOOLS = [...Object.keys(reads), ...Object.keys(writes)];

type Readers = Pick<ArtifactsApi, "list" | "read" | "history" | "attestations" | "diff"> & {
  definitionAt(scope: TrustedRunScope, id: string, rev: string): Promise<Definition>;
};
type Writers = Pick<ArtifactsApi, "create" | "revise" | "amend" | "lock" | "sign" | "share" | "bind"> & Pick<ContractsApi, "rebind">;

export type ContractCall = Pick<ToolCtx, "agent" | "run" | "callId" | "signal"> & {
  admission: ToolAdmission;
  tool: Name;
  args: JsonValue;
};

export interface ContractToolsDeps {
  host: string;
  texts: ReadonlyMap<string, ToolText>;
  guidance: { as(definition: string): Pick<Guidance, "part"> };
  fits(scope: TrustedRunScope, args: JsonValue): boolean;
  rights?: Partial<Record<Name, string>>;
  reach: Pick<ToolReach, "of">;
  artifacts: Readers;
  contracts: Pick<ContractsApi, "resolve" | "check" | "bindings">;
  workflowSource(scope: TrustedRunScope, name: string): Promise<Ref | undefined>;
  definitionRef(origin: Ref, name: string, definition: Definition): Ref;
  // Real lane and protected actions from the trusted registration.
  policy: Record<WriteName, { lane: string; actions: readonly string[] }>;
  // Verify the checkpoint (including parent and final arguments), live role,
  // grants, permission, attempt, basis and any required approval or fence.
  authorize(call: ContractCall, phase: "admission" | "effect" | "disclosure"): Promise<"authorized" | "stale" | "forbidden" | "unresolved">;
  // Hold current authority through persistence. Supply inTransaction(existing)
  // inside a writer, and roll back on throw before returning to the tool.
  withWriter(call: ContractCall, write: (api: Writers) => Promise<Output>): Promise<Output>;
}

function matches(ctx: ToolCtx, a: ToolAdmission, host: string, write: boolean): boolean {
  const { scope: s, work, basis, op, invocation, intents } = a;
  if (!s?.principal || !s.generation || s.host !== host || !s.grant?.digest || !s.path?.space || !s.path.epoch ||
      !s.path.branch || !Object.hasOwn(s, "chat") || s.user !== ctx.scope.user || s.chat !== ctx.scope.chat ||
      s.session !== ctx.scope.session || s.turn !== ctx.scope.turn || !work?.assignment || !work.attempt ||
      (work.run !== undefined && work.run !== ctx.run) || (work.session !== undefined && work.session !== s.session) ||
      work.job !== ctx.agent.job || !op || !invocation || !equal(basis?.scope, s.path)) return false;
  if (!write) return true;
  const intent = intents?.[0];
  return intents?.length === 1 && intent?.op === op && intent.index === 0 && intent.actor === s.principal &&
    !!intent.argsDigest && equal(intent.origin, work) && equal(intent.basis, basis);
}

async function permitted(deps: ContractToolsDeps, call: ContractCall, phase: Parameters<ContractToolsDeps["authorize"]>[1]) {
  if (call.signal.aborted) return "forbidden";
  if (phase !== "effect") {
    const { fixed, outOfReach, states, tools, canUse } = await deps.reach.of(call.agent);
    const tool = tools.find(t => t.name === call.tool);
    if (!tool || canUse?.(tool) === false || (!fixed.includes(call.tool) &&
      !reachableName(fixed.map(name => ({ name })), outOfReach, () => tool, states)(call.tool))) return "forbidden";
  }
  const status = await deps.authorize(call, phase);
  if (call.signal.aborted) return "forbidden";
  return status === "authorized" || status === "forbidden" || status === "stale" ? status : "unresolved";
}

function parameters(schema: Schema, text: ToolText | undefined): JsonObject {
  const properties: Record<string, JsonObject> = {};
  const required: string[] = [];
  const shape = schema.properties;
  if (!shape || typeof shape !== "object") throw new TypeError("properties");
  for (const [key, field] of Object.entries(shape)) {
    if (!isJsonValue(field) || !field || typeof field !== "object" || Array.isArray(field)) throw new TypeError(key);
    properties[key] = field;
    if (Array.isArray(schema.required) && schema.required.includes(key)) required.push(key);
  }
  return { ...argumentsOf(properties, required, text), additionalProperties: false };
}

type Registered = OwnTool & Pick<HostTool, "admission">;
type Run<S extends Schema> = (args: Static<S>, call: ContractCall) => Promise<Output>;

/** One set for the turn or job registry. No service call during discovery or preview. */
export function contractTools(deps: ContractToolsDeps): Registered[] {
  const { artifacts, contracts } = deps;
  function tool<S extends Schema>(name: Name, schema: S, run: Run<S>): Registered {
    const text = deps.texts.get(name);
    const check = compile(schema);
    const family = name.startsWith("artifact_") ? "artifact" : "contract";
    const policy = writing(name) ? deps.policy[name] : undefined;
    if (writing(name) && (!policy?.lane || !policy.actions.length || policy.actions.some(a => !a))) throw new TypeError(name);
    return {
      name, family, right: deps.rights?.[name], description: text?.description ?? "", describedWith: text?.describedWith,
      parameters: parameters(schema, text), dataSchema: resultSchema(name),
      ...(policy ? { tier: "write", lane: policy.lane, admission: { actions: policy.actions, recovery: "receipt" },
        touches: () => ["artifact"] } : { tier: "read", replay: "safe" }),
      async run(raw, ctx) {
        const { agent, run: runId, callId, signal } = ctx;
        const words = await linesOf(deps.guidance.as(agent.definition), family + "-answers");
        function render(output: Output) {
          const value = data(output);
          const line = words(output.status, { tool: name, status: output.status, result: JSON.stringify(value) });
          return { ...answer(line, output.error), data: value, ...(output.receipt && { receipts: [output.receipt] }) };
        }
        const admission = ctx.admission;
        if (!admission || !matches(ctx, admission, deps.host, !!policy)) return render(failed("forbidden"));
        let args: JsonValue;
        try {
          if (!deps.fits(admission.scope, raw)) return render(failed("invalid"));
          args = copyJson(raw);
        } catch {
          return render(failed("invalid"));
        }
        const checked = check.validate(args);
        if (!checked.ok) return render(failed("invalid"));
        const call = { admission, tool: name, args, agent, run: runId, callId, signal };
        let output: Output | undefined;
        try {
          const status = await permitted(deps, call, "admission");
          if (status !== "authorized") return render(failed(status));
          output = await run(checked.value, call);
          const { receipt } = output;
          if (receipt && (receipt.op !== admission.op || receipt.index !== 0 ||
              receipt.attempt !== (admission.scope.path.attempt ?? admission.scope.generation))) return render(failed("uncertain"));
          const after = await permitted(deps, call, "disclosure");
          if (after !== "authorized") return render({ ...failed(after), receipt: output.receipt });
          return render(output);
        } catch (error) {
          // The service throws refusals inside an existing transaction so
          // the owner can roll back before we convert them to answer data.
          if (!output && error instanceof Error && "status" in error) {
            const { status } = error;
            if (status === "forbidden" || status === "stale" || status === "unresolved" || status === "conflict" || status === "invalid")
              return render(failed(status));
            if (policy && (status === "missing" || status === "approval_needed" || status === "unlocked" || status === "changed_definition"))
              return render(failed("refused", { reason: status }));
          }
          return render({ ...failed(policy ? "uncertain" : "unresolved"), receipt: output?.receipt });
        }
      },
    };
  }

  function writer<S extends Schema>(name: WriteName, schema: S,
    prepare: (args: Static<S>, admission: ToolAdmission) => ((api: Writers) => Promise<Output>) | undefined) {
    return tool(name, schema, async (args, call) => {
      const apply = prepare(args, call.admission);
      if (!apply) return failed("invalid");
      return deps.withWriter(call, async api => {
        const status = await permitted(deps, call, "effect");
        return status === "authorized" ? apply(api) : failed(status);
      });
    });
  }

  return [
    tool("artifact_list", reads.artifact_list, async (q, { admission: { scope }, signal }) =>
      page("list", await artifacts.list(scope, { ...q, signal }), revision)),
    tool("artifact_history", reads.artifact_history, async ({ artifact, ...q }, { admission: { scope }, signal }) =>
      page("history", await artifacts.history(scope, artifact, { ...q, signal }), revision)),
    tool("artifact_diff", reads.artifact_diff, async ({ artifact, rev, compare, ...q }, { admission: { scope }, signal }) =>
      page("diff", await artifacts.diff(scope, artifact, rev, compare, { ...q, signal }),
        ({ key, from, to }) => ({ key, from: from && reference(from), to: to && reference(to) }))),
    tool("artifact_read", reads.artifact_read, async (q, { admission: { scope }, signal }) => {
      const { artifact, rev, mode, digest, part, from, to, cursor, limit } = q;
      if (mode === "part") {
        if (!part || from === undefined || to === undefined || to < from || digest || limit) return failed("invalid");
        return range(await artifacts.read(scope, artifact, rev, part, { from, to, cursor, signal }));
      }
      if (part || from !== undefined || to !== undefined) return failed("invalid");
      if (mode === "definition") {
        if (digest || limit || cursor) return failed("invalid");
        return { status: mode, fields: { artifact, rev, definition: await artifacts.definitionAt(scope, artifact, rev) } };
      }
      if (!digest) return failed("invalid");
      const target = { space: scope.path.space, kind: "artifact", id: artifact, rev, digest };
      return page(mode, await artifacts.attestations(scope, target, { limit, cursor, signal }), attestation);
    }),
    tool("contract_check", reads.contract_check, async ({ mode, name, action, bindingRev, ...q }, { admission: { scope, work }, signal }) => {
      if (mode === "bindings") {
        if (name || action || bindingRev) return failed("invalid");
        const p = await contracts.bindings(scope, work, { ...q, signal });
        return page(mode, p, binding, { bindingRev: p.bindingRev });
      }
      if (Object.keys(q).length) return failed("invalid");
      if (mode === "check") {
        if (!action || !bindingRev || name) return failed("invalid");
        const check = await contracts.check(scope, work, action, bindingRev);
        return { status: check.status, fields: diagnostic(check), error: check.status === "forbidden" };
      }
      if (!name || action || bindingRev) return failed("invalid");
      const source = await deps.workflowSource(scope, name);
      if (!source || source.kind !== "workflow" || source.id !== name || source.space !== scope.path.space) return failed("unresolved");
      const resolution = await contracts.resolve(scope, source);
      if (!("source" in resolution)) return failed(resolution.status);
      if (!equal(resolution.source, source)) return failed("unresolved");
      if (resolution.status === "invalid") return failed("invalid", { source: reference(source),
        errors: resolution.errors.map(({ origin, field, code, remedy }) => ({ origin: reference(origin), field, code, remedy })) });
      const { origins, effective, digest } = resolution;
      const definitions = [];
      for (const [key, schema] of Object.entries(effective.definitions)) {
        const origin = origins[key];
        if (!origin || !Object.hasOwn(origins, key)) return failed("unresolved");
        definitions.push({ name: key, origin: reference(origin), definition: reference(deps.definitionRef(origin, key, schema)), schema });
      }
      return { status: "resolved", fields: { workflow: reference(source), contractDigest: digest, definitions, uses: effective.uses } };
    }),

    writer("artifact_create", writes.artifact_create, ({ parts, ...input }, { scope, op, basis }) => api =>
      api.create(scope, { ...input, parts: changes(parts), expectedRev: null, op, basis }).then(outcome)),
    writer("artifact_revise", writes.artifact_revise, ({ parts, ...input }, { scope, op, basis }) => api =>
      api.revise(scope, { ...input, parts: changes(parts), op, basis }).then(outcome)),
    writer("artifact_lock", writes.artifact_lock, (input, { scope, op, basis }) => api =>
      api.lock(scope, { ...input, op, basis }).then(outcome)),
    writer("artifact_amend", writes.artifact_amend, ({ parts, ...input }, { scope, op, basis }) => {
      const [first, ...rest] = changes(parts);
      if (!first) return;
      return api => api.amend(scope, { ...input, parts: [first, ...rest], op, basis }).then(outcome);
    }),
    writer("artifact_sign", writes.artifact_sign, (input, { scope, op, basis }) => api =>
      api.sign(scope, { ...input, op, basis }).then(outcome)),
    writer("artifact_share", writes.artifact_share, (input, { scope, op, basis }) => api =>
      api.share(scope, { ...input, op, basis }).then(outcome)),
    writer("artifact_bind", writes.artifact_bind, ({ digest, workflow, contractDigest, use, ...input }, { scope, work, op, basis }) => {
      const artifact = { kind: "artifact", space: scope.path.space, id: input.artifact, rev: input.expectedRev, digest };
      return api => api.bind(scope, { ...input, op, basis, selection: { state: "bound", work, basis, workflow, contractDigest, use, artifact } }).then(outcome);
    }),
    writer("contract_rebind", writes.contract_rebind, ({ expectedRev, ...input }, { scope, work, op, basis }) => {
      const selected = select(input, work, basis);
      if (!selected) return;
      return api => api.rebind(scope, op, expectedRev, selected).then(outcome);
    }),
  ];
}

function changes(parts: Static<typeof change>[]): PartChange[] {
  return parts.map(({ key, value, sources }) => ({ key, value: copyJson(value), sources }));
}

function select(input: Omit<Static<typeof writes.contract_rebind>, "expectedRev">,
  work: ToolAdmission["work"], basis: ToolAdmission["basis"]): Selection | undefined {
  const { state, workflow, comparison, contractDigest, proof, requirements } = input;
  const base = { work, basis, workflow, comparison, contractDigest };
  if (state === "empty") return proof && !requirements ? { ...base, state, proof } : undefined;
  if (proof || !requirements) return;
  const rows: Extract<Selection, { state: "declared" }>["requirements"][number][] = [];
  for (const { state, use, artifact } of requirements) {
    if (state === "pending" && !artifact) rows.push({ state, use });
    else if (state === "bound" && artifact) rows.push({ state, use, artifact });
    else return;
  }
  const [first, ...rest] = rows;
  return first && { ...base, state, requirements: [first, ...rest] };
}
