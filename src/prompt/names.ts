// The one way a name of the prompt becomes its text (§4.8 "Tools and names"), used alike by the
// `prompt` tool, by what `delegate` attaches (`prompt:persona`) and by what a definition's `given:`
// names. A name is:
//   *                     the whole prompt, in order, each message with its role
//   layout                the raw layout: each message and the pieces it was cut into
//   kind(style)           every slice of that kind, in order; kind(lore) gives each entry the lead
//                         let go of its window as its line, with its size, and the rest whole
//   history               every chat message in the prompt; history[-30:] the last thirty of them;
//                         history[#120..#130] those of the chat's messages 120 to 130 it holds
//   lore[e-112]           a lore entry that activated for this prompt, whole, as the reader may read it
//   message[3]            the fourth message, whole
//   anything else         a slice by its marker, or a piece of the raw layout by its name
// A name the prompt does not have finds nothing. Lore goes through the host's lore, which leaves out
// what a character the reader plays may not know (§9.4).
import type { AgentRef, LoreEntry, PromptRole, SliceKind } from "../contract";
import { loreBatch, shareable } from "../tools/base/lore";
import { type SizesOf, tokensOf } from "../tools/pull";
import type { Piece } from "./cut";
import type { Slice, TurnPrompt } from "./prompt";

/**
 * How a name is read for an agent (series 1.2's plan, its section 6.2): what the lead keeps whole of
 * the lore that activated, as its window has it, and the sizes a line says. Absent, every entry is
 * read whole.
 */
export interface Reading {
  signal?: AbortSignal;
  /** Whether the lead keeps an entry whole: false where it let it go, or where its window found no place for the entry and the lead holds none of the prompt it was given, or none of the prompt's lore; undefined where its window holds no such entry otherwise. Absent: no lead's window is followed. */
  kept?(id: string): boolean | undefined;
  /** The lead's note on an entry it let go, where it wrote one: on the entry, or on what it let go that holds it. */
  note?(id: string): string | undefined;
  /** How much a part holds, and the ratio a size is told at: the reader's own, its connection's ratio within a run (`tokens.charsPerToken` outside one). */
  sizes: SizesOf;
}

/** One thing a name found, in the order it is laid out. */
export type Item =
  /** The head of a message: in the whole prompt and the raw layout. */
  | { type: "message"; index: number; role: PromptRole; length: number; images?: number }
  /** A slice, or the part of it in one message; its text exactly as it stands in the prompt. */
  | { type: "slice"; slice: Slice; text: string }
  /** A lore entry, as the reader may read it; one the lead let go (`kind(lore)`), as its line with its size in tokens and the lead's note on it. */
  | { type: "entry"; entry: LoreEntry; letGo?: { tokens: number; note?: string } }
  /** A piece of the raw layout: a free piece (a block of the breakdown, a loose stretch) with its whole text (§4.8 L363), history and lore by name and length alone. */
  | { type: "piece"; piece: Piece; length: number; block?: { name: string; type: string }; text?: string };

/** The kinds a slice can have (§4.8 "Kinds"). */
export const SLICE_KINDS: readonly SliceKind[] = ["instructions", "style", "character", "persona", "world", "note", "lore", "history", "other"];

const KIND = /^kind\(\s*([a-z]+)\s*\)$/i;
const HISTORY = /^history(?:\[(.*)\])?$/i;
const LAST = /^-(\d+):$/;
const BETWEEN = /^#(\d+)\s*\.\.\s*#(\d+)$/;
const ONE = /^#(\d+)$/;
const LORE = /^lore\[\s*(.+?)\s*\]$/i;
const MESSAGE = /^message\[(\d+)\]$/i;

/** The prompt's text for a name, as items, read as `reading` says; none when the prompt has nothing of that name. */
export async function findName(prompt: TurnPrompt, name: string, reader: AgentRef, reading?: Reading, signal = reading?.signal): Promise<Item[] | undefined> {
  const wanted = name.trim();
  const batch = await namedBatch(prompt, [wanted], reader, signal);
  const found = find(prompt, wanted, reader, reading, batch);
  return found === undefined || found.length === 0 ? undefined : found;
}

