// What a standing session's window holds across its stretches, on the folder host: a thing let go in
// one stretch is listed in a later one with its true size, and `bring_back` there brings it whole; an
// answer still carried is listed in a later stretch at the size it was first counted at, though its
// connection's ratio moved between. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { Ratios } from "../../src/model/ratio";
import { promptTokens } from "../../src/model/tokens";
import { type RecordedRequest, request, type Stage, stage, textOf, USER, WatchedSink } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const PLACE = "chats/wren-hale/lighthouse/persistent-workspace/";
const LEAD = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [say]\n---\nFixture chief: you run the turn.\n";

/** A stage whose chief says each turn's words to the warden and waits, the warden working as `warden` scripts it. */
async function wardenStage(warden: string, files: Record<string, string>, answers: Parameters<typeof stage>[0]["answers"], ratios?: Ratios) {
  const s = (open = await stage({ durable: true, files: { ".agents/chief.md": LEAD, ".agents/warden.md": warden, ...files }, answers, ...(ratios !== undefined ? { ratios } : {}) }));
  const play = async (turn: string, parent: string | null) => {
    const req = request(turn, { lead: "chief", ...(parent !== null ? { parent } : {}) });
    await s.host.givePrompt(req.scope, { messages: req.prompt }, parent);
    expect((await s.harness.answer(req, new WatchedSink(s.clock), new AbortController().signal)).status).toBe("released");
  };
  return { s, play };
}

/** How many times `words` stand in a request's messages. */
function times(request: RecordedRequest, words: string): number {
  return request.messages.map((message) => textOf(message)).join("\n").split(words).length - 1;
}

/** The text of the result of the call `id` in a request. */
function resultText(request: RecordedRequest, id: string): string | undefined {
  const found = request.messages.find((message) => message.role === "toolResult" && message.toolCallId === id);
  return found === undefined ? undefined : textOf(found);
}

test("a call's result let go in one stretch is listed in the next with its true size, and brought back there whole", async () => {
  const LEDGER = `Fixture ledger: ${"the east door is kept by night and by day. ".repeat(40)}`;
  const WARDEN = "---\nname: warden\ndescription: Fixture warden.\nmodel: default\nstanding: true\ntools: [window, file_read]\n---\nFixture warden: keep the door.\n";
  const { s, play } = await wardenStage(WARDEN, { [`${PLACE}ledger.md`]: `${LEDGER}\n` }, [
    { pieces: [{ call: "say", args: { to: "@warden", text: "Fixture words 1.", wait: true }, id: "s-1" }] },
    { pieces: [{ call: "file_read", args: { path: "persistent-workspace/ledger.md" }, id: "r-1" }] },
    { pieces: [{ call: "window", args: { let_go: [{ name: "call:r-1" }] }, id: "w-1" }] },
    { pieces: [{ text: "Fixture warden 1." }] },
    { pieces: [{ text: "<reply>Fixture reply 1.</reply>" }] },
    { pieces: [{ call: "say", args: { to: "@warden", text: "Fixture words 2.", wait: true }, id: "s-2" }] },
    { pieces: [{ call: "window", args: {}, id: "w-2" }] },
    { pieces: [{ call: "window", args: { bring_back: ["call:r-1"] }, id: "w-3" }] },
    { pieces: [{ text: "Fixture warden 2." }] },
    { pieces: [{ text: "<reply>Fixture reply 2.</reply>" }] },
  ]);
  await play("t1", null);
  // Let go in the first stretch: its line in its place.
  expect(times(s.model.requests[3]!, LEDGER.trim())).toBe(0);
  const size = Number(/call:r-1, (\d+) tokens/.exec(resultText(s.model.requests[3]!, "r-1") ?? "")?.[1]);
  expect(size).toBeGreaterThan(300);

  await play("t2", "t1");
  // The second stretch goes on from its line as it stood: nothing of the first stretch's work moves.
  expect(resultText(s.model.requests[6]!, "r-1")).toBe(resultText(s.model.requests[3]!, "r-1"));
  // Its list names it let go, at its size.
  const listed = resultText(s.model.requests[7]!, "w-2") ?? "";
  expect(listed).toContain(`call:r-1: the result of file_read, ${size} tokens`);
  // Brought back, it is whole again.
  const back = s.model.requests[8]!;
  expect(resultText(back, "r-1")).toContain(LEDGER.trim());
  expect(times(back, LEDGER.trim())).toBe(1);
});

const LEDGER_PATH = "persistent-workspace/ledger.md";
const NOTES = "Fixture notes: the old key fits the east door.";
const SCENE_ONE = "Fixture scene, first: rain on the roof.";
const SCENE_TWO = "Fixture scene, second: the rain has stopped.";
/** A turn: the chief's word, one request of the warden's, and the chief's reply. */
const turnOf = (n: string) => [
  { pieces: [{ call: "say", args: { to: "@warden", text: `Fixture words ${n}.`, wait: true }, id: `s-${n}` }] },
  { pieces: [{ text: `Fixture warden ${n}.` }] },
  { pieces: [{ text: `<reply>Fixture reply ${n}.</reply>` }] },
];

test("a stretch handed one changed item of two lays it alone; the copy before it leaves for one line, told to the trace; an unchanged stretch's request begins with every message of the one before, unchanged", async () => {
  const WARDEN = '---\nname: warden\ndescription: Fixture warden.\nmodel: default\nstanding: true\ntools: [window]\ngiven: ["file:persistent-workspace/notes.md", "file:persistent-workspace/scene.md"]\n---\nFixture warden: keep the door.\n';
  const REPLACED = "given:file:persistent-workspace/scene.md as it stood here";
  const { s, play } = await wardenStage(WARDEN, { [`${PLACE}notes.md`]: `${NOTES}\n`, [`${PLACE}scene.md`]: `${SCENE_ONE}\n` }, ["1", "2", "3", "4"].flatMap(turnOf));
  const warden = (nth: number) => s.model.requests[nth * 3 + 1]!;
  const begins = (later: RecordedRequest, earlier: RecordedRequest) => expect(later.messages.slice(0, earlier.messages.length)).toEqual(earlier.messages);
  await play("t1", null);
  await play("t2", "t1");
  // Nothing changed: the second stretch's request is the first's, and more after it.
  begins(warden(1), warden(0));
  expect(times(warden(1), SCENE_ONE)).toBe(1);

  await Bun.write(join(s.dir, "files", PLACE, "scene.md"), `${SCENE_TWO}\n`);
  await play("t3", "t2");
  // The changed item is laid alone, after the work; the copy before it is one line where it stood.
  const third = warden(2);
  expect([times(third, NOTES), times(third, SCENE_ONE), times(third, SCENE_TWO), times(third, REPLACED)]).toEqual([1, 0, 1, 1]);
  const last = textOf(third.messages.at(-1)!);
  expect(last).toContain(SCENE_TWO);
  expect(last).not.toContain(NOTES);
  const replaced = s.trace.of("window").map((record) => record.event).filter((event) => event.kind === "window" && event.action === "replaced");
  expect(replaced).toHaveLength(1);
  expect(replaced[0]).toMatchObject({ items: [{ id: "given:file:persistent-workspace/scene.md" }] });

  // The next stretch holds one copy, and goes on from the request before it as it was sent.
  await play("t4", "t3");
  begins(warden(3), third);
  expect([times(warden(3), SCENE_ONE), times(warden(3), SCENE_TWO), times(warden(3), REPLACED)]).toEqual([0, 1, 1]);
});

