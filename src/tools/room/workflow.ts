// PLAN §§3,7 W4. Pi Durable stores rewindable artifact metadata and
// immutable revisions. Guidance selects obligations, never a built-in track.
import type { Context } from "@earendil-works/chord/context";
import {
  defineDoc, defineDocFamily, defineExtension, defineTool, GenerationTask, hook, ToolTask, type HookApi,
} from "@earendil-works/pi-durable";
import { int, obj, opt, str } from "@earendil-works/pi-schema";
import { failure, guidanceText, result, type TextProvider } from "../files/guidance-text.ts";

type WhenRule = { field: string; op: "gt" | "gte" | "eq" | "lt" | "lte"; value: number | string | boolean };
export type WorkflowRequirement = {
  id: string;
  kind: string;
  mustLock?: boolean;
  before?: string[];
  when?: WhenRule;
};
type Metadata = { id: string; kind: string; revision: number; locked: boolean };
export interface WorkflowOptions {
  yaml?: string;
  parseYaml?: (source: string) => unknown;
  text?: TextProvider;
  beforeTools?: readonly string[];
}
const semantics = { scope: "conversation", history: "rewindable", fork: "asOf",
  version: 1, checkpointWhen: () => true } as const;
export const Artifacts = defineDoc<{ items: Record<string, Metadata> }>({
  ...semantics, kind: "rph.artifact.index", initial: () => ({ items: {} }),
});
export const WorkflowObligations = defineDoc<{
  workflow: string | null;
  turnId: string | null;
  required: WorkflowRequirement[];
  facts: Record<string, number | string | boolean>;
}>({
  ...semantics, kind: "rph.workflow.obligations",
  initial: () => ({ workflow: null, turnId: null, required: [], facts: {} }),
});
const Revision = defineDocFamily<{ text: string }, string>({
  ...semantics, kind: "rph.artifact.revision", family: true, initial: text => ({ text }),
});

function whenMatches(rule: WhenRule | undefined, facts: Record<string, number | string | boolean>): boolean {
  if (!rule) return true;
  const actual = facts[rule.field];
  if (actual === undefined) return false;
  switch (rule.op) {
    case "eq": return actual === rule.value;
    case "gt": return typeof actual === "number" && typeof rule.value === "number" && actual > rule.value;
    case "gte": return typeof actual === "number" && typeof rule.value === "number" && actual >= rule.value;
    case "lt": return typeof actual === "number" && typeof rule.value === "number" && actual < rule.value;
    case "lte": return typeof actual === "number" && typeof rule.value === "number" && actual <= rule.value;
  }
}

function toolMatchesBefore(toolName: string, before: readonly string[] | undefined, globalBefore: readonly string[] | undefined): boolean {
  const list = before?.length ? before : globalBefore;
  if (!list?.length) return false;
  return list.some(entry => entry === toolName || entry.endsWith("." + toolName) || entry.replaceAll(".", "_") === toolName);
}

