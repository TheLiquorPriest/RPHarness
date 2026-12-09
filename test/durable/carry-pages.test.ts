// The carry reads an earlier conversation a page of about `durable.carryCommitBytes` at a time,
// whatever the sizes of its entries (task 4.112, "A chat's database"): a standing session's work
// whose entries grow, each larger than the one before (as an earlier build's records of the work
// do), is read in pages that hold about the bound or a single entry, never the rest of the
// conversation at once, and carried whole. The fixture is `build-4-chat`, with invented entries of
// growing size added to its standing session's work.
import { afterEach, expect, test } from "bun:test";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Conversation, ConversationId, EntryRecord } from "@earendil-works/pi-durable";
import { Seat, type SeatOptions } from "../../src/durable/seat";
import { Seats, type SeatSettings } from "../../src/durable/seats";
import type { DurablePort, Log } from "../../src/contract";
import { CHARACTER, CHAT, USER } from "../harness/support";

const FIXTURE = join(import.meta.dir, "fixtures", "build-4-chat");
const ROOTS = ["id-53", "s1", "s2", "st-gm", "talk-1"];
const BOUND = 16_384;
const SILENT: Log = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };

const open = Seat.open.bind(Seat);
let dir: string | undefined;
afterEach(async () => {
  Seat.open = open;
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

/** The entries of the conversation `key` of the database at `file`, as a scan gives them. */
async function entriesAt(file: string, key: string): Promise<EntryRecord[]> {
  const seat = await open({ file, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
  try {
    const id = await seat.find(key, BACKGROUND_CONTEXT);
    const handle = id !== undefined ? await seat.harness.conversation(id, BACKGROUND_CONTEXT) : undefined;
    const out: EntryRecord[] = [];
    let cursor: Parameters<Conversation["entries"]>[2];
    for (;;) {
      if (handle === undefined) return out;
      const page = await handle.entries({ order: "ascending" }, 500, cursor, BACKGROUND_CONTEXT);
      out.push(...page.items);
      if (page.next === undefined) return out;
      cursor = page.next;
    }
  } finally {
    await seat.close();
  }
}

test("a standing session's work whose entries grow is read in pages of about the bound or one entry, and carried whole", async () => {
  dir = await mkdtemp(join(tmpdir(), "rph-carry-pages-"));
  await cp(FIXTURE, dir, { recursive: true });
  const chat = join(dir, "files", "chats", CHARACTER, CHAT);
  const earlier = join(chat, "sessions", "st-gm", "rph.sqlite");
  // Sixty invented entries, from a fortieth of the bound to four times it, each larger than the last.
  {
    const seat = await open({ file: earlier, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
    const id = (await seat.find("standing:gm", BACKGROUND_CONTEXT)) as ConversationId;
    for (let n = 1; n <= 60; n += 1) {
      const text = "Fixture growing entry. ".repeat(Math.round((BOUND / 40 + (n * BOUND * 4) / 60) / 23));
      await seat.harness.commit((tx) => tx.appendEntry(id, { kind: "rph.fixture", data: { n, text } }), BACKGROUND_CONTEXT);
    }
    await seat.close();
  }
  await cp(earlier, join(dir, "earlier-read.sqlite"));
  const source = await entriesAt(join(dir, "earlier-read.sqlite"), "standing:gm");
  // Each page the carry reads of its copy, by its entries' bytes.
  const pages: number[][] = [];
  Seat.open = async (options: SeatOptions) => {
    const seat = await open(options);
    if ("ownCopy" in options && options.ownCopy === true) {
      const conversation = seat.harness.conversation.bind(seat.harness);
      seat.harness.conversation = async (id, context) => {
        const handle = await conversation(id, context);
        if (handle === undefined) return undefined;
        return new Proxy(handle, {
          get(target, name) {
            if (name === "entries")
              return async (...args: Parameters<Conversation["entries"]>) => {
                const page = await target.entries(...args);
                pages.push(page.items.map((entry) => JSON.stringify(entry).length));
                return page;
              };
            const value = Reflect.get(target, name, target) as unknown;
            return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
          },
        });
      };
    }
    return seat;
  };
  const port: DurablePort = { file: async (owner) => ("chat" in owner ? join(chat, "rph.sqlite") : join(dir!, "jobs", owner.session, "rph.sqlite")), earlierSessions: async () => [], earlier: async (owner) => join(chat, "sessions", owner.session, "rph.sqlite") };
  const settings: SeatSettings = { progressMs: 100, persistWithinMs: 1000, resumeJobs: false, synchronous: "normal", carryCommitBytes: BOUND };
  const seats = new Seats(port, SILENT, settings);
  seats.roots = async (_user, at) => (at === CHAT ? ROOTS : []);
  const held = await seats.hold({ user: USER, chat: CHAT, session: "s1" }, settings);
  held.release();
  await seats.close();
  Seat.open = open;
  expect(pages.length).toBeGreaterThan(0);
  // A page holds about the bound (a record's bytes as stored differ a little from its form as read), or one entry of any size.
  for (const page of pages) if (page.length > 1) expect(page.reduce((sum, bytes) => sum + bytes, 0)).toBeLessThanOrEqual(BOUND * 1.25);
  const carried = await entriesAt(join(chat, "rph.sqlite"), "standing:gm");
  expect(carried.map((entry) => entry.kind)).toEqual(source.map((entry) => entry.kind));
  const fixture = (entries: EntryRecord[]): string[] => entries.filter((entry) => entry.kind === "rph.fixture").map((entry) => JSON.stringify(entry.data));
  expect(fixture(carried)).toHaveLength(60);
  expect(fixture(carried)).toEqual(fixture(source));
});
