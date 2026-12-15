// D85 10a/b. Use actual preset slices, Window, Pi measurements and seat records.
// Exercise the Pi evidence writer and request hooks, plus controlled gaps in the host proofs.
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Message } from "@earendil-works/pi-ai";
import type { ConversationId, EntryId } from "@earendil-works/pi-durable";
import type { JsonObject, ReleaseCut, SourceMaterial, SourceNote, TrustedChatScope } from "../../src/contract";
import { projectRequest } from "../../src/durable/context";
import { createEvidence } from "../../src/evidence/service";
import { requestHooks, type RequestPart } from "../../src/evidence/request";
import { key, type EvidenceHost } from "../../src/evidence/storage";
import { WINDOW } from "../../src/durable/edits";
import { keptData, Seat } from "../../src/durable/seat";
import { Windows } from "../../src/harness/window";
import { openingSources, type OpeningHost, type OpeningInput, type PartWriter } from "../../src/harness/window-sources";
import { RunTrace } from "../../src/loop";
import { type KeptWindow, textOf, Window, type WindowWords } from "../../src/loop/window";
import { sourceDigest, type WindowOrigin } from "../../src/loop/window-source";
import { signatureOf } from "../../src/prompt/locate";
import { promptTokens, tokensOf } from "../../src/model/tokens";
import { memorySeat } from "../../src/testing/rig/seat";
import { FakeClock, TraceRecorder, user } from "../loop/support";
import { A_TEXT, build, ENTRIES, PRESET_A, LEAD, markedA, memoryHost, presetA, SCOPE, shippedParts, turnOf } from "../prompt/support";

const path = { space: "shore", branch: "a", epoch: "1", attempt: "1" };
function material(id: string, text: string, mode: SourceMaterial["mode"] = "reference"): SourceMaterial {
  return { source: { space: path.space, kind: "slice", id, rev: "1", digest: sourceDigest(text) }, mode, size: text.length, unit: "utf16" };
}
const scope: TrustedChatScope = { ...SCOPE, host: "map", principal: "p", grant: material("g", "g").source, path, generation: "2" };
const origin: WindowOrigin = { session: SCOPE.session, author: "a", recipient: LEAD.id, incarnation: "first", conversation: 1 as ConversationId, path };
const words: WindowWords = {
  line: (key, fields) => JSON.stringify([key, fields.name, fields.tokens, fields.note]),
  kept: fields => (fields.things as JsonObject[] | undefined)?.map(t => t.text).join("\n"),
};
const ratio = 4;
const carry = "  🎐-" + "3".repeat(128) + " ";
const item = material("old", carry);
const input: OpeningInput = { carry: { message: user(carry), material: item } };

function fixture(materials: SourceMaterial[] = [item]): OpeningHost {
  return {
    limits: { scan: 64, rows: 16, bytes: 2048, restoreBytes: 8192 },
    current: () => true,
    copy: () => "unknown",
    ancestors: () => [],
    historical: (s, step) => ({ ...s, path: step.path }),
    resolve: async () => ({ status: "resolved", sources: materials }),
    validate: async () => ({ status: "current" }),
    notes: async (s, reader, refs) => {
      expect(reader).toBe(LEAD.id);
      return { scope: s.path, generation: s.generation, epoch: s.path.epoch, asOf: "12", oldest: "1",
        through: String(refs.length), high: String(refs.length), items: [], more: false, gaps: [] };
    },
    range: async () => { throw new Error("unknown"); },
  };
}

type Placed = Awaited<ReturnType<ReturnType<typeof openingSources>["prepare"]>>;
async function open(placed: Placed, kept?: KeptWindow, work: Message[] = []) {
  const window = new Window({ agent: LEAD, trace: new RunTrace(new TraceRecorder(), SCOPE, "r", new FakeClock()),
    words: async () => words, ratio: () => ratio, pictureTokens: () => 256, weights: () => ({ cached: 0.1, write: 1.25 }),
    checkSource: placed.check, sourceCopy: placed.copy }, placed.homes, placed.things, kept);
  const messages = await window.layOpening(placed.homes.map(h => h.message));
  const context = { from: 0, to: messages.length };
  messages.push(...work);
  let call = 0;
  const check = async () => {
    const spans = await window.check({ agent: LEAD, messages, context, call: ++call, reserve: 0, window: undefined,
      tokens: promptTokens(messages, ratio, 256), signal: new AbortController().signal });
    for (const span of [...spans ?? []].reverse()) messages.splice(span.from, span.to - span.from, ...span.messages);
  };
  await check();
  return { window, messages, check };
}

