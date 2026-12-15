// D85 10a/b. Use actual preset slices, Window, Pi measurements and seat records.
// The session and evidence callbacks below supply explicit pages and capture writes.
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Message } from "@earendil-works/pi-ai";
import type { ConversationId, EntryId } from "@earendil-works/pi-durable";
import type { JsonObject, SourceMaterial, SourceNote, TrustedChatScope } from "../../src/contract";
import { WINDOW } from "../../src/durable/edits";
import { keptData, Seat } from "../../src/durable/seat";
import { Windows } from "../../src/harness/window";
import { openingSources, type OpeningHost, type OpeningInput, type PartWriter } from "../../src/harness/window-sources";
import { RunTrace } from "../../src/loop";
import { type KeptWindow, textOf, Window, type WindowWords } from "../../src/loop/window";
import { sourceDigest, type WindowOrigin } from "../../src/loop/window-source";
import { promptTokens, tokensOf } from "../../src/model/tokens";
import { memorySeat } from "../../src/testing/rig/seat";
import { FakeClock, TraceRecorder, user } from "../loop/support";
import { A_TEXT, ENTRIES, LEAD, markedA, memoryHost, presetA, SCOPE, shippedParts, turnOf } from "../prompt/support";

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
    expect(writes.at(-1)).toEqual([LEAD.id, result.item, carry]);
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
    return { ...head, revision: ref.rev, field, total: 1, from: 0, to: 1, text: "1", missing: [] };
  };
  const service = openingSources(host, { ...scope, path: child.path }, child);
  const placed = await service.prepare(input, ratio);
  const { messages, window } = await open(placed);
  expect(textOf(messages[0]!)).toBe(JSON.stringify(["note_line", "carry", tokensOf(carry, ratio), "1"]));
  expect(window.sourceParts()[0]?.source.prior?.origin).toEqual(origin);
  expect(window.sourceParts()[0]?.accepted).toBeUndefined();
  host.range = async (_, ref, field) => ({ ...head, revision: ref.rev, field,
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

for (const storage of ["memory", "sqlite"]) {
  test(storage + " keeps exact originals through edits, replay and compaction", async () => {
    const directory = await mkdtemp(join(tmpdir(), "parts-"));
    const file = join(directory, "window.db");
    const database = () => Seat.open({ file, restartLimit: 3, progressMs: 0, persistWithinMs: 0, report: () => undefined });
    let seat: Seat | undefined;
    try {
      seat = storage === "memory" ? (await memorySeat()).seat : await database();
      const conversation = await seat.side("c");
      const { placed, host, messages, window, service } = await noted({ ...origin, conversation });
      const original = window.sourceParts()[0]!;
      const { writer, writes } = capture();
      const data = keptData({ state: window.kept() as unknown as JsonObject, sizesOnly: false }, new Set());
      await seat.harness.commit(async tx => {
        const entry = await tx.appendEntry(conversation, { kind: "rph.input", model: messages });
        await service.bind(writer, entry.id, original);
        expect(writes.at(-1)).toEqual([conversation, entry.id, "carry", item, carry]);
        await tx.appendEntry(conversation, { kind: WINDOW, data });
      }, seat.own);
      if (storage === "sqlite") {
        await seat.close();
        seat = await database();
      }
      const saved = await seat.windowKept(conversation, undefined, seat.own);
      expect(saved?.things[0]?.text).toBe(carry);
      expect(saved?.things[0]?.source).toEqual(original.source);
      const work = messages.slice(1);
      await expect(open(placed, saved, work)).rejects.toThrow("unknown");
      host.copy = () => work[0]!;
      await expect(open(placed, saved, [structuredClone(work[0]!)])).rejects.toThrow("stale");
      host.notes = async () => { throw new Error("stale"); };
      const reopened = await service.prepare(input, ratio, { resume: saved });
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
