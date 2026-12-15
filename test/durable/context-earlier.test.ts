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
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { ResetEntry } from "@earendil-works/pi-durable";
import { CARRIED_WORK } from "../../src/durable/carried-work";
import { Seat } from "../../src/durable/seat";
import { STRETCH } from "../../src/durable/standing";
import { entriesOf, INPUT, VIEW } from "../../src/durable/view";
import { SHIPPED_GUIDANCE } from "../../src/helpers";
import type { Answer, RecordedRequest } from "../../src/testing/rig";
import { type HostToolFixture, request, said, type Stage, stageAt, textOf, USER, WatchedSink } from "../harness/support";
import { LOG, REFUSED, type Scene, SCENE_CONFIG, SCENE_FILES, TALK, THREAD } from "./fixtures/context-earlier-scenes";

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
  // Only the recorded talk used the unfinished line from 356e7520.
  const shipped: Record<string, string> = {};
  if (scene === "talk") {
    const tools = await readFile(join(SHIPPED_GUIDANCE, ".prompts/tool-notices.md"), "utf8");
    shipped[".prompts/tool-notices.md"] = tools.replace(/^unfinished: .*$/m, "unfinished: {{tool}} was stopped before it finished. It may have done its work, or not.");
  }
  const s = await stageAt(dir, { durable: true, shipped, config: SCENE_CONFIG, files: SCENE_FILES, tools: { lamp_check: LAMP_CHECK }, answers: NEXT[scene] });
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

// This build reads a kept window's file an earlier line wrote, and writes it never: what the window keeps is in the conversation's record.
test("a kept window's file an earlier line wrote stays as it was when its turn is gone on with", async () => {
  const { before, after } = await haltedGoneOn();
  unchanged(before, after, true);
});

