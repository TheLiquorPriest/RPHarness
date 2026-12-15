// Standing sessions and shared windows, put together in a whole turn on the folder host (release
// 1.2.2's design, section 6): a lead makes a scene's window, says words to a standing session and
// waits; the session works a stretch, writes into the window and answers; a third agent is given the
// window by name and reads it; the owner leaves a payload in the session's inbox; and after a restart
// the session, its inbox and the window are found. A stretch runs its definition's `run-start` and
// `run-end` rules, as every run of an agent does. Words a stretch took go back to its inbox where it
// ends before its input is laid (a close, a stop), and stay with it where it was laid; what it was
// handed is laid again once a handoff has put something in place of it. A stretch whose request hook
// throws on its seat ends failed with the cause, and its session is free; a stop and a close free a
// stretch whose model never answers. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { FilesPort, JobView, RuleFiring } from "../../src/contract";
import { CHAT, gate, request, said, type Stage, stage, textOf, USER, WatchedSink } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [say, delegate, window]\ngiven: [prompt:*]\n---\nFixture chief: you run the turn.\n";
const GM = "---\nname: gm\ndescription: Fixture GM.\nmodel: default\nstanding: true\ntools: [window_write]\n---\nFixture GM: rule on what you are asked.\n";
const SCRIBE = "---\nname: scribe\ndescription: Fixture scribe.\nmodel: default\ntools: []\n---\nFixture scribe: read what you are handed.\n";
const FILES = { ".agents/chief.md": CHIEF, ".agents/gm.md": GM, ".agents/scribe.md": SCRIBE };

const TIDE_START = "---\ndescription: Fixture - the tide before every run of the GM.\nagents: [gm]\nat: run-start\n---\nFixture start: the tide is high tonight.\n";
const TIDE_END = "---\ndescription: Fixture - the tide once more as a run of the GM ends.\nagents: [gm]\nat: run-end\nrepeat: once per turn\n---\nFixture end: say whether the tide changes your ruling.\n";

const MAKE = { make: { name: "table", life: "scene", members: [{ who: "@gm", as: "writer" }, { who: "scribe", as: "reader" }], parts: [{ name: "notes", text: "Nothing ruled yet." }] } };

test("a lead says to a standing session and waits; the session's stretch writes into a shared window a third agent reads; after a restart the session, its inbox and the window are found", async () => {
  const s = (open = await stage({
    durable: true,
    files: FILES,
    answers: [
      { pieces: [{ call: "window", args: MAKE, id: "w-1" }] },
      { pieces: [{ call: "say", args: { to: "@gm", text: "Fixture words: rule on the jump to the far ledge.", wait: true }, id: "s-1" }] },
      { pieces: [{ call: "window_write", args: { window: "table", part: "notes", text: "Fixture ruling: the jump fails." }, id: "ww-1" }] },
      { pieces: [{ text: "Ruled: the jump fails." }] },
      { pieces: [{ call: "delegate", args: { agent: "scribe", brief: "Fixture brief: say what the table holds.", attach: ["window:table"] }, id: "d-1" }] },
      { pieces: [{ text: "The table says the jump fails." }] },
      { pieces: [{ text: "<reply>She falls short of the far ledge.</reply>" }] },
    ],
  }));

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));

  expect(outcome).toMatchObject({ status: "released", reply: "She falls short of the far ledge." });
  const [, , gmFirst, , , scribe, last] = s.model.requests;
  // The session's stretch took the lead's words as its work, laid out as its inbox lays them out.
  expect(gmFirst!.messages.map((message) => textOf(message)).join("\n")).toContain("Fixture words: rule on the jump to the far ledge.");
  expect(gmFirst!.tools.map((tool) => tool.name)).toEqual(["window_write"]);
  // The lead's say came back with the session's last words.
  const answered = s.trace.of("tool_ended").find((record) => record.event.callId === "s-1");
  expect(answered?.event.result.content.map((part) => (part.type === "text" ? part.text : "")).join("")).toContain("Ruled: the jump fails.");
  // The stretch is the session's, under its key, tagged with the turn, in a run of its own.
  const began = s.trace.of("stretch_began");
  expect(began.map((record) => [record.agent?.key, record.event.stretch.key, record.event.stretch.turn])).toEqual([["gm", "gm", "t1"]]);
  expect(new Set(began.map((record) => record.run))).toEqual(new Set(s.trace.of("run_started").filter((record) => record.event.run === "stretch").map((record) => record.run)));
  // The scribe, a reader, was handed the window by name with what the session wrote.
  expect(scribe!.messages.map((message) => textOf(message)).join("\n")).toContain("Fixture ruling: the jump fails.");
  expect(last!.messages.map((message) => textOf(message)).join("\n")).toContain("The table says the jump fails.");
  // The turn's run ends after the stretch it waited on.
  const turnRun = s.trace.of("run_started").find((record) => record.event.run === "turn")?.run;
  const ended = s.trace.records.findLastIndex((record) => record.event.kind === "run_ended" && record.run === turnRun);
  expect(ended).toBeGreaterThan(s.trace.records.findLastIndex((record) => record.agent?.key === "gm"));

  // The owner leaves words for the session that wake nothing: they wait in its inbox.
  expect(await s.harness.live.tell(USER, CHAT, "@gm", "Fixture payload: the far ledge crumbles at dawn.", { wake: false })).toBe("inbox");

  const after = await s.restart(true);
  const [gm] = await after.sessions.standing(USER, CHAT);
  expect(gm).toMatchObject({ key: "gm", definition: "gm", stretches: 1, state: "idle", waiting: { words: 0, payloads: 1 }, last: { turn: "t1", status: "done", words: "Ruled: the jump fails." } });
  expect((await after.sessions.stretches(USER, CHAT, "t1")).map((stretch) => [stretch.key, stretch.status])).toEqual([["gm", "done"]]);
  const table = await after.windows.read({ user: USER, chat: CHAT, session: "s1", turn: "t1" }, "table");
  expect(table?.life).toBe("scene");
  expect(table?.members).toEqual({ owner: "@chief", writers: ["@gm"], readers: ["scribe"] });
  expect(table?.parts.map((part) => [part.name, part.versions.map((version) => [version.by, version.text])])).toEqual([
    [
      "notes",
      [
        ["chief", "Nothing ruled yet."],
        ["gm", "Fixture ruling: the jump fails."],
      ],
    ],
  ]);
});

