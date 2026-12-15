// §5.delivery and D85. A source bound to a Pi entry keeps its original coordinates
// separately from the spans of the current request. Only the request hook proves delivery.
import { createHash } from "node:crypto";
import type { Message } from "@earendil-works/pi-ai";
import type { ConversationId, EntryId } from "@earendil-works/pi-durable";
import type { Ref, ScopeRef, SourceMaterial, Span } from "../contract";
import type { RequestPart } from "../evidence/request";

export interface WindowOrigin {
  session: string;
  author: string;
  recipient: string;
  incarnation: string;
  conversation: ConversationId;
  path: ScopeRef;
}

export interface WindowSource {
  name: string;
  whole?: true;
  origin: WindowOrigin;
  material: SourceMaterial;
  ranges: (Span & { message: number })[];
  // An inherited note keeps its own provenance. It is never a new note by this reader.
  prior?: { origin: WindowOrigin; ref: Ref; text: string };
}

export interface WindowPart {
  name: string;
  source: WindowSource;
  text: string;
  // Only an effective (non-replay) let_go can produce a note.
  accepted?: { call: string; text: string };
  visible: ({ message: Message; span: Span } & (
    { pointer: false; sourceSpan: Span } | { pointer: true }
  ))[];
  omitted?: number;
}

// Host resolves a saved Pi entry against the actual conversation projection.
// "absent" is a proven omission (e.g. after compaction), never a failed lookup.
export type CopyCheck = (source: WindowSource, work: readonly Message[]) => Message | "absent" | "unknown";
export type SourceCheck = (source: WindowSource) => boolean;

export function sourceDigest(text: string): string {
  if (!text.isWellFormed()) throw new Error("unreadable");
  return createHash("sha256").update(text).digest("hex");
}

export type WindowPosition = NonNullable<RequestPart["position"]> & {
  form: "whole" | "range" | "pointer";
};

// A producer can supply a different target block and span when projecting a
// framed or joined message. Absence means no evidence for this particular piece.
export type LocatePiece = (message: Message, piece: Omit<WindowPosition, "message" | "entry">) =>
  { message: number; entry?: EntryId; target?: { block: number; span: Span } } | undefined;

// Window offsets count text blocks together. Pi addresses one block at a time.
// Source offsets are assigned during layout, before any messages can disappear.
export function windowPositions(part: WindowPart, locate: LocatePiece, visit: (count: number) => void) {
  const positions: (WindowPosition | undefined)[] = [];
  for (const visible of part.visible) {
    const { message, span } = visible;
    if (!Number.isSafeInteger(span.from) || !Number.isSafeInteger(span.to) || span.from < 0 || span.to <= span.from ||
      !visible.pointer && (!visible.sourceSpan || !Number.isSafeInteger(visible.sourceSpan.from) || visible.sourceSpan.from < 0 ||
        visible.sourceSpan.to > part.text.length || visible.sourceSpan.to - visible.sourceSpan.from !== span.to - span.from)) {
      positions.push(undefined);
      continue;
    }
    const blocks = typeof message.content === "string" ? [{ type: "text" as const, text: message.content }] : message.content;
    visit(blocks.length);
    let start = 0;
    let covered = 0;
    for (const [block, item] of blocks.entries()) {
      if (item.type !== "text") continue;
      const from = Math.max(0, span.from - start);
      const to = Math.min(item.text.length, span.to - start);
      const offset = start + from - span.from;
      start += item.text.length;
      if (to <= from) continue;
      covered += to - from;
      const text = item.text.slice(from, to);
      const sourceFrom = visible.pointer ? undefined : visible.sourceSpan.from + offset;
      const sourceSpan = sourceFrom === undefined ? undefined : { from: sourceFrom, to: sourceFrom + text.length };
      if (sourceSpan && part.text.slice(sourceSpan.from, sourceSpan.to) !== text) throw new Error("stale");
      const local: Omit<WindowPosition, "message" | "entry"> = {
        block, span: { from, to }, part: part.name, digest: sourceDigest(text),
        form: visible.pointer ? "pointer" : sourceSpan?.from === 0 && sourceSpan.to === part.text.length ? "whole" : "range",
        ...(sourceSpan ? { sourceSpan } : {}),
      };
      const address = locate(message, structuredClone(local));
      if (!address) {
        positions.push(undefined);
        continue;
      }
      const target = address.target ?? local;
      if (!Number.isSafeInteger(address.message) || address.message < 0 || !Number.isSafeInteger(target.block) || target.block < 0 ||
        !Number.isSafeInteger(target.span.from) || target.span.from < 0 || !Number.isSafeInteger(target.span.to) ||
        target.span.to - target.span.from !== text.length) throw new Error("unknown");
      positions.push({ ...local, message: address.message, block: target.block, span: { ...target.span },
        ...(address.entry === undefined ? {} : { entry: address.entry }) });
    }
    if (!covered || covered !== span.to - span.from) throw new Error("unknown");
  }
  return positions;
}

// Allocation for the request breakdown only. A part's own restorable size is
// always measured over its entire original text, including any overlap.
export function countRanges() {
  const covered: [number, number][] = [];
  return (start: number, end: number): number => {
    if (end <= start) return 0;
    let chars = end - start;
    let i = 0;
    while (i < covered.length && covered[i]![1] < start) i++;
    let j = i;
    while (j < covered.length && covered[j]![0] <= end) {
      const [from, to] = covered[j++]!;
      chars -= Math.min(end, to) - Math.max(start, from);
      start = Math.min(start, from);
      end = Math.max(end, to);
    }
    covered.splice(i, j - i, [start, end]);
    return chars;
  };
}
