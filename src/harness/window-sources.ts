// D85 §10, §5.revisions and §5.delivery. Window bindings use the session evidence
// service's Pi documents. Only the writer supplied for the actual entry may mutate them.
import { isDeepStrictEqual as same } from "node:util";
import type { Message } from "@earendil-works/pi-ai";
import type { EntryId } from "@earendil-works/pi-durable";
import type {
  Basis, ContextBlock, EvidenceApi, EvidencePort, Ref, Sequence, SessionsApi, SourceMaterial,
  SourceNote, Span, TrustedChatScope,
} from "../contract";
import { textOf, type KeptWindow, type PlacedThing } from "../loop/window";
import { sourceDigest, windowPositions, type CopyCheck, type WindowOrigin, type WindowPart, type WindowPosition, type WindowSource } from "../loop/window-source";
import { tokensOf } from "../model/tokens";
import type { EvidenceTransaction } from "../evidence/transaction";
import type { RequestPart } from "../evidence/request";
import { mergedSpans } from "../prompt/text";
import type { Slice, TurnPrompt } from "../prompt/prompt";
import type { Placed } from "./window";

export type PartWriter = Pick<EvidenceTransaction, "verify" | "part" | "source" | "field" | "note">;

type Ancestor = WindowOrigin & { through: Sequence };
export interface OpeningHost {
  notes: NonNullable<SessionsApi["notes"]>;
  range: EvidenceApi["range"];
  resolve: EvidencePort["resolve"];
  validate: EvidencePort["validate"];
  limits: { rows: number; bytes: number; scan: number; restoreBytes: number };
  copy: CopyCheck;
  // Resolve the original field partition only for a proved release or fork.
  historical(scope: TrustedChatScope, ancestor: Ancestor): TrustedChatScope | undefined;
  // A pointer is its own projection. The writer confirms it again during preflight.
  pointer?(scope: TrustedChatScope, source: WindowSource, position: WindowPosition): Ref | undefined;
  // The same authorized, newest-first lineage used by evidence.notes, with the
  // actual conversation and recipient at each completed fork/release position.
  ancestors(): readonly Ancestor[] | undefined;
  // Local check under the seat fence, including the grant, generation, reader,
  // current path, incarnation, handoff boundary and all visibility dependencies.
  current(scope: TrustedChatScope, origin: WindowOrigin, refs: readonly Ref[], source?: WindowSource): boolean;
}

interface OpeningBlock extends ContextBlock, Span {
  material: SourceMaterial;
}
export interface OpeningInput {
  prompt?: {
    turn: TurnPrompt;
    at: ReadonlyMap<Message, number>;
    // A marked tool message needs a known start. Never search for a matching string.
    starts?: ReadonlyMap<number, number>;
    material(slice: Slice): SourceMaterial | undefined;
    lore: readonly (OpeningBlock & { message: number; title: string })[];
    // Exact input ranges in the original, possibly joined host messages.
    input: readonly (Span & { message: number })[];
  };
  briefing?: { message: Message; blocks: readonly OpeningBlock[] };
  carry?: { message: Message; material: SourceMaterial };
}

function requireProof(ok: unknown, code = "unknown"): asserts ok {
  if (!ok) throw new Error(code);
}

function identity(origin: WindowOrigin, source?: Ref) {
  const { session, author, recipient, incarnation, conversation, path } = origin;
  return sourceDigest(JSON.stringify([session, author, recipient, incarnation, conversation, Object.entries(path).sort(), source && Object.entries(source).sort()]));
}

function noteRef(origin: WindowOrigin, source: Ref, call: string, text: string): Ref {
  requireProof(call && text.trim() && call.isWellFormed());
  const id = sourceDigest(JSON.stringify([identity(origin, source), call]));
  return { space: source.space, kind: "window-note", id, rev: id, part: identity(origin, source), digest: sourceDigest(text) };
}

function refsOf(material: SourceMaterial): Ref[] {
  return [material.source, ...material.requiredBy ? [material.requiredBy] : [], ...material.recoveryRef ? [material.recoveryRef] : []];
}

