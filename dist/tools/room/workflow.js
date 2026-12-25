import { defineDoc, defineDocFamily, defineExtension, defineTool, GenerationTask, hook, ToolTask, } from "@earendil-works/pi-durable";
import { int, obj, opt, str } from "@earendil-works/pi-schema";
import { canSeatObserve, MuxArtifactDocFamily, MuxSeatsDocToken } from "pi-multiplex";
import { resolveEffectiveActorId } from "../../core/actors/registry.js";
import { ArtifactAmendments, artifactMeta } from "../../multiplex/adapter/amendments.js";
import { seatId } from "../../multiplex/adapter/index.js";
import { failure, guidanceText, result } from "../files/guidance-text.js";
const semantics = { scope: "conversation", history: "rewindable", fork: "asOf",
    version: 1, checkpointWhen: () => true };
export const Artifacts = defineDoc({
    ...semantics, kind: "rph.artifact.index", initial: () => ({ items: {} }),
});
export const WorkflowObligations = defineDoc({
    ...semantics, kind: "rph.workflow.obligations",
    initial: () => ({ workflow: null, turnId: null, required: [], facts: {} }),
});
const Revision = defineDocFamily({
    ...semantics, kind: "rph.artifact.revision", family: true, initial: text => ({ text }),
});
function whenMatches(rule, facts) {
    if (!rule)
        return true;
    const actual = facts[rule.field];
    if (actual === undefined)
        return false;
    switch (rule.op) {
        case "eq": return actual === rule.value;
        case "gt": return typeof actual === "number" && typeof rule.value === "number" && actual > rule.value;
        case "gte": return typeof actual === "number" && typeof rule.value === "number" && actual >= rule.value;
        case "lt": return typeof actual === "number" && typeof rule.value === "number" && actual < rule.value;
        case "lte": return typeof actual === "number" && typeof rule.value === "number" && actual <= rule.value;
    }
}
function toolMatchesBefore(toolName, before, globalBefore) {
    const list = before?.length ? before : globalBefore;
    if (!list?.length)
        return false;
    return list.some(entry => entry === toolName || entry.endsWith("." + toolName) || entry.replaceAll(".", "_") === toolName);
}
// Standalone subset for a YAML list of flat mappings. The guidance
// resolver can supply its own YAML reader for full guidance documents.
function parseRequirements(source) {
    const yaml = source.trim().replace(/^---\r?\n/, "").split(/\r?\n---/)[0];
    if (yaml.startsWith("{"))
        return JSON.parse(yaml);
    const section = yaml.replace(/[ \t]+#.*$/gm, "").match(/^requiredArtifacts:\s*([\s\S]*)$/);
    if (!section)
        throw new Error("invalid_workflow");
    const list = section[1].trim();
    const rows = list.startsWith("[") && list.endsWith("]")
        ? list.slice(1, -1).trim().split(/(?<=})\s*,\s*(?=\{)/)
        : list.split(/^\s*-\s+/m);
    return { requiredArtifacts: rows.filter(Boolean).map(row => {
            const fields = Object.create(null);
            for (const pair of row.trim().replace(/^\{(.*)\}$/, "$1").split(/[,\n](?=\s*[\w]+\s*:)/)) {
                const before = pair.trim().match(/^before:\s*\[([^\]]*)\]$/);
                if (before) {
                    if ("before" in fields)
                        throw new Error("invalid_obligation");
                    fields.before = before[1].trim() ? before[1].split(",").map(entry => {
                        const name = entry.trim().match(/^(["']?)([\w.\/:-]+)\1$/);
                        if (!name)
                            throw new Error("invalid_obligation");
                        return name[2];
                    }) : [];
                    continue;
                }
                const match = pair.trim().match(/^(id|kind|mustLock|requiresFreshLock):\s*(["']?)([\w.\/:-]+)\2$/);
                if (!match || match[1] in fields)
                    throw new Error("invalid_obligation");
                const [, key, , value] = match;
                fields[key] = key === "mustLock" && /^(true|false)$/.test(value) ? value === "true" : value;
            }
            return fields;
        }) };
}
// A conversation index can predate another seat's edit. Prefer the session
// record whenever one exists, and never fall back through a denied membrane.
async function resolveRequirements(reader, conversationId, ctx, ids, index, shared, artifacts) {
    const values = new Map();
    const [effectiveId, roster] = await Promise.all([
        resolveEffectiveActorId(reader, conversationId, ctx),
        reader.snapshot(MuxSeatsDocToken, "roster", ctx),
    ]);
    const seat = effectiveId && roster?.seats[seatId(effectiveId)];
    await Promise.all([...ids].map(async (id) => {
        if (shared?.has(id)) {
            const meta = shared.get(id);
            if (meta)
                values.set(id, meta);
            return;
        }
        const doc = await reader.snapshot(MuxArtifactDocFamily, id, ctx);
        if (doc) {
            if (seat && canSeatObserve(seat, doc.membrane)) {
                const state = await reader.snapshot(ArtifactAmendments, id, ctx);
                values.set(id, artifactMeta(doc, state));
            }
            return;
        }
        // A fork has no local mux rows until its first edit. The worker's
        // artifact reader resolves those from the immutable ancestry.
        const local = index[artifactKey(id)];
        const item = artifacts ? await artifacts.read(conversationId, id, undefined, ctx) : local;
        if (item)
            values.set(id, item);
    }));
    return values;
}
function fresh(item) {
    return item?.lockState === undefined ? item?.locked === true : item.lockState === "locked";
}
function satisfied(rule, items, local) {
    const item = items.get(rule.id);
    // A peer may use only a published lock. The author may still meet a
    // local drafting requirement when the workflow explicitly allows it.
    return !!item && item.kind === rule.kind && ((!!local && !rule.mustLock) || fresh(item)) &&
        (!rule.requiresFreshLock || fresh(items.get(rule.requiresFreshLock)));
}
export function createWorkflowObligationsExtension(options = {}) {
    const text = options.text ?? guidanceText();
    let staticRequired = [];
    if (options.yaml !== undefined) {
        const contract = (options.parseYaml ?? parseRequirements)(options.yaml);
        if (!Array.isArray(contract?.requiredArtifacts))
            throw new Error("invalid_obligations");
        staticRequired = contract.requiredArtifacts;
        if (staticRequired.some(r => !r || typeof r.id !== "string" || !r.id ||
            typeof r.kind !== "string" || !r.kind ||
            (r.before !== undefined && (!Array.isArray(r.before) || r.before.some(name => typeof name !== "string" || !name))) ||
            (r.requiresFreshLock !== undefined && (typeof r.requiresFreshLock !== "string" || !r.requiresFreshLock)) ||
            (r.mustLock !== undefined && typeof r.mustLock !== "boolean")) ||
            new Set(staticRequired.map(r => r.id)).size !== staticRequired.length)
            throw new Error("invalid_obligations");
    }
    const key = (id) => "artifact:" + id;
    const revisionKey = (id, revision) => key(id) + ":" + revision;
    const identity = str({ minLength: 1 });
    const artifacts = options.artifacts;
    function outcome({ ok, item, error }) {
        return ok && item ? result(item) : failure(error ?? "artifact_unavailable");
    }
    const create = defineTool({
        name: "artifact_create", description: text.tool("artifact_create"), structuredOutputSchema: {},
        parameters: obj({ id: identity, kind: identity, text: str() }),
        async execute({ id, kind, text }, api, ctx) {
            if (artifacts) {
                if (staticRequired.some(rule => rule.id === id && rule.kind !== kind))
                    return failure("kind_mismatch");
                return artifacts.mutate(api.conversationId, { action: "create", id, kind, text }, ctx).then(outcome);
            }
            return api.commit(async (tx) => {
                const index = await tx.doc(Artifacts, api.conversationId);
                const dynamic = await tx.doc(WorkflowObligations, api.conversationId);
                const required = [...staticRequired, ...dynamic.required];
                if (index.items[key(id)])
                    return failure("artifact_exists");
                if (required.some(rule => rule.id === id && rule.kind !== kind))
                    return failure("kind_mismatch");
                const meta = { id, kind, revision: 1, locked: false };
                await tx.doc(Revision, api.conversationId, revisionKey(id, 1), text);
                index.items[key(id)] = meta;
                return result(meta);
            }, ctx);
        },
    });
    function update(lock) {
        const name = lock ? "artifact_lock" : "artifact_revise";
        return defineTool({
            name, description: text.tool(name), structuredOutputSchema: {},
            parameters: obj({ id: identity, revision: int(), text: opt(str()) }),
            async execute({ id, revision, text }, api, ctx) {
                if (artifacts) {
                    if (lock)
                        return artifacts.mutate(api.conversationId, { action: "lock", id, revision }, ctx).then(outcome);
                    if (text === undefined)
                        return failure("text_missing");
                    return artifacts.mutate(api.conversationId, { action: "revise", id, revision, text }, ctx).then(outcome);
                }
                return api.commit(async (tx) => {
                    const meta = (await tx.doc(Artifacts, api.conversationId)).items[key(id)];
                    if (!meta)
                        return failure("missing");
                    if (meta.revision !== revision)
                        return failure("revision_mismatch");
                    if (meta.locked)
                        return failure("locked");
                    if (lock)
                        meta.locked = true;
                    else {
                        if (text === undefined)
                            return failure("text_missing");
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
            if (artifacts) {
                const item = await artifacts.read(api.conversationId, id, revision, ctx);
                return item ? result(item) : failure("missing");
            }
            const meta = (await api.snapshot(Artifacts, api.conversationId, ctx))?.items[key(id)];
            if (!meta)
                return failure("missing");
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
            if (artifacts)
                return result({ items: (await artifacts.list(api.conversationId, ctx)).items });
            return result({ items: Object.values((await api.snapshot(Artifacts, api.conversationId, ctx))?.items ?? {}) });
        },
    });
    async function check(api, ctx, beforeTool) {
        const dynamic = await api.snapshot(WorkflowObligations, api.conversationId, ctx);
        const facts = dynamic?.facts ?? {};
        const active = [...staticRequired, ...(dynamic?.required ?? [])].filter(r => whenMatches(r.when, facts) && (beforeTool === undefined || toolMatchesBefore(beforeTool, r.before, options.beforeTools)));
        if (!active.length)
            return;
        const index = await api.snapshot(Artifacts, api.conversationId, ctx);
        const ids = new Set(active.flatMap(r => r.requiresFreshLock ? [r.id, r.requiresFreshLock] : [r.id]));
        const items = await resolveRequirements(api, api.conversationId, ctx, ids, index?.items ?? {}, undefined, artifacts);
        const missing = active.filter(r => !satisfied(r, items, index?.items[key(r.id)]));
        if (!missing.length)
            return;
        return text.prompt("workflow-obligations", { missing: JSON.stringify(missing) }) ||
            JSON.stringify({ code: "required_artifacts", missing });
    }
    return defineExtension({
        name: "rph.workflow", tools: [create, update(false), update(true), read, list],
        hooks: [
            hook(GenerationTask, { async onYield(_, api, ctx) {
                    const message = await check(api, ctx);
                    if (message)
                        return { kind: "continue", continue: message };
                } }),
            hook(ToolTask, { async beforeTool(call, api, ctx) {
                    const block = await check(api, ctx, call.name);
                    if (block)
                        return { block: await api.memo("rph.workflow.block", block, ctx) };
                }, async afterTool(_, outcome, api, ctx) {
                    if (!outcome.diagnostics?.some(item => item.code === "blocked"))
                        return;
                    const block = await api.memo("rph.workflow.block", ctx);
                    if (block)
                        return { isError: true, output: [{ type: "text", text: block }] };
                } }),
        ],
    });
}
const artifactKey = (id) => "artifact:" + id;
const artifactRevKey = (id, revision) => artifactKey(id) + ":" + revision;
export async function listSessionArtifacts(harness, conversationId, ctx, limit = 100, shared) {
    const max = Math.max(1, Math.min(500, limit));
    const index = await harness.snapshot(Artifacts, conversationId, ctx);
    const dynamic = await harness.snapshot(WorkflowObligations, conversationId, ctx);
    const required = dynamic?.required ?? [];
    const ids = new Set([...Object.values(index?.items ?? {}).map(item => item.id),
        ...required.flatMap(r => r.requiresFreshLock ? [r.id, r.requiresFreshLock] : [r.id]), ...shared?.keys() ?? []]);
    const items = await resolveRequirements(harness, conversationId, ctx, ids, index?.items ?? {}, shared);
    const all = [...items.values()].sort((a, b) => a.id.localeCompare(b.id));
    const facts = dynamic?.facts ?? {};
    const obligations = required.map(rule => {
        const { requiresFreshLock, ...req } = rule;
        const active = whenMatches(req.when, facts);
        const item = items.get(req.id);
        return {
            ...req, active, satisfied: !active || satisfied(rule, items, index?.items[artifactKey(req.id)]),
            ...(item ? { currentRevision: item.revision, locked: fresh(item) } : {}),
        };
    });
    return {
        items: all.slice(0, max),
        total: all.length,
        workflow: dynamic?.workflow ?? null,
        turnId: dynamic?.turnId ?? null,
        facts,
        obligations,
    };
}
export async function readSessionArtifact(harness, conversationId, id, ctx, options = {}) {
    const meta = (await harness.snapshot(Artifacts, conversationId, ctx))?.items[artifactKey(id)];
    if (!meta)
        return null;
    const rev = options.revision ?? meta.revision;
    const record = await harness.snapshot(Revision, conversationId, artifactRevKey(id, rev), ctx);
    if (!record)
        return null;
    let history;
    if (options.includeHistory) {
        const cap = Math.max(1, Math.min(100, options.historyLimit ?? 25));
        const start = Math.max(1, meta.revision - cap + 1);
        const rows = await Promise.all(Array.from({ length: meta.revision - start + 1 }, async (_, idx) => {
            const r = start + idx;
            const doc = await harness.snapshot(Revision, conversationId, artifactRevKey(id, r), ctx);
            return doc ? { revision: r, text: doc.text } : undefined;
        }));
        history = rows.filter((row) => row !== undefined);
    }
    return {
        ...meta,
        revision: rev,
        locked: meta.locked && rev === meta.revision,
        text: record.text,
        ...(history ? { history } : {}),
    };
}
export async function mutateSessionArtifact(harness, conversationId, op, ctx) {
    const conv = await harness.conversation(conversationId, ctx);
    if (!conv)
        return { ok: false, error: "conversation_missing" };
    return conv.commit(async (tx) => {
        const index = await tx.doc(Artifacts, conversationId);
        const dynamic = await tx.doc(WorkflowObligations, conversationId);
        const k = artifactKey(op.id);
        if (op.action === "create") {
            if (!op.kind)
                return { ok: false, error: "kind_missing" };
            if (op.text === undefined)
                return { ok: false, error: "text_missing" };
            if (index.items[k])
                return { ok: false, error: "artifact_exists" };
            if (dynamic.required.some(rule => rule.id === op.id && rule.kind !== op.kind))
                return { ok: false, error: "kind_mismatch" };
            const meta = { id: op.id, kind: op.kind, revision: 1, locked: false };
            await tx.doc(Revision, conversationId, artifactRevKey(op.id, 1), op.text);
            index.items[k] = meta;
            return { ok: true, item: { ...meta } };
        }
        const meta = index.items[k];
        if (!meta)
            return { ok: false, error: "missing" };
        if (op.revision === undefined || meta.revision !== op.revision)
            return { ok: false, error: "revision_mismatch" };
        if (op.action === "lock") {
            if (meta.locked)
                return { ok: false, error: "locked" };
            meta.locked = true;
            return { ok: true, item: { ...meta } };
        }
        if (op.text === undefined)
            return { ok: false, error: "text_missing" };
        if (op.action === "revise" && meta.locked)
            return { ok: false, error: "locked" };
        meta.revision++;
        await tx.doc(Revision, conversationId, artifactRevKey(op.id, meta.revision), op.text);
        return { ok: true, item: { ...meta } };
    }, ctx);
}
//# sourceMappingURL=workflow.js.map