test("the actual preset, joined persona and card, lore overlaps, earlier messages, briefing and carry are independently measured", async () => {
  const turn = await turnOf(memoryHost(), markedA(presetA({ history: 3, lore: ["e-1"] })), ["e-1"]);
  const at = new Map<Message, number>(turn.texts.map((t, i) => [user(t), i]));
  const slices = turn.slices.map(s => material(s.marker, turn.text(s), s.marker === "Main Prompt" ? "required" : "reference"));
  const lore = ENTRIES["e-1"]!;
  const entry = material(lore.id, lore.text);
  const block = material("b", "123");
  const host = fixture([...slices, item, entry, block]);
  const service = openingSources(host, scope, origin);
  const placed = await service.prepare({ ...input, prompt: { turn, at, input: [], material: s => slices[turn.slices.indexOf(s)],
    lore: [{ message: 1, from: 0, to: lore.text.length, name: lore.id, text: lore.text, title: lore.title, material: entry }] },
    briefing: { message: user("01234"), blocks: [{ name: "section", text: "123", from: 1, to: 4, material: block }] } }, ratio);
  const { window, messages, check } = await open(placed);
  const parts = window.sourceParts();
  expect(parts.length).toBe(slices.length + 3);
  expect(parts.map(p => p.name)).toContain("briefing:section");
  expect(parts.find(p => p.name === "prompt:Persona")?.text).toBe(A_TEXT.persona);
  expect(parts.find(p => p.name === "prompt:Character Description")?.text).toBe(A_TEXT.card);
  expect(parts.find(p => p.name === "prompt:history[#0]")?.visible[0]?.pointer).toBeTrue();
  expect(parts.find(p => p.name === "prompt:history[#2]")?.visible[0]?.pointer).toBeFalse();
  expect(textOf(messages[0]!)).toBe(A_TEXT.main);
  expect(textOf(messages[1]!)).not.toContain(lore.text);
  expect(textOf(messages[1]!)).toContain("lore:e-1");
  expect(textOf(messages[1]!)).toContain("prompt:");
  for (const part of parts) {
    const { message, span, pointer } = part.visible[0]!;
    const sent = textOf(message).slice(span.from, span.to);
    if (pointer) expect(JSON.parse(sent)).toEqual(["at_hand", part.name, tokensOf(part.text, ratio), null]);
    else expect(sent).toBe(part.text);
  }
  expect((await window.ask({ letGo: [{ name: "prompt:Main Prompt" }, { name: "prompt:history[#2]" }], bringBack: [] }, "a")).changes.every(c => !c.ok)).toBeTrue();
  expect(window.text("prompt:Persona")).toBeUndefined();
  window.name("another", "prompt:Persona", () => ({}), {});
  expect(window.text("another")).toBeUndefined();
  expect((await window.ask({ bringBack: ["another"], letGo: [] }, "b")).changes[0]?.ok).toBeFalse();
  await window.ask({ bringBack: ["lore:e-1"], letGo: [] }, "c");
  await check();
  expect(textOf(messages.at(-1)!)).toBe(lore.text);
  const now = window.sourceParts();
  expect(service.audit(now, () => undefined).every(p => !("position" in p))).toBeTrue();
  host.pointer = (_, source, position) => ({ ...source.material.source, kind: "line", digest: position.digest });
  const audited = service.audit(now, m => ({ message: messages.indexOf(m), entry: 1 as EntryId }));
  expect(audited.filter(a => a.material.source.id === lore.id).map(a => a.position?.form)).toEqual(["whole", "pointer"]);
});

function capture() {
  const writes: unknown[] = [];
  const writer: PartWriter = {
    verify: async basis => { writes.push(basis); },
    part: async (...args) => { writes.push(args); },
    source: async (...args) => { writes.push(args); },
    field: async (...args) => { writes.push(args); },
    note: async (...args) => { writes.push(args); return "9"; },
  };
  return { writer, writes };
}

async function noted(at = origin) {
  const host = fixture();
  const service = openingSources(host, { ...scope, path: at.path }, at);
  const placed = await service.prepare(input, ratio);
  const { window, messages, check } = await open(placed);
  const { writer, writes } = capture();
  const notes: SourceNote[] = [];
  for (const call of ["1", "2"]) {
    await window.ask({ bringBack: ["carry"], letGo: [] }, "r" + call);
    await check();
    expect(textOf(messages.at(-1)!)).toBe(carry);
    await window.ask({ letGo: [{ name: "carry", note: call }], bringBack: [] }, call);
    expect(window.sourceParts()[0]!.accepted).toBeUndefined();
    await check();
    const part = window.sourceParts()[0]!;
    expect(part.accepted).toEqual({ call, text: call });
    const result = await service.accept(writer, part);
    expect(writes.at(-1)).toEqual([LEAD.id, result.item, carry, call]);
    expect(result.material).toEqual({ source: result.item.note, mode: "reference", unit: "utf16", size: call.length });
    notes.push(result.item);
    await check();
    expect(window.sourceParts()[0]!.accepted).toBeUndefined();
  }
  expect(notes[0]!.note.id).not.toBe(notes[1]!.note.id);
  return { placed, messages, window, host, notes, service };
}