test("an item handed to one stretch and let go there stays let go in the next: listed at its true size, not handed again, and brought back whole", async () => {
  const LEDGER = `Fixture ledger: ${"the north gate is barred at dusk. ".repeat(40)}`.trim();
  const WARDEN = `---\nname: warden\ndescription: Fixture warden.\nmodel: default\nstanding: true\ntools: [window]\ngiven: ["file:${LEDGER_PATH}"]\n---\nFixture warden: keep the door.\n`;
  const NAME = `given:file:${LEDGER_PATH}`;
  const { s, play } = await wardenStage(WARDEN, { [`${PLACE}ledger.md`]: `${LEDGER}\n` }, [
    { pieces: [{ call: "say", args: { to: "@warden", text: "Fixture words 1.", wait: true }, id: "s-1" }] },
    { pieces: [{ call: "window", args: { let_go: [{ name: NAME }] }, id: "w-1" }] },
    { pieces: [{ text: "Fixture warden 1." }] },
    { pieces: [{ text: "<reply>Fixture reply 1.</reply>" }] },
    ...turnOf("2"),
    { pieces: [{ call: "say", args: { to: "@warden", text: "Fixture words 3.", wait: true }, id: "s-3" }] },
    { pieces: [{ call: "window", args: {}, id: "w-2" }] },
    { pieces: [{ call: "window", args: { bring_back: [NAME] }, id: "w-3" }] },
    { pieces: [{ text: "Fixture warden 3." }] },
    { pieces: [{ text: "<reply>Fixture reply 3.</reply>" }] },
  ]);
  await play("t1", null);
  const size = Number(new RegExp(`Let go: ${NAME}, (\\d+) tokens`).exec(textOf(s.model.requests[2]!.messages.find((message) => textOf(message).includes(`Let go: ${NAME}`))!))?.[1]);
  expect(size).toBeGreaterThan(300);
  expect(times(s.model.requests[2]!, LEDGER)).toBe(0);
  // A stretch between that does nothing to its window.
  await play("t2", "t1");
  expect(times(s.model.requests[5]!, LEDGER)).toBe(0);
  await play("t3", "t2");
  // Not handed again; listed let go at its size; brought back whole, once.
  expect(times(s.model.requests[8]!, LEDGER)).toBe(0);
  expect(resultText(s.model.requests[9]!, "w-2")).toContain(`${NAME}: an item given by name, ${size} tokens`);
  expect(resultText(s.model.requests[9]!, "w-2")).toContain("let go.");
  expect(times(s.model.requests[10]!, LEDGER)).toBe(1);
});

test("an item given at hand is a line until it is brought back, and let go again it is any thing let go; changed, it comes at hand again saying so; an agent without window is handed it whole", async () => {
  const LEDGER = `Fixture ledger: ${"the north gate is barred at dusk. ".repeat(40)}`.trim();
  const CHANGED = `Fixture ledger, kept again: ${"the south gate is open at dawn. ".repeat(40)}`.trim();
  const NAME = `given:file:${LEDGER_PATH}`;
  const WARDEN = `---\nname: warden\ndescription: Fixture warden.\nmodel: default\nstanding: true\ntools: [window]\ngiven: ["first:at-hand:file:${LEDGER_PATH}", "at-hand:file:persistent-workspace/notes.md"]\n---\nFixture warden: keep the door.\n`;
  const { s, play } = await wardenStage(WARDEN, { [`${PLACE}ledger.md`]: `${LEDGER}\n`, [`${PLACE}notes.md`]: `${NOTES}\n` }, [
    { pieces: [{ call: "say", args: { to: "@warden", text: "Fixture words 1.", wait: true }, id: "s-1" }] },
    { pieces: [{ call: "window", args: {}, id: "w-1" }] },
    { pieces: [{ call: "window", args: { bring_back: [NAME] }, id: "w-2" }] },
    { pieces: [{ call: "window", args: { let_go: [{ name: NAME }] }, id: "w-3" }] },
    { pieces: [{ text: "Fixture warden 1." }] },
    { pieces: [{ text: "<reply>Fixture reply 1.</reply>" }] },
    ...turnOf("2"),
  ]);
  await play("t1", null);
  // At hand: its line, never its text, and the list says so.
  const first = s.model.requests[1]!;
  expect(times(first, LEDGER)).toBe(0);
  expect(times(first, NOTES)).toBe(0);
  expect(times(first, `At hand: ${NAME}`)).toBe(1);
  expect(resultText(s.model.requests[2]!, "w-1")).toContain(`${NAME}: an item given by name`);
  expect(resultText(s.model.requests[2]!, "w-1")).toContain("at hand, not laid whole.");
  // Brought back: its at-hand line stays untouched at the run's start (keeping the cached prefix), `back_after` is answered, and the item is laid whole after the work so far.
  expect(resultText(s.model.requests[3]!, "w-2")).toContain(`${NAME} comes back whole at your next call, after your work so far:`);
  expect(times(s.model.requests[3]!, LEDGER)).toBe(1);
  expect(times(s.model.requests[3]!, `At hand: ${NAME}`)).toBe(1);
  expect(s.model.requests[3]!.messages.slice(0, s.model.requests[2]!.messages.length)).toEqual(s.model.requests[2]!.messages);
  // Let go again: the after-work copy becomes the line of any thing let go, while the at-hand line at the start stays untouched.
  expect(times(s.model.requests[4]!, LEDGER)).toBe(0);
  expect(times(s.model.requests[4]!, `Let go: ${NAME}`)).toBe(1);
  expect(times(s.model.requests[4]!, `At hand: ${NAME}`)).toBe(1);

  // A notes item given at hand on every stretch, changed: at hand again, saying it changed; the copy before it leaves.
  await Bun.write(join(s.dir, "files", PLACE, "notes.md"), `${CHANGED}\n`);
  await play("t2", "t1");
  const second = s.model.requests[7]!;
  expect(times(second, CHANGED)).toBe(0);
  expect(times(second, "At hand, changed since you last held it: given:file:persistent-workspace/notes.md")).toBe(1);
  expect(times(second, "given:file:persistent-workspace/notes.md as it stood here")).toBe(1);
  expect(times(second, `Let go: ${NAME}`)).toBe(1);
});

test("an agent whose definition does not hold window is handed an item given at hand whole", async () => {
  const WARDEN = `---\nname: warden\ndescription: Fixture warden.\nmodel: default\nstanding: true\ntools: []\ngiven: ["at-hand:file:persistent-workspace/notes.md"]\n---\nFixture warden: keep the door.\n`;
  const { s, play } = await wardenStage(WARDEN, { [`${PLACE}notes.md`]: `${NOTES}\n` }, turnOf("1"));
  await play("t1", null);
  expect(times(s.model.requests[1]!, NOTES)).toBe(1);
  expect(times(s.model.requests[1]!, "At hand")).toBe(0);
});

