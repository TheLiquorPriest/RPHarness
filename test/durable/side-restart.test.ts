// A crash in the middle of a run apart from any call (4.82): the writer's, a judge's, a compaction's
// save. Each runs on its root session's seat, in a conversation of its own that nobody owns. When
// the database is opened again, that run is found and ended as every run nothing takes up is, and
// its conversation holds what it was given up to the cut; the harness opened again over the folder
// answers the scene's next turn and closes. The process killed is this file run again, killed with
// SIGKILL while the run's model call waits. Every text is invented.
import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId } from "@earendil-works/pi-durable";
import { Seat } from "../../src/durable/seat";
import type { Answer, RecordedRequest } from "../../src/testing/rig";
import { all } from "../standing/support";
import { PROMPT, request, stageAt } from "../harness/support";

const QUESTION = "Does it promise a reward?";
const JUDGED = `---\ndescription: Fixture - a reward promised.\nagents: [lead]\nscope: [text]\nquestion: ${QUESTION}\ninterrupt: always\n---\nFixture rule: no reward is promised here.\n`;
const SAVE_TEXT = "Fixture save rule: record what should last, then say you are done.";
const SAVE = `---\ndescription: Fixture - the lead's call before a compaction.\nagents: [lead]\nat: before-compaction\nrepeat: always\n---\n${SAVE_TEXT}\n`;
const BRIEF = "Wren says the boat has not come.";

type Kind = "writer" | "judge" | "save";

/** What each kind's run is given, which its conversation holds after the cut. */
const GIVEN: Record<Kind, string> = { writer: BRIEF, judge: QUESTION, save: SAVE_TEXT };

/** A model call that never answers, saying so the moment it is asked. */
function hangs(): Promise<never> {
  process.stdout.write("asked\n");
  return new Promise(() => undefined);
}

/** The lead's steps of a turn: a line on its list, then a reply. */
function turns(n: number): Answer[] {
  return Array.from({ length: n }, () => [{ pieces: [{ call: "todo", args: { items: [{ text: "look at the sea", done: false }] } }] }, { pieces: [{ text: "<reply>The sea is grey.</reply>" }] }]).flat();
}

if (process.env.SIDE_CHILD !== undefined) {
  // The process that is killed: it plays the kind's turn until the kind's run asks its model.
  const kind = process.env.SIDE_KIND as Kind;
  const dir = process.env.SIDE_CHILD;
  if (kind === "writer") {
    const s = await stageAt(dir, { durable: true, drafted: true, answers: [{ pieces: [{ call: "write_reply", args: { brief: BRIEF } }] }, () => hangs()] });
    void s.turn(request("t1", { prefill: "The boat", prompt: [...PROMPT, { role: "assistant", content: "The boat" }] }));
  } else if (kind === "judge") {
    const s = await stageAt(dir, { durable: true, files: { ".rules/fixture-reward.md": JUDGED }, answers: [{ pieces: [{ text: "<reply>A reward awaits whoever climbs.</reply>" }] }, (r: RecordedRequest) => (all(r).includes(QUESTION) ? hangs() : { pieces: [{ text: "No." }] })] });
    void s.turn(request("t1", { lead: "lead" }));
  } else {
    const played = turns(3);
    let at = 0;
    const s = await stageAt(dir, { durable: true, files: { ".rules/fixture-save.md": SAVE }, config: "compaction:\n  keepTurns: 2\n", answers: Array(played.length + 1).fill((r: RecordedRequest) => (all(r).includes(SAVE_TEXT) ? hangs() : played[at++]!)) });
    let parent: string | undefined;
    for (const turn of ["t1", "t2", "t3"]) {
      await s.turn(request(turn, { lead: "lead", carry: "continuing", ...(parent !== undefined ? { parent } : {}) }));
      parent = turn;
    }
    await s.harness.sessions!.compact(request("t4").scope);
    void s.turn(request("t4", { lead: "lead", carry: "continuing", parent: "t3" }));
  }
} else {
  /** Plays the kind in a process of its own until its run asks its model, then kills it, and gives the folder it left. */
  async function crashed(kind: Kind): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "rph-side-"));
    const child = Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, SIDE_CHILD: dir, SIDE_KIND: kind }, stdout: "pipe", stderr: "inherit" });
    const reader = child.stdout.getReader();
    let heard = "";
    while (!heard.includes("asked")) {
      const { value, done } = await reader.read();
      if (done) break;
      heard += new TextDecoder().decode(value);
    }
    child.kill(9);
    await child.exited;
    expect(heard).toContain("asked");
    return dir;
  }

  /** Whether `work` settles within `ms`: what this file proves is that nothing hangs, so a real deadline stands in for "for good". */
  async function settles(work: Promise<unknown>, ms = 10_000): Promise<boolean> {
    const late = Promise.withResolvers<false>();
    const timer = setTimeout(() => late.resolve(false), ms);
    const settled = await Promise.race([work.then(() => true), late.promise]);
    clearTimeout(timer);
    return settled;
  }

  for (const kind of ["writer", "judge", "save"] as const) {
    test(`a ${kind}'s run cut off by a crash is found when its scene's database is opened again and ended, its conversation holding what it was given; the scene's next turn is answered and the harness closes`, async () => {
      const dir = await crashed(kind);
      const files = [...new Bun.Glob("files/**/rph.sqlite").scanSync({ cwd: dir, absolute: true })];
      expect(files).toHaveLength(1);
      const ended: { conversation: ConversationId; owner: string | undefined }[] = [];
      const seat = await Seat.open({ file: files[0]!, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, takenUp: () => false, ended: (conversation, owner) => ended.push({ conversation, owner }), report: () => undefined });
      try {
        const lead = await seat.find("s1", BACKGROUND_CONTEXT);
        const own: { conversation: ConversationId; owner: string | undefined }[] = [];
        for (const one of ended) if (one.conversation !== lead && JSON.stringify(await seat.work(one.conversation, BACKGROUND_CONTEXT)).includes(GIVEN[kind])) own.push(one);
        // The run's own conversation, owned by nobody, was ended at the open, holding what the run was given.
        expect(own).toEqual([{ conversation: expect.anything(), owner: undefined }]);
      } finally {
        expect(await settles(seat.close())).toBe(true);
      }
      // The rule stays in the folder: the next turn's reply is judged again.
      const s = await stageAt(dir, { durable: true, answers: [{ pieces: [{ text: "<reply>The boat came at six.</reply>" }] }, ...(kind === "judge" ? [{ pieces: [{ text: "No." }] }] : [])] });
      try {
        const next = s.turn(request("t9", { lead: "lead" }));
        expect(await settles(next)).toBe(true);
        expect((await next).outcome.status).toBe("released");
      } finally {
        expect(await settles(s.close())).toBe(true);
      }
    }, 30_000);
  }
}