test("only the selected ancestor note crosses a completed fork with the same identity and reader", async () => {
  const { notes, window: parent } = await noted();
  const chosen = notes[0]!;
  const child = { ...origin, path: { ...path, branch: "b", attempt: "2" }, conversation: 2 as ConversationId };
  const host = fixture([item, { ...material("n", "1"), source: chosen.note }]);
  let row = chosen;
  const head = { generation: scope.generation, scope: child.path, epoch: path.epoch };
  host.ancestors = () => [{ ...origin, through: "9" }];
  host.notes = async () => ({ ...head, high: "1", through: "1", oldest: "1", more: false, gaps: [], asOf: "14", items: [row] });
  host.range = async (_, ref, field) => {
    expect(ref).toEqual(chosen.note);
    return { ...head, scope: path, revision: ref.rev, field, total: 1, from: 0, to: 1, text: "1", missing: [] };
  };
  const service = openingSources(host, { ...scope, path: child.path }, child);
  const placed = await service.prepare(input, ratio);
  const { messages, window } = await open(placed);
  expect(textOf(messages[0]!)).toBe(JSON.stringify(["note_line", "carry", tokensOf(carry, ratio), "1"]));
  expect(window.sourceParts()[0]?.source.prior?.origin).toEqual(origin);
  expect(window.sourceParts()[0]?.accepted).toBeUndefined();
  host.range = async (_, ref, field) => ({ ...head, scope: path, revision: ref.rev, field,
    total: carry.length, from: 0, to: carry.length, text: carry, missing: [] });
  const fromParent = parent.sourceParts()[0]!;
  expect(await service.restore(fromParent)).toBe(carry);
  const sibling = structuredClone(fromParent);
  sibling.source.origin.path.branch = "sibling";
  await expect(service.restore(sibling)).rejects.toThrow("stale");
  for (const bad of [{ author: "b" }, { session: "clone" }, { scope: { ...path, attempt: "3" } },
    { source: { ...item.source, id: "other" } }, { source: { ...item.source, rev: "2" } },
    { source: { ...item.source, digest: sourceDigest(carry + "!") } }]) {
    row = { ...chosen, ...bad };
    await expect(service.prepare(input, ratio)).rejects.toThrow();
  }
  row = chosen;
  host.ancestors = () => [{ ...origin, through: "10" }];
  expect(() => window.sourceParts()).toThrow("stale");
  host.ancestors = () => undefined;
  expect(() => openingSources(host, { ...scope, path: child.path }, child)).toThrow("unknown");
});

test("signed field continuations retain offsets, generation and digest, with no access through aliases or a stale grant", async () => {
  const host = fixture();
  const service = openingSources(host, scope, origin);
  const { window } = await open(await service.prepare(input, ratio));
  const part = window.sourceParts()[0]!;
  const calls: number[] = [];
  let missing = false;
  let stale = false;
  host.range = async (s, ref, field, req) => {
    const { from, to } = req;
    expect(to).toBe(carry.length);
    expect(req.cursor).toBe(from ? "p" : undefined);
    calls.push(from);
    const base = { scope: s.path, epoch: path.epoch, generation: stale && from ? "3" : s.generation,
      revision: ref.rev, field, total: to, from, missing: missing ? [{ from, to }] : [] };
    return from ? { ...base, to, text: carry.slice(from) } : { ...base, to: 4, text: carry.slice(0, 4), next: 4, cursor: "p" };
  };
  expect(await service.restore(part)).toBe(carry);
  expect(calls).toEqual([0, 4]);
  await expect(service.restore({ ...part, name: "other" })).rejects.toThrow("stale");
  missing = true;
  await expect(service.restore(part)).rejects.toThrow("unknown");
  missing = false;
  stale = true;
  await expect(service.restore(part)).rejects.toThrow("unknown");
  host.resolve = async () => ({ status: "forbidden" });
  await expect(service.restore(part)).rejects.toThrow("forbidden");
  host.current = () => false;
  await expect(window.ask({ letGo: [], bringBack: ["carry"] }, "x")).rejects.toThrow("stale");
  expect(() => service.audit([part], () => undefined)).toThrow("stale");
});

test("a bad or incomplete page cannot silently remove a note, and a changed opening cannot reuse old words", async () => {
  const host = fixture();
  const service = openingSources(host, scope, origin);
  const make = () => service.prepare(input, ratio);
  const { window } = await open(await make());
  const kept = window.kept();
  const edited = structuredClone(kept);
  edited.things[0]!.text += "1";
  await expect(open(await make(), edited)).rejects.toThrow("stale");
  const legacy = structuredClone(kept);
  delete legacy.things[0]!.source;
  await expect(open(await make(), legacy)).rejects.toThrow("unknown");
  const other = structuredClone(kept);
  other.things[0]!.source!.material.source.id = "different";
  await expect(open(await make(), other)).rejects.toThrow("stale");
  const absent = structuredClone(kept);
  delete absent.things[0]!.text;
  await expect(open(await make(), absent)).rejects.toThrow("unknown");
  const notes = host.notes;
  host.notes = async (...args) => ({ ...await notes(...args), gaps: [{ from: "1", to: "1", reason: "unknown" }] });
  await expect(make()).rejects.toThrow("unknown");
  host.notes = async (...args) => ({ ...await notes(...args), through: null });
  await expect(make()).rejects.toThrow("unknown");
});

