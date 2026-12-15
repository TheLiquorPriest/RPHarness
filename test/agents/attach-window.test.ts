// What an agent is given by name (`attach`), for release 1.2.2: a shared window (`window:<name>`) or
// one part of it (`window:<name>/<part>`) is RPH's own kind, read as the agent given it may read the
// window, and not found where it may not; an item written `first:` is given where the moment is no
// stretch or a session's first, and left out of a later stretch, neither given nor missing; an item
// written at-hand: is found as any other, marked at hand where the agent can bring it back, and
// at-hand:prompt:kind(<kind>) gives each slice of the kind by itself.
import { describe, expect, test } from "bun:test";
import { bench } from "../tools/base/support";
import { attach, type AttachDeps, thingOf } from "../../src/agents/attachments";
import type { AgentRef, AttachMoment, AttachmentRef, ContextBlock } from "../../src/contract";

const SCOPE = { user: "reader", chat: "lighthouse", session: "s1", turn: "t1" };
const MARA: AgentRef = { id: "character_c-12", definition: "character", key: "character:c-12", plays: "c-12" };
const SCOUT: AgentRef = { id: "scout-1", definition: "scout" };

/** The host's part, a fake: it gives each view it knows by name, and keeps what it was asked. */
function deps(moment: AttachMoment, asked: AttachmentRef[][]): AttachDeps {
  const views: Record<string, string> = { "world:background": "Fixture background.", "world:scene": "Fixture scene." };
  const env = {
    events: {
      async attachments(_scope: unknown, _agent: AgentRef, refs: AttachmentRef[]): Promise<ContextBlock[]> {
        asked.push(refs);
        return refs.flatMap((ref) => (!ref.own && views[ref.ref] !== undefined ? [{ name: ref.ref, text: views[ref.ref] ?? "" }] : []));
      },
    },
    log: { debug() {}, info() {}, warn() {}, error() {} },
  } as unknown as AttachDeps["env"];
  return {
    env,
    scope: SCOPE,
    lines: undefined,
    most: 50,
    moment,
    // The window `campfire` lets Mara's session read it, and nobody else.
    windows: async (name, part, reader) => (name === "campfire" && reader.key === "character:c-12" ? `campfire${part !== undefined ? `/${part}` : ""} as Mara reads it` : undefined),
  };
}