test("a stretch runs its definition's run-start and run-end rules, as every run of an agent does", async () => {
  const s = (open = await stage({
    durable: true,
    files: { ...FILES, ".rules/tide-start.md": TIDE_START, ".rules/tide-end.md": TIDE_END },
    answers: [
      { pieces: [{ call: "say", args: { to: "@gm", text: "Fixture words: rule on the causeway.", wait: true }, id: "s-1" }] },
      { pieces: [{ text: "The causeway holds." }] },
      { pieces: [{ text: "The tide changes nothing: the causeway holds." }] },
      { pieces: [{ text: "<reply>The causeway holds.</reply>" }] },
    ],
  }));

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));

  expect(outcome.status).toBe("released");
  const [, gmFirst, gmAgain] = s.model.requests;
  expect(gmFirst!.messages.map((message) => textOf(message)).join("\n")).toContain("Fixture start: the tide is high tonight.");
  expect(gmAgain!.messages.map((message) => textOf(message)).join("\n")).toContain("Fixture end: say whether the tide changes your ruling.");
  const firings = s.told.filter((told) => told.kind === "ruleFired").map((told) => told.payload as RuleFiring);
  expect(firings.map((firing) => [firing.rule, firing.moment, firing.agent.key])).toEqual([
    ["tide-start", "run-start", "gm"],
    ["tide-end", "run-end", "gm"],
  ]);
  const answered = s.trace.of("tool_ended").find((record) => record.event.callId === "s-1");
  expect(answered?.event.result.content.map((part) => (part.type === "text" ? part.text : "")).join("")).toContain("The tide changes nothing: the causeway holds.");
});

test("a job whose agent's definition stands is that session's stretch, caused by the job and counted to it, and its report is the stretch's last words", async () => {
  const s = (open = await stage({ durable: true, files: FILES, answers: [{ pieces: [{ text: "Three boats came in." }] }] }));

  const started = await s.harness.jobs.start(request("t1").scope, { agent: "gm", brief: "Fixture brief: count the boats." });
  if ("refused" in started) throw new Error(`The job was refused: ${started.refused}`);
  await s.trace.seen((record) => record.event.kind === "job" && record.event.job.state === "done");

  const done = s.told.flatMap((told) => (told.kind === "job" ? [told.payload as JobView] : [])).at(-1);
  expect(done).toMatchObject({ id: started.id, state: "done", agent: "gm", key: "gm", report: "Three boats came in." });
  const began = s.trace.of("stretch_began");
  expect(began.map((record) => [record.run, record.event.stretch.key, record.event.stretch.cause])).toEqual([[started.id, "gm", { run: started.id, job: started.id }]]);
  expect(s.model.requests[0]!.messages.map((message) => textOf(message)).join("\n")).toContain("Fixture brief: count the boats.");
});

test("a standing job reads its own cast while its stretch stays on the played line", async () => {
  const seen: [string, string | undefined, string, string | undefined][] = [];
  let edited = false;
  const s = (open = await stage({
    durable: true,
    files: { ...FILES, ".agents/ensemble.md": GM.replace("name: gm", "name: ensemble") },
    names: {
      agent: () => ({}),
      played: async (scope, id, definition) => {
        seen.push([scope.session, scope.turn, id, definition]);
        if (definition !== "ensemble") return;
        const head = edited && id === "harbour" && scope.turn === undefined;
        const past = id === "watch" && scope.turn === "t1";
        if (!head && !past) return;
        return { id, name: id, playedBy: { definition, key: `ensemble:${id}` }, membershipRev: "m1" };
      },
    },
    answers: [
      { pieces: [{ text: "<reply>one</reply>" }] },
      { pieces: [{ text: "<reply>two</reply>" }] },
      { pieces: [{ text: "A" }] },
      { pieces: [{ text: "B" }] },
    ],
  }));
  for (const turn of ["t1", "t2"]) expect((await s.turn(request(turn, { lead: "chief" }))).outcome.status).toBe("released");
  edited = true;
  const head = { user: USER, chat: CHAT, session: "s1" };
  const historical = { ...head, turn: "t1" };
  const ask = { agent: "ensemble", plays: "harbour", brief: "A" };
  const done = async (job: JobView, key: string) => {
    await s.trace.seen(({ event }) => event.kind === "job" && event.job.id === job.id && !["queued", "running", "held"].includes(event.job.state));
    expect(await s.harness.jobs.get(USER, job.id)).toMatchObject({ state: "done", key, report: job.brief });
  };
  const fresh = await s.harness.jobs.start(head, ask);
  if ("refused" in fresh) throw new Error(fresh.refused);
  expect(fresh.scope.turn).toBeUndefined();
  await done(fresh, "ensemble:harbour");
  expect(seen).toEqual(Array(5).fill([fresh.scope.session, undefined, "harbour", "ensemble"]));
  seen.length = 0;
  expect(await s.harness.jobs.owe(historical, ask)).toMatchObject({ refused: "agent" });
  expect(seen).toEqual([["s1", "t1", "harbour", "ensemble"]]);
  seen.length = 0;
  const past = await s.harness.jobs.owe(historical, { ...ask, plays: "watch", brief: "B" });
  if ("refused" in past) throw new Error(past.refused);
  expect(past.scope.turn).toBe("t1");
  await done(past, "ensemble:watch");
  expect(seen).toEqual([
    ["s1", "t1", "watch", "ensemble"],
    ...Array(4).fill([past.scope.session, "t1", "watch", "ensemble"]),
    ["st-ensemble-watch", "t1", "watch", "ensemble"],
  ]);
  expect(s.trace.of("stretch_began").map(({ event }) => [event.stretch.key, event.stretch.turn])).toEqual([
    ["ensemble:harbour", "t2"], ["ensemble:watch", "t1"],
  ]);
  expect(s.model.requests).toHaveLength(4);
});

