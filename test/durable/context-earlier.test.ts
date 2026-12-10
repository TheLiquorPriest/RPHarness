// What the line before an agent's context moved onto Pi's (4.88) kept of it, gone on from by this
// build (`fixtures/context-earlier/`, made by `fixtures/make-context-earlier.ts`): a job's run cut off
// after it let an answer go, taken up by itself; a talk's run cut off with a message given to it that
// no request took; a standing session whose first stretch let an answer go; a lead's turn refused
// after a let-go, gone on with. Each goes on: its next requests are, message by message, the ones the
// line that wrote it sends (`fixtures/context-earlier/<scene>.requests.json`); the thing it let go is
// still its line, and comes back whole by its old name; the message nobody took is taken once; and
// nothing the earlier line wrote is changed: every entry of its databases and every kept window's
// file stays as it was. The fixture is copied out before it is opened, so the committed files are
// never written. To make the records again: `RPH_WIRE_RECORD=1 bun test test/durable/context-earlier.test.ts`.
// Every text is invented.
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Message } from "@earendil-works/pi-ai";
import type { Answer, RecordedRequest } from "../../src/testing/rig";
import { type HostToolFixture, request, said, type Stage, stageAt, textOf, USER, WatchedSink } from "../harness/support";
import { LOG, type Scene, SCENE_CONFIG, SCENE_FILES, TALK, THREAD } from "./fixtures/context-earlier-scenes";

const FIXTURES = join(import.meta.dir, "fixtures", "context-earlier");
const RECORD = process.env.RPH_WIRE_RECORD === "1";

/** The lamp's check finishes now: what was cut off in it before is ended at the open. */
const LAMP_CHECK: HostToolFixture = { tier: "read", description: "Fixture: checks the lamp.", run: async () => said("The lamp is trimmed.") };

const bringBack = (id: string, name: string): Answer => ({ pieces: [{ call: "window", args: { bring_back: [name] }, id }] });
const text = (words: string): Answer => ({ pieces: [{ text: words }] });

/** What this build's model is asked next, for each scene. */
const NEXT: Record<Scene, Answer[]> = {
  job: [bringBack("j-3", "call:j-1"), text("Fixture: lit at dusk.")],
  talk: [text("Lit since dusk, and the bell is rung.")],
  standing: [{ pieces: [{ call: "say", args: { to: "@gm", text: "Fixture words 3: is the log still kept?", wait: true }, id: "s-3" }] }, bringBack("g-4", "call:g-1"), text("Fixture ruling 3: the log is kept."), text("<reply>Fixture reply 3.</reply>")],
  halted: [bringBack("h-3", "call:h-1"), text("<reply>Fixture reply 1.</reply>")],
};

/** A request as it is recorded: each message's role and text, and the tools declared. */
interface Shown {
  messages: [string, string][];
  tools: string[];
}

function shown(request: RecordedRequest): Shown {
  return { messages: request.messages.map((message: Message) => [message.role, textOf(message)]), tools: request.tools.map((tool) => tool.name) };
}

/** What the earlier line wrote that must stay as it was: every entry of every database, by its file and id, and every kept window's file (by its path, which ends `.json`). */
async function written(dir: string): Promise<Map<string, string>> {
  const kept = new Map<string, string>();
  for (const file of new Bun.Glob("files/**/rph.sqlite").scanSync({ cwd: dir })) {
    const db = new DatabaseSync(join(dir, file));
    try {
      for (const row of db.prepare("SELECT id, record FROM entries ORDER BY id").all() as { id: number; record: string }[]) kept.set(`${file}#${row.id}`, row.record);
    } finally {
      db.close();
    }
  }
  for (const file of new Bun.Glob("files/**/cache/window/*.json").scanSync({ cwd: dir })) kept.set(file, await readFile(join(dir, file), "utf8"));
  return kept;
}