function validSpan(text: string, { from, to }: Span) {
  return Number.isSafeInteger(from) && Number.isSafeInteger(to) && from >= 0 && from < to &&
    to <= text.length && text.slice(from, to).isWellFormed();
}

export function openingSources(host: OpeningHost, scope: TrustedChatScope, origin: WindowOrigin) {
  origin = structuredClone(origin);
  const admitted = structuredClone(scope);
  const { rows, bytes, scan, restoreBytes } = host.limits;
  const { recipient, conversation, path, author, session, incarnation } = origin;
  requireProof([rows, bytes, scan, restoreBytes].every((v) => Number.isSafeInteger(v) && v > 0), "overloaded");
  requireProof(same(scope.path, path) && session && author && recipient && incarnation && conversation &&
    scope.chat && scope.session === session && scope.generation && path.space && path.branch && path.epoch && path.attempt);
  const steps = host.ancestors();
  requireProof(steps && steps.length < scan);
  const ancestors = structuredClone(steps);
  const lineage: WindowOrigin[] = [origin];
  let last: bigint | undefined;
  const seen = new Set([identity(origin)]);
  for (const step of ancestors) {
    const { through, ...parent } = step;
    requireProof(parent.session === session && parent.author === author && parent.recipient === recipient &&
      parent.incarnation === incarnation && parent.conversation && parent.path.space === path.space &&
      parent.path.branch && parent.path.epoch && parent.path.attempt && /^(0|[1-9]\d*)$/.test(through));
    requireProof(!seen.has(identity(parent)) && (last === undefined || BigInt(through) <= last));
    seen.add(identity(parent));
    last = BigInt(through);
    lineage.push(parent);
  }
  const current = (refs: Ref[], source?: WindowSource) => refs.every(r => r.space === path.space && r.id && r.rev && r.digest) &&
    same(scope, admitted) && same(ancestors, host.ancestors()) && host.current(scope, origin, refs, source) === true;
  const permitted = (source: WindowSource) => source.ranges.length > 0 && source.ranges.length <= scan &&
    source.ranges.every(s => Number.isSafeInteger(s.message) && s.message >= 0 &&
      Number.isSafeInteger(s.from) && Number.isSafeInteger(s.to) && s.from >= 0 && s.to > s.from) &&
    (!source.prior || lineage.some(o => same(o, source.prior!.origin)) &&
      source.prior.text.length <= restoreBytes && source.prior.ref.kind === "window-note" && source.prior.ref.part === identity(source.prior.origin, source.material.source) && sourceDigest(source.prior.text) === source.prior.ref.digest) &&
    current([...refsOf(source.material), ...source.prior ? [source.prior.ref] : []], source);
  const check = (source: WindowSource) => same(origin, source.origin) && permitted(source);
  const basis = (sources: Ref[]): Basis => ({ scope: path, sources, reads: [], contracts: [] });
  const matches = (result: { scope: typeof path; generation: string; epoch: string }, at = scope) =>
    same(result.scope, at.path) && result.generation === at.generation && result.epoch === at.path.epoch;

  function partition(owner: WindowOrigin): TrustedChatScope {
    if (same(owner, origin)) return scope;
    const index = lineage.findIndex(step => same(step, owner));
    const step = ancestors[index - 1];
    requireProof(step, "forbidden");
    const historical = host.historical(scope, step);
    requireProof(historical && same(historical.path, step.path) && historical.generation === scope.generation &&
      historical.user === scope.user && historical.chat === scope.chat && historical.host === scope.host &&
      historical.principal === scope.principal && historical.session === session && same(historical.grant, scope.grant), "forbidden");
    return historical;
  }

  async function visible(refs: Ref[]) {
    requireProof(refs.length <= scan, "overloaded");
    requireProof(current(refs), "forbidden");
    const materials = new Map<string, SourceMaterial>();
    if (!refs.length) return materials;
    const resolved = await host.resolve(scope, refs, recipient);
    requireProof(resolved.status === "resolved", "forbidden");
    requireProof(resolved.sources.length <= scan, "overloaded");
    for (const item of resolved.sources) {
      const id = identity(origin, item.source);
      requireProof(!materials.has(id) || same(materials.get(id), item), "conflict");
      materials.set(id, item);
    }
    requireProof(refs.every(ref => same(materials.get(identity(origin, ref))?.source, ref)), "forbidden");
    requireProof((await host.validate(scope, basis(refs))).status === "current" && current(refs), "stale");
    return materials;
  }

  // Keep every continuation on the original signed query. A gap never yields
  // a partial note or a best-effort restoration of a different revision.
  async function read(owner: WindowOrigin, ref: Ref, field: string, length: number, signal?: AbortSignal, pages = { left: scan }) {
    const at = partition(owner);
    const pinned = structuredClone(at);
    requireProof(Number.isSafeInteger(length) && length > 0 && length <= restoreBytes, "overloaded");
    let totalBytes = 0;
    let text = "";
    let cursor: string | undefined;
    while (pages.left-- > 0) {
      signal?.throwIfAborted();
      requireProof(current([ref]) && same(pinned, partition(owner)), "stale");
      const result = await host.range(at, ref, field, { from: text.length, to: length, cursor, signal, bytes, scan });
      requireProof(!result.unavailable && same(at, pinned) && matches(result, at) && result.field === field && result.revision === ref.rev &&
        result.from === text.length && result.total === length && !result.missing.length && result.text &&
        result.text.isWellFormed() && result.to === text.length + result.text.length && result.to <= length);
      totalBytes += Buffer.byteLength(result.text);
      requireProof(totalBytes <= restoreBytes, "overloaded");
      text += result.text;
      if (result.next === undefined) {
        requireProof(text.length === length && sourceDigest(text) === ref.digest && current([ref]) && same(pinned, partition(owner)), "stale");
        signal?.throwIfAborted();
        return text;
      }
      requireProof(result.next === result.to && result.cursor && result.to < length);
      cursor = result.cursor;
    }
    throw new Error("overloaded");
  }

  async function previous(refs: Ref[], signal?: AbortSignal) {
    const found = new Map<Ref, NonNullable<WindowSource["prior"]>>();
    let cursor: string | undefined;
    let cut: string | undefined;
    let through = 0;
    let remaining = restoreBytes;
    const pages = { left: scan };
    while (through < refs.length) {
      requireProof(pages.left-- > 0, "overloaded");
      signal?.throwIfAborted();
      requireProof(current(refs), "stale");
      const result = await host.notes(scope, recipient, refs, { cursor, signal, bytes, scan, limit: rows });
      requireProof(matches(result) && result.items.length <= rows && !result.unavailable && !result.gaps.length &&
        result.high === String(refs.length) && result.asOf && (!cut || cut === result.asOf));
      // The service pins the lineage cut in its opaque watermark and cursor.
      cut = result.asOf;
      const end = Number(result.through);
      requireProof(Number.isSafeInteger(end) && String(end) === result.through && end > through && end <= refs.length &&
        result.more === (end < refs.length) && (!result.more || result.next));
      requireProof(result.items.length <= end - through);
      const page = new Map(refs.slice(through, end).map(ref => [identity(origin, ref), ref]));
      for (const item of result.items) {
        const source = page.get(identity(origin, item.source));
        const owner = lineage.find(o => same(o.path, item.scope) && identity(o, item.source) === item.note.part);
        requireProof(source && same(source, item.source) && !found.has(source) && owner && item.author === author && item.session === session &&
          item.note.kind === "window-note" && item.note.space === path.space);
        const resolved = await visible([source, item.note]);
        const note = resolved.get(identity(origin, item.note));
        requireProof(note && note.unit === "utf16" && note.size <= remaining);
        const text = await read(owner, item.note, "note", note.size, signal, pages);
        remaining -= Buffer.byteLength(text);
        requireProof(remaining >= 0, "overloaded");
        found.set(source, { origin: owner, ref: item.note, text });
      }
      cursor = result.next;
      through = end;
    }
    return found;
  }

  async function prepare(input: OpeningInput, ratio: number, options: { signal?: AbortSignal; resume?: KeptWindow } = {}) {
    const { signal, resume } = options;
    signal?.throwIfAborted();
    requireProof(Number.isFinite(ratio) && ratio > 0);
    const placed: Placed = { homes: [], things: [] };
    const texts: string[] = [];
    const names = new Set<string>();
    const identities = new Set<string>();
    const messages = new Set<Message>();
    const fixed: (Span & { message: number })[] = [];
    const sources: WindowSource[] = [];
    let blocks = 0;
    const home = (message: Message, part: "prompt" | "briefing" | "carry") => {
      blocks += typeof message.content === "string" ? 1 : message.content.length;
      requireProof(texts.length < scan && blocks <= scan, "overloaded");
      requireProof(!messages.has(message), "conflict");
      messages.add(message);
      placed.homes.push({ message, part });
      return texts.push(textOf(message)) - 1;
    };
    let visited = 0;
    const add = (thing: Omit<PlacedThing, "places">, material: SourceMaterial | undefined,
      ranges: WindowSource["ranges"], expected?: string) => {
      requireProof(material && ranges.length && thing.name.trim() === thing.name && !names.has(thing.name));
      requireProof(material.mode === "reference" || material.mode === "required");
      requireProof(["tokens", "utf16", "bytes"].includes(material.unit));
      const id = identity(origin, material.source);
      requireProof(!identities.has(id), "conflict");
      identities.add(id);
      names.add(thing.name);
      visited += ranges.length;
      requireProof(visited <= scan, "overloaded");
      const byMessage = new Map<number, [number, number][]>();
      let length = (ranges.length - 1) * 2;
      const text = ranges.map(range => {
        const { message, from, to } = range;
        const whole = texts[message];
        length += to - from;
        requireProof(length <= restoreBytes, "overloaded");
        requireProof(whole !== undefined && validSpan(whole, range));
        const inMessage = byMessage.get(message) ?? [];
        requireProof(!inMessage.length || inMessage.at(-1)![1] <= from);
        inMessage.push([from, to]);
        byMessage.set(message, inMessage);
        return whole.slice(from, to);
      }).join("\n\n");
      requireProof(Buffer.byteLength(text) <= restoreBytes, "overloaded");
      requireProof((expected === undefined || expected === text) && sourceDigest(text) === material.source.digest &&
        material.size === (material.unit === "tokens" ? tokensOf(text, ratio) : material.unit === "bytes" ? Buffer.byteLength(text) : text.length), "stale");
      const source = { name: thing.name, origin: structuredClone(origin), material: structuredClone(material), ranges };
      placed.things.push({ ...thing, source, places: [...byMessage].map(([i, ranges]) => ({ message: placed.homes[i]!.message, ranges })) });
      sources.push(source);
    };
    const { prompt, briefing, carry } = input;
    if (prompt) {
      requireProof(prompt.at.size <= scan && prompt.turn.slices.length <= scan && prompt.lore.length <= scan && prompt.input.length <= scan, "overloaded");
      const offsets = new Map<number, { message: number; base: number }>();
      for (const [msg, i] of prompt.at) {
        const index = home(msg, "prompt");
        const raw = prompt.turn.texts[i];
        const base = prompt.starts?.get(i) ?? 0;
        requireProof(raw !== undefined && !offsets.has(i) && Number.isSafeInteger(base) && base >= 0 &&
          (prompt.starts?.has(i) ? texts[index]!.slice(base, base + raw.length) === raw : texts[index] === raw));
        offsets.set(i, { message: index, base });
      }
      const locate = (i: number, from: number, to: number) => {
        const offset = offsets.get(i);
        requireProof(offset && validSpan(prompt.turn.texts[i]!, { from, to }));
        return { message: offset.message, from: offset.base + from, to: offset.base + to };
      };
      for (const span of prompt.input) fixed.push(locate(span.message, span.from, span.to));
      // Never silently reduce the most recent user input to a pointer, even
      // when the host joins that input to earlier history.
      const latest = prompt.turn.slices.findLast(s => s.role === "user");
      if (latest) {
        requireProof(latest.spans.length <= scan, "overloaded");
        for (const span of latest.spans) {
          if (offsets.has(span.message)) fixed.push(locate(span.message, span.start, span.end));
        }
      }
      let spans = 0;
      for (const slice of prompt.turn.slices) {
        spans += slice.spans.length;
        requireProof(spans <= scan, "overloaded");
        requireProof(slice.marker);
        if (!slice.spans.some(s => offsets.has(s.message))) continue;
        add({ name: "prompt:" + slice.marker, kind: "prompt", what: { slice: slice.kind },
          piece: { part: "prompt", name: slice.kind } }, prompt.material(slice),
          mergedSpans(prompt.turn.texts, slice.spans).map(s => locate(s.message, s.start, s.end)));
      }
      for (const lore of prompt.lore) {
        add({ name: "lore:" + lore.name, kind: "lore", what: { id: lore.name, title: lore.title },
          piece: { part: "prompt", name: "lore" } }, lore.material, [locate(lore.message, lore.from, lore.to)], lore.text);
      }
    }
    if (briefing) {
      const message = home(briefing.message, "briefing");
      requireProof(briefing.blocks.length <= scan, "overloaded");
      for (const { name, text, material, from, to } of briefing.blocks) {
        add({ name: "briefing:" + name, kind: "briefing", piece: { part: "briefing", name } }, material, [{ message, from, to }], text);
      }
    }
    if (carry) {
      const message = home(carry.message, "carry");
      add({ name: "carry", kind: "carry" }, carry.material, [{ message, from: 0, to: texts[message]!.length }]);
    }

    // A required interval keeps its entire overlap component, including
    // disconnected ranges of the same part. Visit each interval and link once.
    const held = new Set(sources.filter(s => s.material.mode === "required"));
    const segments = [
      ...fixed.map(r => ({ ...r, source: undefined })),
      ...sources.flatMap(source => source.ranges.map(r => ({ ...r, source }))),
    ].sort((a, b) => a.message - b.message || a.from - b.from);
    const links = new Map<WindowSource, WindowSource[]>();
    function link(a: WindowSource, b: WindowSource) {
      const list = links.get(a) ?? [];
      list.push(b);
      links.set(a, list);
    }
    let previousSpan: typeof segments[number] | undefined;
    for (const span of segments) {
      if (previousSpan && previousSpan.message === span.message && span.from < previousSpan.to) {
        const a = previousSpan.source;
        const b = span.source;
        if (a && b) { link(a, b); link(b, a); }
        else if (a) held.add(a);
        else if (b) held.add(b);
        if (previousSpan.to >= span.to) continue;
      }
      previousSpan = span;
    }
    for (const source of held) for (const next of links.get(source) ?? []) held.add(next);
    const resolved = await visible(sources.flatMap(s => refsOf(s.material)));
    for (const source of sources) requireProof(same(resolved.get(identity(origin, source.material.source)), source.material), "stale");
    const refs = sources.filter(s => !held.has(s)).map(s => s.material.source);
    // A restart reconstructs the original opening, not a new one containing
    // notes accepted later. The host checks the kept record against that cut.
    const saved = new Map<string, WindowSource>();
    if (resume) {
      requireProof(resume.things.length <= scan, "overloaded");
      for (const thing of resume.things) {
        if (!thing.source) continue;
        requireProof(saved.size < scan && !saved.has(thing.name) && check(thing.source));
        saved.set(thing.name, thing.source);
      }
    }
    const prior = resume ? undefined : await previous(refs, signal);
    for (const thing of placed.things) {
      const source = thing.source!;
      if (held.has(source)) source.whole = true;
      else {
        thing.atHand = {};
        const note = resume ? saved.get(thing.name)?.prior : prior?.get(source.material.source);
        if (note) {
          if (resume) await visible([source.material.source, note.ref]);
          source.prior = structuredClone(note);
        }
      }
      if (resume) requireProof(same(source, saved.get(thing.name)), "stale");
      requireProof(check(source), "stale");
    }
    signal?.throwIfAborted();
    return { ...placed, check, copy: (source: WindowSource, work: readonly Message[]) => host.copy(source, work) };
  }

  // Join the producer's Pi Tx. The original must already be registered at its
  // owning revision write. Binding a restored part does not re-author its note.
  async function bind(writer: PartWriter, entry: EntryId, part: WindowPart) {
    const { source, name, text } = part;
    requireProof(text.length <= restoreBytes, "overloaded");
    requireProof(source.name === name && check(source) && sourceDigest(text) === source.material.source.digest, "stale");
    await writer.verify(basis([...refsOf(source.material), ...source.prior ? [source.prior.ref] : []]));
    await writer.part(conversation, entry, name, source.material, text);
    requireProof(check(source), "stale");
  }

  async function accept(writer: PartWriter, part: WindowPart) {
    const { source, accepted, text } = part;
    requireProof(text.length <= restoreBytes, "overloaded");
    requireProof(accepted && source.name === part.name && check(source) && sourceDigest(text) === source.material.source.digest, "stale");
    const ref = source.material.source;
    requireProof(Buffer.byteLength(accepted.text) <= restoreBytes, "overloaded");
    const note = noteRef(origin, ref, accepted.call, accepted.text);
    await writer.source(note, basis(refsOf(source.material)));
    await writer.field(note, "note", accepted.text);
    const item: SourceNote = { session, author, source: ref, scope: path, note };
    const seq = await writer.note(recipient, item, text, accepted.text);
    requireProof(check(source), "stale");
    const material: SourceMaterial = { source: note, mode: "reference", unit: "utf16", size: accepted.text.length };
    return { item, seq, material };
  }

  async function restore(part: Pick<WindowPart, "source" | "name">, signal?: AbortSignal) {
    const { source, name } = part;
    const allowed = () => source.name === name && lineage.some(step => same(step, source.origin)) && permitted(source);
    requireProof(allowed(), "stale");
    const { material } = source;
    const refs = refsOf(material);
    requireProof(same((await visible(refs)).get(identity(origin, material.source)), material), "stale");
    const length = source.ranges.reduce((n, span, i) => n + span.to - span.from + (i ? 2 : 0), 0);
    const text = await read(source.origin, material.source, name, length, signal);
    requireProof(allowed(), "stale");
    return text;
  }

  function audit(parts: readonly WindowPart[], locate: Parameters<typeof windowPositions>[1]): RequestPart[] {
    let remaining = scan;
    const visit = (n: number) => requireProof(Number.isSafeInteger(n) && n >= 0 && (remaining -= n) >= 0, "overloaded");
    visit(parts.length);
    return parts.flatMap(part => {
      const { source, text, name } = part;
      visit(source.ranges.length);
      visit(part.visible.length);
      visit(part.omitted ?? 0);
      requireProof(text.length <= restoreBytes, "overloaded");
      requireProof(name === source.name && check(source) && sourceDigest(text) === source.material.source.digest, "stale");
      const positions = windowPositions(part, locate, visit);
      for (let i = 0; i < (part.omitted ?? 0); i++) positions.push(undefined);
      if (!positions.length) positions.push(undefined);
      return positions.map((position, i): RequestPart => {
        const binding = { id: JSON.stringify([name, i]), material: source.material };
        if (!position) return binding;
        if (position.form === "pointer") {
          const alternative = host.pointer?.(scope, source, structuredClone(position));
          if (!alternative || alternative.digest === source.material.source.digest || alternative.digest !== position.digest ||
            !current([source.material.source, alternative], source)) return binding;
          position.alternative = structuredClone(alternative);
        }
        return { ...binding, position };
      });
    });
  }

  return { prepare, check, restore, bind, accept, audit };
}