test("what a stretch that plays a character by the host's id starts, a piece of itself and a reader, is told the character's name, never the id; the host is still asked by the id", async () => {
  const id = "kc-77";
  const name = "Mara Venn";
  const asked: [string, string | undefined, string, string | undefined][] = [];
  const LEAD = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [say]\n---\nFixture chief: you run the turn.\n";
  const CHARACTER = "---\nname: character\ndescription: Fixture character.\nmodel: default\nstanding: true\ntools: [task, lore_read]\n---\nFixture character: you are {{plays}}.\n";
  const READER = "---\nname: reader\ndescription: Fixture reader.\nmodel: default\ntools: []\n---\nFixture reader: you read for {{plays}}.\n";
  const s = (open = await stage({
    durable: true,
    files: { ".agents/chief.md": LEAD, ".agents/character.md": CHARACTER, ".agents/reader.md": READER },
    names: {
      agent: () => ({}),
      played: async (scope, plays, definition) => {
        asked.push([plays, definition, scope.session, scope.turn]);
        return plays === name || plays === id ? { id, name } : undefined;
      },
    },
    answers: [
      { pieces: [{ call: "say", args: { to: `@character:${name}`, text: "Fixture words: think on the gate.", wait: true }, id: "s-1" }] },
      { pieces: [{ call: "task", args: { pieces: [{ brief: "Fixture brief: weigh the gate." }] }, id: "t-1" }] },
      { pieces: [{ text: "Fixture piece: the gate holds." }] },
      { pieces: [{ call: "lore_read", args: { ids: ["e-1"], question: "Who keeps the gate?" }, id: "r-1" }] },
      { pieces: [{ text: "Fixture reader: the wardens keep it." }] },
      { pieces: [{ text: "Fixture ruling: the gate holds and the wardens keep it." }] },
      { pieces: [{ text: "<reply>The gate holds.</reply>" }] },
    ],
  }));
  const folder = join(s.dir, "host", "lore");
  await mkdir(folder, { recursive: true });
  await Bun.write(join(folder, "e-1.json"), JSON.stringify({ id: "e-1", source: "gate", title: "The gate wardens", keys: ["warden"], text: "Two wardens keep the gate." }));

  expect((await s.turn(request("t1", { lead: "chief" }))).outcome).toMatchObject({ status: "released", reply: "The gate holds." });
  expect(s.model.requests).toHaveLength(7);
  const all = (index: number) => s.model.requests[index]!.messages.map((message) => textOf(message)).join("\n");
  // The stretch, the piece of it and the reader answering for it: each told the name alone.
  expect(all(1)).toContain(`Fixture character: you are ${name}.`);
  expect(all(2)).toContain(`Fixture character: you are ${name}.`);
  expect(all(4)).toContain(`Fixture reader: you read for ${name}.`);
  for (const index of [1, 2, 4]) expect(all(index)).not.toContain(id);
  // Each plays the id, as the host is asked by it.
  const started = s.trace.of("agent_started").flatMap((record) => (record.agent !== undefined && record.agent.definition !== "chief" ? [[record.agent.definition, record.agent.plays]] : []));
  expect(started).toEqual([
    ["character", id],
    ["character", id],
    ["reader", id],
  ]);
  // The lead schedules by name. Selection, reverse delivery, reservation and
  // admission each check the id in the original turn. The stretch resolves
  // its own scope, then its local piece checks the id once. No reader lookup.
  const typed: typeof asked[number] = [id, "character", "s1", "t1"];
  expect(asked).toEqual([
    [name, "character", "s1", "t1"],
    typed, typed, typed, typed,
    [id, "character", `st-character-${id}`, "t1"],
    typed,
  ]);
});

