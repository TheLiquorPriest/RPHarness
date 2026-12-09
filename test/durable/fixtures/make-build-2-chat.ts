// Makes the fixture of a chat as RPH 1.2.1.2.00 writes it (tag `v1.2.1.2.00-alpha`, pi durable
// 1.7.0), the first published build that gave each root session a database of its own: what a user's
// disk holds who played on that build and never on a later one, in the same form as the later
// builds' (the same pi durable schema). It is made by that build's own code, never this checkout's.
// One folder host's whole folder but the shipped guidance, as `build-2-chat/`:
// the host's store, and in the chat's `sessions/` a session file of a build before 2 (`s0`), then a
// root session's database for each of: a scene's session `s1` whose first turn called a tool and
// whose second turn was swiped and then shown again over its swipe; a scene's session `s2` whose
// second turn was stopped in the middle (that build keeps no turn to be gone on with); a talk thread
// `talk-1` of two messages; and a job of the chat cut off by the harness closing in its second call.
// In it, `reads.json`: what that build itself reads of the chat, opened to read alone (each
// session's view and the job's view), which a later build's reads are held to. Every text
// is invented.
//
// How it is made: a worktree of the tag of its own, its packages installed as locked, then, from
// this checkout, with that worktree's path:
//
//   git worktree add --detach <path> v1.2.1.2.00-alpha
//   (cd <path> && bun install --frozen-lockfile)
//   RPH_FIXTURE_FROM=<path> bun test ./test/durable/fixtures/make-build-2-chat.ts
//
// Not a test the gate runs (its name has no `.test`). The tag's code is reached by its path, given
// when the maker runs, so nothing here is typed by this checkout's own code.
import { expect, test } from "bun:test";
import { cp, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

/** What the maker uses of the tag's test supports (`test/harness/support.ts` of that worktree). */
interface TagSupport {
  CHAT: string;
  USER: string;
  stageAt(dir: string, options: Record<string, unknown>): Promise<TagStage>;
  request(turn: string, extra?: Record<string, unknown>): Record<string, unknown>;
  gate(): { open(): void };
  WatchedSink: new () => unknown;
}

interface TagStage {
  harness: TagHarness;
  turn(req: unknown, sink?: unknown, signal?: AbortSignal): Promise<{ outcome: { status: string } }>;
  restart(durable: boolean | "read"): Promise<TagHarness>;
  trace: { seen(predicate: (record: { event: { kind: string; call?: number } }) => boolean): Promise<void>; of(kind: string): unknown[] };
  close(): Promise<void>;
}

interface TagHarness {
  turnLeft(scope: unknown): Promise<void>;
  turnShown(scope: unknown): Promise<void>;
  resumable(scope: unknown): Promise<unknown>;
  talk?(scope: unknown, agent: string, message: string, sink: unknown): Promise<unknown>;
  jobs: { start(scope: unknown, start: { agent: string; brief: string }): Promise<{ id?: string }>; get(user: string, id: string): Promise<unknown> };
  sessions: { list(user: string, chat: string): Promise<{ sessions: { id: string }[] }>; get(scope: unknown): Promise<unknown> };
  close(): Promise<void>;
}

const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [todo]\n---\nFixture chief: you run the turn.\n";
const KEEPER = "---\nname: keeper\ndescription: Fixture keeper of the tower's records.\nmodel: default\ntools: [todo]\n---\nFixture keeper: you count what you are asked to count.\n";
const FILES = { ".agents/chief.md": CHIEF, ".agents/keeper.md": KEEPER };

test("the fixture of a chat as RPH 1.2.1.2.00 writes it is made", async () => {
  const from = process.env.RPH_FIXTURE_FROM;
  if (from === undefined || from === "") throw new Error("RPH_FIXTURE_FROM names a worktree of tag v1.2.1.2.00-alpha, its packages installed.");
  const support = (await import(join(from, "test", "harness", "support.ts"))) as unknown as TagSupport;
  const { CHAT, USER, request, stageAt, gate, WatchedSink } = support;
  const held = gate();
  const dir = await mkdtemp(join(tmpdir(), "rph-fixture-"));
  const stopped = new AbortController();
  let s: TagStage | undefined;
  try {
    s = await stageAt(dir, {
      durable: false,
      files: FILES,
      answers: [
        { pieces: [{ text: "<reply>Fixture: the lamp room is cold.</reply>" }] },
        { pieces: [{ call: "todo", args: { items: [{ text: "Fixture: check the lamp's wick" }] }, id: "todo-1" }] },
        { pieces: [{ text: "<reply>Fixture: she climbs to the gallery.</reply>" }] },
        { pieces: [{ text: "<reply>Fixture: she reaches the far ledge.</reply>" }] },
        { pieces: [{ text: "<reply>Fixture: she falls short.</reply>" }] },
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
    // Scene s1: the first turn calls a tool; the second is swiped and then shown again over its swipe.
    expect((await s.turn(request("t1", { lead: "chief", scope: at("s1", "t1") }))).outcome.status).toBe("released");
    expect((await s.turn(request("t2", { lead: "chief", scope: at("s1", "t2"), parent: "t1" }))).outcome.status).toBe("released");
    await s.harness.turnLeft(at("s1", "t2"));
    expect((await s.turn(request("t2b", { lead: "chief", scope: at("s1", "t2b"), parent: "t1" }))).outcome.status).toBe("released");
    await s.harness.turnShown(at("s1", "t2"));
    // A talk thread of the chat, two messages.
    await s.harness.talk!({ user: USER, chat: CHAT, session: "talk-1" }, "keeper", "Fixture: was the lamp lit last night?", new WatchedSink());
    await s.harness.talk!({ user: USER, chat: CHAT, session: "talk-1" }, "keeper", "Fixture: how many nights?", new WatchedSink());
    // Scene s2: a turn played, a job cut off in its second call, a turn stopped in its model call.
    expect((await s.turn(request("t3", { lead: "chief", scope: at("s2", "t3") }))).outcome.status).toBe("released");
    const job = await s.harness.jobs.start(at("s2", "t3"), { agent: "keeper", brief: "Fixture brief: count the bells in the tower." });
    expect(job.id).toBeDefined();
    await s.trace.seen((record) => record.event.kind === "call_started" && record.event.call === 2);
    const trace = s.trace;
    const calls = trace.of("call_started").length;
    const halted = s.turn(request("t4", { lead: "chief", scope: at("s2", "t4"), parent: "t3" }), new WatchedSink(), stopped.signal);
    await trace.seen(() => trace.of("call_started").length > calls);
    stopped.abort();
    expect((await halted).outcome.status).toBe("stopped");
    await s.harness.close();
    held.open();
    const to = join(import.meta.dir, "build-2-chat");
    await rm(to, { recursive: true, force: true });
    await cp(dir, to, { recursive: true, filter: (path) => relative(dir, path) !== join("files", "defaults") });
    // What that build reads of it, opened to read alone, which changes nothing.
    const reader = await s.restart("read");
    const listed = (await reader.sessions.list(USER, CHAT)).sessions.map((one) => one.id).sort();
    const views: Record<string, unknown> = {};
    for (const id of listed) views[id] = await reader.sessions.get({ user: USER, chat: CHAT, session: id });
    // That build has no turn to go on with (a stopped turn is kept from a later build on): its sessions and its job are what it reads.
    const reads = { sessions: views, job: { id: job.id, view: await reader.jobs.get(USER, job.id!) } };
    await writeFile(join(to, "reads.json"), `${JSON.stringify(reads, null, 2)}\n`);
    const files: string[] = [];
    const walk = async (folder: string): Promise<void> => {
      for (const entry of await readdir(folder, { withFileTypes: true })) {
        const path = join(folder, entry.name);
        if (entry.isDirectory()) await walk(path);
        else files.push(`${relative(to, path)} ${(await stat(path)).size}`);
      }
    };
    await walk(to);
    console.log(files.sort().join("\n"));
  } finally {
    held.open();
    await s?.close().catch(() => undefined);
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