describe("given by name", () => {
  test("a shared window or one part of it is given to a member that may read it, and not found for another", async () => {
    const asked: AttachmentRef[][] = [];
    const wanted = [
      { ref: "window:campfire", from: "delegate" as const },
      { ref: "window:campfire/plan", from: "delegate" as const },
    ];
    const mara = await attach(deps({ task: "Speak." }, asked), MARA, wanted);
    expect(mara.blocks).toEqual([
      { name: "window:campfire", text: "campfire as Mara reads it" },
      { name: "window:campfire/plan", text: "campfire/plan as Mara reads it" },
    ]);
    const scout = await attach(deps({ task: "Speak." }, asked), SCOUT, wanted);
    expect(scout.blocks).toEqual([]);
    expect(scout.missing).toEqual(["window:campfire", "window:campfire/plan"]);
    // RPH's own: the host is told of it, and gives nothing for it.
    expect(asked[0]?.every((ref) => ref.own)).toBe(true);
  });

  test("a window whose name holds / is given by name, whole or by a part, to a member, and not found for another", async () => {
    // Invented windows: `notes/desk` with its part `aim`, and `play/hall` with a window `play/hall/nook` inside it, all Mara's to read.
    const shared: Record<string, Record<string, string>> = { "notes/desk": { aim: "the aim" }, "play/hall": { beats: "the beats" }, "play/hall/nook": {} };
    const withSlashes = (moment: AttachMoment, asked: AttachmentRef[][]): AttachDeps => ({
      ...deps(moment, asked),
      windows: async (name, part, reader) => {
        const parts = reader.key === "character:c-12" ? shared[name] : undefined;
        if (parts === undefined) return undefined;
        return part === undefined ? `${name} whole` : parts[part] === undefined ? undefined : `${name}/${part}: ${parts[part]}`;
      },
    });
    const wanted = ["window:notes/desk/aim", "window:play/hall", "window:play/hall/nook", "window:play/hall/beats"].map((ref) => ({ ref, from: "delegate" as const }));
    const mara = await attach(withSlashes({ task: "Speak." }, []), MARA, wanted);
    expect(mara.blocks).toEqual([
      { name: "window:notes/desk/aim", text: "notes/desk/aim: the aim" },
      { name: "window:play/hall", text: "play/hall whole" },
      { name: "window:play/hall/nook", text: "play/hall/nook whole" },
      { name: "window:play/hall/beats", text: "play/hall/beats: the beats" },
    ]);
    const scout = await attach(withSlashes({ task: "Speak." }, []), SCOUT, wanted);
    expect(scout.blocks).toEqual([]);
    expect(scout.missing).toEqual(wanted.map((item) => item.ref));
  });

  test("an item written first: is given on a first stretch and to an agent of no stretch, and left out of a later stretch", async () => {
    const wanted = [
      { ref: "first:world:background", from: "definition" as const },
      { ref: "world:scene", from: "definition" as const },
    ];
    const asked: AttachmentRef[][] = [];
    const lead = await attach(deps({ task: "" }, asked), { id: "lead-1", definition: "lead", key: "author" }, wanted);
    const first = await attach(deps({ task: "", stretch: { key: "character:c-12", first: true } }, asked), MARA, wanted);
    const later = await attach(deps({ task: "", stretch: { key: "character:c-12", first: false, since: "t0", sinceAt: 3 } }, asked), MARA, wanted);
    expect(lead.blocks.map((block) => block.name)).toEqual(["first:world:background", "world:scene"]);
    expect(lead.blocks[0]?.text).toBe("Fixture background.");
    expect(first.blocks.map((block) => block.name)).toEqual(["first:world:background", "world:scene"]);
    expect(later.blocks.map((block) => block.name)).toEqual(["world:scene"]);
    expect(later.missing).toEqual([]);
    // The host is asked for the item without its mark, and not at all on a later stretch.
    expect(asked.map((refs) => refs.map((ref) => ref.ref))).toEqual([["world:background", "world:scene"], ["world:background", "world:scene"], ["world:scene"]]);
  });

  test("an item written at-hand:, alone or after first:, is found by its name without its marks, at hand only where the agent can bring it back; at-hand:prompt:kind(<kind>) gives each slice of the kind", async () => {
    const wanted = [
      { ref: "at-hand:world:background", from: "definition" as const },
      { ref: "first:at-hand:world:scene", from: "definition" as const },
      { ref: "at-hand:prompt:kind(style)", from: "definition" as const },
    ];
    const slices = async (kind: string) => (kind === "style" ? [{ name: "prompt:tone", text: "Fixture tone: spare.", title: "How the prose sounds" }, { name: "prompt:pace", text: "Fixture pace: slow." }] : []);
    const asked: AttachmentRef[][] = [];
    const moment = { task: "", stretch: { key: "character:c-12", first: true } };
    const holds = await attach({ ...deps(moment, asked), slice: async () => "Fixture tone: spare.\n\nFixture pace: slow.", slices, atHand: true }, MARA, wanted);
    expect(holds.blocks).toEqual([
      { name: "at-hand:world:background", text: "Fixture background.", atHand: true },
      { name: "first:at-hand:world:scene", text: "Fixture scene.", atHand: true },
      { name: "prompt:tone", text: "Fixture tone: spare.", thing: "prompt:tone", title: "How the prose sounds", slice: "style", of: "at-hand:prompt:kind(style)", atHand: true },
      { name: "prompt:pace", text: "Fixture pace: slow.", thing: "prompt:pace", slice: "style", of: "at-hand:prompt:kind(style)", atHand: true },
    ]);
    expect(holds.blocks.map(thingOf)).toEqual(["given:world:background", "given:world:scene", "prompt:tone", "prompt:pace"]);
    // The host is told each by its name without its marks, and asked for its own views alone.
    expect(asked[0]?.map((ref) => [ref.ref, ref.own])).toEqual([["world:background", false], ["world:scene", false], ["prompt:kind(style)", true]]);
    // An agent that cannot bring a thing back is handed each whole, the kind's slices as one text.
    const whole = await attach({ ...deps(moment, asked), slice: async () => "Fixture tone: spare.\n\nFixture pace: slow.", slices }, MARA, wanted);
    expect(whole.blocks).toEqual([
      { name: "at-hand:world:background", text: "Fixture background." },
      { name: "first:at-hand:world:scene", text: "Fixture scene." },
      { name: "at-hand:prompt:kind(style)", text: "Fixture tone: spare.\n\nFixture pace: slow." },
    ]);
  });

  test("a view the host marks as adding is found with that mark, its name as written", async () => {
    const base = deps({ task: "" }, []);
    const env = { ...base.env, events: { async attachments(_scope: unknown, _agent: AgentRef, refs: AttachmentRef[]): Promise<ContextBlock[]> { return refs.map((ref) => ({ name: ref.ref, text: `Fixture ${ref.ref}.`, ...(ref.ref === "story:news" ? { adds: true as const } : {}) })); } } } as unknown as AttachDeps["env"];
    const given = await attach({ ...base, env }, MARA, [{ ref: "story:news", from: "definition" }, { ref: "story:state", from: "definition" }]);
    expect(given.blocks).toEqual([{ name: "story:news", text: "Fixture story:news.", adds: true }, { name: "story:state", text: "Fixture story:state." }]);
  });
});