/** A `prompt:` name as `delegate` and a definition's `given:` write it: the name after `prompt:`, or undefined for any other. */
export function promptName(ref: string): string | undefined {
  return ref.startsWith("prompt:") ? ref.slice("prompt:".length) : undefined;
}

/** A prompt tool call asks the host once, and only for the activated ids its names select. */
async function namedBatch(prompt: TurnPrompt, names: string[], reader: AgentRef, signal?: AbortSignal) {
  const ids: string[] = [];
  for (const name of names) {
    if (KIND.exec(name.trim())?.[1]?.toLowerCase() === "lore") {
      return activatedBatch(prompt, prompt.facts.activated.map((entry) => entry.id), reader, signal);
    }
    const id = LORE.exec(name.trim())?.[1];
    if (id) ids.push(id);
  }
  return activatedBatch(prompt, ids, reader, signal);
}

export async function findNames(prompt: TurnPrompt, names: string[], reader: AgentRef, reading: Reading) {
  const batch = await namedBatch(prompt, names, reader, reading.signal);
  return names.map((name) => {
    const items = find(prompt, name.trim(), reader, reading, batch);
    return { name, items: items?.length ? items : undefined };
  });
}

function find(prompt: TurnPrompt, name: string, reader: AgentRef, reading: Reading | undefined, batch: Map<string, LoreEntry[]>): Item[] | undefined {
  // `*(as sent, …)`: what follows the star is a note for whoever reads the definition.
  if (name.startsWith("*")) return whole(prompt);
  if (name.toLowerCase() === "layout") return layout(prompt);
  const kind = KIND.exec(name)?.[1]?.toLowerCase();
  if (kind !== undefined) {
    if (!(SLICE_KINDS as readonly string[]).includes(kind)) return undefined;
    // Lore that activated is given entry by entry, as the reader may read it, and each the lead let go as its line; a slice of kind lore the preset itself holds is given as it stands.
    const own = prompt.slices.filter((slice) => slice.kind === kind && slice.from !== "lore").map((slice) => sliceItem(prompt, slice));
    return kind === "lore" ? [...own, ...entries(prompt.facts.activated.map((entry) => entry.id), reader, reading, batch)] : own;
  }
  const history = HISTORY.exec(name);
  if (history !== null) return historyItems(prompt, history[1]?.trim());
  // An entry asked for by name is given whole, whatever the lead did with it.
  const lore = LORE.exec(name)?.[1];
  if (lore !== undefined) return entries([lore], reader, undefined, batch);
  const marked = byMarker(prompt.slices, name);
  if (marked !== undefined) return [sliceItem(prompt, marked)];
  const message = MESSAGE.exec(name)?.[1];
  if (message !== undefined) {
    const index = Number(message);
    const text = prompt.texts[index];
    if (text === undefined || text.trim() === "") return undefined;
    const slice: Slice = { marker: `message[${index}]`, kind: "other", spans: [{ message: index, start: 0, end: text.length }], role: prompt.roles[index] ?? "system", from: "place" };
    return [{ type: "slice", slice, text }];
  }
  // A piece of the raw layout by its name, where a learned map names it otherwise.
  const piece = prompt.cut.pieces.find((p) => same(p.name, name));
  if (piece === undefined) return undefined;
  const slice: Slice = { marker: piece.name, kind: "other", spans: [piece.span], role: piece.role, from: piece.kind === "block" ? "block" : "place" };
  return [sliceItem(prompt, slice)];
}

