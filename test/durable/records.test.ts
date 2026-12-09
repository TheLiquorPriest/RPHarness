// The store's list of what is at work or waits on each root session's database against what the
// database holds (task 4.89, the reader's F3 and N3): the list is written ahead, before a run is
// submitted, and let go only once the database holds the run no more, so a kill leaves a list that
// says more than the database, which its next open sets right, never one that says less; and a turn
// that leaves the path ends its lead's parked run by what the database holds, whatever the list says.
// A list the store refuses is written again at each round of the run until one is kept; and a list
// whose database the host has removed is let go by a read of what waits, and by the turn's leaving.
// The owner's stop kept during a close names the run it stops: a record of it the store would not
// clear ends no later run of the same conversation, and the next open clears it.
// The process killed is this file run again (`RECORDS_CHILD`). Every text is invented.
import { expect, test } from "bun:test";
import { appendFileSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunRecords } from "../../src/durable/runs";
import { forgetRunRecords, runsUnderWay } from "./earlier";
import type { Environment } from "../../src/contract";
import { CHAT, type HostToolFixture, request, type Stage, stageAt, USER, WatchedSink } from "../harness/support";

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

type Shape = "tool" | "ahead" | "refused" | "stop-kept";

if (process.env.RECORDS_CHILD !== undefined) {
  // The process that is killed: its turn's lead calls the tool that never finishes (`tool`), or it kills itself as soon as the list of what is at work first names a run (`ahead`), before that run is submitted.
  if ((process.env.RECORDS_SHAPE as Shape) === "ahead") {
    const keep = RunRecords.prototype.keep;
    RunRecords.prototype.keep = async function (owner, entries) {
      const kept = await keep.call(this, owner, entries);
      if (entries.length > 0) process.kill(process.pid, "SIGKILL");
      return kept;
    };
  }
  const dir = process.env.RECORDS_CHILD;
  if ((process.env.RECORDS_SHAPE as Shape) === "refused") {
    // The store refuses the list's first two writes, then keeps; the lead's tool answers, and its second request never does.
    let refusals = 2;
    const store = (env: Environment): Environment => ({
      ...env,
      store: new Proxy(env.store, {
        get(target, prop, receiver) {
          const inner = Reflect.get(target, prop, receiver);
          if (prop !== "set" || typeof inner !== "function") return typeof inner === "function" ? inner.bind(target) : inner;
          return async (...args: unknown[]) => {
            if (String(args[1]).startsWith("durable/runs/")) {
              appendFileSync(join(dir, "writes.txt"), refusals > 0 ? "refused\n" : "kept\n");
              if (refusals > 0) {
                refusals -= 1;
                throw new Error("Fixture: the store is down.");
              }
            }
            return (inner as (...a: unknown[]) => Promise<unknown>).apply(target, args);
          };
        },
      }),
    });
    const answers = [{ pieces: [{ call: "lamp_check", args: {}, id: "l-1" }] }, () => (process.stdout.write("asked\n"), new Promise<never>(() => undefined))];
    const s = await stageAt(dir, { durable: true, files: { ".agents/keeper.md": KEEPER }, tools: { lamp_check: { tier: "read", description: "Fixture: checks the lamp.", run: async () => ({ content: [{ type: "text", text: "Fixture: lit." }] }) } }, answers, around: store });
    void s.turn(request("t1", { lead: "keeper" }));
  } else if ((process.env.RECORDS_SHAPE as Shape) === "stop-kept") {
    // The owner stops the first turn's run as RPH closes, which keeps his stop; the open after it ends that run, and the store refuses, in this process, to clear the stop's record. The next turn of the session, on the same conversation, calls the tool that never finishes.
    const store = (env: Environment): Environment => ({
      ...env,
      store: new Proxy(env.store, {
        get(target, prop, receiver) {
          const inner = Reflect.get(target, prop, receiver);
          if (prop !== "delete" || typeof inner !== "function") return typeof inner === "function" ? inner.bind(target) : inner;
          return async (...args: unknown[]) => {
            if (String(args[1]).startsWith("durable/stops/")) {
              appendFileSync(join(dir, "writes.txt"), "clear refused\n");
              throw new Error("Fixture: the store is down.");
            }
            return (inner as (...a: unknown[]) => Promise<unknown>).apply(target, args);
          };
        },
      }),
    });
    const held = Promise.withResolvers<void>();
    const silent = (): Promise<never> => (held.resolve(), new Promise<never>(() => undefined));
    const s = await stageAt(dir, { durable: true, files: { ".agents/keeper.md": KEEPER }, tools: { lamp_check: HANGS }, answers: [silent, { pieces: [{ call: "lamp_check", args: {}, id: "l-2" }] }], around: store });
    const stop = new AbortController();
    const first = s.harness.answer(request("t1", { lead: "keeper" }), new WatchedSink(), stop.signal);
    await held.promise;
    // The close begins, and leaves the turn, before his stop.
    const restarted = s.restart(true);
    stop.abort();
    await restarted;
    appendFileSync(join(dir, "writes.txt"), `first ${(await first).status}\n`);
    void s.turn(request("t2", { lead: "keeper" }));
  } else {
    const s = await stageAt(dir, { durable: true, files: { ".agents/keeper.md": KEEPER }, tools: { lamp_check: HANGS }, answers: [{ pieces: [{ call: "lamp_check", args: {}, id: "l-1" }] }] });
    void s.turn(request("t1", { lead: "keeper" }));
  }
} else {
  /** Runs the shape in a process of its own until it is killed, and gives the folder it left. */
  async function killed(shape: Shape): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "rph-records-"));
    const child = Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, RECORDS_CHILD: dir, RECORDS_SHAPE: shape }, stdout: "pipe", stderr: "inherit" });
    if (shape !== "ahead") {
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

  /** The chat's database the kill left under `dir`, which s1 is kept in. */
  function databaseOf(dir: string): string {
    const [file] = [...new Bun.Glob("files/chats/*/*/rph.sqlite").scanSync({ cwd: dir, absolute: true })];
    if (file === undefined) throw new Error(`No chat's database under ${dir}.`);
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

  test("a list the store refuses is written again at each round of the run until it is kept: the run goes out meanwhile, and once kept, a kill leaves the turn listed as waiting", async () => {
    const dir = await killed("refused");
    expect(readFileSync(join(dir, "writes.txt"), "utf8").trim().split("\n").slice(0, 3)).toEqual(["refused", "refused", "kept"]);
    const s = await after(dir);
    try {
      expect(await s.harness.live.waiting(USER, CHAT)).toEqual([expect.objectContaining({ what: "turn", wait: { on: "taken-up" } })]);
    } finally {
      await s.close();
    }
  });

  for (const how of ["a read of what waits", "the turn's leaving"] as const) {
    test(`a list whose database the host removed is let go by ${how}: nothing of it waits, and the store keeps no list of it`, async () => {
      const dir = await killed("tool");
      await rm(join(databaseOf(dir), ".."), { recursive: true, force: true });
      const s = await after(dir);
      try {
        if (how === "the turn's leaving") {
          await s.harness.turnLeft(request("t1").scope);
          expect(await s.env.store.list({ user: USER }, "durable/runs/")).toEqual([]);
        }
        expect(await s.harness.live.waiting(USER, CHAT)).toEqual([]);
        expect(await s.env.store.list({ user: USER }, "durable/runs/")).toEqual([]);
      } finally {
        await s.close();
      }
    });
  }

  test("the owner's stop kept during a close names its run: the open ends that run, and where the store would not clear the stop's record, a later run of the same conversation cut by a kill is left parked by the next open, which clears the record", async () => {
    const dir = await killed("stop-kept");
    expect(new Set(readFileSync(join(dir, "writes.txt"), "utf8").trim().split("\n"))).toEqual(new Set(["clear refused", "first stopped"]));
    const s = await after(dir);
    try {
      expect(await s.env.store.list({ user: USER }, "durable/stops/")).toHaveLength(1);
      expect(await s.harness.live.waiting(USER, CHAT)).toEqual([expect.objectContaining({ what: "turn", scope: expect.objectContaining({ turn: "t2" }), wait: { on: "taken-up" } })]);
      expect(await s.harness.resumable(request("t2").scope)).toMatchObject({ cause: "restart", parked: true });
      expect(s.logged.filter((line) => line.message.startsWith("A run the owner stopped"))).toEqual([]);
      expect(await s.env.store.list({ user: USER }, "durable/stops/")).toEqual([]);
      const { outcome } = await s.turn(request("t2", { lead: "keeper", resume: {} }));
      expect(outcome.status).toBe("released");
      expect(await s.harness.live.waiting(USER, CHAT)).toEqual([]);
    } finally {
      await s.close();
    }
  });

  test("two leavings of one turn at once end its parked run once, and say so once", async () => {
    const s = await after(await killed("tool"));
    try {
      await Promise.all([s.harness.turnLeft(request("t1").scope), s.harness.turnLeft(request("t1").scope)]);
      expect(s.logged.filter((line) => line.message === LEFT)).toHaveLength(1);
      expect(await s.harness.live.waiting(USER, CHAT)).toEqual([]);
    } finally {
      await s.close();
    }
  });
}
