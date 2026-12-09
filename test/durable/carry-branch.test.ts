// A database lies in the folder of the chat it belongs to, whatever chat its lines name (task
// 4.112): a chat branched as RPH 1.2.2.4.03 and RPE's build 4 branch one (the GM's database copied
// whole from the chat it was made from, its lines naming that chat), and a scene's folder copied by
// hand under another chat, are carried into the chat whose folder holds them, and read there as
// that build read them (`fixtures/build-4-branch/reads.json`, written by that build's own code). The
// chat their lines name is told beside, and nothing is done with it. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StretchStatus } from "../../src/contract";
import { CHAT, type Stage, stageAt, USER } from "../harness/support";

const FIXTURE = join(import.meta.dir, "fixtures", "build-4-branch");
const BRANCH = "lighthouse-branch";
const HAND = "lighthouse-copy";

let open: Stage | undefined;
let dir: string | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

interface Reads {
  branch: { standing: { key: string; session: string; stretches: number; last: { turn: string; status: StretchStatus; words: string } | null }[]; stretches: Record<string, { key: string; turn: string; status: StretchStatus }[]> };
  hand: { session: Record<string, unknown>; carried: string };
}

async function laid(): Promise<{ s: Stage; reads: Reads }> {
  dir = await mkdtemp(join(tmpdir(), "rph-carry-branch-"));
  await cp(FIXTURE, dir, { recursive: true });
  const reads = JSON.parse(await readFile(join(FIXTURE, "reads.json"), "utf8")) as Reads;
  const s = (open = await stageAt(dir, { durable: true, config: "durable:\n  resumeJobs: false\n", answers: [] }));
  return { s, reads };
}

const statesOf = async (s: Stage, chat: string): Promise<Record<string, unknown>> => Object.fromEntries((await s.harness.sessions.earlier(USER, chat)).map((one) => [one.session, one.state]));

test("a chat branched as the earlier build and RPE's build 4 branch one carries the GM's database copied from the chat it was made from, reads it as the earlier build read it there, and tells the chat its lines name", async () => {
  const { s, reads } = await laid();
  for (let open = 0; open < 2; open += 1) {
    const standing = (await s.harness.sessions.standing(USER, BRANCH)).map((one) => ({ key: one.key, session: one.session, stretches: one.stretches, last: one.last === undefined ? null : { turn: one.last.turn, status: one.last.status, words: one.last.words } }));
    expect(standing).toEqual(reads.branch.standing);
    for (const [turn, stretches] of Object.entries(reads.branch.stretches)) expect((await s.harness.sessions.stretches(USER, BRANCH, turn)).map((one) => ({ key: one.key, turn: one.turn, status: one.status }))).toEqual(stretches);
    const states = await statesOf(s, BRANCH);
    expect(states["st-gm"]).toEqual({ carried: expect.any(Number), namedChat: CHAT });
    expect(states["b-s1"]).toEqual({ carried: expect.any(Number) });
    await s.restart(true);
  }
});

test("a scene's folder copied by hand into another chat's folder is carried into that chat, reads the turns the earlier build read there, and tells the chat its lines name", async () => {
  const { s, reads } = await laid();
  const hand = { user: USER, chat: HAND, session: "s1" };
  for (let open = 0; open < 2; open += 1) {
    const { id, user, chat, kind, state, turns } = reads.hand.session;
    expect(await s.harness.sessions.get(hand)).toMatchObject({ id, user, chat, kind, state, turns });
    // Every line the earlier build carried of the session's own words is carried, in its order.
    const carried = await s.harness.sessions.carried({ ...hand, turn: "h1" }, "continuing");
    const words = reads.hand.carried.split("\n").filter((line) => line.includes("Fixture"));
    expect(words.length).toBeGreaterThan(0);
    let from = 0;
    for (const line of words) {
      const at = carried.indexOf(line, from);
      expect(at).toBeGreaterThanOrEqual(from);
      from = at + line.length;
    }
    expect((await statesOf(s, HAND))["s1"]).toEqual({ carried: expect.any(Number), namedChat: CHAT });
    await s.restart(true);
  }
});
