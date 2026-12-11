// A standing session's stretch (`Team.stretch`, release 1.2.2's design, section 6.1): its agent is
// its session (its key on its ref, every ref its lane and tier, a helper's no key), stands where a
// lead stands so its helpers stand at depth one, is given an item written `first:` on its first
// stretch alone, keeps its own pieces of its own definition as instances, and puts its question to
// whoever woke it, into the window it was woken in where it was. The sessions and windows are fakes.
import { afterEach, describe, expect, onTestFinished, test } from "bun:test";
import { createHash } from "node:crypto";
import type { AgentRef } from "../../src/contract";
import { userMessage } from "../../src/harness/prompt";
import type { MadeStretch, Say, SayAnswer, StandingApi, StretchInput } from "../../src/standing/api";
import type { SharedWindows } from "../../src/windows/api";
import { definition, type Stage, stage, textOf } from "./support";
import { type Answer, memorySeat } from "../../src/testing/rig";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const CHARACTER = ["---", "name: character", "description: Fixture character.", "model: char-model", "tools: [ask_author, delegate, task]", "reads: []", 'given: ["first:world:background", "world:scene"]', "standing: true", "lane: cast", "tier: cast", "---", "Fixture character: you are {{plays}}.", ""].join("\n");
const GM = ["---", "name: gm", "description: Fixture GM.", "model: gm-model", "tools: [delegate]", "reads: []", "given: []", "standing: true", "lane: staff", "---", "Fixture GM.", ""].join("\n");
const SCOUT = ["---", "name: scout", "description: Fixture scout.", "model: scout-model", "tools: []", "reads: []", "given: []", "lane: staff", "tier: none", "---", "Fixture scout.", ""].join("\n");

/** A fake's port, and what it was asked. */
interface Fake<Api, Said> {
  api: Api;
  said: Said[];
}

/** Mara's session (`character:c-12`) and the GM's, a fake: every say recorded and answered as the one waited on speaking back. */
function sessions(): Fake<StandingApi, Say> {
  const said: Say[] = [];
  const api = {
    async route(_scope: unknown, name: string, plays: string | undefined, caller: AgentRef) {
      const key = name === "gm" ? "gm" : name === "character" && (plays === "Mara" || plays === "c-12") ? "character:c-12" : undefined;
      return key === undefined || key === caller.key ? undefined : { key };
    },
    async resolve(_scope: unknown, name: string, plays: string | undefined) {
      const key = name === "gm" ? "gm" : name === "character" && (plays === "Mara" || plays === "c-12") ? "character:c-12" : undefined;
      return key === undefined ? undefined : { key };
    },
    async say(say: Say): Promise<SayAnswer> {
      said.push(say);
      return typeof say.to === "string" ? { kind: "asked", by: say.to, words: "The north gate." } : { kind: "window", window: say.to.window, answers: [{ by: "gm", stretch: "st-9", status: "done", words: "The north gate." }] };
    },
  };
  return { api: api as unknown as StandingApi, said };
}

function windows(): Fake<SharedWindows, string> {
  const said: string[] = [];
  const api = {
    async say(_by: AgentRef, name: string, text: string) {
      said.push(`${name}: ${text}`);
      return { hear: ["gm", "character:c-12"] };
    },
    async owner(name: string) {
      return name === "campfire" ? "@gm" : undefined;
    },
    role: () => "writer",
    async text() {
      return undefined;
    },
  };
  return { api: api as unknown as SharedWindows, said };
}

const VIEWS = { "world:background": "Fixture background: the keep stands on a cliff.", "world:scene": "Fixture scene: the gate is shut." };

async function staged(models: Record<string, Answer[]>): Promise<{ s: Stage; fake: Fake<StandingApi, Say>; room: Fake<SharedWindows, string>; stretch(input: Partial<StretchInput>): Promise<MadeStretch> }> {
  const fake = sessions();
  const room = windows();
  const s = (open = await stage({
    files: { ".agents/lead.md": definition("lead", { model: "lead-model", tools: [] }, "Fixture lead."), ".agents/character.md": CHARACTER, ".agents/gm.md": GM, ".agents/scout.md": SCOUT, "config.yml": "limits:\n  turn:\n    depth: 1\n" },
    views: VIEWS,
    team: { standing: fake.api, sharedWindows: room.api },
    lead: { key: "author" },
    models: { "lead-model": [{ pieces: [{ text: "Done." }] }], ...models },
  }));
  const played = await s.play("We wait at the gate.");
  await played.done;
  // Each stretch on a conversation of its own on a seat in memory.
  const seat = await memorySeat();
  onTestFinished(() => seat.close());
  let n = 0;
  return {
    s,
    fake,
    room,
    async stretch(input) {
      n += 1;
      const made = await played.team.stretch({
        definition: "character",
        key: "character:c-12",
        session: `st-character-c-12-${n}`,
        plays: { id: "c-12", name: "Mara" },
        handle: n === 1 ? "character_c-12" : `character_c-12-${n}`,
        loop: await seat.loop(),
        loops: seat.seat.teamLoops(`st-character-c-12-${n}`),
        stretch: { first: true },
        window: {},
        ...input,
      });
      if (!("runner" in made)) throw new Error(`No stretch was made: ${textOf(made)}`);
      return made;
    },
  };
}