test("a sub-agent is given an item at hand in its brief as its line, under a heading that names it without its mark, and brings it back whole", async () => {
  const LEDGER = `Fixture ledger: ${"the north gate is barred at dusk. ".repeat(40)}`.trim();
  const NAME = `given:file:${LEDGER_PATH}`;
  const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [delegate]\n---\nFixture chief: you run the turn.\n";
  const CLERK = `---\nname: clerk\ndescription: Fixture clerk.\nmodel: default\ntools: [window]\ngiven: ["at-hand:file:${LEDGER_PATH}"]\n---\nFixture clerk: keep the books.\n`;
  const s = (open = await stage({
    files: { ".agents/chief.md": CHIEF, ".agents/clerk.md": CLERK, [`${PLACE}ledger.md`]: `${LEDGER}\n` },
    answers: [
      { pieces: [{ call: "delegate", args: { agent: "clerk", brief: "Fixture brief: count the keys." }, id: "d-1" }] },
      { pieces: [{ call: "window", args: { bring_back: [NAME] }, id: "w-1" }] },
      { pieces: [{ text: "Fixture clerk: twelve keys." }] },
      { pieces: [{ text: "<reply>Fixture reply.</reply>" }] },
    ],
  }));
  const req = request("t1", { lead: "chief" });
  await s.host.givePrompt(req.scope, { messages: req.prompt }, null);
  expect((await s.harness.answer(req, new WatchedSink(s.clock), new AbortController().signal)).status).toBe("released");
  expect(times(s.model.requests[1]!, LEDGER)).toBe(0);
  expect(times(s.model.requests[1]!, `At hand: ${NAME}`)).toBe(1);
  expect(times(s.model.requests[1]!, "Fixture brief: count the keys.")).toBe(1);
  // Its heading names it without its mark.
  expect(times(s.model.requests[1]!, `### file:${LEDGER_PATH}`)).toBe(1);
  expect(times(s.model.requests[1]!, "at-hand:")).toBe(0);
  expect(times(s.model.requests[2]!, LEDGER)).toBe(1);
});

test("a rule given once per session is given to each character's standing session once in its life: two sessions of one definition each have it once, and a later turn after a restart does not give it again", async () => {
  const STYLE = "---\ndescription: Fixture - the style, once in a session's life.\nagents: [character]\nat: run-start\nrepeat: once per session\n---\nFixture style: speak plainly and briefly.\n";
  const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [say]\n---\nFixture chief: you run the turn.\n";
  const CHARACTER = "---\nname: character\ndescription: Fixture character.\nmodel: default\nstanding: true\ntools: []\n---\nFixture character: you are {{plays}}.\n";
  const people: Record<string, { id: string; name: string }> = { "Mara Venn": { id: "kc-1", name: "Mara Venn" }, "Tomas Reed": { id: "kc-2", name: "Tomas Reed" } };
  const s = (open = await stage({
    durable: true,
    files: { ".agents/chief.md": CHIEF, ".agents/character.md": CHARACTER, ".rules/style.md": STYLE },
    names: { agent: () => ({}), played: async (_scope, plays) => Object.values(people).find((one) => one.name === plays || one.id === plays) },
    answers: [
      { pieces: [{ call: "say", args: { to: "@character:Mara Venn", text: "Fixture words to Mara 1.", wait: true }, id: "s-1" }] },
      { pieces: [{ text: "Fixture Mara 1." }] },
      { pieces: [{ call: "say", args: { to: "@character:Tomas Reed", text: "Fixture words to Tomas 1.", wait: true }, id: "s-2" }] },
      { pieces: [{ text: "Fixture Tomas 1." }] },
      { pieces: [{ text: "<reply>Fixture reply 1.</reply>" }] },
      { pieces: [{ call: "say", args: { to: "@character:Mara Venn", text: "Fixture words to Mara 2.", wait: true }, id: "s-3" }] },
      { pieces: [{ text: "Fixture Mara 2." }] },
      { pieces: [{ text: "<reply>Fixture reply 2.</reply>" }] },
    ],
  }));
  const play = async (turn: string, parent: string | null) => {
    const req = request(turn, { lead: "chief", ...(parent !== null ? { parent } : {}) });
    await s.host.givePrompt(req.scope, { messages: req.prompt }, parent);
    expect((await s.harness.answer(req, new WatchedSink(s.clock), new AbortController().signal)).status).toBe("released");
  };
  const STYLED = "Fixture style: speak plainly and briefly.";
  await play("t1", null);
  // Each session given it at its first stretch.
  expect(times(s.model.requests[1]!, STYLED)).toBe(1);
  expect(times(s.model.requests[3]!, STYLED)).toBe(1);
  await s.restart(true);
  await play("t2", "t1");
  // Mara's work holds it from her first stretch; it is not given again.
  expect(times(s.model.requests[6]!, "Fixture words to Mara 2.")).toBe(1);
  expect(times(s.model.requests[6]!, STYLED)).toBe(1);
});

test("a stretch of work let go in one stretch is listed in the next with its true size, and brought back there whole", async () => {
  const EAST = `Fixture east ledger: ${"the east door is kept by night and by day. ".repeat(30)}`.trim();
  const WEST = `Fixture west ledger: ${"the west door is kept by lamp and by bell. ".repeat(30)}`.trim();
  const WARDEN = "---\nname: warden\ndescription: Fixture warden.\nmodel: default\nstanding: true\ntools: [window, file_read]\n---\nFixture warden: keep the door.\n";
  const { s, play } = await wardenStage(WARDEN, { [`${PLACE}east.md`]: `${EAST}\n`, [`${PLACE}west.md`]: `${WEST}\n` }, [
    { pieces: [{ call: "say", args: { to: "@warden", text: "Fixture words 1.", wait: true }, id: "s-1" }] },
    { pieces: [{ call: "file_read", args: { path: "persistent-workspace/east.md" }, id: "r-1" }] },
    { pieces: [{ call: "file_read", args: { path: "persistent-workspace/west.md" }, id: "r-2" }] },
    { pieces: [{ call: "window", args: { let_go: [{ name: "work:r-1..r-2" }] }, id: "w-1" }] },
    { pieces: [{ text: "Fixture warden 1." }] },
    { pieces: [{ text: "<reply>Fixture reply 1.</reply>" }] },
    ...turnOf("2"),
    { pieces: [{ call: "say", args: { to: "@warden", text: "Fixture words 3.", wait: true }, id: "s-3" }] },
    { pieces: [{ call: "window", args: {}, id: "w-2" }] },
    { pieces: [{ call: "window", args: { bring_back: ["work:r-1..r-2"] }, id: "w-3" }] },
    { pieces: [{ text: "Fixture warden 3." }] },
    { pieces: [{ text: "<reply>Fixture reply 3.</reply>" }] },
  ]);
  await play("t1", null);
  const line = s.model.requests[4]!.messages.map((message) => textOf(message)).find((text) => text.includes("Let go: work:r-1..r-2")) ?? "";
  const size = Number(/work:r-1\.\.r-2, (\d+) tokens/.exec(line)?.[1]);
  expect(size).toBeGreaterThan(300);
  await play("t2", "t1");
  await play("t3", "t2");
  // The first request of the third stretch carries the line as it stood.
  expect(times(s.model.requests[10]!, line)).toBe(1);
  expect(resultText(s.model.requests[11]!, "w-2")).toContain(`work:r-1..r-2: your work from call r-1 to call r-2, ${size} tokens`);
  const back = s.model.requests[12]!;
  expect(times(back, EAST)).toBe(1);
  expect(times(back, WEST)).toBe(1);
  expect(times(back, "Let go: work:r-1..r-2")).toBe(0);
});