test("a lore attachment keeps each group reading under its own marks and never falls through to a host view", async () => {
  const b = await bench();
  try {
    const asked: AttachmentRef[][] = [];
    const d = deps({ task: "Read." }, asked);
    const part = await b.guidance.part("delegation");
    if (part?.format !== "lines") throw new Error();
    d.lines = part;
    const wanted = [{ ref: "lore:e-9", from: "delegate" as const }];
    const entry = { id: "e-9", title: "Tides", keys: [], text: "Flood", source: "East" };
    d.env.lore = { ...b.host.lore, read: async (_scope, _ids, reader) => reader === SCOUT ? [
      { ...entry, knowing: { by: "characters", names: ["Reed"] } },
      { ...entry, source: "West", text: "Ebb", knowing: { by: "characters", names: ["Slate"] } },
    ] : [] };
    const given = await attach(d, SCOUT, wanted);
    expect(given.blocks).toHaveLength(1);
    expect(given.blocks[0]?.text).toMatch(/East.*Reed.*Flood.*West.*Slate.*Ebb/s);
    expect((await attach(d, MARA, wanted)).missing).toEqual(["lore:e-9"]);
    d.env.lore.read = async () => [{ ...entry, id: "other" }];
    await expect(attach(d, SCOUT, wanted)).rejects.toMatchObject({ name: "ReadRefused", fields: { reason: "unavailable", retryable: true } });
    expect(asked.flat().every((ref) => ref.own)).toBe(true);
    const stop = new AbortController();
    d.signal = stop.signal;
    const requests: string[][] = [];
    d.env.lore.read = async (_, ids, reader, signal, purpose) => {
      expect(signal).toBe(stop.signal);
      expect(purpose).toBe("activation");
      expect(reader).toEqual(SCOUT);
      requests.push(ids);
      return [entry];
    };
    const mixed = await attach(d, SCOUT, [...wanted, { ref: "first:lore:e-9", from: "definition" }, { ref: "lore:e-10", from: "delegate" }]);
    expect(requests).toEqual([["e-9", "e-10"]]);
    expect(mixed.missing).toEqual(["lore:e-10"]);
    d.env.lore.read = async () => { throw new DOMException("private-detail", "AbortError"); };
    await expect(attach(d, SCOUT, wanted)).rejects.toMatchObject({ name: "AbortError", message: "" });
    d.env.lore.read = async () => { stop.abort(); return [entry]; };
    await expect(attach(d, SCOUT, wanted)).rejects.toMatchObject({ name: "AbortError" });
  } finally {
    await b.close();
  }
});
