// §4.88 and §5.delivery. Pi's ContextView supplies history and pi-ai supplies the
// final payload. A binding names one part, never a search for similar text elsewhere.
import type { Message } from "@earendil-works/pi-ai";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { Basis, Delivery, Ref, SourceMaterial, Span, TrustedScope } from "../contract/evidence";
import type { WorkRef } from "../contract/work";
import { checkView, sentOf } from "../durable/edits";
import type { projectRequest } from "../durable/context";
import type { createEvidence } from "./service";
import type { ResultHistory } from "./transaction";
import type { BriefingAttempt } from "./briefing";
import { bounded, check, digest, key } from "./storage";

export interface RequestPart {
  id: string;
  material: SourceMaterial;
  // Omitted entries have unknown coverage even when their text appears elsewhere.
  // Request-only additions have no durable entry.
  position?: {
    entry?: number;
    message: number;
    block: number;
    part: string;
    form: Delivery["form"];
    span: Span;
    digest: string;
    sourceSpan?: Span;
    alternative?: Ref;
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
  history?: ResultHistory;
  briefing?: BriefingAttempt;
}

export interface WireEvidence {
  check(body?: unknown): Promise<void>;
  payload(value: unknown, api?: string): Promise<void>;
  transport(value: unknown): Promise<void>;
  response(status?: number): Promise<void>;
  repeat(warm?: boolean): Promise<WireEvidence>;
}

export type BeginRequest = (input: { loop?: import("../loop/types").AgentWork; call: number; messages: readonly Message[]; fallback: boolean }) =>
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
  planFor: (input: Parameters<BeginRequest>[0]) => Promise<RequestPlan>,
  live: (run: (active: ReturnType<typeof createEvidence>) => Promise<void>) => Promise<void> = run => run(service)): BeginRequest {
  return async (input) => {
    const plan = await planFor(input);
    const { bytes, scan } = service.limits(scope);
    bounded([plan.basis, plan.parts, plan.work, plan.recipient, plan.request], bytes);
    check(plan.parts.length <= scan, "overloaded");
    const projected = plan.projection;
    check(projected.view.entries.length <= scan && projected.messages.length <= scan && input.messages.length <= scan, "overloaded");
    const { recipient, work, parts } = structuredClone({ recipient: plan.recipient, work: plan.work, parts: plan.parts });
    const sources = new Set(plan.basis.sources.map(ref => key(ref)));
    const refs = parts.flatMap(({ material, position }) => [material.source, ...material.requiredBy ? [material.requiredBy] : [],
      ...material.recoveryRef ? [material.recoveryRef] : [], ...position?.alternative ? [position.alternative] : []]);
    const basis: Basis = { ...structuredClone(plan.basis), sources: [...new Map([...plan.basis.sources, ...refs].map(r => [key(r), r])).values()] };
    // A cached opening from before a withdrawal may not be used, even as a notice.
    if (projected.restricted) {
      const systems = (messages: readonly Message[]) => {
        const entries = messages.filter(message => message.role === "system");
        bounded(entries, bytes);
        return entries.map(sentOf);
      };
      check(key(systems(input.messages)) === key(systems(projected.messages)), "stale");
    }
    const conversation = String(plan.conversation);
    const guard = (preflight = false) => live(async service => {
      await service.authorizeSources(scope, recipient, refs);
      await service.verify(scope, basis, async (tx, writer) => {
        await checkView(tx, plan.conversation, projected.view);
        if (preflight) for (const [i, part] of parts.entries()) {
          const value = anchors[i];
          if (value !== undefined) check(await writer.proves(plan.conversation, recipient, part, value), "stale");
        }
      });
      check(service.authorized(scope, refs), "forbidden");
    });
    await guard();
    let remaining = bytes;
    check(new Set(parts.map((part) => part.id)).size === parts.length);
    const groups = new Map<number, Set<number>>();
    const anchors = parts.map(({ material, position }) => {
      check(sources.has(key(material.source)), "unknown");
      if (!position) return;
      const { entry, message, block, span, digest: expected, form } = position;
      check(Number.isSafeInteger(message) && Number.isSafeInteger(block) && block >= 0 && !!position.part);
      check(span.to >= span.from && (remaining -= span.to - span.from) >= 0, "overloaded");
      const source = projected.sources[message];
      if (source && "entry" in source && source.entries && !groups.has(message)) {
        check(source.entries.length <= scan, "overloaded");
        groups.set(message, new Set(source.entries));
      }
      const belongs = entry === undefined ? message >= projected.history :
        source && "entry" in source && (source.entry === entry || groups.get(message)?.has(entry));
      const candidate = projected.messages[message];
      if (!belongs || !candidate || form === "missing" || form === "unknown" || form === "superseded") return;
      if (form === "whole" && expected !== material.source.digest) return;
      const sent = input.messages[message];
      if (!sent || sent.role !== candidate.role || slice(textAt(candidate, block), span, expected) === undefined) return;
      return slice(textAt(sent, block), span, expected);
    });

    function required(proof: Set<number>) {
      check(parts.every((binding, i) => binding.material.mode === "reference" || proof.has(i)), "unknown");
    }

    async function begin(request: string): Promise<WireEvidence> {
      const briefing = request === plan.request ? plan.briefing : undefined;
      let stamp: string | undefined;
      let serialized: string | undefined;
      let checked = false;
      let dispatched = false;
      let prepared = new Set<number>();
      let sent = new Set<number>();
      async function record(status: Delivery["status"], proved: Set<number>) {
        await live(service => service.commit(scope, async (writer) => {
          if (status === "request-visible") {
            await writer.verify(basis);
            stamp = await writer.claim(work, request, recipient, plan.conversation, projected.view, plan.history, briefing?.claim());
          }
          for (const [i, binding] of parts.entries()) {
            const { material, position } = binding;
            const common = { ...material, id: key(request, binding.id), recipient, conversation, request };
            if (status === "request-visible") {
              await writer.observe(work, { ...common, status: "offered", form: "unknown" });
              const anchor = anchors[i];
              if (anchor !== undefined && !await writer.proves(plan.conversation, recipient, binding, anchor)) {
                anchors[i] = undefined;
              }
              if (position && anchors[i] !== undefined) await writer.observe(work, { ...common, status: "admitted", form: position.form,
                ...(position.entry !== undefined ? { entry: String(position.entry) } : {}) });
            }
            if (!position) {
              if (status === "request-visible") await writer.observe(work, { ...common, status: "unknown", form: "unknown" });
              continue;
            }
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
        }, status === "request-visible" ? plan.history : undefined));
      }
      try {
        await record("request-visible", new Set(anchors.keys()));
      } catch (error) {
        // The delivery transaction may have rolled back after claim.
        plan.history?.close();
        throw error;
      }
      required(new Set(anchors.flatMap((value, i) => value === undefined ? [] : [i])));
      if (briefing) briefing.stamp = stamp;
      return {
        async check(body) {
          await guard(true);
          check(!checked && !dispatched, "uncertain");
          if (briefing) check(typeof body === "string" && body === serialized, "unknown");
          sent = typeof body === "string" && body === serialized ? prepared : new Set();
          required(sent);
          checked = true;
        },
        async payload(value, api) {
          await guard();
          check(!checked && !dispatched && serialized === undefined, "uncertain");
          if (parts.length || briefing) {
            bounded(value, bytes);
            serialized = JSON.stringify(value);
            check(typeof serialized === "string" && serialized.length <= bytes && Buffer.byteLength(serialized) <= bytes, "overloaded");
            briefing?.payload(api, JSON.parse(serialized));
          }
          prepared = new Set(parts.flatMap((binding, i) => {
            const position = binding.position;
            if (!position || !binding.wire || anchors[i] === undefined) return [];
            const { from, to } = binding.wire.span;
            if (to - from !== anchors[i]!.length || binding.wire.path.length > scan) return [];
            return wireText(value, binding) === anchors[i] ? [i] : [];
          }));
          required(prepared);
        },
        async transport(body) {
          check(checked && !dispatched, "uncertain");
          dispatched = true;
          if (typeof body !== "string" || body !== serialized) sent = new Set();
          await record("transport", sent);
          if (briefing) {
            check(typeof body === "string" && serialized === body, "uncertain");
            briefing.transport();
          }
          required(sent);
        },
        async response(status) {
          await record("response", dispatched ? sent : new Set());
          briefing?.response(status);
        },
        repeat: async warm => {
          check(!briefing || warm, "uncertain");
          await guard();
          return begin(crypto.randomUUID());
        },
      };
    }
    return begin(plan.request);
  };
}
