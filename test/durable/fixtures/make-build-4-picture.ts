// Makes the fixture of a chat whose turn RPH 1.2.2.4.03 stopped in the middle of its lead's model
// call, the player's last message holding a picture (tag `v1.2.2.4.03-alpha`, the harness RPE's
// published build carries), kept to be gone on with. Then the same build goes on with it over a copy
// (`resume`), and what its model was sent is kept beside it (`requests.json`, each request's messages
// after the system's, by role, text and pictures): what this build must send when it goes on with it
// after its carry. It is made by that build's own code, never this checkout's. Every text and
// picture is invented.
//
// How it is made: a worktree of the tag of its own, its packages installed as locked (as
// `make-build-4-chat.ts` says), then, from this checkout, with that worktree's path:
//
//   RPH_FIXTURE_FROM=<path> bun test ./test/durable/fixtures/make-build-4-picture.ts
//
// Not a test the gate runs (its name has no `.test`).
import { expect, test } from "bun:test";
import { cp, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

/** What the maker uses of the tag's test supports (`test/harness/support.ts` of that worktree). */
interface TagSupport {
  CHAT: string;
  USER: string;
  PROMPT: { role: string; content: unknown }[];
  stageAt(dir: string, options: Record<string, unknown>): Promise<TagStage>;
  request(turn: string, extra?: Record<string, unknown>): unknown;
  gate(): { open(): void };
  WatchedSink: new () => unknown;
}

interface TagStage {
  harness: { resumable(scope: unknown): Promise<unknown>; close(): Promise<void> };
  turn(req: unknown, sink?: unknown, signal?: AbortSignal): Promise<{ outcome: { status: string } }>;
  trace: { seen(predicate: (record: { event: { kind: string } }) => boolean): Promise<void>; of(kind: string): unknown[] };
  model: { requests: { messages: { role: string; content: unknown }[] }[] };
  close(): Promise<void>;
}

/** The picture the player's message holds: an invented picture of four pixels by three, a real one, so that a build that fits pictures to its model reads it as it came. */
export const PICTURE = { type: "image", data: "iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAJklEQVR4nAXBsQ0AAAjDsCwVUgc2/s3p2ICDi4cQJ268CHXq1qsPeo0Guz8EBhsAAAAASUVORK5CYII=", mimeType: "image/png" };

/** A request's messages after the system's, each by its role, its text and its pictures. */
export function sentOf(messages: readonly { role: string; content: unknown }[]): [string, string, { data: string; mimeType: string }[]][] {
  return messages
    .filter((message) => message.role !== "system")
    .map((message) => {
      const parts = typeof message.content === "string" ? [{ type: "text", text: message.content }] : (message.content as { type: string; text?: string; data?: string; mimeType?: string }[]);
      return [message.role, parts.flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])).join("\n"), parts.flatMap((part) => (part.type === "image" ? [{ data: part.data ?? "", mimeType: part.mimeType ?? "" }] : []))];
    });
}

test("the fixture of a turn the published build stopped mid-call, a picture in its prompt, is made with what that build sends going on", async () => {
  const from = process.env.RPH_FIXTURE_FROM;
  if (from === undefined || from === "") throw new Error("RPH_FIXTURE_FROM names a worktree of tag v1.2.2.4.03-alpha, its packages installed.");
  const { CHAT, USER, PROMPT, request, stageAt, gate, WatchedSink } = (await import(join(from, "test", "harness", "support.ts"))) as unknown as TagSupport;
  const prompt = [...PROMPT.slice(0, -1), { role: "user", content: [{ type: "text", text: "I show Wren the map of the cove." }, PICTURE] }];
  const at = { user: USER, chat: CHAT, session: "s1", turn: "t1" };
  const held = gate();
  const dir = await mkdtemp(join(tmpdir(), "rph-fixture-picture-"));
  const again = await mkdtemp(join(tmpdir(), "rph-fixture-picture-again-"));
  const stopped = new AbortController();
  try {
    const s = await stageAt(dir, { durable: true, answers: [{ pieces: [{ hold: held }, { text: "Fixture: never written." }] }] });
    const halted = s.turn(request("t1", { lead: "lead", scope: at, prompt }), new WatchedSink(), stopped.signal);
    await s.trace.seen((record) => record.event.kind === "call_started");
    stopped.abort();
    expect((await halted).outcome.status).toBe("stopped");
    expect(await s.harness.resumable(at)).toBeDefined();
    await s.harness.close();
    held.open();
    const to = join(import.meta.dir, "build-4-picture");
    await rm(to, { recursive: true, force: true });
    await cp(dir, to, { recursive: true, filter: (path) => relative(dir, path) !== join("files", "defaults") });
    // The published build goes on with it, over a copy.
    await cp(dir, again, { recursive: true });
    // The stage's close removes its folder: only once both copies are made.
    await s.close();
    const g = await stageAt(again, { durable: true, answers: [{ pieces: [{ text: "<reply>Fixture: Wren traces the cove with a finger.</reply>" }] }] });
    expect((await g.turn(request("t1", { lead: "lead", scope: at, prompt, resume: {} }))).outcome.status).toBe("released");
    const requests = g.model.requests.map((one) => sentOf(one.messages));
    await g.close();
    expect(requests.flat().some(([, , pictures]) => pictures.length > 0)).toBe(true);
    await writeFile(join(to, "requests.json"), `${JSON.stringify({ requests }, null, 2)}\n`);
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
    await rm(dir, { recursive: true, force: true });
    await rm(again, { recursive: true, force: true });
  }
}, 120_000);
