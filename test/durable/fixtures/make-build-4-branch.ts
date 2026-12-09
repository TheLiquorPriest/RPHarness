// Makes the fixture of chats whose folders hold databases whose lines name another chat, as RPH
// 1.2.2.4.03 leaves them (tag `v1.2.2.4.03-alpha`), with what that build read there. It is made by
// that build's own code, never this checkout's. One folder host's whole folder but the shipped
// guidance, as `build-4-branch/`:
// - `lighthouse`: a scene's session `s1` whose turn `t1` asked the standing GM, which worked a stretch
//   (`st-gm`).
// - `lighthouse-branch`: a chat branched from `lighthouse` as RPE's build 4 tells the harness (the
//   chat port's `source` names the chat it was made from). Its turn `b1` (session `b-s1`) asks the GM:
//   that build copies `lighthouse`'s GM database whole into this chat's folder, its lines naming
//   `lighthouse`, and the GM works a stretch there.
// - `lighthouse-copy`: `lighthouse`'s `s1` folder copied by hand into this chat's folder, its lines
//   naming `lighthouse`.
// And `reads.json`: what that build read in the two chats after a restart over the folder.
// Every text is invented.
//
// How it is made: as `make-build-4-chat.ts` says, with that worktree's path:
//
//   RPH_FIXTURE_FROM=<path> bun test ./test/durable/fixtures/make-build-4-branch.ts
//
// Not a test the gate runs (its name has no `.test`).
import { expect, test } from "bun:test";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

/** What the maker uses of the tag's test supports (`test/harness/support.ts` of that worktree). */
interface TagSupport {
  CHARACTER: string;
  CHAT: string;
  USER: string;
  stageAt(dir: string, options: Record<string, unknown>): Promise<TagStage>;
  request(turn: string, extra?: Record<string, unknown>): unknown;
}

interface TagStage {
  harness: TagHarness;
  turn(req: unknown): Promise<{ outcome: { status: string } }>;
  restart(durable: boolean): Promise<TagHarness>;
  close(): Promise<void>;
}

interface TagHarness {
  sessions: {
    get(scope: unknown): Promise<{ kind: string; state: string; turns?: number } | undefined>;
    carried(scope: unknown, carry: string): Promise<string>;
    standing(user: string, chat: string): Promise<{ key: string; session: string; stretches: number; last?: { turn: string; status: string; words: string } }[]>;
    stretches(user: string, chat: string, turn: string): Promise<{ key: string; turn: string; status: string }[]>;
  };
  close(): Promise<void>;
}

/** The chat branched from the stage's, and the chat a session's folder was copied into by hand. */
export const BRANCH = "lighthouse-branch";
export const HAND = "lighthouse-copy";

const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [say]\n---\nFixture chief: you run the turn.\n";
const GM = "---\nname: gm\ndescription: Fixture GM.\nmodel: default\nstanding: true\ntools: []\n---\nFixture GM: rule on what you are asked.\n";
const FILES = { ".agents/chief.md": CHIEF, ".agents/gm.md": GM };

/** A turn of the chief's that asks the GM and waits, the GM's ruling, and the chief's reply. */
function asked(words: string, ruling: string, reply: string, id: string): unknown[] {
  return [{ pieces: [{ call: "say", args: { to: "@gm", text: words, wait: true }, id }] }, { pieces: [{ text: ruling }] }, { pieces: [{ text: `<reply>${reply}</reply>` }] }];
}

test("the fixture of chats holding databases whose lines name another chat, as RPH 1.2.2.4.03 leaves them, is made", async () => {
  const from = process.env.RPH_FIXTURE_FROM;
  if (from === undefined || from === "") throw new Error("RPH_FIXTURE_FROM names a worktree of tag v1.2.2.4.03-alpha, its packages installed.");
  const { CHARACTER, CHAT, USER, request, stageAt } = (await import(join(from, "test", "harness", "support.ts"))) as unknown as TagSupport;
  const dir = await mkdtemp(join(tmpdir(), "rph-fixture-"));
  let s: TagStage | undefined;
  try {
    // The branch's source, as RPE's build 4 answers it: the chat it was made from.
    const around = (env: { chat: Record<string, unknown> }) => ({ ...env, chat: { ...env.chat, source: async (scope: { chat: string }) => (scope.chat === BRANCH ? { chat: CHAT } : undefined) } });
    s = await stageAt(dir, {
      durable: true,
      files: FILES,
      around,
      answers: [
        ...asked("Fixture words: rule on the climb to the gallery.", "Fixture ruling: the climb holds.", "Fixture: she reaches the gallery.", "say-1"),
        ...asked("Fixture words: rule on the stair to the lamp.", "Fixture ruling: the stair gives way.", "Fixture: she catches the rail.", "say-2"),
      ],
    });
    const records = join(dir, "host", "chats");
    const chatJson = await readFile(join(records, CHAT, "chat.json"), "utf8");
    for (const chat of [BRANCH, HAND]) {
      await mkdir(join(records, chat), { recursive: true });
      await writeFile(join(records, chat, "chat.json"), chatJson);
      await mkdir(join(dir, "files", "chats", CHARACTER, chat), { recursive: true });
    }
    expect((await s.turn(request("t1", { lead: "chief", scope: { user: USER, chat: CHAT, session: "s1", turn: "t1" } }))).outcome.status).toBe("released");
    expect((await s.turn(request("b1", { lead: "chief", scope: { user: USER, chat: BRANCH, session: "b-s1", turn: "b1" } }))).outcome.status).toBe("released");
    await s.harness.close();
    // The scene's folder copied by hand under the other chat.
    await cp(join(dir, "files", "chats", CHARACTER, CHAT, "sessions", "s1"), join(dir, "files", "chats", CHARACTER, HAND, "sessions", "s1"), { recursive: true });
    const harness = await s.restart(true);
    const hand = { user: USER, chat: HAND, session: "s1" };
    const reads = {
      branch: {
        standing: (await harness.sessions.standing(USER, BRANCH)).map((one) => ({ key: one.key, session: one.session, stretches: one.stretches, last: one.last === undefined ? null : { turn: one.last.turn, status: one.last.status, words: one.last.words } })),
        stretches: Object.fromEntries(await Promise.all(["t1", "b1"].map(async (turn) => [turn, (await harness.sessions.stretches(USER, BRANCH, turn)).map((one) => ({ key: one.key, turn: one.turn, status: one.status }))]))),
      },
      hand: { session: await harness.sessions.get(hand), carried: await harness.sessions.carried({ ...hand, turn: "h1" }, "continuing") },
    };
    await harness.close();
    const to = join(import.meta.dir, "build-4-branch");
    await rm(to, { recursive: true, force: true });
    await cp(dir, to, { recursive: true, filter: (path) => relative(dir, path) !== join("files", "defaults") });
    await writeFile(join(to, "reads.json"), `${JSON.stringify(reads, null, 2)}\n`);
    console.log(JSON.stringify(reads, null, 2));
  } finally {
    await s?.close().catch(() => undefined);
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
