// Makes the fixture of a root session's database that RPH 1.2.2.4.03 wrote to again after this
// build had carried it into its chat's database (task 4.112): the user went back to the published
// build and played a turn on the scene's session `s1` of `build-4-chat`. The published build reads
// and writes the root session's own database, which the carry never changed, so the turn is played
// on the fixture as it stands: its turn `t5`, a reply after the attempt shown again (`t2`), adds the
// session's lines and its lead's work. Only `s1`'s database is kept, as
// `build-4-chat-again/s1/rph.sqlite`. It is made by that build's own code, never this checkout's.
// Every text is invented.
//
// How it is made: as `make-build-4-chat.ts` says, with that worktree's path:
//
//   RPH_FIXTURE_FROM=<path> bun test ./test/durable/fixtures/make-build-4-chat-again.ts
//
// Not a test the gate runs (its name has no `.test`).
import { expect, test } from "bun:test";
import { cp, mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** What the maker uses of the tag's test supports (`test/harness/support.ts` of that worktree). */
interface TagSupport {
  CHARACTER: string;
  CHAT: string;
  USER: string;
  stageAt(dir: string, options: Record<string, unknown>): Promise<{ harness: { close(): Promise<void> }; turn(req: unknown): Promise<{ outcome: { status: string } }>; close(): Promise<void> }>;
  request(turn: string, extra?: Record<string, unknown>): unknown;
}

test("the fixture of a root session's database the published build wrote to again is made", async () => {
  const from = process.env.RPH_FIXTURE_FROM;
  if (from === undefined || from === "") throw new Error("RPH_FIXTURE_FROM names a worktree of tag v1.2.2.4.03-alpha, its packages installed.");
  const { CHARACTER, CHAT, USER, request, stageAt } = (await import(join(from, "test", "harness", "support.ts"))) as unknown as TagSupport;
  const dir = await mkdtemp(join(tmpdir(), "rph-fixture-"));
  try {
    await cp(join(import.meta.dir, "build-4-chat"), dir, { recursive: true });
    const s = await stageAt(dir, { durable: true, config: "durable:\n  resumeJobs: false\n", answers: [{ pieces: [{ text: "<reply>Fixture: she climbs back down to the lamp room.</reply>" }] }] });
    const to = join(import.meta.dir, "build-4-chat-again", "s1");
    try {
      expect((await s.turn(request("t5", { lead: "chief", scope: { user: USER, chat: CHAT, session: "s1", turn: "t5" }, parent: "t2" }))).outcome.status).toBe("released");
      await s.harness.close();
      // Taken before the stage's close, which removes its folder.
      await rm(join(import.meta.dir, "build-4-chat-again"), { recursive: true, force: true });
      await mkdir(to, { recursive: true });
      await cp(join(dir, "files", "chats", CHARACTER, CHAT, "sessions", "s1", "rph.sqlite"), join(to, "rph.sqlite"));
    } finally {
      await s.close().catch(() => undefined);
    }
    console.log(`build-4-chat-again/s1/rph.sqlite ${(await stat(join(to, "rph.sqlite"))).size}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