test("a shared window named at hand that nobody can give is said to be no shared window, as one named plainly is", async () => {
  const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [delegate]\n---\nFixture chief: you run the turn.\n";
  const CLERK = '---\nname: clerk\ndescription: Fixture clerk.\nmodel: default\ntools: [window]\ngiven: ["at-hand:window:harbour"]\n---\nFixture clerk: keep the books.\n';
  const s = (open = await stage({
    files: { ".agents/chief.md": CHIEF, ".agents/clerk.md": CLERK },
    answers: [{ pieces: [{ call: "delegate", args: { agent: "clerk", brief: "Fixture brief: count the keys." }, id: "d-1" }] }, { pieces: [{ text: "Fixture clerk: twelve keys." }] }, { pieces: [{ text: "<reply>Fixture reply.</reply>" }] }],
  }));
  const req = request("t1", { lead: "chief" });
  await s.host.givePrompt(req.scope, { messages: req.prompt }, null);
  expect((await s.harness.answer(req, new WatchedSink(s.clock), new AbortController().signal)).status).toBe("released");
  expect(resultText(s.model.requests[2]!, "d-1")).toContain("clerk-1 was not given at-hand:window:harbour: there is no shared window of that name");
});

test("a standing session given a large item at hand is started, measured by the line that is laid", async () => {
  const BIG = `Fixture archive: ${"the tide came in and went out again. ".repeat(9000)}`;
  const WARDEN = '---\nname: warden\ndescription: Fixture warden.\nmodel: default\nstanding: true\ntools: [window]\ngiven: ["at-hand:file:persistent-workspace/archive.md"]\n---\nFixture warden: keep the door.\n';
  const { s, play } = await wardenStage(WARDEN, { [`${PLACE}archive.md`]: BIG }, turnOf("1"));
  await play("t1", null);
  const warden = s.model.requests[1]!;
  expect(times(warden, "At hand: given:file:persistent-workspace/archive.md")).toBe(1);
  expect(times(warden, "the tide came in and went out again.")).toBe(0);
  expect(resultText(s.model.requests[2]!, "s-1")).toContain("Fixture warden 1.");
});

test("an item given at hand is sized by its line in a stretch's start record and in a preview of a start", async () => {
  const BIG = `Fixture archive: ${"the tide came in and went out again. ".repeat(9000)}`;
  const ARCHIVE = "at-hand:file:persistent-workspace/archive.md";
  const WARDEN = `---\nname: warden\ndescription: Fixture warden.\nmodel: default\nstanding: true\ntools: [window]\ngiven: ["${ARCHIVE}"]\n---\nFixture warden: keep the door.\n`;
  const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [say, delegate]\n---\nFixture chief: you run the turn.\n";
  const CLERK = `---\nname: clerk\ndescription: Fixture clerk.\nmodel: default\ntools: [window]\ngiven: ["${ARCHIVE}"]\n---\nFixture clerk: keep the books.\n`;
  const s = (open = await stage({
    durable: true,
    files: { ".agents/chief.md": CHIEF, ".agents/warden.md": WARDEN, ".agents/clerk.md": CLERK, [`${PLACE}archive.md`]: BIG },
    answers: [
      { pieces: [{ call: "delegate", args: { agent: "clerk", brief: "Fixture brief: count the tides.", preview: true }, id: "p-1" }] },
      { pieces: [{ call: "say", args: { to: "@warden", text: "Fixture words 1.", wait: true }, id: "s-1" }] },
      { pieces: [{ text: "Fixture warden 1." }] },
      { pieces: [{ text: "<reply>Fixture reply 1.</reply>" }] },
    ],
  }));
  const req = request("t1", { lead: "chief" });
  await s.host.givePrompt(req.scope, { messages: req.prompt }, null);
  expect((await s.harness.answer(req, new WatchedSink(s.clock), new AbortController().signal)).status).toBe("released");
  // The preview sizes it by its line.
  const preview = resultText(s.model.requests[1]!, "p-1") ?? "";
  const previewed = Number(new RegExp(`${ARCHIVE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}: (\\d+) tokens`).exec(preview)?.[1]);
  expect(previewed).toBeGreaterThan(0);
  expect(previewed).toBeLessThan(200);
  // The stretch is started, its item at hand.
  const warden = s.model.requests[2]!;
  expect(times(warden, "At hand: given:file:persistent-workspace/archive.md")).toBe(1);
  expect(times(warden, "the tide came in and went out again.")).toBe(0);
  expect(resultText(s.model.requests[3]!, "s-1")).toContain("Fixture warden 1.");
  // Its start record sizes the item by its line.
  const started = s.trace.of("agent_started").find((record) => record.agent?.definition === "warden")?.event;
  const sent = (started?.kind === "agent_started" ? started.sent : undefined)?.find((item) => item.name === ARCHIVE);
  expect(sent?.tokens).toBeLessThan(200);
});

test("a sub-agent continued after an item it was given at hand changed is given it as its at-hand line saying so, the copy before it leaving; brought back, it is whole as it stands now", async () => {
  const LEDGER = `Fixture ledger: ${"the north gate is barred at dusk. ".repeat(40)}`.trim();
  const CHANGED = `Fixture ledger, kept again: ${"the south gate is open at dawn. ".repeat(40)}`.trim();
  const NAME = `given:file:${LEDGER_PATH}`;
  const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [delegate, agent_message]\n---\nFixture chief: you run the turn.\n";
  const CLERK = `---\nname: clerk\ndescription: Fixture clerk.\nmodel: default\ntools: [window]\ngiven: ["at-hand:file:${LEDGER_PATH}"]\n---\nFixture clerk: keep the books.\n`;
  let dir = "";
  const s = (open = await stage({
    files: { ".agents/chief.md": CHIEF, ".agents/clerk.md": CLERK, [`${PLACE}ledger.md`]: `${LEDGER}\n` },
    answers: [
      { pieces: [{ call: "delegate", args: { agent: "clerk", brief: "Fixture brief: count the keys." }, id: "d-1" }] },
      { pieces: [{ text: "Fixture clerk: twelve keys." }] },
      async () => {
        await Bun.write(join(dir, "files", PLACE, "ledger.md"), `${CHANGED}\n`);
        return { pieces: [{ call: "agent_message", args: { agent: "clerk-1", message: "Fixture: count again." }, id: "m-1" }] };
      },
      { pieces: [{ call: "window", args: { bring_back: [NAME] }, id: "w-1" }] },
      { pieces: [{ text: "Fixture clerk: eleven keys." }] },
      { pieces: [{ text: "<reply>Fixture reply.</reply>" }] },
    ],
  }));
  dir = s.dir;
  const req = request("t1", { lead: "chief" });
  await s.host.givePrompt(req.scope, { messages: req.prompt }, null);
  expect((await s.harness.answer(req, new WatchedSink(s.clock), new AbortController().signal)).status).toBe("released");
  const continued = s.model.requests[3]!;
  expect([times(continued, LEDGER), times(continued, CHANGED)]).toEqual([0, 0]);
  expect(times(continued, `At hand, changed since you last held it: ${NAME}`)).toBe(1);
  expect(times(continued, `${NAME} as it stood here`)).toBe(1);
  expect(times(continued, "Fixture: count again.")).toBe(1);
  const back = s.model.requests[4]!;
  expect([times(back, LEDGER), times(back, CHANGED)]).toEqual([0, 1]);
});

