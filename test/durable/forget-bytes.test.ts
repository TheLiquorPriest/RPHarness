// After a forget the chat's database holds no word that only the forgotten session held (task 4.112,
// `SessionsApi.forget`), in any shape of chat: its file, its `-wal` and its `-shm` read as bytes after
// the forget, after a close, and after a kill at each point of the forget followed by the next open.
// A marker stands in every kind of content a turn of the session holds (the prompt it was given, the
// lead's thinking, a tool's arguments, a helper's brief and answer, the reply), and the
// chat is played in shapes: with a fork at each turn but the last, each fork played on; with the turns
// of two sessions interleaved, a compaction, a job and a talk; with a standing session it spoke with.
// What another session still stands on stays, and so do the other sessions' words. The killed
// process is this file run again. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Seat } from "../../src/durable/seat";
import { NodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import type { RecordedRequest, Reply } from "../../src/testing/rig";
import { CHAT, piForgetAnswers, request, type Stage, stageAt, USER, WatchedSink } from "../harness/support";

// The prompt a turn was given is the host's, laid again each turn and kept in the turn's folder: the chat's database holds none of it.
const KINDS = ["thinking", "args", "brief", "helper", "reply"] as const;
const mark = (turn: string, kind: string): string => `ZQ-${turn}-${kind}-word`;
const scope = (session: string, turn: string) => ({ user: USER, chat: CHAT, session, turn });
const lead = (tools: string): string => `---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [${tools}]\ngiven:\n  - prompt:*\n---\nFixture chief: you run the turn.\n`;
const SCRIBE = "---\nname: scribe\ndescription: Fixture reader.\nmodel: default\ntools: []\n---\nFixture scribe: read what you are handed.\n";
const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: []\n---\nFixture keeper: you answer about the lighthouse.\n";
const WATCH = "---\nname: watch\ndescription: Fixture watch.\nmodel: default\nstanding: true\ntools: []\n---\nFixture watch: you keep your post.\n";
const FILES = { ".agents/chief.md": lead("todo, task, say"), ".agents/scribe.md": SCRIBE, ".agents/keeper.md": KEEPER, ".agents/watch.md": WATCH };

/** The scripted model. The turn being played is `now.turn`; its lead notes a todo, hands a helper a brief, speaks to the watch where the shape asks, and replies; a job's, a talk's and a summary's words name what they are for. */
const now = { turn: "", say: false, plain: false, steps: new Map<string, number>() };
/** A plain turn's reply, by its turn. */
const PLAIN: Record<string, string> = { t1: "ZQ1-t1-mark", t2: "ZQ1-t2-mark", t3: "ZQ1-t3-mark", b1: "ZQ2-b1-mark" };
function router(asked: RecordedRequest): Reply {
  const system = JSON.stringify(asked.messages[0]);
  const all = JSON.stringify(asked.messages);
  // A plain turn's lead is the stage's own, and replies and nothing more.
  if (now.plain) return { pieces: [{ text: `<reply>${PLAIN[now.turn] ?? now.turn}</reply>` }] };
  if (system.includes("Fixture scribe")) return { pieces: [{ text: mark(/ZQ-([a-z0-9]+)-brief-word/.exec(all)?.[1] ?? "none", "helper") }] };
  if (system.includes("Fixture watch")) return { pieces: [{ text: "Fixture watch: ZQ-watch-answer-word." }] };
  if (system.includes("Fixture keeper")) return { pieces: [{ text: all.includes("ZQ-job-brief-word") ? mark("job", "answer") : mark("talk", "answer") }] };
  if (!system.includes("Fixture chief")) return { pieces: [{ text: mark("summary", "summary") }] };
  const turn = now.turn;
  const step = (now.steps.get(turn) ?? 0) + 1;
  now.steps.set(turn, step);
  if (step === 1) return { pieces: [{ thinking: mark(turn, "thinking") }, { call: "todo", args: { items: [{ text: mark(turn, "args"), done: false }] } }] };
  if (step === 2) return { pieces: [{ call: "task", args: { agent: "scribe", pieces: [{ brief: mark(turn, "brief") }] } }] };
  if (step === 3 && now.say) return { pieces: [{ call: "say", args: { to: "@watch", text: mark(turn, "said") }, id: `say-${turn}` }] };
  return { pieces: [{ text: `<reply>${mark(turn, "reply")}</reply>` }] };
}

/** Plays `turn` of `session` through the harness, after `parent`: a plain turn on the stage's own lead and prompt, any other on the chief with a prompt that names it. */
async function play(s: Stage, session: string, turn: string, parent?: string): Promise<void> {
  now.turn = turn;
  const own = now.plain ? { lead: "lead" } : { lead: "chief", prompt: [{ role: "user" as const, content: mark(turn, "prompt") }] };
  const outcome = (await s.turn(request(turn, { ...own, scope: scope(session, turn), ...(parent !== undefined ? { parent, carry: "continuing" as const } : {}) }))).outcome;
  expect(outcome.status).toBe("released");
}

/** The chat's database, its log and its shared memory, as bytes. */
function bytesOf(file: string): Buffer {
  return Buffer.concat([file, `${file}-wal`, `${file}-shm`].filter((one) => existsSync(one)).map((one) => readFileSync(one)));
}

/** Which of the words given the bytes hold. */
function heldOf(file: string, words: readonly string[]): string[] {
  const bytes = bytesOf(file);
  return words.filter((word) => bytes.includes(word));
}

const turnWords = (...turns: string[]): string[] => turns.flatMap((turn) => KINDS.map((kind) => mark(turn, kind)));

/** A shape of chat: how it is played, the words only s1 holds, and the words another session holds or stands on. */
interface Shape {
  name: string;
  play(s: Stage): Promise<void>;
  gone: string[];
  kept: string[];
  /** Played on the stage's own files alone, as the first reading played it. */
  bare?: true;
}

const SHAPES: Shape[] = [
  {
    // As the first reading played it, word for word: where the bytes are left depends on how the rows fill their pages.
    name: "three turns replied alone, a fork at the second played on",
    bare: true,
    async play(s) {
      now.plain = true;
      await play(s, "s1", "t1");
      await play(s, "s1", "t2", "t1");
      await play(s, "s1", "t3", "t2");
      await s.harness.sessions.fork(scope("s1", "t2"), { user: USER, chat: CHAT, session: "sb" });
      await play(s, "sb", "b1", "t2");
    },
    gone: [PLAIN["t3"]!],
    kept: [PLAIN["t1"]!, PLAIN["t2"]!, PLAIN["b1"]!],
  },
  {
    name: "a fork at each turn but the last, made after the last was played, each fork played on",
    async play(s) {
      await play(s, "s1", "t1");
      await play(s, "s1", "t2", "t1");
      await play(s, "s1", "t3", "t2");
      await s.harness.sessions.fork(scope("s1", "t1"), { user: USER, chat: CHAT, session: "sa" });
      await play(s, "sa", "a1", "t1");
      await s.harness.sessions.fork(scope("s1", "t2"), { user: USER, chat: CHAT, session: "sb" });
      await play(s, "sb", "b1", "t2");
    },
    // A fork goes on from the lines and the work its turns kept, not from the forgotten session's thinking, which it alone held.
    gone: [...turnWords("t3"), mark("t1", "thinking"), mark("t2", "thinking")],
    kept: [...turnWords("t1", "t2").filter((word) => !word.includes("-thinking-")), ...turnWords("a1", "b1")],
  },
  {
    name: "a fork at each turn but the last, made as the turns were played, each fork played on",
    async play(s) {
      await play(s, "s1", "t1");
      await s.harness.sessions.fork(scope("s1", "t1"), { user: USER, chat: CHAT, session: "sa" });
      await play(s, "sa", "a1", "t1");
      await play(s, "s1", "t2", "t1");
      await s.harness.sessions.fork(scope("s1", "t2"), { user: USER, chat: CHAT, session: "sb" });
      await play(s, "sb", "b1", "t2");
      await play(s, "s1", "t3", "t2");
    },
    gone: [...turnWords("t3"), mark("t1", "thinking"), mark("t2", "thinking")],
    kept: [...turnWords("t1", "t2").filter((word) => !word.includes("-thinking-")), ...turnWords("a1", "b1")],
  },
  {
    name: "two sessions' turns interleaved, with a compaction, a job and a talk",
    async play(s) {
      await play(s, "s1", "t1");
      await play(s, "s2", "u1");
      await play(s, "s1", "t2", "t1");
      await play(s, "s2", "u2", "u1");
      await s.harness.sessions.compact(scope("s1", "t2"));
      await play(s, "s1", "t3", "t2");
      const job = await s.harness.jobs.start(scope("s1", "t3"), { agent: "keeper", brief: "ZQ-job-brief-word" });
      if (!("id" in job)) throw new Error(`No job: ${JSON.stringify(job)}`);
      await s.trace.seen((record) => record.event.kind === "job" && record.event.job.id === job.id && record.event.job.state === "done");
      await s.harness.talk!({ user: USER, chat: CHAT, session: "s1" }, "keeper", "ZQ-talk-words-word", new WatchedSink());
    },
    gone: [...turnWords("t1", "t2", "t3"), mark("job", "answer"), mark("talk", "answer"), "ZQ-talk-words-word"],
    kept: turnWords("u1", "u2"),
  },
  {
    name: "a standing session it spoke with",
    async play(s) {
      now.say = true;
      await play(s, "s1", "t1");
      await s.trace.seen((record) => record.agent?.key === "watch" && record.event.kind === "agent_ended");
      now.say = false;
      await play(s, "s2", "u1");
    },
    gone: turnWords("t1"),
    kept: [...turnWords("u1"), mark("t1", "said"), "ZQ-watch-answer-word"],
  },
];

let dir: string | undefined;
let open: Stage | undefined;
/** A chat played in `shape` on a stage of its own, its words checked to be there; its harness still open, what it wrote still in the log. */
async function played(shape: Shape): Promise<{ s: Stage; file: string }> {
  now.steps.clear();
  now.say = false;
  now.plain = false;
  dir = await mkdtemp(join(tmpdir(), "rph-forget-bytes-"));
  const s = (open = await stageAt(dir, { durable: true, ...(shape.bare === true ? {} : { files: FILES }), answers: Array.from({ length: 80 }, () => router) }));
  await shape.play(s);
  const file = await s.env.durable!.file({ user: USER, chat: CHAT });
  expect(heldOf(file, [...shape.gone, ...shape.kept])).toEqual([...shape.gone, ...shape.kept]);
  return { s, file };
}

const never = new Promise<never>(() => undefined);
const POINTS = ["removal", "removed", "folding", "rewritten"] as const;

if (process.env.FORGET_BYTES_CHILD !== undefined) {
  // The process to kill: it forgets s1 over the stage's folder and stops where it is told, saying so. `removal`: pi durable's removal written and not committed; `removed`: the removal committed, the note not moved on; `folding`: the note moved on, the database not yet rewritten; `rewritten`: rewritten whole and its log folded, the note not yet taken out.
  const at = process.env.FORGET_BYTES_CHILD;
  const where = process.env.FORGET_BYTES_AT;
  const s = await stageAt(at, { durable: true, answers: [] });
  const file = await s.env.durable!.file({ user: USER, chat: CHAT });
  let armed = false;
  const transaction = NodeSqliteDatabase.prototype.transaction;
  NodeSqliteDatabase.prototype.transaction = function <T>(this: NodeSqliteDatabase, callback: (transaction: never) => Promise<T>): Promise<T> {
    if (!armed || (this as unknown as { database: { location(): string | null } }).database.location() !== file) return transaction.call(this, callback as never) as Promise<T>;
    armed = false;
    return transaction.call(this, (async (inside: never) => {
      const result = await callback(inside);
      process.stdout.write("cut\n");
      return never.then(() => result);
    }) as never) as Promise<T>;
  } as typeof transaction;
  const open = Seat.open.bind(Seat);
  Seat.open = async (options) => {
    const seat = await open(options);
    const forget = seat.harness.forget.bind(seat.harness);
    seat.harness.forget = (async (ids: Parameters<typeof forget>[0], how: Parameters<typeof forget>[1], ctx: Parameters<typeof forget>[2]) => {
      const removal = how?.plan !== true && (how?.documents ?? []).some((one) => one.kind !== "rph.forgetting");
      if (removal && where === "removal") armed = true;
      const result = await forget(ids, how, ctx);
      if (removal && where === "removed") {
        process.stdout.write("cut\n");
        await never;
      }
      return result;
    }) as typeof forget;
    const vacuum = seat.vacuum.bind(seat);
    seat.vacuum = async (whole) => {
      if (whole && where === "folding") {
        process.stdout.write("cut\n");
        await never;
      }
      const folded = await vacuum(whole);
      if (whole && where === "rewritten") {
        process.stdout.write("cut\n");
        await never;
      }
      return folded;
    };
    return seat;
  };
  await s.harness.sessions.forget(scope("s1", "t1"));
  process.stdout.write("done\n");
  setInterval(() => undefined, 60_000);
} else {
afterEach(async () => {
  await open?.close();
  open = undefined;
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

  for (const shape of SHAPES) {
    test(`${shape.name}: after a forget, and after a close, no word only the forgotten session held is in the chat's database, its log or its shared memory; the rest stays`, async () => {
      // No conversation of the session outlives its forget: the product makes no fork of one that another session's conversation stands on, so Pi keeps none through an entry (its `kept`), which would keep that conversation's own documents whole.
      const answers = piForgetAnswers();
      const { s, file } = await played(shape);
      expect(await s.harness.sessions.forget(scope("s1", "t1"))).toMatchObject({ session: "s1", done: true, rewrite: { ms: expect.any(Number), before: expect.any(Number), after: expect.any(Number) } });
      const taken = answers.filter((answer) => answer.status === "forgotten" && answer.conversations.length > 0);
      expect(taken.length).toBeGreaterThan(0);
      for (const answer of taken) expect(answer).toMatchObject({ kept: [] });
      expect(heldOf(file, shape.gone)).toEqual([]);
      expect(heldOf(file, shape.kept)).toEqual(shape.kept);
      await s.harness.close();
      expect(heldOf(file, shape.gone)).toEqual([]);
      expect(heldOf(file, shape.kept)).toEqual(shape.kept);
    }, 60_000);
  }

  /** This file run again over the stage's folder, killed where `where` says once it says it stands there. */
  async function killed(at: string, where: string): Promise<void> {
    const child = Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, FORGET_BYTES_CHILD: at, FORGET_BYTES_AT: where }, stdout: "pipe", stderr: "inherit" });
    const reader = child.stdout.getReader();
    let heard = "";
    while (!heard.includes("cut") && !heard.includes("done")) {
      const { value, done } = await reader.read();
      if (done) break;
      heard += new TextDecoder().decode(value);
    }
    child.kill(9);
    await child.exited;
    expect(heard).toContain("cut");
  }

  for (const where of POINTS) {
    test(`a forget of the forked chat killed at ${where} is finished at the next open, and no word only the forgotten session held is left`, async () => {
      const shape = SHAPES[0]!;
      const { s, file } = await played(shape);
      await s.harness.close();
      await killed(dir!, where);
      await s.restart(true);
      // The next open finishes the forget before anything runs on it.
      expect(await s.harness.sessions.get(scope("sb", "b1"))).toMatchObject({ id: "sb" });
      expect(await s.harness.sessions.get(scope("s1", "t3"))).toBeUndefined();
      expect(heldOf(file, shape.gone)).toEqual([]);
      expect(heldOf(file, shape.kept)).toEqual(shape.kept);
      await s.harness.close();
      expect(heldOf(file, shape.gone)).toEqual([]);
    }, 60_000);
  }
}