test("what a stretch is handed is part of its session's work: the next stretch holds it in place, once; an unchanged item is not laid again, a changed one is, its copy before it leaving for a line; a swipe takes it back, showing the turn again brings it back; a restart keeps it", async () => {
  const NOTES = "Fixture notes: the old key fits the east door.";
  const SCENE_ONE = "Fixture scene, first: rain on the roof.";
  const SCENE_TWO = "Fixture scene, second: the rain has stopped.";
  const REPLACED = "given:file:persistent-workspace/scene.md as it stood here";
  const PLACE = "chats/wren-hale/lighthouse/persistent-workspace/";
  const LEAD = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [say]\n---\nFixture chief: you run the turn.\n";
  const WARDEN = '---\nname: warden\ndescription: Fixture warden.\nmodel: default\nstanding: true\ntools: []\ngiven: ["first:file:persistent-workspace/notes.md", "file:persistent-workspace/scene.md"]\n---\nFixture warden: keep the door.\n';
  // Each turn: the chief says its words to the warden and waits, the warden answers, the chief replies.
  const turnOf = (n: string) => [
    { pieces: [{ call: "say", args: { to: "@warden", text: `Fixture words ${n}.`, wait: true }, id: `s-${n}` }] },
    { pieces: [{ text: `Fixture warden ${n}.` }] },
    { pieces: [{ text: `<reply>Fixture reply ${n}.</reply>` }] },
  ];
  const s = (open = await stage({
    durable: true,
    files: { ".agents/chief.md": LEAD, ".agents/warden.md": WARDEN, [`${PLACE}notes.md`]: `${NOTES}\n`, [`${PLACE}scene.md`]: `${SCENE_ONE}\n` },
    answers: ["1", "2", "3", "1b", "4", "5"].flatMap(turnOf),
  }));
  const play = async (turn: string, parent: string | null) => {
    const req = request(turn, { lead: "chief", ...(parent !== null ? { parent } : {}) });
    await s.host.givePrompt(req.scope, { messages: req.prompt }, parent);
    expect((await s.harness.answer(req, new WatchedSink(s.clock), new AbortController().signal)).status).toBe("released");
  };
  // The warden's request of the nth turn played: its messages, the first its opening block.
  const warden = (nth: number) => s.model.requests[nth * 3 + 1]!.messages.map((message) => textOf(message));
  const count = (texts: readonly string[], words: string) => texts.join("\n").split(words).length - 1;
  const at = (texts: readonly string[], words: string) => texts.join("\n").indexOf(words);
  const holds = (texts: readonly string[], expected: Record<string, number>) => expect(Object.fromEntries(Object.keys(expected).map((words) => [words, count(texts, words)]))).toEqual(expected);

  await play("t1", null);
  await play("t2", "t1");
  // The second stretch holds what the first was handed, in its place: before the words it took with them; once; and nothing of it in front of the work.
  const second = warden(1);
  holds(second, { [NOTES]: 1, [SCENE_ONE]: 1 });
  expect(at(second, NOTES)).toBeLessThan(at(second, "Fixture words 1."));
  expect(at(second, "Fixture words 1.")).toBeLessThan(at(second, "Fixture warden 1."));
  expect(at(second, "Fixture warden 1.")).toBeLessThan(at(second, "Fixture words 2."));
  expect(second[0]).not.toContain(NOTES);
  expect(second[0]).not.toContain(SCENE_ONE);

  // A changed item is laid again, as it stands, in the stretch it changed for; the copy laid before leaves, a line in its place.
  await Bun.write(join(s.dir, "files", PLACE, "scene.md"), `${SCENE_TWO}\n`);
  await play("t3", "t2");
  const third = warden(2);
  holds(third, { [NOTES]: 1, [SCENE_ONE]: 0, [SCENE_TWO]: 1, [REPLACED]: 1 });
  expect(at(third, REPLACED)).toBeLessThan(at(third, "Fixture words 1."));
  expect(at(third, SCENE_TWO)).toBeGreaterThan(at(third, "Fixture warden 2."));

  // A swipe of the first turn takes back what its stretches were handed: the session is new on that line, and is handed its items as they stand.
  const first = { ...request("t1").scope };
  await s.host.turnLeft(first);
  await s.harness.turnLeft(first);
  await play("t1b", null);
  const swiped = warden(3);
  holds(swiped, { [NOTES]: 1, [SCENE_ONE]: 0, [SCENE_TWO]: 1, "Fixture words 1.": 0, "Fixture words 2.": 0 });

  // Shown again, the turn brings them back, each once, where they were.
  await s.harness.turnShown(first);
  await play("t4", "t3");
  const shown = warden(4);
  holds(shown, { [NOTES]: 1, [SCENE_ONE]: 0, [REPLACED]: 1, [SCENE_TWO]: 1, "Fixture words 1.": 1, "Fixture words 1b.": 0 });

  // After a restart, the same.
  await s.restart(true);
  await play("t5", "t4");
  const after = warden(5);
  holds(after, { [NOTES]: 1, [SCENE_ONE]: 0, [REPLACED]: 1, [SCENE_TWO]: 1, "Fixture warden 4.": 1 });
  expect(at(after, REPLACED)).toBeLessThan(at(after, "Fixture warden 1."));
});

/** How many times `words` stand in a request's messages. */
function times(request: { messages: readonly Parameters<typeof textOf>[0][] }, words: string): number {
  return request.messages.map((message) => textOf(message)).join("\n").split(words).length - 1;
}

/**
 * A stage whose chat has played a turn (the lead replied, saying nothing to anyone), and on which,
 * once `hold.on` is set, the next agent's model is held when it is asked for until `hold.release`
 * opens: a stretch so held has taken its words and its input is not yet laid.
 */