test("on a clock that does not move, stretches whose inputs share one time keep each item: after a replacement the next stretch lists both, and the one after hands neither again", async () => {
  const WARDEN = '---\nname: warden\ndescription: Fixture warden.\nmodel: default\nstanding: true\ntools: [window]\ngiven: ["file:persistent-workspace/scene.md", "file:persistent-workspace/notes.md"]\n---\nFixture warden: keep the door.\n';
  const withList = (n: string) => [
    { pieces: [{ call: "say", args: { to: "@warden", text: `Fixture words ${n}.`, wait: true }, id: `s-${n}` }] },
    { pieces: [{ call: "window", args: {}, id: `w-${n}` }] },
    { pieces: [{ text: `Fixture warden ${n}.` }] },
    { pieces: [{ text: `<reply>Fixture reply ${n}.</reply>` }] },
  ];
  const { s, play } = await wardenStage(WARDEN, { [`${PLACE}scene.md`]: `${SCENE_ONE}\n`, [`${PLACE}notes.md`]: `${NOTES}\n` }, ["1", "2", "3", "4"].flatMap(withList));
  await play("t1", null);
  await Bun.write(join(s.dir, "files", PLACE, "scene.md"), `${SCENE_TWO}\n`);
  await play("t2", "t1");
  await play("t3", "t2");
  const listed = resultText(s.model.requests[10]!, "w-3") ?? "";
  expect(listed).toContain("given:file:persistent-workspace/scene.md: an item given by name");
  expect(listed).toContain("given:file:persistent-workspace/notes.md: an item given by name");
  await play("t4", "t3");
  const fourth = s.model.requests[13]!;
  expect([times(fourth, NOTES), times(fourth, SCENE_ONE), times(fourth, SCENE_TWO)]).toEqual([1, 0, 1]);
});

