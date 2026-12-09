// A restart with several pieces of standing sessions' work open at once, written before the change to
// how the harness runs a session (the patch's design, 4.01 sections 2.2 and 12.5; its means, section
// 1.1): a lead says into a window with three standing members and waits, each member's piece calls a
// host tool that never finishes, and one of them, the GM, has a helper at work in that tool too. The
// process is killed there (this file run again as that process, `PIECES_CHILD`). Over the folder it
// left, the next words said to each session are how its piece goes on: each piece is found on its own
// session's seat, from its own work and no other's, and goes on to its end; the GM's helper is found
// on the GM's seat, goes on from its own work, and its answer reaches the GM. Every name and text is
// invented.
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Answer, RecordedRequest } from "../../src/testing/rig";
import { CHAT, type HostToolFixture, request, type Stage, stageAt, USER } from "../harness/support";
import { all, whose } from "../standing/support";

const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [say, window]\n---\nFixture chief: you run the turn.\n";
const GM = "---\nname: gm\ndescription: Fixture GM.\nmodel: default\nstanding: true\ntools: [delegate]\n---\nFixture GM: rule on what you are asked.\n";
const WATCH = "---\nname: watch\ndescription: Fixture watch.\nmodel: default\nstanding: true\ntools: [lamp_check]\n---\nFixture watch: you watch the shore.\n";
const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\nstanding: true\ntools: [lamp_check]\n---\nFixture keeper: you keep the lamp.\n";
const SCRIBE = "---\nname: scribe\ndescription: Fixture scribe.\nmodel: default\ntools: [lamp_check]\n---\nFixture scribe: read what you are handed.\n";
const FILES = { ".agents/chief.md": CHIEF, ".agents/gm.md": GM, ".agents/watch.md": WATCH, ".agents/keeper.md": KEEPER, ".agents/scribe.md": SCRIBE };

/** What each one said before the kill, in its own work alone. */
const BEFORE = { gm: "Fixture GM: I send the scribe to the lamp.", watch: "Fixture watch: I look to the lamp.", keeper: "Fixture keeper: I trim the lamp.", scribe: "Fixture scribe: I check the lamp." };
const LIT = "Fixture: the lamp is lit.";
const SCRIBE_DONE = "Fixture scribe: the lamp burns bright.";

/** Whose request it is, by its definition's words. */
type Whom = "chief" | "gm" | "watch" | "keeper" | "scribe";

function who(r: RecordedRequest): Whom {
  const system = whose(r);
  if (system.includes("Fixture GM:")) return "gm";
  if (system.includes("Fixture watch:")) return "watch";
  if (system.includes("Fixture keeper:")) return "keeper";
  if (system.includes("Fixture scribe:")) return "scribe";
  return "chief";
}