function joined(seat: Seat, owner: WindowOrigin, materials: SourceMaterial[]) {
  let holds = 0;
  const limits = { bytes: 262144, rows: 128, scan: 4096, chunk: 13, restoreBytes: 8192 };
  const host: EvidenceHost = {
    async hold() {
      holds++;
      return { seat, close: () => seat.close(), release: () => { holds--; }, letGo: async () => { holds--; } };
    },
    store: () => "local",
    cursorKey: crypto.getRandomValues(new Uint8Array(32)),
    allows: s => s.principal === scope.principal,
    current: () => true,
    confirms: (_, proof) => {
      if ("note" in proof) return proof.note.author === owner.author && proof.reader === owner.recipient;
      if ("cut" in proof) return proof.cut.lead === owner.session;
      if ("part" in proof) return proof.recipient === owner.recipient && proof.conversation === owner.conversation;
      return false;
    },
    limits: () => limits,
    now: () => 1,
    lineage: s => [{ session: owner.session, author: owner.author, incarnation: owner.incarnation, path: s.path }],
    port: {
      async validate() { return { status: "current" }; },
      async resolve(_, refs, reader) {
        const sources = refs.flatMap(ref => materials.find(m => key(m.source) === key(ref)) ?? []);
        return reader === owner.recipient && sources.length === refs.length ? { status: "resolved", sources } : { status: "forbidden" };
      },
      async publish() { throw new Error("unknown"); },
    },
  };
  const service = createEvidence(host);
  const ports: OpeningHost = {
    limits, notes: service.notes, range: service.api.range, resolve: host.port.resolve, validate: host.port.validate,
    current: (s, o, refs) => o.recipient === owner.recipient && service.authorized(s, refs),
    ancestors: () => [], copy: () => "unknown",
    historical: () => undefined,
  };
  return { service, host, ports, holds: () => holds };
}

test("the opening writer accepts the exact note on the Pi mutation line", async () => {
  const rig = await memorySeat();
  try {
    const owner = { ...origin, conversation: await rig.seat.side("c") };
    const { service, ports, host } = joined(rig.seat, owner, [item]);
    const opening = openingSources(ports, scope, owner);
    const { window, check } = await open(await opening.prepare(input, ratio));
    await window.ask({ bringBack: ["carry"], letGo: [] }, "r");
    await check();
    await window.ask({ letGo: [{ name: "carry", note: "1" }], bringBack: [] }, "n");
    await check();
    const part = window.sourceParts()[0]!;
    const write = () => rig.seat.harness.commit(async tx => opening.accept(service.transaction(scope, tx), part), rig.seat.own);
    const confirms = host.confirms;
    host.confirms = () => false;
    await expect(write()).rejects.toThrow("forbidden");
    host.confirms = confirms;
    expect((await service.notes(scope, owner.recipient, [item.source], {})).items).toEqual([]);
    const result = await write();
    expect((await write()).seq).toBe(result.seq);
  } finally { await rig.close(); }
});