test("what was let go stays listed at its true size and comes back whole when the window's words change between stretches: a stretch of work, a call's result and a handed item", async () => {
  const EAST = `Fixture east ledger: ${"the east door is kept by night and by day. ".repeat(30)}`.trim();
  const WEST = `Fixture west ledger: ${"the west door is kept by lamp and by bell. ".repeat(30)}`.trim();
  const NORTH = `Fixture north ledger: ${"the north door is kept by rope and by chain. ".repeat(30)}`.trim();
  const LEDGER = `Fixture ledger: ${"the north gate is barred at dusk. ".repeat(40)}`.trim();
  const NAME = `given:file:${LEDGER_PATH}`;
  const WARDEN = `---\nname: warden\ndescription: Fixture warden.\nmodel: default\nstanding: true\ntools: [window, file_read]\ngiven: ["file:${LEDGER_PATH}"]\n---\nFixture warden: keep the door.\n`;
  const THINGS = ["work:r-1..r-2", "call:r-3", NAME];
  const { s, play } = await wardenStage(WARDEN, { [`${PLACE}east.md`]: `${EAST}\n`, [`${PLACE}west.md`]: `${WEST}\n`, [`${PLACE}north.md`]: `${NORTH}\n`, [`${PLACE}ledger.md`]: `${LEDGER}\n` }, [
    { pieces: [{ call: "say", args: { to: "@warden", text: "Fixture words 1.", wait: true }, id: "s-1" }] },
    { pieces: [{ call: "file_read", args: { path: "persistent-workspace/east.md" }, id: "r-1" }] },
    { pieces: [{ call: "file_read", args: { path: "persistent-workspace/west.md" }, id: "r-2" }] },
    { pieces: [{ call: "file_read", args: { path: "persistent-workspace/north.md" }, id: "r-3" }] },
    { pieces: [{ call: "window", args: { let_go: THINGS.map((name) => ({ name })) }, id: "w-1" }] },
    { pieces: [{ call: "window", args: {}, id: "w-2" }] },
    { pieces: [{ text: "Fixture warden 1." }] },
    { pieces: [{ text: "<reply>Fixture reply 1.</reply>" }] },
    { pieces: [{ call: "say", args: { to: "@warden", text: "Fixture words 2.", wait: true }, id: "s-2" }] },
    { pieces: [{ call: "window", args: {}, id: "w-3" }] },
    { pieces: [{ call: "window", args: { bring_back: THINGS }, id: "w-4" }] },
    { pieces: [{ text: "Fixture warden 2." }] },
    { pieces: [{ text: "<reply>Fixture reply 2.</reply>" }] },
  ]);
  await play("t1", null);
  const sizes = (list: string) => THINGS.map((name) => new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}: .*?, (\\d+) tokens, age \\d+, let go\\.$`, "m").exec(list)?.[1]);
  const before = sizes(resultText(s.model.requests[6]!, "w-2") ?? "");
  expect(before.every((size) => size !== undefined)).toBe(true);
  // An update changes the words of the line in a thing's place.
  const words = join(s.dir, "files", "defaults", ".prompts", "window.md");
  await Bun.write(words, (await Bun.file(words).text()).replace("line: [Let go: {{name}}", "line: [Set aside: {{name}}"));
  expect(await Bun.file(words).text()).toContain("line: [Set aside: {{name}}");
  await s.restart(true);
  await play("t2", "t1");
  // The first request goes on from the lines as they stood; the list names each at its size; each comes back whole.
  expect(times(s.model.requests[9]!, "[Let go: ")).toBe(3);
  expect(sizes(resultText(s.model.requests[10]!, "w-3") ?? "")).toEqual(before);
  const back = s.model.requests[11]!;
  expect([EAST, WEST, NORTH, LEDGER].map((text) => times(back, text))).toEqual([1, 1, 1, 1]);
});

test("a text a session's window keeps is stored once: an item at hand over five stretches is held once in the session's store, and brought back in a later stretch it is whole", async () => {
  const MARK = "Fixture unique ledger mark";
  const LEDGER = `${MARK}: ${"the north gate is barred at dusk. ".repeat(40)}`.trim();
  const NAME = `given:file:${LEDGER_PATH}`;
  const WARDEN = `---\nname: warden\ndescription: Fixture warden.\nmodel: default\nstanding: true\ntools: [window]\ngiven: ["at-hand:file:${LEDGER_PATH}"]\n---\nFixture warden: keep the door.\n`;
  const { s, play } = await wardenStage(WARDEN, { [`${PLACE}ledger.md`]: `${LEDGER}\n` }, [
    ...["1", "2", "3", "4", "5"].flatMap(turnOf),
    { pieces: [{ call: "say", args: { to: "@warden", text: "Fixture words 6.", wait: true }, id: "s-6" }] },
    { pieces: [{ call: "window", args: { bring_back: [NAME] }, id: "w-6" }] },
    { pieces: [{ text: "Fixture warden 6." }] },
    { pieces: [{ text: "<reply>Fixture reply 6.</reply>" }] },
  ]);
  let parent: string | null = null;
  for (const n of ["1", "2", "3", "4", "5"]) {
    await play(`t${n}`, parent);
    parent = `t${n}`;
  }
  // The store as written: every file of the chat's records, its sessions' and its database, read as bytes.
  await s.restart(true);
  let stored = 0;
  const chat = join(s.dir, "files", "chats", "wren-hale", "lighthouse");
  for (const pattern of ["sessions/**/*", "rph.sqlite*"]) for await (const path of new Bun.Glob(pattern).scan({ cwd: chat, onlyFiles: true, dot: true })) stored += Buffer.from(await Bun.file(join(chat, path)).arrayBuffer()).toString("latin1").split(MARK).length - 1;
  expect(stored).toBe(1);
  await play("t6", "t5");
  expect(times(s.model.requests[16]!, LEDGER)).toBe(0);
  expect(times(s.model.requests[17]!, LEDGER)).toBe(1);
});

test("a thing whose kept text cannot be read back from a damaged store stays listed as it was, and bring_back says so in the window's words", async () => {
  const LEDGER = `Fixture ledger: ${"the north gate is barred at dusk. ".repeat(40)}`.trim();
  const NAME = `given:file:${LEDGER_PATH}`;
  const WARDEN = `---\nname: warden\ndescription: Fixture warden.\nmodel: default\nstanding: true\ntools: [window]\ngiven: ["at-hand:file:${LEDGER_PATH}"]\n---\nFixture warden: keep the door.\n`;
  const { s, play } = await wardenStage(WARDEN, { [`${PLACE}ledger.md`]: `${LEDGER}\n` }, [
    ...turnOf("1"),
    { pieces: [{ call: "say", args: { to: "@warden", text: "Fixture words 2.", wait: true }, id: "s-2" }] },
    { pieces: [{ call: "window", args: {}, id: "w-1" }] },
    { pieces: [{ call: "window", args: { bring_back: [NAME] }, id: "w-2" }] },
    { pieces: [{ call: "window", args: {}, id: "w-3" }] },
    { pieces: [{ text: "Fixture warden 2." }] },
    { pieces: [{ text: "<reply>Fixture reply 2.</reply>" }] },
  ]);
  await play("t1", null);
  await s.restart(true);
  // The store loses the texts its windows keep, where its conversations' records hold them.
  const db = new DatabaseSync(join(s.dir, "files", "chats", "wren-hale", "lighthouse", "rph.sqlite"));
  db.exec(`UPDATE entries SET record = json_remove(record, '$.data.texts') WHERE json_extract(record, '$.kind') = 'rph.window'`);
  db.close();
  await play("t2", "t1");
  const row = `${NAME}: an item given by name, `;
  const listed = resultText(s.model.requests[5]!, "w-1") ?? "";
  expect(listed).toContain(row);
  expect(listed).toContain("at hand, not laid whole.");
  expect(resultText(s.model.requests[6]!, "w-2")).toBe(`${NAME} cannot be brought back: its text could not be read from where it is kept. It stays listed as it was. If your work needs what it held, read it again from where it came.`);
  const after = resultText(s.model.requests[7]!, "w-3") ?? "";
  // Listed as it was, its age apart.
  const rowOf = (list: string) => list.split("\n").find((line) => line.startsWith(row))?.replace(/, age \d+,/, ",");
  expect(rowOf(after)).toBe(rowOf(listed));
  expect(times(s.model.requests[7]!, LEDGER)).toBe(0);
});

test("a kept text the store cannot give for one stretch is not lost: read again at the next, it comes back whole", async () => {
  const LEDGER = `Fixture ledger: ${"the north gate is barred at dusk. ".repeat(40)}`.trim();
  const WARDEN = "---\nname: warden\ndescription: Fixture warden.\nmodel: default\nstanding: true\ntools: [window, file_read]\n---\nFixture warden: keep the door.\n";
  const back = (n: string) => [
    { pieces: [{ call: "say", args: { to: "@warden", text: `Fixture words ${n}.`, wait: true }, id: `s-${n}` }] },
    { pieces: [{ call: "window", args: { bring_back: ["call:r-1"] }, id: `w-${n}` }] },
    { pieces: [{ text: `Fixture warden ${n}.` }] },
    { pieces: [{ text: `<reply>Fixture reply ${n}.</reply>` }] },
  ];
  const { s, play } = await wardenStage(WARDEN, { [`${PLACE}ledger.md`]: `${LEDGER}\n` }, [
    { pieces: [{ call: "say", args: { to: "@warden", text: "Fixture words 1.", wait: true }, id: "s-1" }] },
    { pieces: [{ call: "file_read", args: { path: "persistent-workspace/ledger.md" }, id: "r-1" }] },
    { pieces: [{ call: "window", args: { let_go: [{ name: "call:r-1" }] }, id: "w-1" }] },
    { pieces: [{ text: "Fixture warden 1." }] },
    { pieces: [{ text: "<reply>Fixture reply 1.</reply>" }] },
    ...back("2"),
    ...back("3"),
  ]);
  const store = join(s.dir, "files", "chats", "wren-hale", "lighthouse", "rph.sqlite");
  const TEXTS = `json_extract(record, '$.kind') = 'rph.window' AND json_extract(record, '$.data.texts') IS NOT NULL`;
  await play("t1", null);
  await s.restart(true);
  // The store cannot give the texts for a while: their rows are set aside.
  let db = new DatabaseSync(store);
  const kept = db.prepare(`SELECT id, record FROM entries WHERE ${TEXTS}`).all() as { id: number; record: string }[];
  expect(kept.length).toBeGreaterThan(0);
  db.exec(`UPDATE entries SET record = json_remove(record, '$.data.texts') WHERE ${TEXTS}`);
  db.close();
  await play("t2", "t1");
  expect(resultText(s.model.requests[7]!, "w-2")).toContain("call:r-1 cannot be brought back: its text could not be read");
  await s.restart(true);
  // Then it can give them again.
  db = new DatabaseSync(store);
  for (const row of kept) db.prepare("UPDATE entries SET record = ? WHERE id = ?").run(row.record, row.id);
  db.close();
  await play("t3", "t2");
  expect(resultText(s.model.requests[11]!, "w-3")).toContain("call:r-1 comes back whole");
  expect(times(s.model.requests[11]!, LEDGER)).toBe(1);
});

for (const restart of [false, true]) {
  test(`after a handoff in an earlier stretch, an item the next stretch is handed is a thing of its window, carried, listed once and laid once; what the handoff left comes back whole${restart ? ", after a restart between the stretches" : ""}`, async () => {
    const EAST = `Fixture east ledger: ${"the east door is kept by night and by day. ".repeat(30)}`.trim();
    const NAME = "given:file:persistent-workspace/notes.md";
    const WARDEN = '---\nname: warden\ndescription: Fixture warden.\nmodel: default\nstanding: true\ntools: [window, file_read]\ngiven: ["file:persistent-workspace/notes.md"]\n---\nFixture warden: keep the door.\n';
    const { s, play } = await wardenStage(WARDEN, { [`${PLACE}east.md`]: `${EAST}\n`, [`${PLACE}notes.md`]: `${NOTES}\n` }, [
      { pieces: [{ call: "say", args: { to: "@warden", text: "Fixture words 1.", wait: true }, id: "s-1" }] },
      { pieces: [{ call: "file_read", args: { path: "persistent-workspace/east.md" }, id: "r-1" }] },
      { pieces: [{ call: "window", args: { let_go: [{ name: "call:r-1" }] }, id: "w-1" }] },
      { pieces: [{ call: "window", args: { handoff: { note: "Fixture note: the east door.", keep: [] } }, id: "h-1" }] },
      { pieces: [{ text: "Fixture warden 1." }] },
      { pieces: [{ text: "<reply>Fixture reply 1.</reply>" }] },
      { pieces: [{ call: "say", args: { to: "@warden", text: "Fixture words 2.", wait: true }, id: "s-2" }] },
      { pieces: [{ call: "window", args: {}, id: "w-2" }] },
      { pieces: [{ call: "window", args: { bring_back: ["call:r-1", NAME] }, id: "w-3" }] },
      { pieces: [{ text: "Fixture warden 2." }] },
      { pieces: [{ text: "<reply>Fixture reply 2.</reply>" }] },
      ...turnOf("3"),
    ]);
    await play("t1", null);
    if (restart) await s.restart(true);
    await play("t2", "t1");
    // Handed again, the handoff having put the input that held it out of the work: once in the request, once in the list, carried.
    const first = s.model.requests[7]!;
    expect(times(first, NOTES)).toBe(1);
    const listed = (resultText(s.model.requests[8]!, "w-2") ?? "").split("\n").filter((line) => line.startsWith(`${NAME}:`));
    expect(listed).toEqual([`${NAME}: an item given by name, 15 tokens, age 1, carried.`]);
    const answered = resultText(s.model.requests[9]!, "w-3") ?? "";
    expect(answered).toContain("call:r-1 comes back whole");
    expect(answered).toContain(`${NAME} is not let go: it is carried whole.`);
    expect([times(s.model.requests[9]!, NOTES), times(s.model.requests[9]!, EAST)]).toEqual([1, 1]);
    // The stretch after holds it as it is: not handed again.
    await play("t3", "t2");
    expect(times(s.model.requests[12]!, NOTES)).toBe(1);
  });
}

/** The warden's requests of each turn played since `from`, by the opening block they begin with. */
function wardenRequests(s: Stage, from: number): RecordedRequest[] {
  return s.model.requests.slice(from).filter((request) => textOf(request.messages[0]!).startsWith("Fixture warden"));
}

for (const restart of [false, true]) {
  test(`a thing brought back after the work in one stretch is in the session's work once in every stretch after, listed once as carried, and let go and brought back in its place${restart ? ", with a restart after each stretch" : ""}`, async () => {
    const EAST = `Fixture east ledger: ${"the east door is kept by night and by day. ".repeat(30)}`.trim();
    const WARDEN = "---\nname: warden\ndescription: Fixture warden.\nmodel: default\nstanding: true\ntools: [window, file_read]\n---\nFixture warden: keep the door.\n";
    const list = (n: string) => [
      { pieces: [{ call: "say", args: { to: "@warden", text: `Fixture words ${n}.`, wait: true }, id: `s-${n}` }] },
      { pieces: [{ call: "window", args: {}, id: `l-${n}` }] },
      { pieces: [{ text: `Fixture warden ${n}.` }] },
      { pieces: [{ text: `<reply>Fixture reply ${n}.</reply>` }] },
    ];
    const { s, play } = await wardenStage(WARDEN, { [`${PLACE}east.md`]: `${EAST}\n` }, [
      { pieces: [{ call: "say", args: { to: "@warden", text: "Fixture words 1.", wait: true }, id: "s-1" }] },
      { pieces: [{ call: "file_read", args: { path: "persistent-workspace/east.md" }, id: "r-1" }] },
      { pieces: [{ call: "window", args: { let_go: [{ name: "call:r-1" }] }, id: "w-1" }] },
      { pieces: [{ call: "window", args: { handoff: { note: "Fixture note: the east door.", keep: [] } }, id: "h-1" }] },
      { pieces: [{ text: "Fixture warden 1." }] },
      { pieces: [{ text: "<reply>Fixture reply 1.</reply>" }] },
      { pieces: [{ call: "say", args: { to: "@warden", text: "Fixture words 2.", wait: true }, id: "s-2" }] },
      { pieces: [{ call: "window", args: { bring_back: ["call:r-1"] }, id: "b-2" }] },
      { pieces: [{ text: "Fixture warden 2." }] },
      { pieces: [{ text: "<reply>Fixture reply 2.</reply>" }] },
      ...list("3"),
      ...list("4"),
      { pieces: [{ call: "say", args: { to: "@warden", text: "Fixture words 5.", wait: true }, id: "s-5" }] },
      { pieces: [{ call: "window", args: { let_go: [{ name: "call:r-1" }] }, id: "g-5" }] },
      { pieces: [{ call: "window", args: { bring_back: ["call:r-1"] }, id: "b-5" }] },
      { pieces: [{ text: "Fixture warden 5." }] },
      { pieces: [{ text: "<reply>Fixture reply 5.</reply>" }] },
    ]);
    let parent: string | null = null;
    const counts: number[][] = [];
    for (const n of ["1", "2", "3", "4", "5"]) {
      const from = s.model.requests.length;
      await play(`t${n}`, parent);
      parent = `t${n}`;
      counts.push(wardenRequests(s, from).map((request) => times(request, EAST)));
      if (restart) await s.restart(true);
    }
    // Brought back after the work in the second stretch: once in each request from then on.
    expect(counts.slice(1)).toEqual([[0, 1], [1, 1], [1, 1], [1, 0, 1]]);
    for (const [n, id] of [["3", "l-3"], ["4", "l-4"]] as const) {
      const listed = (resultText(wardenRequests(s, 0).find((request) => resultText(request, id) !== undefined)!, id) ?? "").split("\n").filter((line) => line.startsWith("call:r-1:"));
      expect([n, listed]).toEqual([n, ["call:r-1: the result of file_read, 410 tokens, age 0, carried."]]);
    }
  });
}

