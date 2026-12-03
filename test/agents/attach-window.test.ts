// What an agent is given by name (`attach`), for release 1.2.2: a shared window (`window:<name>`) or
// one part of it (`window:<name>/<part>`) is RPH's own kind, read as the agent given it may read the
// window, and not found where it may not; an item written `first:` is given where the moment is no
// stretch or a session's first, and left out of a later stretch, neither given nor missing.
import { describe, expect, test } from "bun:test";
import { attach, type AttachDeps } from "../../src/agents/attachments";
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
});
