// PLAN §§3,7 W4. Pi Durable stores rewindable artifact metadata and
// immutable revisions. Guidance selects obligations, never a built-in track.
import type { Context } from "@earendil-works/chord/context";
import {
  defineDoc, defineDocFamily, defineExtension, defineTool, GenerationTask, hook, ToolTask, type HookApi,
} from "@earendil-works/pi-durable";
import { int, obj, opt, str } from "@earendil-works/pi-schema";
import { failure, guidanceText, result, type TextProvider } from "../files/guidance-text.ts";

type Requirement = { id: string; kind: string; mustLock?: boolean };
type Metadata = { id: string; kind: string; revision: number; locked: boolean };
export interface WorkflowOptions {
  yaml: string;
  parseYaml?: (source: string) => unknown;
  text?: TextProvider;
  beforeTools?: readonly string[];
}
const semantics = { scope: "conversation", history: "rewindable", fork: "asOf",
  version: 1, checkpointWhen: () => true } as const;
export const Artifacts = defineDoc<{ items: Record<string, Metadata> }>({
  ...semantics, kind: "rph.artifact.index", initial: () => ({ items: {} }),
});
const Revision = defineDocFamily<{ text: string }, string>({
  ...semantics, kind: "rph.artifact.revision", family: true, initial: text => ({ text }),
});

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

export function createWorkflowObligationsExtension(options: WorkflowOptions) {
  const text = options.text ?? guidanceText();
  const contract = (options.parseYaml ?? parseRequirements)(options.yaml) as { requiredArtifacts?: Requirement[] };
  if (!Array.isArray(contract?.requiredArtifacts)) throw new Error("invalid_obligations");
  const required = contract.requiredArtifacts;
  if (required.some(r => !r || typeof r.id !== "string" || !r.id ||
    typeof r.kind !== "string" || !r.kind || (r.mustLock !== undefined && typeof r.mustLock !== "boolean")) ||
    new Set(required.map(r => r.id)).size !== required.length) throw new Error("invalid_obligations");
  const key = (id: string) => "artifact:" + id;
  const revisionKey = (id: string, revision: number) => key(id) + ":" + revision;
  const identity = str({ minLength: 1 });
  const create = defineTool({
    name: "artifact_create", description: text.tool("artifact_create"), structuredOutputSchema: {},
    parameters: obj({ id: identity, kind: identity, text: str() }),
    execute({ id, kind, text }, api, ctx) {
      return api.commit(async tx => {
        const index = await tx.doc(Artifacts, api.conversationId);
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
  async function check(api: HookApi, ctx: Context) {
    const index = await api.snapshot(Artifacts, api.conversationId, ctx);
    const missing = required.filter(r => {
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
        if (!options.beforeTools?.includes(call.name)) return;
        const block = await check(api, ctx);
        if (block) return { block: await api.memo("rph.workflow.block", block, ctx) };
      }, async afterTool(_, outcome, api, ctx) {
        if (!outcome.diagnostics?.some(item => item.code === "blocked")) return;
        const block = await api.memo<string>("rph.workflow.block", ctx);
        if (block) return { isError: true, output: [{ type: "text", text: block }] };
      } }),
    ],
  });
}