function run(s: Stage, made: MadeStretch, words: string) {
  return made.runner.start({ messages: [userMessage(words, s.clock.now())] }).done;
}

describe("a standing session's stretch", () => {
  test("its ref carries its key, its lane and tier; its helper stands at depth one with no key; its body names whom it plays by name", async () => {
    const { s, stretch } = await staged({
      // Under 4.46 (d), a character playing a person (`c-12`) delegating to another definition (`scout`) starts an instance of its own definition playing that person.
      "char-model": [{ pieces: [{ call: "delegate", args: { agent: "scout", brief: "Look over the wall." }, id: "d-1" }] }, { pieces: [{ text: "Nobody there." }] }, { pieces: [{ text: "Seen to." }] }],
      "gm-model": [{ pieces: [{ call: "delegate", args: { agent: "scout", brief: "Check the quay." }, id: "d-2" }] }, { pieces: [{ text: "Checked." }] }],
      "scout-model": [{ pieces: [{ text: "All quiet." }] }],
    });
    const made = await stretch({});
    expect(made.ref).toEqual({ id: "character_c-12", definition: "character", plays: "c-12", key: "character:c-12", agentLane: "cast", tier: "cast" });
    expect((await run(s, made, "Someone knocks.")).status).toBe("done");
    // A standing session that plays nobody (`gm`) starts `scout` at depth one with no key, its lane and no tier.
    const gmMade = await stretch({ definition: "gm", key: "gm", plays: undefined, handle: "gm" });
    expect((await run(s, gmMade, "Watch the quay.")).status).toBe("done");
    // Depth one is the most: a helper of a stretch stands there, as a lead's does.
    expect(s.models["scout-model"]?.requests).toHaveLength(1);
    const started = s.trace.records.flatMap((record) => ("event" in record && record.event.kind === "agent_started" && record.agent !== undefined ? [record.agent] : []));
    const charHelper = started.find((agent) => agent.definition === "character" && agent.key === undefined);
    expect(charHelper?.plays).toBe("c-12");
    expect(charHelper?.agentLane).toBe("cast");
    expect(charHelper?.tier).toBe("cast");
    const scout = started.find((agent) => agent.definition === "scout");
    expect(scout?.key).toBeUndefined();
    expect(scout?.agentLane).toBe("staff");
    expect(scout?.tier).toBeUndefined();
    const system = s.models["char-model"]?.requests[0]?.messages[0];
    expect(textOf(system ?? { content: "" })).toContain("Fixture character: you are Mara.");
  });

  test("an item written first: is given on the session's first stretch and not on a later one", async () => {
    const { s, stretch } = await staged({ "char-model": [] });
    const first = await stretch({ stretch: { first: true } });
    const later = await stretch({ stretch: { first: false, since: "t0", sinceAt: 5 } });
    expect(first.given).toEqual(["first:world:background", "world:scene"]);
    expect(later.given).toEqual(["world:scene"]);
    expect(later.missing).toEqual([]);
    const told = s.told.flatMap((one) => (one.kind === "attachments" && one.agent.key === "character:c-12" ? [one] : []));
    expect(told[0]?.refs.map((ref) => ref.ref)).toEqual(["world:background", "world:scene"]);
    expect(told[1]?.refs.map((ref) => ref.ref)).toEqual(["world:scene"]);
    expect(told[1]?.moment.stretch).toEqual({ key: "character:c-12", first: false, since: "t0", sinceAt: 5 });
  });

  test("an item a record of a build before this one holds under its name as written, with the same text, is held: it is not handed again; with another text, it is", async () => {
    const { stretch } = await staged({ "char-model": [] });
    const hash = createHash("sha256").update(VIEWS["world:scene"]).digest("hex");
    const later = { stretch: { first: false, since: "t0", sinceAt: 5 } };
    const held = await stretch({ ...later, held: { "world:scene": hash } });
    expect(held.handed).toBe("");
    expect(held.items).toEqual({});
    const changed = await stretch({ ...later, held: { "world:scene": "0".repeat(64) } });
    expect(changed.handed).toContain(VIEWS["world:scene"]);
    expect(changed.items).toEqual({ "given:world:scene": hash });
  });

  test("its ask_author is said to whoever woke it and waits, or directly to the owner of the window it was woken in; its own pieces stay instances", async () => {
    const { s, fake, room, stretch } = await staged({
      "char-model": [
        { pieces: [{ call: "ask_author", args: { question: "Which gate?", searched: "the scene" }, id: "a-1" }] },
        { pieces: [{ text: "Opened." }] },
        { pieces: [{ call: "ask_author", args: { question: "Which gate?", searched: "the scene" }, id: "a-2" }] },
        { pieces: [{ call: "task", args: { pieces: [{ brief: "Think it over." }] }, id: "t-1" }] },
        { pieces: [{ text: "Thought." }] },
        { pieces: [{ text: "Opened again." }] },
      ],
    });
    const lead: AgentRef = { id: "id-1", definition: "lead", key: "author" };
    const asked = await stretch({ woke: { from: { key: "author", agent: lead } } });
    expect((await run(s, asked, "Open the gate.")).status).toBe("done");
    expect(fake.said[0]).toMatchObject({ to: "author", wait: true, from: { key: "character:c-12" } });
    expect(fake.said[0]?.text).toContain("Which gate?");
    // The answer came back to the asking call, and the stretch went on.
    expect(textOf(s.models["char-model"]?.requests[1]?.messages.at(-1) ?? { content: "" })).toContain("The north gate.");

    const inWindow = await stretch({ stretch: { first: false }, woke: { from: { key: "gm", agent: { id: "gm", definition: "gm", key: "gm" } }, window: "campfire" } });
    expect((await run(s, inWindow, "Speak, each of you.")).status).toBe("done");
    // Under 4.47 (e), a question from a window-woken piece goes directly to the window's owner alone, never into the shared window.
    expect(room.said).toEqual([]);
    expect(fake.said[1]).toMatchObject({ to: "gm", wait: true, askWindow: "campfire", from: { key: "character:c-12" } });
    // Its own piece of its own definition is an instance, not a say to itself.
    expect(fake.said).toHaveLength(2);
    expect(s.models["char-model"]?.requests).toHaveLength(6);
  });
});

