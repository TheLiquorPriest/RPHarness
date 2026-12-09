// Makes the fixtures of what the line before an agent's context moved onto Pi's (4.88) kept of it,
// on the folder host with a database for each root session, one folder a scene
// (`context-earlier-scenes.ts`): a job's run and a talk's run cut off by a process killed with
// SIGKILL (this file run again as that process), a standing session's two stretches, and a lead's
// turn refused after a let-go, to be gone on with. Each scene's folder is kept as
// `context-earlier/<scene>/`, without the shipped guidance a stage lays again and without SQLite's
// shared-memory file; a database a kill left keeps its `-wal`. `context-earlier.test.ts` goes on from
// them on a later line. Every text is invented. Not a test the gate runs: made by hand, on the line
// whose keeping it is to hold, by `bun test ./test/durable/fixtures/make-context-earlier.ts`.
import { test } from "bun:test";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Answer } from "../../../src/testing/rig";
import { type HostToolFixture, request, type Stage, stageAt, WatchedSink } from "../../harness/support";
import { JOB_BRIEF, type Scene, SCENE_ANSWERS, SCENE_CONFIG, SCENE_FILES, SCENES, TALK, THREAD } from "./context-earlier-scenes";

/** A request held for good, said on the process's output the moment it comes. */
const HELD: Answer = () => {
  process.stdout.write("asked\n");
  return new Promise(() => undefined);
};

/** The stage of a scene over `dir`; `checked`, what the lamp's check does while it runs (it never finishes). */
function staged(dir: string, answers: Answer[], checked: () => void = () => undefined): Promise<Stage> {
  const lampCheck: HostToolFixture = {
    tier: "read",
    description: "Fixture: checks the lamp.",
    run: () => {
      checked();
      return new Promise(() => undefined);
    },
  };
  return stageAt(dir, { durable: true, config: SCENE_CONFIG, files: SCENE_FILES, tools: { lamp_check: lampCheck }, answers });
}

if (process.env.CONTEXT_EARLIER_CHILD !== undefined) {
  // The process that is killed: it plays the scene until the request or the call it is left in.
  const scene = process.env.CONTEXT_EARLIER_SCENE as Scene;
  const dir = process.env.CONTEXT_EARLIER_CHILD;
  if (scene === "job") {
    const s = await staged(dir, [...SCENE_ANSWERS.job, HELD]);
    void s.harness.jobs.start(request("t1").scope, { agent: "keeper", brief: JOB_BRIEF });
  } else {
    let s: Stage | undefined;
    s = await staged(dir, SCENE_ANSWERS.talk, () => {
      void s?.harness.talk!(THREAD, "talker", TALK.given, new WatchedSink()).then(() => process.stdout.write("asked\n"));
    });
    void s.harness.talk!(THREAD, "talker", TALK.first, new WatchedSink());
  }
} else {
  /** Plays a killed scene in a process of its own until it says so, then kills it. */
  async function killed(scene: Scene, dir: string): Promise<void> {
    const child = Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, CONTEXT_EARLIER_CHILD: dir, CONTEXT_EARLIER_SCENE: scene }, stdout: "pipe", stderr: "inherit" });
    const reader = child.stdout.getReader();
    let heard = "";
    while (!heard.includes("asked")) {
      const { value, done } = await reader.read();
      if (done) break;
      heard += new TextDecoder().decode(value);
    }
    child.kill(9);
    await child.exited;
    if (!heard.includes("asked")) throw new Error(`The scene ${scene} never reached the point it is left in.`);
  }

  /** Plays a scene that ends by itself, and closes its stage. */
  async function played(scene: Scene, dir: string): Promise<void> {
    const s = await staged(dir, SCENE_ANSWERS[scene]);
    try {
      if (scene === "standing") {
        for (const [turn, parent] of [["t1", undefined], ["t2", "t1"]] as const) {
          const { outcome } = await s.turn(request(turn, { lead: "chief", ...(parent !== undefined ? { parent } : {}) }));
          if (outcome.status !== "released") throw new Error(`The standing scene's ${turn} ended ${outcome.status}.`);
        }
      } else {
        const { outcome } = await s.turn(request("t1", { lead: "keeper" }));
        if (outcome.status !== "failed") throw new Error(`The halted scene's turn ended ${outcome.status}, not failed.`);
      }
      await s.harness.close();
    } finally {
      await s.host.close();
    }
  }

  test("the fixtures of what the line before 4.88 kept of an agent's context are made", async () => {
    for (const scene of SCENES) {
      const dir = await mkdtemp(join(tmpdir(), `rph-context-earlier-${scene}-`));
      try {
        if (scene === "job" || scene === "talk") await killed(scene, dir);
        else await played(scene, dir);
        const to = join(import.meta.dir, "context-earlier", scene);
        await rm(to, { recursive: true, force: true });
        await cp(dir, to, { recursive: true, filter: (from) => !from.startsWith(join(dir, "files", "defaults")) && !from.endsWith("-shm") });
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
  }, 60_000);
}
