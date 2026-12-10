// What a run's windows keep of an agent's window in files where its seat keeps nothing, and read back
// (`src/harness/window.ts`): a session gone on with inside the run that kept its window reads what was
// last kept, never a write still on its way. Every text is invented.
import { expect, test } from "bun:test";
import type { Message } from "@earendil-works/pi-ai";
import type { FilesPort, Places } from "../../src/contract";
import { Windows } from "../../src/harness/window";
import { RunTrace } from "../../src/loop";
import { FakeClock, scope, terms, TraceRecorder } from "../loop/support";

const agent = { id: "scout-1", definition: "scout" };
const LORE = "The drowned bell lies under the harbour; it rings in storms.";
const BRIEF = `Fixture brief: find out whether the supply boat came.\n\n${LORE}`;

/** The brief, with the lore in it as a thing of the window. */
function placed() {
  const brief = { role: "user", content: BRIEF, timestamp: 0 } as Message;
  const start = BRIEF.indexOf(LORE);
  return { brief, placed: { homes: [{ message: brief, part: "brief" as const }], things: [{ name: "lore:bell", kind: "lore" as const, what: { title: "The drowned bell" }, places: [{ message: brief, ranges: [[start, start + LORE.length] as [number, number]] }] }] } };
}

test("a session on a seat in memory gone on with in the run that kept its window reads what it last kept, once that write has landed", async () => {
  // Files kept in memory: each write lands only when the test lets it; each read says what it found.
  const texts = new Map<string, string>();
  const held: (() => void)[] = [];
  const reads: (string | undefined)[] = [];
  const files = {
    read: async (_scope: unknown, path: string) => {
      reads.push(texts.get(path));
      return texts.has(path) ? { status: "read", text: texts.get(path)! } : { status: "missing" };
    },
    write: (_scope: unknown, path: string, op: { text: string }) => {
      const { promise, resolve } = Promise.withResolvers<{ status: "written" }>();
      held.push(() => {
        texts.set(path, op.text);
        resolve({ status: "written" });
      });
      return promise;
    },
  } as unknown as FilesPort;
  const windows = new Windows({
    files,
    scope,
    places: async () => ({ notes: "notes/", session: "sessions/s1/", turn: "sessions/s1/turns/t1/", writable: [] }) as Places,
    guidance: { part: async () => undefined },
    trace: new RunTrace(new TraceRecorder(), scope, "run-1", new FakeClock()),
    weights: () => ({ cached: 0.1, write: 1.25 }),
    pictureTokens: () => terms.pictureTokens,
    track: () => undefined,
    log: { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined } as never,
  });
  const first = placed();
  const window = await windows.open(agent, { session: "scout-s", placed: first.placed, ratio: () => terms.charsPerToken, files: true });
  // The lore let go before the first request: kept now, its write still on its way.
  await window.start(["lore:bell"], [first.brief]);
  expect(held).toHaveLength(1);
  const again = placed();
  const reading = windows.open(agent, { session: "scout-s", placed: again.placed, ratio: () => terms.charsPerToken, again: true, files: true });
  // The write lands only once everything the open could do without it has run.
  const turned = Promise.withResolvers<void>();
  setImmediate(turned.resolve);
  await turned.promise;
  held.splice(0).forEach((land) => land());
  await reading;
  expect(reads).toHaveLength(1);
  expect(JSON.parse(reads[0] ?? "{}").things).toEqual([expect.objectContaining({ name: "lore:bell", state: "let_go" })]);
});
