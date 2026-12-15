// §4.88 and §5.delivery. Pi's ContextView supplies history and pi-ai supplies the
// final payload. A binding names one part, never a search for similar text elsewhere.
import type { Message } from "@earendil-works/pi-ai";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { Basis, Delivery, SourceMaterial, Span, TrustedScope } from "../contract/evidence";
import type { WorkRef } from "../contract/work";
import { checkView, sentOf } from "../durable/edits";
import type { projectRequest } from "../durable/context";
import type { createEvidence } from "./service";
import { check, digest, key } from "./storage";

export interface RequestPart {
  id: string;
  material: SourceMaterial;
  // Absence means offered only. Omitted entries are not visible even when their text
  // appears elsewhere. Request-only additions have no durable entry.
  position?: {
    entry?: number;
    message: number;
    block: number;
    part: string;
    form: Delivery["form"];
    span: Span;
    digest: string;
  };
  // Supplied only by a transform with a proved mapping to a provider field.
  wire?: { path: readonly (string | number)[]; span: Span };
}

export interface RequestPlan {
  projection: ReturnType<typeof projectRequest>;
  conversation: ConversationId;
  recipient: string;
  request: string;
  work: WorkRef;
  basis: Basis;
  parts: readonly RequestPart[];
}

export interface WireEvidence {
  check(): Promise<void>;
  payload(value: unknown): Promise<void>;
  transport(value: unknown): Promise<void>;
  response(): Promise<void>;
  repeat(): Promise<WireEvidence>;
}

export type BeginRequest = (input: { call: number; messages: readonly Message[]; fallback: boolean }) =>
  Promise<WireEvidence>;

function textAt(message: Message, at: number): string | undefined {
  if (typeof message.content === "string") return at === 0 ? message.content : undefined;
  const part = message.content[at];
  return part?.type === "text" ? part.text : undefined;
}

function slice(text: unknown, span: Span, expected: string): string | undefined {
  if (typeof text !== "string" || !Number.isSafeInteger(span.from) || !Number.isSafeInteger(span.to)
    || span.from < 0 || span.to < span.from || span.to > text.length) return;
  const value = text.slice(span.from, span.to);
  return value.isWellFormed() && digest(value) === expected ? value : undefined;
}

function wireText(payload: unknown, binding: RequestPart) {
  if (!binding.wire || !binding.position) return;
  let value = payload;
  for (const step of binding.wire.path) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, step)) return;
    value = (value as Record<string, unknown>)[step];
  }
  return slice(value, binding.wire.span, binding.position.digest);
}

export function requestHooks(service: ReturnType<typeof createEvidence>, scope: TrustedScope,
  planFor: (input: Parameters<BeginRequest>[0]) => Promise<RequestPlan>): BeginRequest {
  return async (input) => {
    const plan = await planFor(input);
    const { projection: projected, recipient, work, basis, parts } = plan;
    // A cached opening from before a withdrawal may not be used, even as a notice.
    if (projected.restricted) {
      const systems = (messages: readonly Message[]) => messages.filter((message) => message.role === "system").map(sentOf);
      check(key(systems(input.messages)) === key(systems(projected.messages)), "stale");
    }
    const conversation = String(plan.conversation);
    const refs = parts.flatMap(({ material }) => [material.source, ...material.requiredBy ? [material.requiredBy] : [],
      ...material.recoveryRef ? [material.recoveryRef] : []]);
    const guard = async () => {
      await service.authorizeSources(scope, recipient, refs);
      await service.verify(scope, basis, (tx) => checkView(tx, plan.conversation, projected.view));
    };
    await guard();
    const sources = new Set(basis.sources.map((ref) => key(ref)));
    check(new Set(parts.map((part) => part.id)).size === parts.length);
    const anchors = parts.map(({ material, position }) => {
      check(sources.has(key(material.source)), "unknown");
      if (!position) return;
      const { entry, message, block, span, digest: expected, form } = position;
      const source = projected.sources[message];
      const belongs = entry === undefined ? message >= projected.history :
        source && "entry" in source && (source.entry === entry || source.entries?.some((id) => id === entry));
      const candidate = projected.messages[message];
      if (!belongs || !candidate || form === "missing" || form === "unknown" || form === "superseded") return;
      if (form === "whole" && expected !== material.source.digest) return;
      const sent = input.messages[message];
      if (!sent || sent.role !== candidate.role || slice(textAt(candidate, block), span, expected) === undefined) return;
      return slice(textAt(sent, block), span, expected);
    });

    async function begin(request: string): Promise<WireEvidence> {
      let prepared = new Set<number>();
      let sent = new Set<number>();
      async function record(status: Delivery["status"], proved: Set<number>) {
        await service.commit(scope, async (writer) => {
          if (status === "request-visible") {
            await writer.verify(basis);
            await writer.claim(work, request, recipient, plan.conversation, projected.view);
          }
          for (const [i, binding] of parts.entries()) {
            const { material, position } = binding;
            const common = { ...material, id: key(request, binding.id), recipient, conversation, request };
            if (status === "request-visible") {
              await writer.observe(work, { ...common, status: "offered", form: "unknown" });
              if (!position) continue;
              if (position.entry !== undefined && !await writer.bound(plan.conversation, position.entry, position.part, material)) {
                anchors[i] = undefined;
              }
              if (anchors[i] !== undefined) await writer.observe(work, { ...common, status: "admitted", form: position.form,
                ...(position.entry !== undefined ? { entry: String(position.entry) } : {}) });
            }
            if (!position) continue;
            const value = anchors[i];
            const span = status === "request-visible" ? position.span : binding.wire?.span;
            const known = proved.has(i) && value !== undefined && span;
            await writer.observe(work, {
              ...common, status: status === "request-visible" && !known ? "unknown" : status,
              form: known ? position.form : "unknown",
              ...(known && position.entry !== undefined ? { entry: String(position.entry) } : {}),
              ...(known ? { size: value.length, unit: "utf16", span: { ...span, part: position.part, digest: digest(value) } } : {}),
            });
          }
        });
      }
      await record("request-visible", new Set(anchors.keys()));
      return {
        check: guard,
        async payload(value) {
          await guard();
          prepared = new Set(parts.flatMap((binding, i) => anchors[i] !== undefined && wireText(value, binding) === anchors[i] ? [i] : []));
        },
        async transport(value) {
          sent = new Set([...prepared].filter((i) => wireText(value, parts[i]!) === anchors[i]));
          await record("transport", sent);
        },
        response: () => record("response", sent),
        repeat: async () => { await guard(); return begin(crypto.randomUUID()); },
      };
    }
    return begin(plan.request);
  };
}