// Standalone subset for a YAML list of flat mappings. The guidance
// resolver can supply its own YAML reader for full guidance documents.
function parseRequirements(source: string) {
  const yaml = source.trim().replace(/^---\r?\n/, "").split(/\r?\n---/)[0];
  if (yaml.startsWith("{")) return JSON.parse(yaml);
  const section = yaml.replace(/[ \t]+#.*$/gm, "").match(/^requiredArtifacts:\s*([\s\S]*)$/);
  if (!section) throw new Error("invalid_workflow");
  const list = section[1].trim();
  const rows = list.startsWith("[") && list.endsWith("]")
    ? list.slice(1, -1).trim().split(/(?<=})\s*,\s*(?=\{)/)
    : list.split(/^\s*-\s+/m);
  return { requiredArtifacts: rows.filter(Boolean).map(row => {
    const fields: Record<string, unknown> = Object.create(null);
    for (const pair of row.trim().replace(/^\{(.*)\}$/, "$1").split(/[,\n]/)) {
      const match = pair.trim().match(/^(id|kind|mustLock):\s*(["']?)([\w.\/:-]+)\2$/);
      if (!match || match[1] in fields) throw new Error("invalid_obligation");
      const [, key, , value] = match;
      fields[key] = key === "mustLock" && /^(true|false)$/.test(value) ? value === "true" : value;
    }
    return fields;
  }) };
}

export function createWorkflowObligationsExtension(options: WorkflowOptions = {}) {
  const text = options.text ?? guidanceText();
  let staticRequired: WorkflowRequirement[] = [];
  if (options.yaml !== undefined) {
    const contract = (options.parseYaml ?? parseRequirements)(options.yaml) as { requiredArtifacts?: WorkflowRequirement[] };
    if (!Array.isArray(contract?.requiredArtifacts)) throw new Error("invalid_obligations");
    staticRequired = contract.requiredArtifacts;
    if (staticRequired.some(r => !r || typeof r.id !== "string" || !r.id ||
      typeof r.kind !== "string" || !r.kind || (r.mustLock !== undefined && typeof r.mustLock !== "boolean")) ||
      new Set(staticRequired.map(r => r.id)).size !== staticRequired.length) throw new Error("invalid_obligations");
  }
  const key = (id: string) => "artifact:" + id;
  const revisionKey = (id: string, revision: number) => key(id) + ":" + revision;
  const identity = str({ minLength: 1 });
  const create = defineTool({
    name: "artifact_create", description: text.tool("artifact_create"), structuredOutputSchema: {},
    parameters: obj({ id: identity, kind: identity, text: str() }),
    execute({ id, kind, text }, api, ctx) {
      return api.commit(async tx => {
        const index = await tx.doc(Artifacts, api.conversationId);
        const dynamic = await tx.doc(WorkflowObligations, api.conversationId);
        const required = [...staticRequired, ...dynamic.required];
        if (index.items[key(id)]) return failure("artifact_exists");
        if (required.some(rule => rule.id === id && rule.kind !== kind)) return failure("kind_mismatch");
        const meta = { id, kind, revision: 1, locked: false };
        await tx.doc(Revision, api.conversationId, revisionKey(id, 1), text);
        index.items[key(id)] = meta;
        return result(meta);
      }, ctx);
    },
  });
  function update(lock: boolean) {
    const name = lock ? "artifact_lock" : "artifact_revise";
    return defineTool({
      name, description: text.tool(name), structuredOutputSchema: {},
      parameters: obj({ id: identity, revision: int(), text: opt(str()) }),
      execute({ id, revision, text }, api, ctx) {
        return api.commit(async tx => {
          const meta = (await tx.doc(Artifacts, api.conversationId)).items[key(id)];
          if (!meta) return failure("missing");
          if (meta.revision !== revision) return failure("revision_mismatch");
          if (meta.locked) return failure("locked");
          if (lock) meta.locked = true;
          else {
            if (text === undefined) return failure("text_missing");
            meta.revision++;
            await tx.doc(Revision, api.conversationId, revisionKey(id, meta.revision), text);
          }
          return result({ ...meta });
        }, ctx);
      },
    });
  }
  const read = defineTool({
    name: "artifact_read", description: text.tool("artifact_read"), structuredOutputSchema: {}, replay: "safe",
    parameters: obj({ id: identity, revision: opt(int()) }),
    async execute({ id, revision }, api, ctx) {
      const meta = (await api.snapshot(Artifacts, api.conversationId, ctx))?.items[key(id)];
      if (!meta) return failure("missing");
      const rev = revision ?? meta.revision;
      const record = await api.snapshot(Revision, api.conversationId, revisionKey(id, rev), ctx);
      return record ? result({ ...meta, revision: rev, locked: meta.locked && rev === meta.revision, ...record })
        : failure("missing");
    },
  });
  const list = defineTool({
    name: "artifact_list", description: text.tool("artifact_list"), structuredOutputSchema: {}, replay: "safe",
    parameters: obj({}),
    async execute(_, api, ctx) {
      return result({ items: Object.values((await api.snapshot(Artifacts, api.conversationId, ctx))?.items ?? {}) });
    },
  });
  async function check(api: HookApi, ctx: Context, beforeTool?: string) {
    const dynamic = await api.snapshot(WorkflowObligations, api.conversationId, ctx);
    const facts = dynamic?.facts ?? {};
    const active = [...staticRequired, ...(dynamic?.required ?? [])].filter(r =>
      whenMatches(r.when, facts) && (beforeTool === undefined || toolMatchesBefore(beforeTool, r.before, options.beforeTools)),
    );
    if (!active.length) return;
    const index = await api.snapshot(Artifacts, api.conversationId, ctx);
    const missing = active.filter(r => {
      const item = index?.items[key(r.id)];
      return !item || item.kind !== r.kind || (r.mustLock && !item.locked);
    });
    if (!missing.length) return;
    return text.prompt("workflow-obligations", { missing: JSON.stringify(missing) }) ||
      JSON.stringify({ code: "required_artifacts", missing });
  }
  return defineExtension({
    name: "rph.workflow", tools: [create, update(false), update(true), read, list],
    hooks: [
      hook(GenerationTask, { async onYield(_, api, ctx) {
        const message = await check(api, ctx);
        if (message) return { kind: "continue", continue: message };
      } }),
      hook(ToolTask, { async beforeTool(call, api, ctx) {
        const block = await check(api, ctx, call.name);
        if (block) return { block: await api.memo("rph.workflow.block", block, ctx) };
      }, async afterTool(_, outcome, api, ctx) {
        if (!outcome.diagnostics?.some(item => item.code === "blocked")) return;
        const block = await api.memo<string>("rph.workflow.block", ctx);
        if (block) return { isError: true, output: [{ type: "text", text: block }] };
      } }),
    ],
  });
}
