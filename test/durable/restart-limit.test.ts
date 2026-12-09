// `durable.restartLimit` for a run taken up after a restart (task 4.89, the reader's N1): a turn's, a
// talk's or a piece's run whose model call takes RPH down each time it is taken up is counted with
// its record at each open that finds it cut off, and the open that finds the limit reached ends it,
// logged; what it was part of goes on from its record. The limit is 2 here: the first process is
// killed in the run's first model call, the second in its model call once it is taken up, and the
// third ends it as it opens the database. The processes killed are this file run again
// (`LIMIT_CHILD`). Every text is invented.
import { expect, test } from "bun:test";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunScope, TraceRecord } from "../../src/contract";
import { CHAT, request, stageAt, USER, WatchedSink } from "../harness/support";

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\nstanding: true\ntools: []\n---\nFixture keeper: you keep the lamp.\n";
const LEAD = "---\nname: lead\ndescription: Fixture lead.\nmodel: default\ntools: []\n---\nFixture lead: answer the player.\n";
const FILES = { ".agents/keeper.md": KEEPER, ".agents/lead.md": LEAD };
const CONFIG = "durable:\n  restartLimit: 2\n";
const THREAD: RunScope = { user: USER, chat: CHAT, session: "talk-1" };
const CUT_OFF = "A run was cut off by a restart as many times in a row as durable.restartLimit allows and was ended as its database was opened; the turn, talk or standing session it was part of goes on from its record.";

type Shape = "turn" | "talk" | "piece";

if (process.env.LIMIT_CHILD !== undefined) {
  // The process that is killed: its run's model call takes it down. Its first step begins the run; its second takes it up.
  const dir = process.env.LIMIT_CHILD;
  const shape = process.env.LIMIT_SHAPE as Shape;
  const step = process.env.LIMIT_STEP;
  const s = await stageAt(dir, {
    durable: true,
    files: FILES,
    config: CONFIG,
    answers: Array(5).fill(() => {
      appendFileSync(join(dir, "asked.txt"), `${step}\n`);
      process.kill(process.pid, "SIGKILL");
      return new Promise<never>(() => undefined);
    }),
  });
  if (shape === "turn") void s.turn(request("t1", { lead: "lead", ...(step === "2" ? { resume: {} } : {}) }));
  else if (shape === "talk") void s.harness.talk!(THREAD, "lead", step === "2" ? "Fixture: and now?" : "Fixture: is the lamp lit?", new WatchedSink());
  else void s.harness.live.tell(USER, CHAT, "@keeper", step === "2" ? "Fixture words: and the lamp." : "Fixture words: trim the wick.");
} else {
  /** Runs the shape's two killed processes over a folder of its own, and gives the folder. */
  async function cutTwice(shape: Shape): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "rph-limit-"));
    for (const step of ["1", "2"]) {
      const child = Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, LIMIT_CHILD: dir, LIMIT_SHAPE: shape, LIMIT_STEP: step }, stdout: "inherit", stderr: "inherit" });
      const late = setTimeout(() => child.kill(9), 20_000);
      await child.exited;
      clearTimeout(late);
    }
    // Each process made the run's model call once, and was taken down by it.
    expect(existsSync(join(dir, "asked.txt")) ? readFileSync(join(dir, "asked.txt"), "utf8").trim().split("\n") : []).toEqual(["1", "2"]);
    return dir;
  }

  function of(key: string, kind: TraceRecord["event"]["kind"]): (record: TraceRecord) => boolean {
    return (record) => record.event.kind === kind && (record.agent?.key === key || record.agent?.definition === key);
  }

  const answered = (text: string) => ({ durable: true, files: FILES, config: CONFIG, answers: [{ pieces: [{ text }] }] });

  test("a turn's run whose model call takes RPH down each time it is taken up is ended as the open that finds the limit reached opens it, logged; the turn goes on from its record", async () => {
    const s = await stageAt(await cutTwice("turn"), answered("<reply>The lamp is lit.</reply>"));
    try {
      expect(await s.harness.resumable(request("t1").scope)).toMatchObject({ cause: "restart", parked: false });
      expect(s.logged.filter((line) => line.message === CUT_OFF).map((line) => [line.fields?.what, line.fields?.times])).toEqual([["turn", 2]]);
      expect(await s.harness.live.waiting(USER, CHAT)).toEqual([]);
      const { outcome } = await s.turn(request("t1", { lead: "lead", resume: {} }));
      expect(outcome).toMatchObject({ status: "released", resumed: { after: "restart" } });
    } finally {
      await s.close();
    }
  }, 60_000);

  test("a talk's run whose model call takes RPH down each time it is taken up is ended as the open that finds the limit reached opens it, logged; the thread's next message is answered", async () => {
    const s = await stageAt(await cutTwice("talk"), answered("Lit since dusk."));
    try {
      const sink = new WatchedSink();
      await s.harness.talk!(THREAD, "lead", "Fixture: once more?", sink);
      expect(sink.text).toBe("Lit since dusk.");
      expect(s.logged.filter((line) => line.message === CUT_OFF).map((line) => [line.fields?.what, line.fields?.times])).toEqual([["talk", 2]]);
      expect(await s.harness.live.waiting(USER, CHAT)).toEqual([]);
    } finally {
      await s.close();
    }
  }, 60_000);

  test("a piece's run whose model call takes RPH down each time it is taken up is ended as the open that finds the limit reached opens it, logged; the session's next words are answered", async () => {
    const s = await stageAt(await cutTwice("piece"), answered("Fixture keeper: the wick is trimmed."));
    try {
      await s.harness.live.tell(USER, CHAT, "@keeper", "Fixture words: the last.");
      await s.trace.seen(of("keeper", "agent_ended"));
      expect(s.logged.filter((line) => line.message === CUT_OFF).map((line) => [line.fields?.what, line.fields?.times])).toEqual([["stretch", 2]]);
      expect(s.model.requests).toHaveLength(1);
      expect(await s.harness.live.waiting(USER, CHAT)).toEqual([]);
    } finally {
      await s.close();
    }
  }, 60_000);
}
