// The store's list of what is at work or waits on each root session's database against what the
// database holds (task 4.89, the reader's F3 and N3): the list is written ahead, before a run is
// submitted, and let go only once the database holds the run no more, so a kill leaves a list that
// says more than the database, which its next open sets right, never one that says less; and a turn
// that leaves the path ends its lead's parked run by what the database holds, whatever the list says.
// The process killed is this file run again (`RECORDS_CHILD`). Every text is invented.
import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunRecords } from "../../src/durable/runs";
import { forgetRunRecords, runsUnderWay } from "./earlier";
import { CHAT, type HostToolFixture, request, type Stage, stageAt, USER } from "../harness/support";

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [lamp_check]\n---\nFixture keeper: you look after the lamp.\n";
const LEFT = "A turn's run left parked by a restart was ended: its turn left the chat's path.";

/** A host tool that never finishes, saying so the moment it starts. */
const HANGS: HostToolFixture = {
  tier: "read",
  description: "Fixture: checks the lamp.",
  run: () => {
    process.stdout.write("asked\n");
    return new Promise(() => undefined);
  },
};

type Shape = "tool" | "ahead";

if (process.env.RECORDS_CHILD !== undefined) {
  // The process that is killed: its turn's lead calls the tool that never finishes (`tool`), or it kills itself as soon as the list of what is at work first names a run (`ahead`), before that run is submitted.
  if ((process.env.RECORDS_SHAPE as Shape) === "ahead") {
    const keep = RunRecords.prototype.keep;
    RunRecords.prototype.keep = async function (owner, entries) {
      await keep.call(this, owner, entries);
      if (entries.length > 0) process.kill(process.pid, "SIGKILL");
    };
  }
  const s = await stageAt(process.env.RECORDS_CHILD, { durable: true, files: { ".agents/keeper.md": KEEPER }, tools: { lamp_check: HANGS }, answers: [{ pieces: [{ call: "lamp_check", args: {}, id: "l-1" }] }] });
  void s.turn(request("t1", { lead: "keeper" }));
} else {
  /** Runs the shape in a process of its own until it is killed, and gives the folder it left. */
  async function killed(shape: Shape): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "rph-records-"));
    const child = Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, RECORDS_CHILD: dir, RECORDS_SHAPE: shape }, stdout: "pipe", stderr: "inherit" });
    if (shape === "tool") {
      const reader = child.stdout.getReader();
      let heard = "";
      while (!heard.includes("asked")) {
        const { value, done } = await reader.read();
        if (done) break;
        heard += new TextDecoder().decode(value);
      }
      expect(heard).toContain("asked");
      child.kill(9);
    }
    expect(await child.exited).not.toBe(0);
    return dir;
  }

  function databaseOf(dir: string): string {
    const [file] = [...new Bun.Glob("files/**/sessions/s1/rph.sqlite").scanSync({ cwd: dir, absolute: true })];
    if (file === undefined) throw new Error(`No database of s1 under ${dir}.`);
    return file;
  }

  function after(dir: string): Promise<Stage> {
    return stageAt(dir, { durable: true, files: { ".agents/keeper.md": KEEPER }, tools: { lamp_check: HANGS }, answers: [{ pieces: [{ text: "<reply>The lamp is lit.</reply>" }] }] });
  }

  test("a turn's run a crash left parked, whose list in the store was lost, is ended when its turn leaves the path, by what its database holds: then nothing waits, the turn is no longer offered to go on, and the database holds no run", async () => {
    const dir = await killed("tool");
    forgetRunRecords(dir);
    const file = databaseOf(dir);
    const s = await after(dir);
    try {
      expect(await s.harness.live.waiting(USER, CHAT)).toEqual([]);
      await s.harness.turnLeft(request("t1").scope);
      expect(s.logged.filter((line) => line.message === LEFT)).toHaveLength(1);
      expect(await s.harness.live.waiting(USER, CHAT)).toEqual([]);
      expect(await s.harness.resumable(request("t1").scope)).toBeUndefined();
      await s.harness.close();
      expect(runsUnderWay(file)).toBe(0);
    } finally {
      await s.close();
    }
  });

  test("a kill after a turn's run is listed in the store and before it is submitted leaves a list that says more than the database: the turn is listed as waiting until its database is opened, which sets the list right; it goes on from its record", async () => {
    const dir = await killed("ahead");
    const s = await after(dir);
    try {
      expect(await s.harness.live.waiting(USER, CHAT)).toEqual([expect.objectContaining({ what: "turn", wait: { on: "taken-up" } })]);
      expect(await s.harness.resumable(request("t1").scope)).toMatchObject({ cause: "restart", parked: false });
      expect(await s.harness.live.waiting(USER, CHAT)).toEqual([]);
      const { outcome } = await s.turn(request("t1", { lead: "keeper", resume: {} }));
      expect(outcome).toMatchObject({ status: "released", resumed: { after: "restart" } });
      expect(await s.harness.live.waiting(USER, CHAT)).toEqual([]);
    } finally {
      await s.close();
    }
  });
}