/** Counts how many `rph.carried-work` entries a conversation holds in the chat's database. */
async function carriedEntries(baseDir: string, key: string) {
  const dbFile = join(baseDir, "files", "chats", "wren-hale", "lighthouse", "rph.sqlite");
  const seat = await Seat.open({ file: dbFile, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
  try {
    const id = await seat.find(key, BACKGROUND_CONTEXT);
    expect(id).toBeDefined();
    const handle = await seat.harness.conversation(id!, BACKGROUND_CONTEXT);
    return await entriesOf(handle!, BACKGROUND_CONTEXT);
  } finally {
    await seat.close();
  }
}

test("an earlier-build halted lead in the chat's database carries once under rph.carried-work and resumes cleanly across retries", async () => {
  dir = await mkdtemp(join(tmpdir(), "rph-context-earlier-halted-lead-"));
  const readLog: Answer = { pieces: [{ call: "file_read", args: { path: "persistent-workspace/log.md" }, id: "hl-1" }] };
  // First turn: read the log, then fail on refusal so the turn is halted.
  const s1 = await stageAt(dir, { durable: true, config: SCENE_CONFIG, files: SCENE_FILES, answers: [readLog, REFUSED] });
  try {
    const { outcome } = await s1.turn(request("t1", { lead: "keeper" }));
    expect(outcome.status).toBe("failed");
    await s1.harness.close();
  } finally {
    await s1.harness.close();
    await s1.host.close();
  }

  // Place an earlier-build `rph.view` head on the lead's conversation, as a pre-4.88 build left it.
  const dbFile = join(dir, "files", "chats", "wren-hale", "lighthouse", "rph.sqlite");
  const seat = await Seat.open({ file: dbFile, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
  try {
    const id = await seat.find("s1", BACKGROUND_CONTEXT);
    expect(id).toBeDefined();
    const handle = await seat.harness.conversation(id!, BACKGROUND_CONTEXT);
    const existing = await entriesOf(handle!, BACKGROUND_CONTEXT);
    const assistant = existing.find((entry) => entry.kind === "pi.assistant" && entry.model?.[0]?.role === "assistant" && entry.model[0].stopReason === "toolUse");
    const result = existing.find((entry) => entry.kind === "pi.tool-result");
    expect(assistant).toBeDefined();
    expect(result).toBeDefined();
    await handle!.commit(async (tx) => {
      await tx.appendEntry(handle!.id, { kind: ResetEntry.kind, head: "self" });
      await tx.appendEntry(handle!.id, { kind: VIEW, data: { items: [{ e: assistant!.id, i: 0 }, { e: result!.id, i: 0 }] } });
    }, BACKGROUND_CONTEXT);
  } finally {
    await seat.close();
  }

  // First resume fails again on refusal (carrying once); second resume releases the reply (no second carry).
  const s2 = await stageAt(dir, { durable: true, config: SCENE_CONFIG, files: SCENE_FILES, answers: [REFUSED, text("<reply>Fixture resumed lead reply.</reply>")] });
  try {
    const first = await s2.turn(request("t1", { lead: "keeper", resume: {} }));
    expect(first.outcome.status).toBe("failed");
    const second = await s2.turn(request("t1", { lead: "keeper", resume: {} }));
    expect(second.outcome.status).toBe("released");
    expect(times(shown(s2.model.requests[0]!), LOG)).toBe(1);
    expect(times(shown(s2.model.requests[1]!), LOG)).toBe(1);
    await s2.harness.close();
  } finally {
    await s2.harness.close();
    await s2.host.close();
  }

  const entries = await carriedEntries(dir, "s1");
  const carried = entries.filter((entry) => entry.kind === CARRIED_WORK);
  expect(carried).toHaveLength(1);
  const reset = entries.findLast((entry) => entry.kind === ResetEntry.kind && entry.id < carried[0]!.id);
  expect(reset?.head).toBe(reset?.id);
  const copiedAnswer = carried[0]!.model?.find((message): message is AssistantMessage => message.role === "assistant");
  expect(copiedAnswer?.usage.input).toBe(0);
});

test("an earlier-build standing stretch cut in a tool call carries once under rph.carried-work, words the cut call as unfinished, and resumes cleanly", async () => {
  dir = await mkdtemp(join(tmpdir(), "rph-context-earlier-standing-cut-"));
  const files: Record<string, string> = {
    ...SCENE_FILES,
    ".agents/gm.md": "---\nname: gm\ndescription: Fixture keeper of the harbour's log.\nmodel: default\nstanding: true\ntools: [window, lamp_check]\n---\nFixture GM: rule on what you are asked.\n",
  };
  // Play turn 1 so the standing session `gm` exists with one stretch, then replace its stretch with an earlier-build stretch cut mid-tool-call.
  const s1 = await stageAt(dir, {
    durable: true,
    config: SCENE_CONFIG,
    files,
    tools: { lamp_check: LAMP_CHECK },
    answers: [
      { pieces: [{ call: "say", args: { to: "@gm", text: "Fixture words 1: check the lamp.", wait: true }, id: "sc-1" }] },
      text("Fixture ruling 1."),
      text("<reply>Fixture reply 1.</reply>"),
    ],
  });
  try {
    const { outcome } = await s1.turn(request("t1", { lead: "chief" }));
    expect(outcome.status).toBe("released");
    await s1.harness.close();
  } finally {
    await s1.harness.close();
    await s1.host.close();
  }

  const dbFile = join(dir, "files", "chats", "wren-hale", "lighthouse", "rph.sqlite");
  const seat = await Seat.open({ file: dbFile, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
  try {
    const key = "standing:gm";
    const id = await seat.find(key, BACKGROUND_CONTEXT);
    expect(id).toBeDefined();
    const handle = await seat.harness.conversation(id!, BACKGROUND_CONTEXT);
    const stretchIds = await seat.keysOf(STRETCH.definition.kind);
    expect(stretchIds).toHaveLength(1);
    const stretchId = stretchIds[0]!;
    const cutCall: AssistantMessage = {
      role: "assistant",
      content: [{ type: "toolCall", id: "cut-lamp-1", name: "lamp_check", arguments: {} }],
      api: "rig",
      provider: "rig",
      model: "scripted",
      usage: { input: 500, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 510, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: "toolUse",
      timestamp: 10,
    };
    const stretchInput: Message = { role: "user", content: "Fixture words 1: check the lamp.", timestamp: 5 };
    await handle!.commit(async (tx) => {
      const head = await tx.appendEntry(handle!.id, { kind: ResetEntry.kind, head: "self" });
      await tx.appendEntry(handle!.id, { kind: VIEW, data: { items: [], fresh: true } });
      await tx.appendEntry(handle!.id, { kind: INPUT, model: [stretchInput] });
      const asked = await tx.appendEntry(handle!.id, { kind: "pi.assistant", model: [cutCall] });
      const doc = await tx.doc(STRETCH, stretchId, {});
      doc.from = head.id;
      doc.last = asked.id;
      doc.status = "cut";
    }, BACKGROUND_CONTEXT);
  } finally {
    await seat.close();
  }

  // Two subsequent turns wake `gm`: the first carries the cut stretch once under `rph.carried-work`, the second goes on without carrying again.
  const s2 = await stageAt(dir, {
    durable: true,
    config: SCENE_CONFIG,
    files,
    tools: { lamp_check: LAMP_CHECK },
    answers: [
      { pieces: [{ call: "say", args: { to: "@gm", text: "Fixture words 2: did the check finish?", wait: true }, id: "sc-2" }] },
      text("Fixture ruling 2: checked."),
      text("<reply>Fixture reply 2.</reply>"),
      { pieces: [{ call: "say", args: { to: "@gm", text: "Fixture words 3: still steady?", wait: true }, id: "sc-3" }] },
      text("Fixture ruling 3: steady."),
      text("<reply>Fixture reply 3.</reply>"),
    ],
  });
  try {
    const t2 = await s2.turn(request("t2", { lead: "chief", parent: "t1" }));
    expect(t2.outcome.status).toBe("released");
    const t3 = await s2.turn(request("t3", { lead: "chief", parent: "t2" }));
    expect(t3.outcome.status).toBe("released");
    // Request 1 is `gm`'s stretch in t2: carries stretch 1's cut call with the runner's `unfinished` wording (never Pi's missing-result text).
    const gmStretch2 = shown(s2.model.requests[1]!);
    const gmText2 = gmStretch2.messages.map(([, content]) => content).join("\n");
    expect(gmText2).toContain("Fixture words 1: check the lamp.");
    expect(times(gmStretch2, "lamp_check was stopped before it finished. Its effects may have outlasted the interruption. Check what changed and use any result already recorded. Repeat a change only if you can verify that it never took effect. If you cannot tell, leave that change pending and say what remains uncertain.")).toBe(1);
    expect(gmText2).not.toContain("Tool result unavailable");
    await s2.harness.close();
  } finally {
    await s2.harness.close();
    await s2.host.close();
  }

  const entries = await carriedEntries(dir, "standing:gm");
  const carried = entries.filter((entry) => entry.kind === CARRIED_WORK);
  expect(carried).toHaveLength(1);
  const reset = entries.findLast((entry) => entry.kind === ResetEntry.kind && entry.id < carried[0]!.id);
  expect(reset?.head).toBe(reset?.id);
  const copiedAnswer = carried[0]!.model?.find((message): message is AssistantMessage => message.role === "assistant");
  expect(copiedAnswer?.usage.input).toBe(0);
});