test("a standing session's next stretch is weighed with the work its conversation goes on from as its first request is about to go: past its room it is not sent, and it ends refused with the sizes", async () => {
  const MARA = ["---", "name: mara", "description: Fixture character.", "model: char-model", "tools: []", "reads: []", "given: []", "standing: true", "lane: cast", "tier: cast", "---", "Fixture character: you are Mara.", ""].join("\n");
  const LONG = "Fixture: Mara tells the whole of the gate's history, stone by stone. ".repeat(3300);
  const api = { async route() { return undefined; }, async resolve() { return undefined; }, async say() { return { kind: "asked", by: "gm", words: "" }; } } as unknown as StandingApi;
  const room = { async say() { return { hear: [] }; }, role: () => "writer", async text() { return undefined; } } as unknown as SharedWindows;
  const s = (open = await stage({
    files: { ".agents/lead.md": definition("lead", { model: "lead-model", tools: [] }, "Fixture lead."), ".agents/mara.md": MARA },
    team: { standing: api, sharedWindows: room },
    lead: { key: "author" },
    models: { "lead-model": [{ pieces: [{ text: "Done." }] }], "char-model": [{ pieces: [{ text: LONG }] }, { pieces: [{ text: "The gate holds." }] }] },
  }));
  const played = await s.play("We wait at the gate.");
  await played.done;
  const seat = await memorySeat();
  onTestFinished(() => seat.close());
  const conversation = await seat.seat.side("mara:c-12");
  const make = async (n: number) =>
    played.team.stretch({
      definition: "mara",
      key: "mara:c-12",
      session: "st-mara-c-12",
      plays: { id: "c-12", name: "Mara" },
      handle: n === 1 ? "mara_c-12" : `mara_c-12-${n}`,
      loop: await seat.seat.loop(conversation, n === 1 ? { fresh: true } : { fresh: false }, seat.seat.own),
      loops: seat.seat.teamLoops("st-mara-c-12"),
      stretch: n === 1 ? { first: true } : { first: false, since: "t0", sinceAt: 1 },
      window: {},
    });
  const first = await make(1);
  if (!("runner" in first)) throw new Error(textOf(first));
  expect((await first.runner.start({ messages: [userMessage("Tell me of the gate.", s.clock.now())] }).done).status).toBe("done");
  // Its earlier stretch wrote some 70,000 tokens into the conversation; the model's window is 64,000.
  const second = await make(2);
  if (!("runner" in second)) throw new Error(textOf(second));
  const done = await second.runner.start({ messages: [userMessage("And the gate now?", s.clock.now())] }, second.room !== undefined ? { room: second.room } : {}).done;
  expect([done.status, done.tooLarge?.room]).toEqual(["failed", 64000]);
  expect(done.error).toContain("has room for 64000");
  expect(s.models["char-model"]!.requests).toHaveLength(1);
});