for (const [hand, restart] of [["", false], ["", true], ["at-hand:", false], ["at-hand:", true]] as const) {
  test(`an item a compaction summarized, brought back after the work, is in the session's work once in each stretch after (${hand === "" ? "whole" : "at hand"}${restart ? ", a restart between" : ""})`, async () => {
    const N1 = `Fixture notes one: ${"the old key fits the east door. ".repeat(12)}`.trim();
    const N2 = `Fixture notes two: ${"the new key fits the west door. ".repeat(12)}`.trim();
    const EAST = `Fixture east ledger: ${"the east door is kept by night and by day. ".repeat(1100)}`.trim();
    const WEST = `Fixture west ledger: ${"the west door is kept by lamp and by bell. ".repeat(1100)}`.trim();
    const NAME = "given:file:persistent-workspace/notes.md";
    const WARDEN = `---\nname: warden\ndescription: Fixture warden.\nmodel: default\nstanding: true\ntools: [window, file_read]\ngiven: ["${hand}file:persistent-workspace/notes.md"]\n---\nFixture warden: keep the door.\n`;
    const say = (n: string) => ({ pieces: [{ call: "say", args: { to: "@warden", text: `Fixture words ${n}.`, wait: true }, id: `s-${n}` }] });
    const call = (name: string, args: object, id: string) => ({ pieces: [{ call: name, args: args as never, id }] });
    const end = (n: string) => [{ pieces: [{ text: `Fixture warden ${n}.` }] }, { pieces: [{ text: `<reply>Fixture reply ${n}.</reply>` }] }];
    const queue = [
      say("1"), ...end("1"),
      say("2"), call("file_read", { path: "persistent-workspace/east.md" }, "r-1"), call("window", { let_go: [{ name: "call:r-1" }] }, "g-1"), call("file_read", { path: "persistent-workspace/west.md" }, "r-2"), ...end("2"),
      say("3"), call("window", {}, "l-3"), call("window", { bring_back: [NAME] }, "b-3"), ...end("3"),
      say("4"), call("window", {}, "l-4"), ...end("4"),
      say("5"), ...end("5"),
    ];
    // A summary is asked of the model by its own opening; every other request takes the next answer.
    const pick = (asked: RecordedRequest) => (textOf(asked.messages[0]!).startsWith("Write what this session must still have") ? { pieces: [{ text: "Fixture summary." }] } : (queue.shift() ?? { pieces: [{ text: "<reply>Fixture spare.</reply>" }] }));
    // A door wider than either ledger: each is read whole, and neither is a large answer the rescue would turn into its line, so what does not fit is summarized.
    const DOOR = "results:\n  doorTokens: 20000\n";
    const { s, play } = await wardenStage(WARDEN, { "config.yml": DOOR, [`${PLACE}east.md`]: `${EAST}\n`, [`${PLACE}west.md`]: `${WEST}\n`, [`${PLACE}notes.md`]: `${N1}\n` }, Array.from({ length: 60 }, () => pick));
    const counts: number[][] = [];
    let parent: string | null = null;
    for (const n of ["1", "2", "3", "4", "5"]) {
      if (n === "2") await Bun.write(join(s.dir, "files", PLACE, "notes.md"), `${N2}\n`);
      const from = s.model.requests.length;
      await play(`t${n}`, parent);
      parent = `t${n}`;
      counts.push(wardenRequests(s, from).map((request) => times(request, N2)));
      if (n === "2") {
        // From the third stretch on, the session's earlier work does not fit and is summarized, all of it before the stretch's own input, so its first request fits.
        await Bun.write(join(s.dir, "files", "config.yml"), `${DOOR}compaction:\n  reserveTokens: 50000\n  keepRecentTokens: 1\n`);
        if (restart) await s.restart(true);
      }
    }
    expect(s.trace.of("compacted").length).toBeGreaterThan(0);
    // The list says what is true of it while it is summarized: not in the window, at hand or whole alike.
    let before = resultText(wardenRequests(s, 0).find((request) => resultText(request, "l-3") !== undefined)!, "l-3") ?? "";
    const kept = /The whole answer is in (\S+?)\.\]/.exec(before)?.[1];
    if (kept !== undefined) {
      const [path] = Array.from(new Bun.Glob(`**/${kept}`).scanSync({ cwd: join(s.dir, "files") }));
      before = path === undefined ? "" : await Bun.file(join(s.dir, "files", path)).text();
    }
    expect(before.split("\n").filter((line) => line.startsWith(`${NAME}:`)).map((line) => line.replace(/^.*, age \d+, /, ""))).toEqual(["not in your window since a compaction summarized it."]);
    // Brought back at the end of the third stretch; once in every request after.
    expect(counts[2]!.at(-1)).toBe(1);
    expect([...counts[3]!, ...counts[4]!].every((count) => count === 1)).toBe(true);
    // The list is long here: its answer is a receipt that names the file holding it whole.
    let answer = resultText(wardenRequests(s, 0).find((request) => resultText(request, "l-4") !== undefined)!, "l-4") ?? "";
    const file = /The whole answer is in (\S+?)\.\]/.exec(answer)?.[1];
    if (file !== undefined) {
      const [path] = Array.from(new Bun.Glob(`**/${file}`).scanSync({ cwd: join(s.dir, "files") }));
      answer = path === undefined ? "" : await Bun.file(join(s.dir, "files", path)).text();
    }
    const listed = answer.split("\n").filter((line) => line.startsWith(`${NAME}:`));
    expect(listed).toHaveLength(1);
    expect(listed[0]).toEndWith("carried.");
  }, 30_000);
}