let dir: string | undefined;
afterEach(async () => {
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

/** What going on from a scene left: what the earlier line wrote, before and after, and the requests this build's model was asked. */
interface GoneOn {
  before: Map<string, string>;
  after: Map<string, string>;
  requests: Shown[];
}

/** Goes on from a scene's fixture with this build, as `play` goes on. */
async function goneOn(scene: Scene, play: (s: Stage) => Promise<void>): Promise<GoneOn> {
  dir = await mkdtemp(join(tmpdir(), `rph-context-earlier-${scene}-`));
  await cp(join(FIXTURES, scene), dir, { recursive: true });
  const before = await written(dir);
  const s = await stageAt(dir, { durable: true, config: SCENE_CONFIG, files: SCENE_FILES, tools: { lamp_check: LAMP_CHECK }, answers: NEXT[scene] });
  try {
    await play(s);
    await s.harness.close();
    return { before, after: await written(dir), requests: s.model.requests.map(shown) };
  } finally {
    await s.harness.close();
    await s.host.close();
  }
}

/** Holds the requests to the scene's record, message by message; writes it instead where the record is asked for. */
async function heldToRecord(scene: Scene, requests: readonly Shown[]): Promise<void> {
  const file = join(FIXTURES, `${scene}.requests.json`);
  if (RECORD) {
    await mkdir(FIXTURES, { recursive: true });
    await writeFile(file, `${JSON.stringify(requests, null, 2)}\n`, "utf8");
  }
  expect(existsSync(file)).toBe(true);
  expect(requests).toEqual(JSON.parse(await readFile(file, "utf8")) as Shown[]);
}

/** Every entry the earlier line wrote is there as it was (`files`: and every kept window's file). */
function unchanged(before: Map<string, string>, after: Map<string, string>, files = false): void {
  const kept = [...before].filter(([key]) => files || !key.endsWith(".json"));
  expect(kept.length).toBeGreaterThan(0);
  for (const [key, value] of kept) expect({ key, value: after.get(key) }).toEqual({ key, value });
}

/** How many times `words` stand in a request. */
function times(request: Shown | undefined, words: string): number {
  return (request?.messages ?? []).map(([, text]) => text).join("\n").split(words).length - 1;
}

test("a job's run an earlier line cut off after a let-go is taken up: its answer is still its line, comes back whole by its old name, and nothing the earlier line wrote changes", async () => {
  const { before, after, requests } = await goneOn("job", async (s) => {
    // This build's first call for the user finds the job its database holds under way, and it goes on by itself.
    await s.harness.jobs.list({ user: USER });
    await s.trace.seen(() => s.trace.of("job").some((record) => record.event.job.state === "done"));
  });
  expect(times(requests[0], LOG)).toBe(0);
  expect(times(requests[1], LOG)).toBe(1);
  unchanged(before, after);
  await heldToRecord("job", requests);
});

test("a talk's run an earlier line cut off, with a message given that no request took: the next message's run takes it once, first", async () => {
  const { before, after, requests } = await goneOn("talk", async (s) => {
    const sink = new WatchedSink();
    await s.harness.talk!(THREAD, "talker", TALK.next, sink);
    expect(sink.text).toBe("Lit since dusk, and the bell is rung.");
  });
  expect(requests).toHaveLength(1);
  expect(times(requests[0], TALK.given)).toBe(1);
  expect(times(requests[0], TALK.next)).toBe(1);
  unchanged(before, after);
  await heldToRecord("talk", requests);
});

test("a standing session an earlier line kept, whose first stretch let an answer go: the next stretch lays the line, and brings the answer back whole by its old name", async () => {
  const { before, after, requests } = await goneOn("standing", async (s) => {
    const { outcome } = await s.turn(request("t3", { lead: "chief", parent: "t2" }));
    expect(outcome.status).toBe("released");
  });
  // The chief's call, the GM's stretch (its line, then the answer back), the chief's reply.
  expect(times(requests[1], LOG)).toBe(0);
  expect(times(requests[2], LOG)).toBe(1);
  unchanged(before, after);
  await heldToRecord("standing", requests);
});

/** Goes on with the halted scene's turn. */
function haltedGoneOn(): Promise<GoneOn> {
  return goneOn("halted", async (s) => {
    const { outcome } = await s.turn(request("t1", { lead: "keeper", resume: {} }));
    expect(outcome.status).toBe("released");
  });
}

test("a lead's turn an earlier line ended refused after a let-go is gone on with: the answer is still its line and comes back whole by its old name, from the kept window's file", async () => {
  const { before, after, requests } = await haltedGoneOn();
  expect(times(requests[0], LOG)).toBe(0);
  expect(times(requests[1], LOG)).toBe(1);
  expect([...before.keys()].some((key) => key.endsWith("cache/window/s1.json"))).toBe(true);
  unchanged(before, after);
  await heldToRecord("halted", requests);
});

// The line as it is writes a kept window's file again as the window goes on; this build reads an earlier one and writes it never (4.88, its commit 8, "the earlier build carried", turns this plain).
test.failing("a kept window's file an earlier line wrote stays as it was when its turn is gone on with", async () => {
  const { before, after } = await haltedGoneOn();
  unchanged(before, after, true);
});
