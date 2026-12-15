// §5.delivery and D85. A source bound to a Pi entry keeps its original coordinates
// separately from the spans of the current request. Only the request hook proves delivery.
import { createHash } from "node:crypto";
import type { Message } from "@earendil-works/pi-ai";
import type { ConversationId, EntryId } from "@earendil-works/pi-durable";
import type { Ref, ScopeRef, SourceMaterial, Span } from "../contract";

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
  visible: { message: Message; span: Span; pointer: boolean }[];
}

// Host resolves a saved Pi entry against the actual conversation projection.
// "absent" is a proven omission (e.g. after compaction), never a failed lookup.
export type CopyCheck = (source: WindowSource, work: readonly Message[]) => Message | "absent" | "unknown";
export type SourceCheck = (source: WindowSource) => boolean;

export function sourceDigest(text: string): string {
  if (!text.isWellFormed()) throw new Error("unreadable");
  return createHash("sha256").update(text).digest("hex");
}

export interface WindowPosition {
  entry?: EntryId;
  message: number;
  block: number;
  part: string;
  form: "whole" | "range" | "pointer";
  span: Span;
  digest: string;
}

// Offsets in the window count all text blocks together. The request hook addresses
// individual Pi blocks. Never bridge an image, or guess an entry by text equality.
export function windowPositions(part: WindowPart, locate: (message: Message) =>
  { message: number; entry?: EntryId } | undefined): WindowPosition[] {
  const positions: WindowPosition[] = [];
  for (const { message, span, pointer } of part.visible) {
    const address = locate(message);
    if (!address) continue;
    const blocks = typeof message.content === "string" ? [{ type: "text" as const, text: message.content }] : message.content;
    let start = 0;
    for (const [block, item] of blocks.entries()) {
      if (item.type !== "text") continue;
      const from = Math.max(0, span.from - start);
      const to = Math.min(item.text.length, span.to - start);
      start += item.text.length;
      if (to <= from) continue;
      const text = item.text.slice(from, to);
      const form = pointer ? "pointer" : text === part.text ? "whole" : "range";
      positions.push({ ...address, block, span: { from, to }, digest: sourceDigest(text), form, part: part.name });
    }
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
