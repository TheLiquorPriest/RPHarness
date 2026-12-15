// One person, one session: a standing session of a definition that plays someone is keyed by the
// host's id for that person, however a call names it. `say`, a shared window's member, `delegate`
// and the owner's words all reach the one session; a `speaks:` line written with a name lets words to
// that session by its id through. A name the host finds nobody for makes no session: `say` and the
// owner's words reach nobody, a window's member is refused with nothing changed, `listen` says so,
// each with the nearest names where the host gives them. Every name and text is invented.
import { afterEach, expect, test } from "bun:test";
import type { Environment, ToolResult } from "../../src/contract";
import { CHAT, request, type Stage, stage, USER } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [say, listen, delegate, window]\n---\nFixture chief: you run the turn.\n";
const SPEAKER = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [say]\nspeaks: [\"@character:Tamsin Reed\", \"@gm\"]\n---\nFixture chief: you run the turn.\n";
const CHARACTER = "---\nname: character\ndescription: Fixture character.\nmodel: default\nstanding: true\ntools: []\n---\nFixture character: you play {{plays}}.\n";
const GM = "---\nname: gm\ndescription: Fixture GM.\nmodel: default\nstanding: true\ntools: []\n---\nFixture GM: rule on what you are asked.\n";

/** The host's cast: one character, found by its id or its name; anyone else is nobody, and `near` (where given) gives the names nearest one, nearest first. */
function cast(near?: string[]): (env: Environment) => Environment {
  return (env) => ({
    ...env,
    names: {
      agent: env.names!.agent,
      async played(_scope, plays) {
        return plays === "c-7" || plays.toLowerCase() === "tamsin reed" ? { id: "c-7", name: "Tamsin Reed" } : undefined;
      },
      ...(near !== undefined ? { near: async () => near } : {}),
    },
  });
}

function resultOf(s: Stage, callId: string): string {
  const ended = s.trace.of("tool_ended").find((record) => record.event.callId === callId);
  return ((ended?.event.result as ToolResult | undefined)?.content ?? []).map((part) => (part.type === "text" ? part.text : "")).join("");
}

test("say by name, a window's member by name, delegate by name and the owner's words by name all reach the one session keyed by the host's id", async () => {
  const s = (open = await stage({
    durable: true,
    files: { ".agents/chief.md": CHIEF, ".agents/character.md": CHARACTER },
    around: cast(["Tamsin Reed"]),
    answers: [
      { pieces: [{ call: "say", args: { to: "@character:Tamsin Reed", text: "Fixture words: what do you hear?", wait: true }, id: "s-1" }] },
      { pieces: [{ text: "Gulls." }] },
      { pieces: [{ call: "window", args: { make: { name: "campfire", life: "scene", members: [{ who: "@character:Tamsin Reed", as: "writer" }] } }, id: "w-1" }] },
      { pieces: [{ call: "say", args: { to: "campfire", text: "Fixture words into the fire: who keeps watch?", wake: true, wait: true }, id: "s-2" }] },
      { pieces: [{ text: "I keep watch." }] },
      { pieces: [{ call: "delegate", args: { agent: "character", plays: "tamsin reed", brief: "Fixture brief: count the stars." }, id: "d-1" }] },
      { pieces: [{ text: "Nine stars." }] },
      { pieces: [{ text: "<reply>The watch is kept.</reply>" }] },
    ],
  }));

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));

  expect(outcome).toMatchObject({ status: "released", reply: "The watch is kept." });
  expect(s.trace.of("stretch_began").map((record) => record.event.stretch.key)).toEqual(["character:c-7", "character:c-7", "character:c-7"]);
  expect(resultOf(s, "s-1")).toContain("Gulls.");
  expect(resultOf(s, "s-2")).toContain("I keep watch.");
  expect(resultOf(s, "d-1")).toContain("Nine stars.");
  const fire = await s.harness.windows.read({ user: USER, chat: CHAT, session: "s1", turn: "t1" }, "campfire");
  expect(fire?.members.writers).toEqual(["@character:c-7"]);
  expect(await s.harness.live.tell(USER, CHAT, "@character:Tamsin Reed", "Fixture payload: the tide turns.", { wake: false })).toBe("inbox");
  expect((await s.harness.sessions.standing(USER, CHAT)).map((one) => [one.key, one.waiting.payloads])).toEqual([["character:c-7", 1]]);
});

