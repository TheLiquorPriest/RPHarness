// Makes the fixture of a chat as RPH 1.2.2.4.03 writes it, the harness RPE's published build carries
// (tag `v1.2.2.4.03-alpha`, pi durable 1.7.0): what a user's disk holds when this build first starts
// over it. It is made by that build's own code, never this checkout's, so the fixture is what users
// have. One folder host's whole folder but the shipped guidance, as `build-4-chat/`: the host's store,
// and in the chat's `sessions/` a session file of a build before 2 (`s0`, played with no database),
// then a root session's database for each of: a scene's session `s1` whose second turn was swiped
// and then shown again over its swipe, with a standing session `gm` that worked a stretch in each of
// its three turns (`st-gm`), and an owner's payload left in that session's inbox; a scene's session
// `s2` whose second turn was stopped in the middle and kept to be gone on with; a talk thread
// `talk-1` of two messages; and a job of the chat cut off by the harness closing in its second call,
// its run left for the next start to take up. Every text is invented.
//
// How it is made: a worktree of the tag of its own, its packages installed as locked, then, from
// this checkout, with that worktree's path:
//
//   git worktree add --detach <path> v1.2.2.4.03-alpha
//   (cd <path> && bun install --frozen-lockfile)
//   RPH_FIXTURE_FROM=<path> bun test ./test/durable/fixtures/make-build-4-chat.ts
//
// Not a test the gate runs (its name has no `.test`). The tag's code is reached by its path, given
// when the maker runs, so nothing here is typed by this checkout's own code.
import { expect, test } from "bun:test";
import { cp, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

/** What the maker uses of the tag's test supports (`test/harness/support.ts` of that worktree). */
interface TagSupport {
  CHAT: string;
  USER: string;
  stageAt(dir: string, options: Record<string, unknown>): Promise<TagStage>;
  request(turn: string, extra?: Record<string, unknown>): { scope: { user: string; chat: string; session: string; turn: string } } & Record<string, unknown>;
  gate(): { open(): void };
  WatchedSink: new () => unknown;
}

interface TagStage {
  harness: TagHarness;
  turn(req: unknown, sink?: unknown, signal?: AbortSignal): Promise<{ outcome: { status: string } }>;
  restart(durable: boolean): Promise<TagHarness>;
  trace: { seen(predicate: (record: { event: { kind: string; call?: number } }) => boolean): Promise<void>; of(kind: string): unknown[] };
  close(): Promise<void>;
}

interface TagHarness {
  turnLeft(scope: unknown): Promise<void>;
  turnShown(scope: unknown): Promise<void>;
  resumable(scope: unknown): Promise<unknown>;
  talk?(scope: unknown, agent: string, message: string, sink: unknown): Promise<unknown>;
  jobs?: { start(scope: unknown, start: { agent: string; brief: string }): Promise<{ id?: string; state?: string }> };
  live: { tell(user: string, chat: string, to: string, text: string, how?: { wake: boolean }): Promise<string> };
  close(): Promise<void>;
}

const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [say]\n---\nFixture chief: you run the turn.\n";
const GM = "---\nname: gm\ndescription: Fixture GM.\nmodel: default\nstanding: true\ntools: []\n---\nFixture GM: rule on what you are asked.\n";
const KEEPER = "---\nname: keeper\ndescription: Fixture keeper of the tower's records.\nmodel: default\ntools: [todo]\n---\nFixture keeper: you count what you are asked to count.\n";
const FILES = { ".agents/chief.md": CHIEF, ".agents/gm.md": GM, ".agents/keeper.md": KEEPER };

/** A turn of the chief's that asks the GM and waits, the GM's ruling, and the chief's reply. */
function asked(words: string, ruling: string, reply: string, id: string): unknown[] {
  return [{ pieces: [{ call: "say", args: { to: "@gm", text: words, wait: true }, id }] }, { pieces: [{ text: ruling }] }, { pieces: [{ text: `<reply>${reply}</reply>` }] }];
}

test("the fixture of a chat as RPH 1.2.2.4.03 writes it is made", async () => {
  const from = process.env.RPH_FIXTURE_FROM;
  if (from === undefined || from === "") throw new Error("RPH_FIXTURE_FROM names a worktree of tag v1.2.2.4.03-alpha, its packages installed.");
  // The tag's own supports, by the path of its worktree: chosen when the maker runs, so imported then.
  const support = (await import(join(from, "test", "harness", "support.ts"))) as unknown as TagSupport;
  const { CHAT, USER, request, stageAt, gate, WatchedSink } = support;
  const held = gate();
  const dir = await mkdtemp(join(tmpdir(), "rph-fixture-"));
  const stopped = new AbortController();
  let s: TagStage | undefined;
  try {
    // One stage, one script of every model call in order: first a build before 2, the session's lines in its own file and no database; then the same folder with a database for each root session.
    s = await stageAt(dir, {
      durable: false,
      files: FILES,
      answers: [
        { pieces: [{ text: "<reply>Fixture: the lamp room is cold.</reply>" }] },
        ...asked("Fixture words: rule on the climb to the gallery.", "Fixture ruling: the climb holds.", "Fixture: she reaches the gallery.", "say-1"),
        ...asked("Fixture words: rule on the jump to the far ledge.", "Fixture ruling: the jump fails.", "Fixture: she falls short.", "say-2"),
        ...asked("Fixture words: rule on the rope to the far ledge.", "Fixture ruling: the rope holds.", "Fixture: she swings across.", "say-3"),
        { pieces: [{ text: "Fixture: the lamp was lit at dusk." }] },
        { pieces: [{ text: "Fixture: three nights running." }] },
        { pieces: [{ text: "<reply>Fixture: the storm reaches the cove.</reply>" }] },
        { pieces: [{ text: "Fixture: counted three bells so far." }, { call: "todo", args: { items: [{ text: "count the rest" }] } }] },
        { pieces: [{ hold: held }, { text: "Fixture: never written." }] },
        { pieces: [{ hold: held }, { text: "Fixture: never written." }] },
      ],
    });
    expect((await s.turn(request("t0", { lead: "chief", scope: { user: USER, chat: CHAT, session: "s0", turn: "t0" } }))).outcome.status).toBe("released");
    await s.restart(true);
    const at = (session: string, turn: string) => ({ user: USER, chat: CHAT, session, turn });
    // Scene s1: three turns, the second swiped and then shown again over its swipe; the GM works a stretch in each.
    expect((await s.turn(request("t1", { lead: "chief", scope: at("s1", "t1") }))).outcome.status).toBe("released");
    expect((await s.turn(request("t2", { lead: "chief", scope: at("s1", "t2"), parent: "t1" }))).outcome.status).toBe("released");
    await s.harness.turnLeft(at("s1", "t2"));
    expect((await s.turn(request("t2b", { lead: "chief", scope: at("s1", "t2b"), parent: "t1" }))).outcome.status).toBe("released");
    await s.harness.turnShown(at("s1", "t2"));
    // The owner's payload for the GM, which wakes nothing and waits in its inbox.
    expect(await s.harness.live.tell(USER, CHAT, "@gm", "Fixture payload: the far ledge crumbles at dawn.", { wake: false })).toBe("inbox");
    // A talk thread of the chat, two messages.
    await s.harness.talk!({ user: USER, chat: CHAT, session: "talk-1" }, "keeper", "Fixture: was the lamp lit last night?", new WatchedSink());
    await s.harness.talk!({ user: USER, chat: CHAT, session: "talk-1" }, "keeper", "Fixture: how many nights?", new WatchedSink());
    // Scene s2: a turn played.
    expect((await s.turn(request("t3", { lead: "chief", scope: at("s2", "t3") }))).outcome.status).toBe("released");
    // A job of the chat, cut off in its second call by the harness closing: its run is left for the next start.
    const job = await s.harness.jobs!.start(at("s2", "t3"), { agent: "keeper", brief: "Fixture brief: count the bells in the tower." });
    expect(job.id).toBeDefined();
    await s.trace.seen((record) => record.event.kind === "call_started" && record.event.call === 2);
    // Then a turn of s2 stopped in the middle of its model call and kept to be gone on with, while the job waits in its call.
    const trace = s.trace;
    const calls = trace.of("call_started").length;
    const halted = s.turn(request("t4", { lead: "chief", scope: at("s2", "t4"), parent: "t3" }), new WatchedSink(), stopped.signal);
    await trace.seen(() => trace.of("call_started").length > calls);
    stopped.abort();
    expect((await halted).outcome.status).toBe("stopped");
    expect(await s.harness.resumable(at("s2", "t4"))).toBeDefined();
    await s.harness.close();
    held.open();
    const to = join(import.meta.dir, "build-4-chat");
    await rm(to, { recursive: true, force: true });
    await cp(dir, to, { recursive: true, filter: (path) => relative(dir, path) !== join("files", "defaults") });
    // What the fixture holds, said where it is made.
    const listed: string[] = [];
    const walk = async (folder: string): Promise<void> => {
      for (const entry of await readdir(folder, { withFileTypes: true })) {
        const path = join(folder, entry.name);
        if (entry.isDirectory()) await walk(path);
        else listed.push(`${relative(to, path)} ${(await stat(path)).size}`);
      }
    };
    await walk(to);
    console.log(listed.sort().join("\n"));
  } finally {
    held.open();
    await s?.close().catch(() => undefined);
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