test("an answer still carried is listed in a later stretch at the size it was first counted at, though its connection's ratio moved between", async () => {
  const LEDGER = `Fixture ledger: ${"the west stair is swept at dawn. ".repeat(60)}`;
  const WARDEN = "---\nname: warden\ndescription: Fixture warden.\nmodel: default\nstanding: true\ntools: [window, file_read]\n---\nFixture warden: keep the stair.\n";
  /** Ratios that keep the name each call was heard under. */
  class Named extends Ratios {
    readonly names = new Set<string>();
    override heard(user: string, connection: string, chars: number, tokens: number, keep: number): void {
      this.names.add(connection);
      super.heard(user, connection, chars, tokens, keep);
    }
  }
  const ratios = new Named();
  const { s, play } = await wardenStage(
    WARDEN,
    { [`${PLACE}ledger.md`]: `${LEDGER}\n` },
    [
      { pieces: [{ call: "say", args: { to: "@warden", text: "Fixture words 1.", wait: true }, id: "s-1" }], usage: { input: 1_000, output: 10 } },
      { pieces: [{ call: "file_read", args: { path: "persistent-workspace/ledger.md" }, id: "r-1" }] },
      { pieces: [{ call: "window", args: {}, id: "w-1" }] },
      { pieces: [{ text: "Fixture warden 1." }] },
      { pieces: [{ text: "<reply>Fixture reply 1.</reply>" }] },
      { pieces: [{ call: "say", args: { to: "@warden", text: "Fixture words 2.", wait: true }, id: "s-2" }] },
      { pieces: [{ call: "window", args: {}, id: "w-2" }] },
      { pieces: [{ text: "Fixture warden 2." }] },
      { pieces: [{ text: "<reply>Fixture reply 2.</reply>" }] },
    ],
    ratios,
  );
  await play("t1", null);
  const sizeIn = (listed: string | undefined): number => Number(/call:r-1: the result of file_read, (\d+) tokens/.exec(listed ?? "")?.[1]);
  const first = sizeIn(resultText(s.model.requests[3]!, "w-1"));
  expect(first).toBeGreaterThan(100);
  // The connection's calls are now heard at ten characters a token: counted afresh, the answer would be another size.
  const [connection] = [...ratios.names];
  expect(connection).toBeDefined();
  ratios.heard(USER, connection!, 10_000_000, 1_000_000, 20);
  const answer = s.model.requests[3]!.messages.find((message) => message.role === "toolResult" && message.toolCallId === "r-1")!;
  expect(promptTokens([answer], ratios.of(USER, connection!)!, 1372)).not.toBe(first);

  await play("t2", "t1");
  const listed = resultText(s.model.requests[7]!, "w-2");
  expect(listed).toContain("call:r-1: the result of file_read");
  expect(sizeIn(listed)).toBe(first);
});