test("a name the host finds nobody for makes no session: say, a window's member, listen and the owner's words are each answered with the nearest names, the list said once", async () => {
  const s = (open = await stage({
    durable: true,
    files: { ".agents/chief.md": CHIEF, ".agents/character.md": CHARACTER },
    around: cast(["Tamsin Reed", "Tamar Reid", "Tim Redd"]),
    answers: [
      {
        pieces: [
          { call: "say", args: { to: "@character:Tamsin Red", text: "Fixture words: are you there?", wait: true }, id: "s-1" },
          { call: "window", args: { make: { name: "campfire", life: "scene", members: [{ who: "@character:Tamsin Red", as: "writer" }] } }, id: "w-1" },
          { call: "listen", args: { from: ["@character:Tamsin Red"] }, id: "l-1" },
        ],
      },
      { pieces: [{ call: "window", args: { make: { name: "hearth", life: "scene", members: [] } }, id: "w-2" }] },
      { pieces: [{ call: "window", args: { members: { name: "hearth", add: [{ who: "@character:Tamsin Red", as: "reader" }] } }, id: "w-3" }] },
      { pieces: [{ text: "<reply>Nobody answers.</reply>" }] },
    ],
  }));

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));

  expect(outcome).toMatchObject({ status: "released", reply: "Nobody answers." });
  expect(resultOf(s, "s-1")).toBe("Your words reached nobody: there is no session @character:Tamsin Red to take them; the nearest there are: Tamsin Reed, Tamar Reid, Tim Redd.");
  expect(resultOf(s, "w-1")).toBe("@character:Tamsin Red names nobody who can be a member of campfire; the nearest there are: Tamsin Reed, Tamar Reid, Tim Redd. Nothing was changed.");
  expect(resultOf(s, "l-1")).toBe("There is no session @character:Tamsin Red, so nothing is heard from it; the nearest there are: Tamsin Reed, Tamar Reid, Tim Redd.");
  expect(resultOf(s, "w-3")).toBe("@character:Tamsin Red names nobody who can be a member of hearth; the nearest there are: Tamsin Reed, Tamar Reid, Tim Redd. Nothing was changed.");
  const scope = { user: USER, chat: CHAT, session: "s1", turn: "t1" };
  expect(await s.harness.windows.read(scope, "campfire")).toBeUndefined();
  expect((await s.harness.windows.read(scope, "hearth"))?.members).toEqual({ owner: "@chief", writers: [], readers: [] });
  expect(await s.harness.live.tell(USER, CHAT, "@character:Tamsin Red", "Fixture payload: the tide turns.", { wake: false })).toBe(false);
  expect(s.trace.of("stretch_began")).toEqual([]);
  expect(await s.harness.sessions.standing(USER, CHAT)).toEqual([]);
});

test("a host that gives no nearest names: the answers carry none, and still no session is made", async () => {
  const s = (open = await stage({
    durable: true,
    files: { ".agents/chief.md": CHIEF, ".agents/character.md": CHARACTER },
    around: cast(),
    answers: [
      {
        pieces: [
          { call: "say", args: { to: "@character:Tamsin Red", text: "Fixture words: are you there?" }, id: "s-1" },
          { call: "window", args: { make: { name: "campfire", life: "scene", members: [{ who: "@character:Tamsin Red", as: "writer" }] } }, id: "w-1" },
        ],
      },
      { pieces: [{ text: "<reply>Nobody answers.</reply>" }] },
    ],
  }));

  await s.turn(request("t1", { lead: "chief" }));

  expect(resultOf(s, "s-1")).toBe("Your words reached nobody: there is no session @character:Tamsin Red to take them.");
  expect(resultOf(s, "w-1")).toContain("@character:Tamsin Red names nobody who can be a member of campfire. Nothing was changed.");
  expect(await s.harness.sessions.standing(USER, CHAT)).toEqual([]);
});

