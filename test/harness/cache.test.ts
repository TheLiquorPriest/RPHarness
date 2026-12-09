// What a turn tells the model layer for the provider's cache (series 1.2's plan, its section 5.1):
// the lead's requests carry the texts of the last whole messages its prompt shares with the prompt
// the session's previous turn sent, the last first, which the layer places its mark at the shared
// front by; and whether the chat is in play, which is when this turn began within the cache's long
// lifetime of the turn before it. A session's first turn shares nothing and is not in play: its
// mark goes at the end of its own prompt, so the turn after it reads all of it from the cache; a
// sub-agent is told whether the chat is in play and no front. An agent that holds no tool is told it
// makes one call, unless it is the turn's lead or its writer. Everything here is invented.
import { afterEach, expect, test } from "bun:test";
import type { PromptMessage } from "../../src/contract";
import { PROMPT, request, type Stage, stage } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const LEAD = "---\nname: lead\ndescription: Fixture lead.\nmodel: default\ntools: [delegate]\ngiven: [prompt:*, briefing]\n---\nFixture lead: you run the turn.\n";
const GM = "---\nname: gm\ndescription: Fixture GM.\nmodel: default\ntools: []\n---\nFixture GM: rule on what you are asked.\n";
const REPLY = { pieces: [{ text: "<reply>Wren shakes her head.</reply>" }] };
const HOUR = 3_600_000;

/** The prompt a turn later: the exchange since added before the note at depth, which moves with it, and the player's newest message. */
const LATER: PromptMessage[] = [
  ...PROMPT.slice(0, 5),
  { role: "user", content: "I ask Wren whether the supply boat came." },
  { role: "assistant", content: "Wren shakes her head." },
  { role: "system", content: "Fixture note at depth: the storm breaks within the hour." },
  { role: "user", content: "I ask how long the oil will last." },
];

test("a session's second turn tells the layer every whole message its prompt shares with the first's, the last first, and that the chat is in play when it began within the long lifetime of the first", async () => {
  const s = (open = await stage({ files: { ".agents/lead.md": LEAD }, answers: [REPLY, REPLY, REPLY], cacheLong: HOUR }));
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  // Its first turn shares nothing with a turn before, and no turn came before it: its whole prompt is told, the last first, so that the turn after it reads all of it.
  expect(s.model.requests[0]?.options.cache).toEqual({ inPlay: false, front: PROMPT.map((message) => String(message.content)).reverse() });

  s.clock.advance(HOUR - 1);
  expect((await s.turn(request("t2", { lead: "lead", parent: "t1", prompt: LATER }))).outcome.status).toBe("released");
  // The prompts are the same up to the note at depth, which the new exchange moved: the mark goes by the message before it, then by each one before that, as far back as the request holds one as it is.
  expect(s.model.requests[1]?.options.cache).toEqual({
    inPlay: true,
    front: [
      "Wren is already up there, polishing the brass.",
      "I climb the stairs to the lamp room.",
      "The lamp turns above you; the sea is loud tonight.",
      "Fixture card: Wren Hale keeps the lighthouse on Gannet Rock.",
      "Fixture preset: write in the second person, present tense, two paragraphs at most.",
    ],
  });

  // Past the long lifetime of the turn before, the chat is not in play; what its prompt shares is told all the same.
  s.clock.advance(HOUR + 1);
  expect((await s.turn(request("t3", { lead: "lead", parent: "t2", prompt: LATER }))).outcome.status).toBe("released");
  const third = s.model.requests[2]?.options.cache;
  expect(third?.inPlay).toBe(false);
  expect(third?.front?.[0]).toBe("I ask how long the oil will last.");
});