for (const storage of ["memory", "sqlite"]) {
  test(storage + " proves split and repeated source spans over actual Pi entries and distinguishes verified pointers", async () => {
    const directory = await mkdtemp(join(tmpdir(), "projection-"));
    const database = () => Seat.open({ file: join(directory, "projection.db"), restartLimit: 3, progressMs: 0, persistWithinMs: 0, report: () => undefined });
    let seat: Seat | undefined;
    try {
      seat = storage === "memory" ? (await memorySeat()).seat : await database();
      const conversation = await seat.side("joined");
      const owner = { ...origin, conversation };
      const repeated = "🎐q";
      const turn = await turnOf(memoryHost(), build([0, 1].map(() => ({
        role: "system", parts: [{ kind: "other", text: repeated }],
      })), [], PRESET_A), []);
      const signature = signatureOf(turn.texts, turn.slices.flatMap(s => s.spans), 3);
      turn.remap({ format: 1, preset: PRESET_A, slices: [{ marker: "a", kind: "style", line: "", behaviour: "fixed", find: { signature } }] });
      expect(turn.slices).toHaveLength(1);
      const normalized = turn.text(turn.slices[0]!);
      expect(normalized).toBe(repeated + "\n\n" + repeated);
      const source = material("twice", normalized, "required");
      const first: Message = { role: "user", timestamp: 1, content: [
        { type: "text", text: repeated + "|🎐" }, { type: "text", text: "q!" },
      ] };
      const second = user("q|" + repeated + "!");
      const prompt = { turn, at: new Map<Message, number>([[first, 0], [second, 1]]),
        starts: new Map([[0, 4], [1, 2]]), lore: [], input: [], material: () => source };
      const materials = [source, item];
      const initial = joined(seat, owner, materials);
      const opening = openingSources(initial.ports, scope, owner);
      const prepare = () => opening.prepare({ ...input, prompt }, ratio);
      const misplaced = await prepare();
      misplaced.things[0]!.places[0]!.ranges = [[0, repeated.length]];
      await expect(open(misplaced)).rejects.toThrow("stale");
      const { window, messages, check } = await open(await prepare());
      const parts = window.sourceParts();
      expect(parts[0]!.text).toBe(normalized);
      expect(() => window.replaceFixed(first, user(repeated))).toThrow("stale");
      expect(window.kept().things[0]?.state).toBe("carried");
      expect(window.text("prompt:a")).toBeUndefined();
      expect(window.carried("prompt:a")).toBeUndefined();
      const line = textOf(messages[2]!);
      const alternative = material("pointer", line);
      materials.push(alternative);
      const entryIds = await seat.harness.commit(async tx => {
        const writer = initial.service.transaction(scope, tx);
        for (const m of materials) await writer.source(m.source, {
          scope: path, sources: m === alternative ? [item.source] : [], reads: [], contracts: [],
        });
        const ids: EntryId[] = [];
        for (const [i, message] of messages.entries()) {
          const projected = message === second ? user("🎐" + textOf(message)) : message;
          const entry = await tx.appendEntry(conversation, { kind: "rph.input", model: [projected] });
          ids.push(entry.id);
          await opening.bind(writer, entry.id, parts[i < 2 ? 0 : 1]!);
        }
        return ids;
      }, seat.own);
      expect(initial.holds()).toBe(0);
      if (storage === "sqlite") {
        await seat.close();
        seat = await database();
      }
      const { host, ports, service, holds } = joined(seat, owner, materials);
      const current = openingSources(ports, scope, owner);
      expect(await current.restore(parts[0]!)).toBe(normalized);
      const view = await (await seat.harness.conversation(conversation, seat.own))!.context(seat.own);
      const project = { first: true, keyOf: () => undefined, notices: undefined, words: {} };
      const projection = projectRequest(view, project);
      const locate = (message: Message, { span }: { span: { from: number; to: number } }) => {
        const i = messages.indexOf(message);
        const entry = entryIds[i];
        const at = projection.sources.findIndex(s => s && "entry" in s && s.entry === entry);
        if (!entry || at < 0) return;
        const target = message === second ? { block: 0, span: { from: span.from + 2, to: span.to + 2 } } : undefined;
        return { message: at, entry, target };
      };
      const limited = openingSources({ ...ports, limits: { ...ports.limits, scan: 6 } }, scope, owner);
      expect(() => limited.audit(parts, locate)).toThrow("overloaded");
      const absent = current.audit(parts, (m, piece) => m === first ? undefined : locate(m, piece));
      expect(absent.map(p => p.position?.sourceSpan)).toEqual([undefined, undefined, { from: 5, to: 8 }, undefined]);
      ports.pointer = () => item.source;
      expect(current.audit(parts, locate).at(-1)?.position).toBeUndefined();
      const confirms = host.confirms;
      const expected = [[0, 0, 4, 6, 0, 2], [0, 1, 0, 1, 2, 3], [1, 0, 4, 7, 5, 8]];
      host.confirms = (s, proof, tx) => {
        if ("alternative" in proof) return key(proof.alternative, proof.source, proof.field, proof.recipient) ===
          key(alternative.source, item.source, "carry", owner.recipient);
        if (!confirms(s, proof, tx)) return false;
        if (!("part" in proof)) return true;
        const p = proof.part.position!;
        if (p.entry !== entryIds[p.message]) return false;
        if (p.form === "pointer") return p.message === 2 && p.span.from === 0 && p.span.to === line.length;
        return expected.some(row => key(row) === key([p.message, p.block, p.span.from, p.span.to, p.sourceSpan?.from, p.sourceSpan?.to]));
      };
      ports.pointer = (s, source, position) => service.alternative(s, source.material.source, alternative.source, position.part, owner.recipient)
        ? alternative.source : undefined;
      const bindings = current.audit(parts, locate);
      expect(bindings.slice(0, 3).map(({ position: p }) =>
        [p!.message, p!.block, p!.span.from, p!.span.to, p!.sourceSpan?.from, p!.sourceSpan?.to])).toEqual(expected);
      expect(bindings.map(p => p.position?.form)).toEqual(["range", "range", "range", "pointer"]);
      expect(bindings.at(-1)?.position?.alternative).toEqual(alternative.source);
      const work = { assignment: "a", attempt: path.attempt };
      const begin = (request: string, entries: RequestPart[], projected = projection) => requestHooks(service, scope, async () => ({
        conversation, request, work, recipient: owner.recipient, projection: projected,
        basis: { scope: path, sources: [source.source, item.source], reads: [], contracts: [] },
        parts: entries.map(binding => {
          const at = binding.position;
          if (!at) return binding;
          const path: (string | number)[] = ["messages", at.message, "content"];
          if (typeof projected.messages[at.message]?.content !== "string") path.push(at.block, "text");
          return { ...binding, wire: { span: at.span, path } };
        }),
      }))({ call: 1, messages: projected.messages, fallback: false });
      const evidence = await begin("ok", bindings);
      const body = { messages: projection.messages };
      await evidence.payload(body);
      await evidence.check(JSON.stringify(body));
      await evidence.transport(JSON.stringify(body));
      const coverage = async (request: string) => (await service.api.coverage(scope, { request, work, recipient: owner.recipient })).items;
      const rows = await coverage("ok");
      for (const status of ["request-visible", "transport"]) {
        expect(rows.filter(r => r.status === status).map(r => r.form)).toEqual(["range", "range", "range", "pointer"]);
      }
      await expect(begin("missing", absent)).rejects.toThrow("unknown");
      const wrong = structuredClone(bindings);
      wrong[2]!.position!.sourceSpan = { from: 0, to: 3 };
      await expect(begin("swapped", wrong)).rejects.toThrow("unknown");
      const framed = structuredClone(bindings);
      framed[0]!.position!.span = { from: 0, to: 2 };
      await expect(begin("framing", framed)).rejects.toThrow("unknown");
      const noProof = structuredClone(bindings);
      delete noProof[3]!.position!.alternative;
      await begin("no-pointer", noProof);
      expect((await coverage("no-pointer")).at(-1)).toMatchObject({ status: "unknown", form: "unknown" });

      // On handoff the required part is one contiguous source, including both LF.
      // The fixture layout omits the note. Its '-' must not match a placeholder.
      await window.ask({ letGo: [], bringBack: [], handoff: { note: "-", keep: [] } }, "next");
      await check();
      expect(messages).toHaveLength(1);
      expect(textOf(messages[0]!)).toBe(normalized + "\n\n-");
      const handed = window.sourceParts();
      const id = await seat.harness.commit(async tx => {
        const entry = await tx.appendEntry(conversation, { kind: "rph.input", model: messages });
        await current.bind(service.transaction(scope, tx), entry.id, handed[0]!);
        return entry.id;
      }, seat.own);
      const next = projectRequest(await (await seat.harness.conversation(conversation, seat.own))!.context(seat.own), project);
      const at = next.sources.findIndex(s => s && "entry" in s && s.entry === id);
      const complete = current.audit(handed, m => m === messages[0] ? { message: at, entry: id } : undefined);
      expect(complete.map(p => p.position?.form)).toEqual(["whole", undefined]);
      expect(complete[0]?.position?.sourceSpan).toEqual({ from: 0, to: normalized.length });
      host.confirms = (s, proof, tx) => confirms(s, proof, tx) && "part" in proof && proof.part.position?.entry === id &&
        proof.part.position.message === at && proof.part.position.span.from === 0 && proof.part.position.span.to === normalized.length;
      await begin("joined", complete, next);
      expect((await coverage("joined")).filter(r => r.status === "request-visible").map(r => r.form)).toEqual(["whole"]);
      expect(holds()).toBe(0);
    } finally {
      await seat?.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  test(storage + " keeps exact originals through edits, replay and compaction", async () => {
    const directory = await mkdtemp(join(tmpdir(), "parts-"));
    const file = join(directory, "window.db");
    const database = () => Seat.open({ file, restartLimit: 3, progressMs: 0, persistWithinMs: 0, report: () => undefined });
    let seat: Seat | undefined;
    try {
      seat = storage === "memory" ? (await memorySeat()).seat : await database();
      const conversation = await seat.side("c");
      const owner = { ...origin, conversation };
      const materials = [item];
      const first = joined(seat, owner, materials);
      const opening = openingSources(first.ports, scope, owner);
      const { window, messages, check } = await open(await opening.prepare(input, ratio));
      const letGo = async (note: string) => {
        await window.ask({ bringBack: ["carry"], letGo: [] }, "r" + note);
        await check();
        await window.ask({ letGo: [{ name: "carry", note }], bringBack: [] }, note);
        await check();
        return window.sourceParts()[0]!;
      };
      const original = await letGo("1");
      const released = await seat.harness.commit(async tx => {
        const writer = first.service.transaction(scope, tx);
        await writer.source(item.source, { scope: path, sources: [], reads: [], contracts: [] });
        const entry = await tx.appendEntry(conversation, { kind: "rph.input", model: messages });
        await opening.bind(writer, entry.id, original);
        const note = await opening.accept(writer, original);
        const data = keptData({ state: window.kept() as unknown as JsonObject, sizesOnly: false, at: 1 }, new Set());
        const saved = await tx.appendEntry(conversation, { kind: WINDOW, data });
        const cut: ReleaseCut = { scope: path, prepare: "at", lead: owner.session, windows: [], parts: [item.source],
          sessions: [{ key: owner.session, incarnation: owner.incarnation, conversation, entry: saved.id, inbox: "i" }],
          high: await writer.high(), state: "prepared" };
        return { cut, entry: entry.id, note, point: saved.id };
      }, seat.own);
      materials.push(released.note.material);
      // Pi verifies latestEntryId before any table writes on the release line.
      await first.service.commit(scope, writer => writer.release(released.cut));
      expect(await first.service.completeCut(scope, "at")).toBeUndefined();
      await first.service.commit(scope, writer => writer.release({ ...released.cut, state: "complete", completion: "ok" }));
      const changed = await letGo("2");
      const late = await first.service.commit(scope, writer => opening.accept(writer, changed));
      materials.push(late.material);
      expect(first.holds()).toBe(0);
      if (storage === "sqlite") {
        await seat.close();
        seat = await database();
      }
      const { service, host, ports, holds } = joined(seat, owner, materials);
      const cut = await service.completeCut(scope, "at");
      expect(cut?.sessions[0]?.entry).toBe(released.point);
      const parent = (await seat.harness.conversation(conversation, seat.own))!;
      const fork = await parent.fork(released.point, { ownership: { kind: "ownerless" } }, seat.own);
      const child = { ...owner, conversation: fork.id, path: { ...path, branch: "b", attempt: "2" } };
      const branch = { ...scope, path: child.path };
      const own = host.lineage;
      const through = cut!.high;
      host.lineage = (s, reader) => key(s.path) === key(child.path)
        ? [...own(s, reader), { session: owner.session, author: owner.author, incarnation: owner.incarnation, path, through }]
        : own(s, reader);
      const notes = async (s: TrustedChatScope) => (await service.notes(s, owner.recipient, [item.source], {})).items;
      expect(await notes(scope)).toEqual([late.item]);
      expect(await notes(branch)).toEqual([released.note.item]);
      expect(await notes({ ...branch, path: { ...child.path, branch: "sibling" } })).toEqual([]);
      const childPorts: OpeningHost = { ...ports, ancestors: () => [{ ...owner, through }],
        historical: (_, step) => step.conversation === conversation && step.through === through ? scope : undefined };
      const offsets: number[] = [];
      childPorts.range = (at, ref, name, request) => {
        expect(at.path).toEqual(path);
        if (name === "carry") {
          offsets.push(request.from);
          if (request.from) expect(request.cursor).toBeTruthy();
        }
        return service.api.range(at, ref, name, { ...request, scan: 2 });
      };
      const inherited = openingSources(childPorts, branch, child);
      const placed = await inherited.prepare(input, ratio);
      expect(placed.things[0]?.source?.prior).toEqual({ origin: owner, ref: released.note.item.note, text: "1" });
      expect(await inherited.restore(original)).toBe(carry);
      expect(offsets).toEqual([0, 26, 52, 78, 104, 130]);
      const historical = childPorts.historical;
      const range = childPorts.range;
      childPorts.range = async (...args) => {
        const page = await range(...args);
        childPorts.historical = () => undefined;
        return page;
      };
      await expect(inherited.restore(original)).rejects.toThrow("forbidden");
      childPorts.historical = historical;
      childPorts.range = range;
      const allows = host.allows;
      host.allows = (s, access) => access.action !== "range" && allows(s, access);
      await expect(inherited.restore(original)).rejects.toThrow("unknown");
      host.allows = allows;
      childPorts.historical = () => ({ ...scope, principal: "other" });
      await expect(inherited.prepare(input, ratio)).rejects.toThrow("forbidden");
      const saved = await seat.windowKept(conversation, 1, seat.own);
      expect(saved?.things[0]?.text).toBe(carry);
      expect(saved?.things[0]?.source).toEqual(original.source);
      const projection = projectRequest(await parent.context(seat.own), { first: true, notices: undefined, keyOf: () => undefined, words: {} });
      const work = projection.messages.slice(1);
      const from = projection.sources[1];
      expect(from && "entry" in from && from.entry).toBe(released.entry);
      ports.notes = async () => { throw new Error("stale"); };
      const reopened = await openingSources(ports, scope, owner).prepare(input, ratio, { resume: saved });
      await expect(open(reopened, saved, work)).rejects.toThrow("unknown");
      ports.copy = () => work[0]!;
      await expect(open(reopened, saved, [structuredClone(work[0]!)])).rejects.toThrow("stale");
      const resumed = await open(reopened, saved, work);
      expect(resumed.window.sourceParts()[0]?.accepted).toBeUndefined();
      expect(resumed.messages).toHaveLength(2);
      await resumed.window.ask({ bringBack: ["carry"], letGo: [] }, "again");
      await resumed.check();
      expect(textOf(resumed.messages[1]!)).toBe(carry);
      const point = resumed.window.point(undefined);
      point.adopted!([resumed.messages[0]!], []);
      resumed.messages.length = 1;
      expect(resumed.window.kept().things[0]?.state).toBe("gone");
      await resumed.check();
      await resumed.window.ask({ bringBack: ["carry"], letGo: [] }, "after");
      await resumed.check();
      expect(textOf(resumed.messages[1]!)).toBe(carry);
      expect(resumed.window.sourceParts()[0]?.source).toEqual(original.source);
      await service.api.refresh(scope, [item.source]);
      expect(await service.completeCut(scope, "at")).toBeUndefined();
      expect(await notes(branch)).toEqual([]);
      expect(holds()).toBe(0);
    } finally {
      await seat?.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
}

test("shipped layouts preserve exact source whitespace, including when a handoff note contains the same text", async () => {
  const { env } = memoryHost();
  const windows = new Windows({ files: env.files, log: env.log, scope: SCOPE,
    places: async () => { throw new Error("unknown"); }, guidance: shippedParts(),
    trace: new RunTrace(new TraceRecorder(), SCOPE, "r", new FakeClock()),
    weights: () => ({ cached: 0.1, write: 1.25 }), pictureTokens: () => 256, track: () => { throw new Error("unknown"); } });
  const host = fixture();
  const service = openingSources(host, scope, origin);
  const placed = await service.prepare(input, ratio);
  const args = { session: origin.session, placed, ratio: () => ratio, files: true };
  await expect(windows.open(LEAD, { ...args, again: true })).rejects.toThrow("unknown");
  const window = await windows.open(LEAD, args);
  const messages = await window.layOpening([input.carry!.message]);
  expect(textOf(messages[0]!)).not.toContain(carry);
  const request = { agent: LEAD, messages, context: { from: 0, to: 1 }, call: 1, reserve: 0, window: undefined,
    tokens: promptTokens(messages, ratio, 256), signal: new AbortController().signal };
  await window.check(request);
  await window.ask({ letGo: [], bringBack: [], handoff: { note: carry.trim(), keep: ["carry"] } }, "handoff");
  const handed = window.handedText()!;
  expect(handed.split(carry).length).toBe(2);
  await window.check({ ...request, call: 2 });
  const part = window.sourceParts()[0]!;
  const { span, message } = part.visible[0]!;
  expect(textOf(message).slice(span.from, span.to)).toBe(carry);
  expect(textOf(message)).toBe(handed);
  expect(span.from).toBeGreaterThan(handed.indexOf(carry.trim()));
  expect(window.kept().things[0]?.source).toEqual(part.source);
  host.current = () => false;
  expect(() => window.sourceParts()).toThrow("stale");
  await expect(service.restore(part)).rejects.toThrow("stale");
});

test("overlap with required text stays whole and counts once, even across text blocks", async () => {
  const left = material("l", "0123");
  const middle = material("m", "345");
  const right = material("r", "567", "required");
  const after = material("e", "89");
  const host = fixture([left, middle, right, after]);
  const service = openingSources(host, scope, origin);
  const message: Message = { role: "user", timestamp: 0, content: [{ type: "text", text: "01" }, { type: "text", text: "23456789" }] };
  const placed = await service.prepare({ briefing: { message, blocks: [left, middle, right, after].map((m, i) => {
    const from = [0, 3, 5, 8][i]!;
    return { name: m.source.id, material: m, from, to: from + m.size, text: textOf(message).slice(from, from + m.size) };
  }) } }, ratio);
  const { messages, window } = await open(placed);
  expect(textOf(messages[0]!).startsWith("01234567[")).toBeTrue();
  expect(window.describe(messages[0]!)?.pieces?.reduce((n, piece) => n + piece.chars, 0)).toBe(8);
  const parts = window.sourceParts();
  const actual = service.audit(parts, () => ({ message: 0, entry: 1 as EntryId }));
  expect(actual.filter(p => p.material.source.id === "l").map(p => p.position?.form)).toEqual(["range", "range"]);
  expect(parts.at(-1)?.visible[0]?.pointer).toBeTrue();
  expect((await window.ask({ letGo: [{ name: "briefing:l" }], bringBack: [] }, "x")).changes[0]?.ok).toBeFalse();
  expect(() => window.replaceFixed(messages[0]!, user("!"))).toThrow("stale");
  expect(window.sourceParts().map(p => p.text)).toEqual(["0123", "345", "567", "89"]);
});

test("a protected placement cannot share its home with a raw alias or disappear on replay", async () => {
  const service = openingSources(fixture(), scope, origin);
  const mixed = await service.prepare(input, ratio);
  mixed.things.push({ name: "other", kind: "given", places: mixed.things[0]!.places });
  await expect(open(mixed)).rejects.toThrow("conflict");
  const unbound = await service.prepare(input, ratio);
  delete unbound.things[0]!.source;
  await expect(open(unbound)).rejects.toThrow("unknown");
  const dropped = await service.prepare(input, ratio);
  dropped.things[0]!.places = [];
  await expect(open(dropped)).rejects.toThrow("unknown");
  const required = { ...item, mode: "required" as const };
  const mandatory = openingSources(fixture([required]), scope, origin);
  const placement = await mandatory.prepare({ carry: { message: user(carry), material: required } }, ratio);
  const { window, messages } = await open(placement);
  expect(() => window.replaceFixed(messages[0]!, user("!"))).toThrow("stale");
  expect(window.sourceParts()[0]?.text).toBe(carry);
  const saved = window.kept();
  saved.things[0]!.state = "gone";
  await expect(open(placement, saved)).rejects.toThrow("stale");
});

test("note pagination uses the service cut and rejects a drifted continuation, cancelled reads and unproved lineage", async () => {
  const section = material("b", "123");
  const host = fixture([section, item]);
  const service = openingSources(host, scope, origin);
  const both = { ...input, briefing: { message: user("123"), blocks: [{ name: "b", text: "123", from: 0, to: 3, material: section }] } };
  const base = { scope: path, generation: scope.generation, epoch: path.epoch, oldest: "1", high: "2", gaps: [], items: [] };
  let drift = false;
  host.notes = async (_, reader, refs, request) => {
    expect(reader).toBe(origin.recipient);
    expect(refs).toEqual([section.source, item.source]);
    if (!request.cursor) return { ...base, through: "1", asOf: "3", more: true, next: "next" };
    expect(request.cursor).toBe("next");
    return { ...base, through: "2", asOf: drift ? "4" : "3", more: false };
  };
  expect((await service.prepare(both, ratio)).things).toHaveLength(2);
  drift = true;
  await expect(service.prepare(both, ratio)).rejects.toThrow("unknown");
  await expect(service.prepare(both, ratio, { signal: AbortSignal.abort() })).rejects.toThrow();
  for (const wrong of [{ incarnation: "copy" }, { recipient: "other" }, { author: "other" }]) {
    host.ancestors = () => [{ ...origin, ...wrong, path: { ...path, branch: "p" }, through: "2" }];
    expect(() => openingSources(host, scope, origin)).toThrow("unknown");
  }
  host.ancestors = () => [{ ...origin, path: { ...path, attempt: "2" }, through: "2" },
    { ...origin, path: { ...path, attempt: "3" }, through: "3" }];
  expect(() => openingSources(host, scope, origin)).toThrow("unknown");
});