test("a typed miss cannot become a local piece through a second lookup", async () => {
  const lookups: string[] = [];
  const s = (open = await stage({
    durable: true,
    files: { ".agents/chief.md": CHIEF, ".agents/character.md": CHARACTER },
    names: {
      agent: () => ({}),
      played: async (_scope, plays) => {
        lookups.push(plays);
        return lookups.length === 1 ? undefined : { id: "c-7", name: "Tamsin" };
      },
    },
    answers: [
      { pieces: [{ call: "delegate", args: { agent: "character", plays: "c-7", brief: "A" }, id: "invalid-start" }] },
      { pieces: [{ text: "<reply>one</reply>" }] },
    ],
  }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect(lookups).toEqual(["c-7"]);
  expect(resultOf(s, "invalid-start")).toContain("@character:c-7");
  expect(s.trace.of("agent_started")).toHaveLength(1);
  expect(await s.harness.sessions.standing(USER, CHAT)).toEqual([]);
});

test("a speaks: line that names a character by name lets words to that character's session by its id through, and a session of a definition that plays nobody keeps its name as its key", async () => {
  const s = (open = await stage({
    durable: true,
    files: { ".agents/chief.md": SPEAKER, ".agents/character.md": CHARACTER, ".agents/gm.md": GM },
    around: cast(["Tamsin Reed"]),
    answers: [
      { pieces: [{ call: "say", args: { to: "@character:c-7", text: "Fixture words: the lamp?", wait: true }, id: "s-1" }] },
      { pieces: [{ text: "Lit." }] },
      { pieces: [{ call: "say", args: { to: "@gm", text: "Fixture words: rule on the lamp.", wait: true }, id: "s-2" }] },
      { pieces: [{ text: "It burns till dawn." }] },
      { pieces: [{ text: "<reply>The lamp burns.</reply>" }] },
    ],
  }));

  await s.turn(request("t1", { lead: "chief" }));

  expect(resultOf(s, "s-1")).toContain("Lit.");
  expect(resultOf(s, "s-2")).toContain("It burns till dawn.");
  expect(s.trace.of("stretch_began").map((record) => record.event.stretch.key)).toEqual(["character:c-7", "gm"]);
});

test("words into a window go to each member the host finds and are answered by each; a member whose name now finds nobody is given nothing, and the speaker reads the line a say to that name alone is answered with", async () => {
  let known = true;
  const s = (open = await stage({
    durable: true,
    files: { ".agents/chief.md": CHIEF, ".agents/character.md": CHARACTER, ".agents/gm.md": GM },
    around: (env) => ({
      ...env,
      names: {
        agent: env.names!.agent,
        async played(_scope, plays) {
          return known && (plays === "c-7" || plays.toLowerCase() === "tamsin reed") ? { id: "c-7", name: "Tamsin Reed" } : undefined;
        },
        near: async () => ["Tamsin Reed", "Tamar Reid"],
      },
    }),
    answers: [
      {
        pieces: [
          { call: "window", args: { make: { name: "campfire", life: "scene", members: [{ who: "@character:Tamsin Reed", as: "writer" }, { who: "@gm", as: "writer" }] } }, id: "w-1" },
          { call: "window", args: { make: { name: "hearth", life: "scene", members: [{ who: "@character:Tamsin Reed", as: "writer" }] } }, id: "w-2" },
        ],
      },
      { pieces: [{ text: "<reply>The fire is lit.</reply>" }] },
      { pieces: [{ call: "say", args: { to: "campfire", text: "Fixture words into the fire: who keeps watch?", wake: true, wait: true }, id: "s-1" }] },
      { pieces: [{ text: "Fixture ruling: the GM keeps watch." }] },
      {
        pieces: [
          { call: "say", args: { to: "@character:c-7", text: "Fixture words: are you there?", wait: true }, id: "s-2" },
          { call: "say", args: { to: "hearth", text: "Fixture words by the hearth: anyone?", wake: true, wait: true }, id: "s-3" },
        ],
      },
      { pieces: [{ text: "<reply>The GM keeps watch.</reply>" }] },
    ],
  }));

  expect((await s.turn(request("t1", { lead: "chief" }))).outcome).toMatchObject({ status: "released" });
  // The host no longer finds the character the windows were made with, and nothing of this process remembers it.
  known = false;
  await s.restart(true);
  expect((await s.turn(request("t2", { lead: "chief" }))).outcome).toMatchObject({ status: "released", reply: "The GM keeps watch." });

  const alone = "Your words reached nobody: there is no session @character:c-7 to take them; the nearest there are: Tamsin Reed, Tamar Reid.";
  expect(resultOf(s, "s-2")).toBe(alone);
  expect(resultOf(s, "s-1")).toBe(`Your words are in campfire (l1), and each member they woke answered.\n\n@gm answered:\n\nFixture ruling: the GM keeps watch.\n\n${alone}`);
  expect(resultOf(s, "s-3")).toBe(alone);
  expect(s.trace.of("stretch_began").map((record) => record.event.stretch.key)).toEqual(["gm"]);
  expect((await s.harness.sessions.standing(USER, CHAT)).map((one) => one.key)).toEqual(["gm"]);
});

test("a recast uses the scoped group before the old key, including after reopening the seat", async () => {
  const played: NonNullable<NonNullable<Environment["names"]>["played"]> = async (scope, words, definition) => {
    const group = { id: "watch", name: "Reed", playedBy: { definition: "ensemble", key: "ensemble:watch" }, membershipRev: "m2" };
    if (definition === "ensemble") return ["Reed", "watch"].includes(words) ? group : undefined;
    if (words === "Reed" || words === "c-8") return { id: "c-8", name: "Reed", playedBy: { definition: "character", key: "character:c-8" }, membershipRev: "m2" };
    if (words !== "Tamsin" && words !== "c-7") return undefined;
    if (scope.turn === "t1") return { id: "c-7", name: "Tamsin", playedBy: { definition: "character", key: "character:c-7" }, membershipRev: "m1" };
    return definition === undefined ? group : undefined;
  };
  const s = (open = await stage({
    durable: true,
    files: { ".agents/chief.md": CHIEF, ".agents/character.md": CHARACTER, ".agents/ensemble.md": CHARACTER.replace("name: character", "name: ensemble") },
    names: { agent: () => ({}), played },
    answers: [
      { pieces: [{ call: "say", args: { to: "@character:Tamsin", text: "private", wait: true }, id: "before" }] },
      { pieces: [{ text: "solo" }] },
      { pieces: [{ text: "<reply>one</reply>" }] },
      { pieces: [{ call: "say", args: { to: "@character:Tamsin", text: "invalid", wait: true }, id: "invalid" }] },
      { pieces: [{ call: "delegate", args: { agent: "character", plays: "c-7", brief: "A" }, id: "invalid-start" }] },
      { pieces: [{ call: "say", args: { to: "@character:c-7", text: "after", wait: true }, id: "old" }] },
      (request) => {
        expect(JSON.stringify(request.messages)).not.toContain("private");
        return { pieces: [{ text: "group" }] };
      },
      { pieces: [{ call: "window", args: { make: { name: "campfire", life: "chat", members: [{ who: "@Tamsin", as: "writer" }, { who: "@Reed", as: "reader" }] } }, id: "seat" }] },
      { pieces: [{ call: "say", args: { to: "campfire", text: "together", wait: true }, id: "fire" }] },
      { pieces: [{ text: "group again" }] },
      { pieces: [{ call: "listen", args: { until: ["@character:c-7", "@ensemble:Reed"] }, id: "heard" }] },
      { pieces: [{ text: "<reply>two</reply>" }] },
    ],
  }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect((await s.turn(request("t2", { lead: "chief" }))).outcome.status).toBe("released");
  expect(resultOf(s, "invalid")).not.toContain("group");
  expect(resultOf(s, "invalid-start")).toContain("@character:c-7");
  expect(resultOf(s, "old")).toContain("group");
  expect(resultOf(s, "fire")).toContain("group again");
  expect(s.trace.of("stretch_began").map(({ event }) => event.stretch.key)).toEqual(["character:c-7", "ensemble:watch", "ensemble:watch"]);
  const fire = await s.harness.windows.read(request("t2").scope, "campfire");
  expect(fire?.members.writers).toEqual(["@ensemble:watch"]);
  expect(fire?.members.readers).toEqual(["@character:c-8"]);
  await s.restart(true);
  expect(await s.harness.live.tell(USER, CHAT, "@character:c-7", "new", { wake: false, session: "s1", turn: "t2" })).toBe("inbox");
  expect(await s.harness.live.tell(USER, CHAT, "@character:c-7", "old", { wake: false, session: "s1", turn: "t1" })).toBe("inbox");
  expect((await s.harness.sessions.standing(USER, CHAT)).map((one) => [one.key, one.waiting.payloads]).sort()).toEqual([["character:c-7", 1], ["ensemble:watch", 1]]);
});

test("a permission for a former personal key cannot deliver to its ensemble", async () => {
  const s = (open = await stage({
    durable: true,
    files: {
      ".agents/chief.md": SPEAKER.replace("Tamsin Reed", "c-7"),
      ".agents/character.md": CHARACTER,
      ".agents/ensemble.md": CHARACTER.replace("name: character", "name: ensemble"),
    },
    names: {
      agent: () => ({}),
      async played(scope, name, definition) {
        if (scope.turn === "t1" && name === "c-7") return { id: name, name, playedBy: { definition: "character", key: "character:c-7" }, membershipRev: "1" };
        if ((definition === undefined && name === "c-7") || (definition === "ensemble" && name === "watch")) {
          return { id: "watch", name: "Watch", playedBy: { definition: "ensemble", key: "ensemble:watch" }, membershipRev: "2" };
        }
        return undefined;
      },
    },
    answers: [
      { pieces: [{ call: "say", args: { to: "@character:c-7", text: "one", wake: false }, id: "first" }] },
      { pieces: [{ text: "<reply>one</reply>" }] },
      { pieces: [{ call: "say", args: { to: "@character:c-7", text: "two", wait: true }, id: "second" }] },
      { pieces: [{ text: "<reply>two</reply>" }] },
    ],
  }));
  for (const turn of ["t1", "t2"]) expect((await s.turn(request(turn, { lead: "chief" }))).outcome.status).toBe("released");
  expect(s.trace.of("stretch_began")).toEqual([]);
  expect((await s.harness.sessions.standing(USER, CHAT)).map((one) => [one.key, one.waiting.payloads])).toEqual([["character:c-7", 1]]);
});