if (process.env.PIECES_CHILD !== undefined) {
  // The process that is killed: three pieces and a helper, the watch, the keeper and the GM's scribe each in the tool that never finishes, saying so as it starts, and the GM in its delegate, waiting on the scribe.
  const hangs: HostToolFixture = {
    tier: "read",
    description: "Fixture: checks the lamp.",
    run: () => {
      process.stdout.write("asked\n");
      return new Promise(() => undefined);
    },
  };
  let chief = 0;
  const answer: Answer = (r) => {
    const whom = who(r);
    if (whom === "gm") return { pieces: [{ text: BEFORE.gm }, { call: "delegate", args: { agent: "scribe", brief: "Fixture brief: check the lamp." }, id: "d-1" }] };
    if (whom !== "chief") return { pieces: [{ text: BEFORE[whom] }, { call: "lamp_check", args: {}, id: `l-${whom}` }] };
    chief += 1;
    if (chief === 1) return { pieces: [{ call: "window", args: { make: { name: "lamp-room", life: "scene", members: [{ who: "@gm", as: "writer" }, { who: "@watch", as: "writer" }, { who: "@keeper", as: "writer" }] } }, id: "w-1" }] };
    return { pieces: [{ call: "say", args: { to: "lamp-room", text: "Fixture words: see to the lamp.", wait: true, wake: true }, id: "s-1" }] };
  };
  const s = await stageAt(process.env.PIECES_CHILD, { durable: true, files: FILES, tools: { lamp_check: hangs }, answers: Array(12).fill(answer) });
  void s.turn(request("t1", { lead: "chief" }));
} else {
  /** Runs the turn in a process of its own until the watch, the keeper and the scribe are each in the tool (and so the GM in its delegate), then kills it, and gives the folder it left. */
  async function crashed(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "rph-pieces-"));
    const child = Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, PIECES_CHILD: dir }, stdout: "pipe", stderr: "inherit" });
    const reader = child.stdout.getReader();
    let heard = "";
    while (heard.split("asked").length - 1 < 3) {
      const { value, done } = await reader.read();
      if (done) break;
      heard += new TextDecoder().decode(value);
    }
    child.kill(9);
    await child.exited;
    // A process that ended before all three were in the tool leaves its folder to nobody: it goes here.
    if (heard.split("asked").length - 1 !== 3) await rm(dir, { recursive: true, force: true });
    expect(heard.split("asked").length - 1).toBe(3);
    return dir;
  }

  /** The folder a crash left, where the next words to each session are said straight after the restart, before any turn of this process, as the product says them, and each one's piece is run to its end. */
  async function wentOn(): Promise<{ s: Stage; asked: Record<Whom, RecordedRequest[]> }> {
    const dir = await crashed();
    const asked: Record<Whom, RecordedRequest[]> = { chief: [], gm: [], watch: [], keeper: [], scribe: [] };
    const answer: Answer = (r) => {
      const whom = who(r);
      asked[whom].push(r);
      if (whom === "scribe") return { pieces: [{ text: SCRIBE_DONE }] };
      return { pieces: [{ text: `Fixture ${whom}: done.` }] };
    };
    const s = await stageAt(dir, { durable: true, files: FILES, tools: { lamp_check: { tier: "read", description: "Fixture: checks the lamp.", run: async () => ({ content: [{ type: "text", text: LIT }] }) } }, answers: Array(16).fill(answer) });
    try {
      for (const key of ["gm", "watch", "keeper"] as const) {
        expect(await s.harness.live.tell(USER, CHAT, `@${key}`, "Fixture words: go on.")).toBe("woken");
        await s.trace.seen((record) => record.event.kind === "agent_ended" && record.agent?.key === key);
      }
    } catch (error) {
      await s.close();
      throw error;
    }
    return { s, asked };
  }

  test("a restart with three pieces open at once, one with a helper at work: each piece is found on its own session's seat from its own work and goes on to its end at the next words to it, said before any turn of the new process", async () => {
    const { s, asked } = await wentOn();
    try {
      // Each piece went on from its own work, on its own seat, and from no other's.
      for (const key of ["gm", "watch", "keeper"] as const) {
        expect(asked[key].length).toBeGreaterThan(0);
        const first = all(asked[key][0]!);
        expect(first).toContain(BEFORE[key]);
        for (const other of ["gm", "watch", "keeper", "scribe"] as const) if (other !== key) expect(first).not.toContain(BEFORE[other]);
      }
      // Each piece is at its end.
      const views = await s.harness.sessions.standing(USER, CHAT);
      for (const key of ["gm", "watch", "keeper"]) expect(views.find((view) => view.key === key)).toMatchObject({ state: "idle", last: { status: "done" } });
    } finally {
      await s.close();
    }
  });

  test.failing("a restart with a piece's helper at work: the helper goes on from its own work on its session's seat, and its answer reaches its session (fails today: a piece's helper runs in memory in the piece's own run, and the restart ended it)", async () => {
    const { s, asked } = await wentOn();
    try {
      expect(asked.scribe.length).toBeGreaterThan(0);
      expect(all(asked.scribe[0]!)).toContain(BEFORE.scribe);
      expect(asked.gm.some((r) => all(r).includes(SCRIBE_DONE))).toBe(true);
    } finally {
      await s.close();
    }
  });
}