test("a model whose long lifetime nobody knows is never in play, and a sub-agent is told whether the chat is in play and no front", async () => {
  const unknown = (open = await stage({ files: { ".agents/lead.md": LEAD }, answers: [REPLY, REPLY] }));
  await unknown.turn(request("t1", { lead: "lead" }));
  await unknown.turn(request("t2", { lead: "lead", parent: "t1" }));
  expect(unknown.model.requests[1]?.options.cache?.inPlay).toBe(false);
  await unknown.close();

  const delegated = [{ pieces: [{ call: "delegate", args: { agent: "gm", brief: "Rule on the climb." }, id: "d-1" }] }, { pieces: [{ text: "She makes it." }] }, REPLY];
  const s = (open = await stage({ files: { ".agents/lead.md": LEAD, ".agents/gm.md": GM }, answers: [REPLY, ...delegated], cacheLong: HOUR }));
  await s.turn(request("t1", { lead: "lead" }));
  await s.turn(request("t2", { lead: "lead", parent: "t1" }));
  const gm = s.model.requests.find((made) => made.tools.length === 0);
  // The GM holds no tool: it makes one call.
  expect(gm?.options.cache).toEqual({ inPlay: true, oneCall: true });
});

test("a sub-agent that holds no tool is told it makes one call; one that holds a tool, the lead, and the turn's writer though it holds none, are not", async () => {
  const chief = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [delegate, write_reply, reply_release]\ngiven: [prompt:*]\nwriter: scribe\n---\nFixture chief: you run the turn.\n";
  const scribe = "---\nname: scribe\ndescription: Fixture writer.\nmodel: default\ntools: []\ngiven: [prompt:*, brief]\n---\nFixture scribe: you write the reply.\n";
  const aide = "---\nname: aide\ndescription: Fixture aide.\nmodel: default\ntools: [ask_author]\n---\nFixture aide: look into what you are asked.\n";
  const call = (tool: string, id: string, args: Record<string, unknown> = {}) => ({ pieces: [{ call: tool, args: args as never, id }] });
  const s = (open = await stage({
    files: { ".agents/chief.md": chief, ".agents/scribe.md": scribe, ".agents/aide.md": aide, ".agents/gm.md": GM },
    answers: [
      call("delegate", "d-1", { agent: "gm", brief: "Rule on the climb." }),
      { pieces: [{ text: "She makes it." }] },
      call("delegate", "d-2", { agent: "aide", brief: "Look at the rope." }),
      { pieces: [{ text: "The rope holds." }] },
      call("write_reply", "w-1", { brief: "Fixture brief: Wren reaches the lamp." }),
      { pieces: [{ text: "Wren reaches the lamp." }] },
      call("reply_release", "r-1"),
      { pieces: [{ text: "Done." }] },
    ],
  }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome).toMatchObject({ status: "released", reply: "Wren reaches the lamp." });
  const of = (body: string) => s.model.requests.filter((made) => made.messages.some((message) => JSON.stringify(message.content).includes(body))).map((made) => made.options.cache?.oneCall);
  expect(of("Fixture GM: rule on what you are asked.")).toEqual([true]);
  expect(of("Fixture aide: look into what you are asked.")).toEqual([undefined]);
  expect(of("Fixture scribe: you write the reply.")).toEqual([undefined]);
  expect(of("Fixture chief: you run the turn.")).toEqual([undefined, undefined, undefined, undefined]);
});

test("a lead that holds no tool is not told it makes one call: its session is read again at the next turn", async () => {
  const bare = "---\nname: lead\ndescription: Fixture lead.\nmodel: default\ntools: []\ngiven: [prompt:*, briefing]\n---\nFixture lead: you run the turn.\n";
  const s = (open = await stage({ files: { ".agents/lead.md": bare }, answers: [REPLY, REPLY], cacheLong: HOUR }));
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  expect((await s.turn(request("t2", { lead: "lead", parent: "t1" }))).outcome.status).toBe("released");
  expect(s.model.requests.map((made) => made.tools.length)).toEqual([0, 0]);
  expect(s.model.requests[0]?.options.cache?.inPlay).toBe(false);
  expect(s.model.requests[1]?.options.cache?.inPlay).toBe(true);
  expect(s.model.requests[1]?.options.cache?.oneCall).toBeUndefined();
});