/** Whether two names are the same name: case and the space around them aside. */
export function same(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** The slice a marker names, where one does. */
export function byMarker(slices: readonly Slice[], marker: string): Slice | undefined {
  return slices.find((slice) => same(slice.marker, marker));
}

function sliceItem(prompt: TurnPrompt, slice: Slice): Item {
  return { type: "slice", slice, text: prompt.text(slice) };
}

/** Every message in order, its head and then each slice's part in it. */
function whole(prompt: TurnPrompt): Item[] {
  const items: Item[] = [];
  prompt.texts.forEach((text, index) => {
    items.push({ type: "message", index, role: prompt.roles[index] ?? "system", length: text.length, ...images(prompt, index) });
    for (const slice of prompt.slices)
      for (const span of slice.spans) if (span.message === index) items.push({ type: "slice", slice, text: text.slice(span.start, span.end) });
  });
  return items;
}

function images(prompt: TurnPrompt, index: number): { images?: number } {
  const count = prompt.facts.layout?.messages[index]?.images;
  return count !== undefined && count > 0 ? { images: count } : {};
}

/** Each message's head, then the pieces the raw layout cut it into: each free piece with its text whole, so a mapper maps the prompt from it in one call; history and lore, addressed by message and entry and never mapped, by name and length. */
function layout(prompt: TurnPrompt): Item[] {
  const items: Item[] = [];
  prompt.texts.forEach((text, index) => {
    items.push({ type: "message", index, role: prompt.roles[index] ?? "system", length: text.length, ...images(prompt, index) });
    for (const piece of prompt.cut.pieces) {
      if (piece.span.message !== index) continue;
      const block = piece.block === undefined ? undefined : prompt.facts.layout?.blocks[piece.block];
      const free = piece.kind === "block" || piece.kind === "loose";
      items.push({ type: "piece", piece, length: piece.span.end - piece.span.start, ...(block !== undefined ? { block: { name: block.name, type: block.type } } : {}), ...(free ? { text: text.slice(piece.span.start, piece.span.end) } : {}) });
    }
  });
  return items;
}

/** The chat messages in the prompt a history name asks for: all, the last few, one, or those in a stretch of the chat. */
function historyItems(prompt: TurnPrompt, range: string | undefined): Item[] | undefined {
  const messages = prompt.slices.filter((slice) => slice.kind === "history" && slice.source !== undefined);
  let chosen: Slice[];
  if (range === undefined) chosen = messages;
  else {
    const last = LAST.exec(range)?.[1];
    const between = BETWEEN.exec(range);
    const one = ONE.exec(range)?.[1];
    if (last !== undefined) chosen = Number(last) === 0 ? [] : messages.slice(-Number(last));
    else if (between?.[1] !== undefined && between[2] !== undefined) {
      const from = Number(between[1]);
      const to = Number(between[2]);
      chosen = messages.filter((slice) => (slice.source?.index ?? -1) >= from && (slice.source?.index ?? -1) <= to);
    } else if (one !== undefined) chosen = messages.filter((slice) => slice.source?.index === Number(one));
    else return undefined;
  }
  return chosen.map((slice) => sliceItem(prompt, slice));
}

/** Entries that activated for this prompt, in the order named, as the reader may read them: each the lead let go, as `reading` has it, to be laid out as its line. */
function entries(ids: readonly string[], reader: AgentRef, reading: Reading | undefined, grouped: Map<string, LoreEntry[]>): Item[] {
  return [...new Set(ids)].flatMap((id) => {
    const variants = grouped.get(id) ?? [];
    return variants.map((entry): Item => {
      if (reading?.kept?.(id) !== false) return { type: "entry", entry };
      // A lead's note belongs to one reading only.
      const note = shareable(variants, reader) ? reading.note?.(id) : undefined;
      return { type: "entry", entry, letGo: { tokens: tokensOf(entry.text.length, reading.sizes(reader, "prompt")), ...(note !== undefined ? { note } : {}) } };
    });
  });
}

async function activatedBatch(prompt: TurnPrompt, ids: readonly string[], reader: AgentRef, signal?: AbortSignal) {
  if (!ids.length) return new Map<string, LoreEntry[]>();
  const active = new Set(prompt.facts.activated.map((entry) => entry.id));
  const { env, scope } = prompt.sources;
  return loreBatch(env.lore, scope, ids.filter((id) => active.has(id)), reader, signal);
}

/** Each requested activation once, in request order, with every authorized reading. */
export async function activatedEntries(prompt: TurnPrompt, ids: readonly string[], reader: AgentRef, signal?: AbortSignal): Promise<LoreEntry[]> {
  const byId = await activatedBatch(prompt, ids, reader, signal);
  return [...new Set(ids)].flatMap((id) => byId.get(id) ?? []);
}