async function heldAtModel(answers: Parameters<typeof stage>[0]["answers"]) {
  const hold = { on: false, asked: gate(), release: gate() };
  const s = (open = await stage({
    durable: true,
    files: FILES,
    modelAsked: async () => {
      if (!hold.on || hold.asked.isOpen) return;
      hold.asked.open();
      await hold.release.opened;
    },
    answers: [{ pieces: [{ text: "<reply>Fixture reply: the night is calm.</reply>" }] }, ...answers],
  }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome).toMatchObject({ status: "released" });
  return { s, hold, ended: s.trace.of("run_ended").length };
}

test("words a stretch took go back to its inbox where the harness closes before its input is laid: a fresh harness over the same folder has them waiting and gives them to the next stretch, once", async () => {
  const { s, hold, ended } = await heldAtModel([{ pieces: [{ text: "Fixture ruling: both gates are barred." }] }]);
  hold.on = true;
  expect(await s.harness.live.tell(USER, CHAT, "@gm", "Fixture words: bar the north gate.")).toBe("woken");
  await hold.asked.opened;
  // The close stops the stretch at once; only then is its model given.
  const restarted = s.restart(true);
  hold.release.open();
  const after = await restarted;
  expect(s.model.requests).toHaveLength(1);
  expect((await after.sessions.standing(USER, CHAT))[0]).toMatchObject({ key: "gm", stretches: 1, waiting: { words: 1, payloads: 0 } });
  expect(s.trace.of("stretch_began")).toHaveLength(0);
  expect(s.trace.of("heard")).toHaveLength(0);

  const before = s.trace.of("run_ended").length;
  expect(before).toBeGreaterThanOrEqual(ended);
  expect(await after.live.tell(USER, CHAT, "@gm", "Fixture words: and the south gate.")).toBe("woken");
  await s.trace.seen(() => s.trace.of("run_ended").length > before);
  expect(s.model.requests).toHaveLength(2);
  expect(times(s.model.requests[1]!, "Fixture words: bar the north gate.")).toBe(1);
  expect(times(s.model.requests[1]!, "Fixture words: and the south gate.")).toBe(1);
  expect((await after.sessions.standing(USER, CHAT))[0]).toMatchObject({ stretches: 2, waiting: { words: 0, payloads: 0 }, last: { status: "done", words: "Fixture ruling: both gates are barred." } });
  expect(s.trace.of("stretch_began")).toHaveLength(1);
  expect(s.trace.of("heard").map(r => r.event.text)).toEqual(["Fixture words: bar the north gate.", "Fixture words: and the south gate."]);
});

test("closing during a later opening cannot restore the previous stretch as the new caller", async () => {
  const { s, hold, ended } = await heldAtModel([{ pieces: [{ text: "1" }] }, { pieces: [{ text: "2" }] }]);
  expect(await s.harness.live.tell(USER, CHAT, "@gm", "old")).toBe("woken");
  await s.trace.seen(() => s.trace.of("run_ended").length === ended + 1);
  hold.on = true;
  expect(await s.harness.live.tell(USER, CHAT, "@gm", "north")).toBe("woken");
  await hold.asked.opened;
  expect(await s.harness.live.tell(USER, CHAT, "@gm", "west", { wake: false })).toBe("inbox");
  const closing = s.restart(true);
  hold.release.open();
  const after = await closing;
  expect((await after.sessions.standing(USER, CHAT))[0]).toMatchObject({ stretches: 2, waiting: { words: 1, payloads: 1 } });
  const next = await s.restart(true);
  expect((await next.sessions.standing(USER, CHAT))[0]).toMatchObject({ stretches: 2, waiting: { words: 1, payloads: 1 } });
  expect(s.model.requests).toHaveLength(2);
  const before = s.trace.of("run_ended").length;
  expect(await next.live.tell(USER, CHAT, "@gm", "south")).toBe("woken");
  await s.trace.seen(() => s.trace.of("run_ended").length > before);
  expect(s.model.requests).toHaveLength(3);
  expect(s.trace.of("stretch_began")).toHaveLength(2);
  expect(s.trace.of("heard").map(r => r.event.text)).toEqual(["old", "north", "west", "south"]);
  for (const word of ["north", "west", "south"]) expect(times(s.model.requests[2]!, word)).toBe(1);
  expect((await next.sessions.standing(USER, CHAT))[0]).toMatchObject({ stretches: 3, waiting: { words: 0, payloads: 0 } });
});

test("words a stretch took go back to its inbox where the session is stopped before its input is laid, and the next stretch is given them, once", async () => {
  const { s, hold, ended } = await heldAtModel([{ pieces: [{ text: "Fixture ruling: both gates are barred." }] }]);
  hold.on = true;
  expect(await s.harness.live.tell(USER, CHAT, "@gm", "Fixture words: bar the north gate.")).toBe("woken");
  await hold.asked.opened;
  expect(await s.harness.live.stopSession(USER, CHAT, "gm")).toBe(true);
  hold.release.open();
  await s.trace.seen(() => s.trace.of("run_ended").length === ended + 1);
  expect(s.model.requests).toHaveLength(1);
  expect((await s.harness.sessions.standing(USER, CHAT))[0]).toMatchObject({ stretches: 1, waiting: { words: 1, payloads: 0 }, last: { status: "stopped" } });

  expect(await s.harness.live.tell(USER, CHAT, "@gm", "Fixture words: and the south gate.")).toBe("woken");
  await s.trace.seen(() => s.trace.of("run_ended").length === ended + 2);
  expect(s.model.requests).toHaveLength(2);
  expect(times(s.model.requests[1]!, "Fixture words: bar the north gate.")).toBe(1);
  expect(times(s.model.requests[1]!, "Fixture words: and the south gate.")).toBe(1);
  // The trace shows the words heard once, by the stretch that worked them; the one stopped before its input was laid never began in it.
  expect(s.trace.of("stretch_began")).toHaveLength(1);
  expect(s.trace.of("heard").map((record) => record.event.text)).toEqual(["Fixture words: bar the north gate.", "Fixture words: and the south gate."]);
});

test("a stretch stopped after its input was laid keeps the words it took: they are in its work, and the next stretch is not given them again", async () => {
  const held = gate();
  const { s, ended } = await heldAtModel([{ pieces: [{ hold: held }, { text: "Fixture ruling: never reached." }] }, { pieces: [{ text: "Fixture ruling: the south gate is barred." }] }]);
  expect(await s.harness.live.tell(USER, CHAT, "@gm", "Fixture words: bar the north gate.")).toBe("woken");
  await s.trace.seen((record) => record.agent?.key === "gm" && record.event.kind === "call_started");
  // The call reaches the model through pi-ai's models a few turns after it starts: the stop comes once the model has it.
  await s.model.received(2);
  expect(await s.harness.live.stopSession(USER, CHAT, "gm")).toBe(true);
  await s.trace.seen(() => s.trace.of("run_ended").length === ended + 1);
  expect((await s.harness.sessions.standing(USER, CHAT))[0]).toMatchObject({ stretches: 1, waiting: { words: 0, payloads: 0 }, last: { status: "stopped" } });

  expect(await s.harness.live.tell(USER, CHAT, "@gm", "Fixture words: and the south gate.")).toBe("woken");
  await s.trace.seen(() => s.trace.of("run_ended").length === ended + 2);
  expect(s.model.requests).toHaveLength(3);
  expect(times(s.model.requests[2]!, "Fixture words: bar the north gate.")).toBe(1);
  expect(times(s.model.requests[2]!, "Fixture words: and the south gate.")).toBe(1);
  expect(held.isOpen).toBe(false);
});

test("what a stretch was handed is laid again, though its text is unchanged, once a handoff has put something in place of the work that held it", async () => {
  const NOTES = "Fixture notes: the old key fits the east door.";
  const PLACE = "chats/wren-hale/lighthouse/persistent-workspace/";
  const LEAD = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [say]\n---\nFixture chief: you run the turn.\n";
  const WARDEN = '---\nname: warden\ndescription: Fixture warden.\nmodel: default\nstanding: true\ntools: [window]\ngiven: ["file:persistent-workspace/notes.md"]\n---\nFixture warden: keep the door.\n';
  const s = (open = await stage({
    durable: true,
    files: { ".agents/chief.md": LEAD, ".agents/warden.md": WARDEN, [`${PLACE}notes.md`]: `${NOTES}\n` },
    answers: [
      { pieces: [{ call: "say", args: { to: "@warden", text: "Fixture words 1.", wait: true }, id: "s-1" }] },
      { pieces: [{ call: "window", args: { handoff: { note: "Fixture handoff: the door is kept." } }, id: "w-1" }] },
      { pieces: [{ text: "Fixture warden 1." }] },
      { pieces: [{ text: "<reply>Fixture reply 1.</reply>" }] },
      { pieces: [{ call: "say", args: { to: "@warden", text: "Fixture words 2.", wait: true }, id: "s-2" }] },
      { pieces: [{ text: "Fixture warden 2." }] },
      { pieces: [{ text: "<reply>Fixture reply 2.</reply>" }] },
    ],
  }));
  const play = async (turn: string, parent: string | null) => {
    const req = request(turn, { lead: "chief", ...(parent !== null ? { parent } : {}) });
    await s.host.givePrompt(req.scope, { messages: req.prompt }, parent);
    expect((await s.harness.answer(req, new WatchedSink(s.clock), new AbortController().signal)).status).toBe("released");
  };
  await play("t1", null);
  // Handed in its input, then gone from its work with the handoff.
  expect(times(s.model.requests[1]!, NOTES)).toBe(1);
  expect(times(s.model.requests[2]!, NOTES)).toBe(0);
  expect(times(s.model.requests[2]!, "Fixture handoff: the door is kept.")).toBe(1);
  await play("t2", "t1");
  const second = s.model.requests[5]!;
  expect(times(second, NOTES)).toBe(1);
  expect(times(second, "Fixture words 2.")).toBe(1);
});

test("a stretch that plays a character by the host's id, refused a piece that plays someone else, is told whom it plays by name, never the id; a piece that names it by that name plays it", async () => {
  const id = "kc-77";
  const name = "Mara Venn";
  const LEAD = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [say]\n---\nFixture chief: you run the turn.\n";
  const CHARACTER = "---\nname: character\ndescription: Fixture character.\nmodel: default\nstanding: true\ntools: [task]\n---\nFixture character: you are {{plays}}.\n";
  const s = (open = await stage({
    durable: true,
    files: { ".agents/chief.md": LEAD, ".agents/character.md": CHARACTER },
    names: { agent: () => ({}), played: async (_scope, plays) => (plays === name || plays === id ? { id, name } : undefined) },
    answers: [
      { pieces: [{ call: "say", args: { to: `@character:${name}`, text: "Fixture words: think on the gate.", wait: true }, id: "s-1" }] },
      { pieces: [{ call: "task", args: { pieces: [{ brief: "Fixture brief: weigh the gate.", plays: name }, { brief: "Fixture brief: be the warden.", plays: "kc-88" }] }, id: "t-1" }] },
      { pieces: [{ text: "Fixture piece: the gate holds." }] },
      { pieces: [{ text: "Fixture ruling: the gate holds." }] },
      { pieces: [{ text: "<reply>The gate holds.</reply>" }] },
    ],
  }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome).toMatchObject({ status: "released", reply: "The gate holds." });
  const answered = s.trace.of("tool_ended").find((record) => record.event.callId === "t-1");
  const text = answered!.event.result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
  expect(text).toContain(`you play ${name}, so what you start plays ${name} too, not kc-88`);
  expect(text).not.toContain(id);
  expect(s.trace.of("agent_started").flatMap((record) => (record.agent?.definition === "character" ? [record.agent.plays] : []))).toEqual([id, id]);
});

test("a stretch whose request hook throws on its seat ends failed with the cause whole, and its session is free: the next words said to it are worked", async () => {
  const GM_TIDES = "---\nname: gm\ndescription: Fixture GM.\nmodel: default\nstanding: true\ntools: [tide_table]\n---\nFixture GM: rule on what you are asked.\n";
  // From the moment the tide table runs until the stretch's run has ended, every `layers` call of the
  // file port fails, as a full disk would. The rule engine keeps a failure of its own reading as a
  // problem of its files and goes on; the runner's request hook, which reads the agents' files afresh to
  // tell the stretch what of them changed, lets its failure through, and that is the one the stretch
  // ends on.
  const disk = { full: false };
  const failing = (files: FilesPort): FilesPort =>
    new Proxy(files, {
      get(target, key, receiver) {
        const value = Reflect.get(target, key, receiver) as unknown;
        if (key !== "layers" || typeof value !== "function") return value;
        return (...args: unknown[]) => {
          if (disk.full) throw new Error("Fixture: the disk is full.");
          return (value as (...given: unknown[]) => unknown).apply(target, args);
        };
      },
    });
  const s = (open = await stage({
    durable: true,
    files: { ...FILES, ".agents/gm.md": GM_TIDES },
    tools: {
      tide_table: {
        tier: "read",
        description: "Fixture: gives the tide table.",
        run: async () => {
          disk.full = true;
          return said("Fixture tides: high water at six.");
        },
      },
    },
    around: (env) => ({ ...env, files: failing(env.files) }),
    answers: [{ pieces: [{ text: "<reply>Fixture reply: the night is calm.</reply>" }] }, { pieces: [{ call: "tide_table", args: {}, id: "c-1" }] }, { pieces: [{ text: "Fixture ruling: the tide is high." }] }],
  }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome).toMatchObject({ status: "released" });
  const ended = s.trace.of("run_ended").length;
  expect(await s.harness.live.tell(USER, CHAT, "@gm", "Fixture words: look at the tide.")).toBe("woken");
  // The disk is mended as the stretch's run ends.
  await s.trace.seen(() => {
    if (s.trace.of("run_ended").length < ended + 1) return false;
    disk.full = false;
    return true;
  });
  expect(s.trace.of("run_ended").at(-1)?.event.outcome).toMatchObject({ status: "failed", error: { code: "failed", detail: "Fixture: the disk is full." } });
  expect(s.logged.filter((line) => line.message === "A standing session's stretch failed.").map((line) => line.fields?.["error"])).toEqual(["Fixture: the disk is full."]);
  expect((await s.harness.sessions.standing(USER, CHAT))[0]).toMatchObject({ state: "idle", stretches: 1, waiting: { words: 0, payloads: 0 }, last: { status: "failed", error: "Fixture: the disk is full." } });
  expect(await s.harness.sessions.stretches(USER, CHAT, "t1")).toMatchObject([{ key: "gm", status: "failed", error: "Fixture: the disk is full." }]);
  expect(s.model.requests).toHaveLength(2);

  expect(await s.harness.live.tell(USER, CHAT, "@gm", "Fixture words: and now?")).toBe("woken");
  await s.trace.seen(() => s.trace.of("run_ended").length === ended + 2);
  expect((await s.harness.sessions.standing(USER, CHAT))[0]).toMatchObject({ state: "idle", stretches: 2, last: { status: "done", words: "Fixture ruling: the tide is high." } });
  expect(times(s.model.requests[2]!, "Fixture words: and now?")).toBe(1);
});

test("a stop of the session frees a stretch whose model never answers and does not heed the stop, and the harness closes with one at work", async () => {
  const never = gate();
  const { s, ended } = await heldAtModel([
    { ignoreAbort: true, pieces: [{ hold: never }, { text: "Fixture ruling: never said." }] },
    { pieces: [{ text: "Fixture ruling: the gate is barred." }] },
    { ignoreAbort: true, pieces: [{ hold: never }, { text: "Fixture ruling: never said either." }] },
  ]);
  // The gm's `n`th call, after the turn's one, once the model has it: a call reaches it through pi-ai's models a few turns after it starts.
  const atWork = async (n: number): Promise<void> => {
    await s.trace.seen(() => s.trace.records.filter((record) => record.agent?.key === "gm" && record.event.kind === "call_started").length === n);
    await s.model.received(1 + n);
  };
  expect(await s.harness.live.tell(USER, CHAT, "@gm", "Fixture words: bar the gate.")).toBe("woken");
  await atWork(1);
  expect(await s.harness.live.stopSession(USER, CHAT, "gm")).toBe(true);
  await s.trace.seen(() => s.trace.of("run_ended").length === ended + 1);
  expect((await s.harness.sessions.standing(USER, CHAT))[0]).toMatchObject({ state: "idle", last: { status: "stopped" } });

  expect(await s.harness.live.tell(USER, CHAT, "@gm", "Fixture words: is it barred?")).toBe("woken");
  await s.trace.seen(() => s.trace.of("run_ended").length === ended + 2);
  expect((await s.harness.sessions.standing(USER, CHAT))[0]).toMatchObject({ last: { status: "done", words: "Fixture ruling: the gate is barred." } });

  expect(await s.harness.live.tell(USER, CHAT, "@gm", "Fixture words: and the other gate?")).toBe("woken");
  await atWork(3);
  await s.harness.close();
  expect(never.isOpen).toBe(false);
});

/** The words a stretch whose agent cannot be made ends failed with, as its record keeps them. */
const NO_MODEL = "gm was not started: there is no model for it to run on.";

/** A stage whose chat has played a turn, on which, once armed, the model is not found for the asks after the first `skip`, as often as `fails` says: a stretch so failed has taken its words, and its input is not laid. */
async function failingModel(fails: number, answers: Parameters<typeof stage>[0]["answers"]) {
  const failed = { n: 0, armed: false, skip: 0 };
  const s = (open = await stage({
    durable: true,
    files: FILES,
    modelAsked: () => {
      if (!failed.armed || failed.n >= fails) return;
      if (failed.skip > 0) {
        failed.skip -= 1;
        return;
      }
      failed.n += 1;
      throw new Error("Fixture: the model's connection is gone.");
    },
    answers: [{ pieces: [{ text: "<reply>Fixture reply: the night is calm.</reply>" }] }, ...answers],
  }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome).toMatchObject({ status: "released" });
  failed.armed = true;
  return { s, failed };
}

test("words a stretch took that failed before its input was laid wake the session again, once: the next stretch works them, once", async () => {
  const { s, failed } = await failingModel(1, [{ pieces: [{ text: "Fixture ruling: the gate is barred." }] }]);
  const ended = s.trace.of("run_ended").length;
  expect(await s.harness.live.tell(USER, CHAT, "@gm", "Fixture words: bar the gate.")).toBe("woken");
  await s.trace.seen(() => s.trace.of("run_ended").length === ended + 1);
  expect(failed.n).toBe(1);
  expect(s.model.requests).toHaveLength(2);
  expect(times(s.model.requests[1]!, "Fixture words: bar the gate.")).toBe(1);
  expect((await s.harness.sessions.standing(USER, CHAT))[0]).toMatchObject({ stretches: 2, waiting: { words: 0, payloads: 0 }, last: { status: "done", words: "Fixture ruling: the gate is barred." } });
  expect((await s.harness.sessions.stretches(USER, CHAT, "t1")).map((one) => [one.status, one.error])).toEqual([
    ["failed", NO_MODEL],
    ["done", undefined],
  ]);
});

test("words woken again after a failure before the input was laid wait if the stretch that takes them fails so too: no third try, the cause on the record and in the view", async () => {
  const { s, failed } = await failingModel(Number.POSITIVE_INFINITY, [
    { pieces: [{ call: "say", args: { to: "@gm", text: "Fixture words: bar the gate.", wait: true }, id: "s-1" }] },
    { pieces: [{ text: "<reply>Fixture reply: the gate stays open.</reply>" }] },
  ]);
  // The lead's own model is found; the GM's is not, each time its stretch asks. The turn ends once every stretch its words began has ended.
  failed.skip = 1;
  expect((await s.turn(request("t2", { lead: "chief", parent: "t1" }))).outcome).toMatchObject({ status: "released", reply: "Fixture reply: the gate stays open." });
  expect(failed.n).toBe(2);
  expect(s.model.requests).toHaveLength(3);
  expect((await s.harness.sessions.standing(USER, CHAT))[0]).toMatchObject({ state: "idle", stretches: 2, waiting: { words: 1, payloads: 0 }, last: { status: "failed", error: NO_MODEL } });
  expect((await s.harness.sessions.stretches(USER, CHAT, "t2")).map((one) => [one.status, one.error])).toEqual([
    ["failed", NO_MODEL],
    ["failed", NO_MODEL],
  ]);
});

test("a stretch the owner stopped that then fails before its input was laid is not tried again: its words wait", async () => {
  const gm = { asks: 0, asked: gate(), release: gate() };
  let armed = false;
  const s = (open = await stage({
    durable: true,
    files: FILES,
    // The lead's model is found; the GM's is held while it is being made, then not found.
    modelAsked: async (count) => {
      if (!armed || count === 2) return;
      gm.asks += 1;
      gm.asked.open();
      await gm.release.opened;
      throw new Error("Fixture: the model's connection is gone.");
    },
    answers: [
      { pieces: [{ text: "<reply>Fixture reply: the night is calm.</reply>" }] },
      { pieces: [{ call: "say", args: { to: "@gm", text: "Fixture words: bar the gate.", wait: true }, id: "s-1" }] },
      { pieces: [{ text: "<reply>Fixture reply: the gate stays open.</reply>" }] },
    ],
  }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome).toMatchObject({ status: "released" });
  armed = true;
  const turn = s.turn(request("t2", { lead: "chief", parent: "t1" }));
  await gm.asked.opened;
  expect(await s.harness.live.stopSession(USER, CHAT, "gm")).toBe(true);
  gm.release.open();
  // The turn ends once every stretch its words began has ended, a try again among them.
  expect((await turn).outcome).toMatchObject({ status: "released", reply: "Fixture reply: the gate stays open." });
  expect(gm.asks).toBe(1);
  expect((await s.harness.sessions.standing(USER, CHAT))[0]).toMatchObject({ state: "idle", stretches: 1, waiting: { words: 1, payloads: 0 }, last: { status: "failed", error: NO_MODEL } });
});
