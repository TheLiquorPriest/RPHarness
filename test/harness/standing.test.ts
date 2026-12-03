// Standing sessions and shared windows, put together in a whole turn on the folder host (release
// 1.2.2's design, section 6): a lead makes a scene's window, says words to a standing session and
// waits; the session works a stretch, writes into the window and answers; a third agent is given the
// window by name and reads it; the owner leaves a payload in the session's inbox; and after a restart
// the session, its inbox and the window are found. A stretch runs its definition's `run-start` and
// `run-end` rules, as every run of an agent does. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import type { JobView, RuleFiring } from "../../src/contract";
import { CHAT, request, type Stage, stage, textOf, USER } from "./support";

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
  // The stretch is the session's, under its key, counted to the turn's run.
  const began = s.trace.of("stretch_began");
  expect(began.map((record) => [record.agent?.key, record.event.stretch.key, record.event.stretch.turn])).toEqual([["gm", "gm", "t1"]]);
  expect(new Set(began.map((record) => record.run))).toEqual(new Set(s.trace.of("run_started").filter((record) => record.event.run === "turn").map((record) => record.run)));
  // The scribe, a reader, was handed the window by name with what the session wrote.
  expect(scribe!.messages.map((message) => textOf(message)).join("\n")).toContain("Fixture ruling: the jump fails.");
  expect(last!.messages.map((message) => textOf(message)).join("\n")).toContain("The table says the jump fails.");
  // The run ends after the stretch it caused.
  const ended = s.trace.of("run_ended").at(-1);
  expect(ended?.seq).toBeGreaterThan(s.trace.records.filter((record) => record.agent?.key === "gm").at(-1)?.seq ?? 0);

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
  const s = (open = await stage({ files: FILES, answers: [{ pieces: [{ text: "Three boats came in." }] }] }));

  const started = await s.harness.jobs.start(request("t1").scope, { agent: "gm", brief: "Fixture brief: count the boats." });
  if ("refused" in started) throw new Error(`The job was refused: ${started.refused}`);
  await s.trace.seen((record) => record.event.kind === "job" && record.event.job.state === "done");

  const done = s.told.flatMap((told) => (told.kind === "job" ? [told.payload as JobView] : [])).at(-1);
  expect(done).toMatchObject({ id: started.id, state: "done", agent: "gm", key: "gm", report: "Three boats came in." });
  const began = s.trace.of("stretch_began");
  expect(began.map((record) => [record.run, record.event.stretch.key, record.event.stretch.cause])).toEqual([[started.id, "gm", { run: started.id, job: started.id }]]);
  expect(s.model.requests[0]!.messages.map((message) => textOf(message)).join("\n")).toContain("Fixture brief: count the boats.");
});
