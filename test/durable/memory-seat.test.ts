// A seat where the host gives no `durable` port is in memory, on pi durable's memory storage: it is
// not kept past `close()`, two holds of one root session share it, it stays alive across turns of
// one harness instance so sessions survive between turns in memory, and `close()` drops it with
// nothing kept on disk or to copy. Every text is invented.
import { expect, test } from "bun:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Log } from "../../src/contract";
import { Seats, type SeatSettings } from "../../src/durable/seats";
import { entriesOf } from "../../src/durable/view";

const quiet = (): void => undefined;
const LOG: Log = { debug: quiet, info: quiet, warn: quiet, error: quiet };
const SETTINGS: SeatSettings = { progressMs: 100, persistWithinMs: 1000, resumeJobs: false, synchronous: "normal" };
const OWNER = { user: "user-a", chat: "chat-a", session: "s1" };

test("a seat with no port is in memory, shared across turns until close, gone after close, and has nothing to copy", async () => {
  const seats = new Seats(undefined, LOG, SETTINGS);
  expect(seats.kept).toBe(false);
  const one = await seats.hold(OWNER, SETTINGS);
  const two = await seats.hold(OWNER, SETTINGS);
  expect(one.seat).toBe(two.seat);
  expect(one.seat.kept).toBe(false);
  const conversation = (await one.seat.harness.conversation(await one.seat.conversation("notes", BACKGROUND_CONTEXT), BACKGROUND_CONTEXT))!;
  await (await conversation.submit({ type: "write", entry: { kind: "rph.fixture", data: { text: "Fixture: the tide turned." } } }, BACKGROUND_CONTEXT)).status(BACKGROUND_CONTEXT);
  one.release();
  expect(seats.inMemory).toBe(1);
  two.release();
  // Kept in memory across turns of one harness instance until close.
  expect(seats.inMemory).toBe(1);
  expect(seats.size).toBe(0);
  expect(await seats.stored(OWNER)).toBe(true);

  const same = await seats.hold(OWNER, SETTINGS);
  expect(same.seat).toBe(one.seat);
  const notes = (await same.seat.harness.conversation((await same.seat.find("notes", BACKGROUND_CONTEXT))!, BACKGROUND_CONTEXT))!;
  expect((await entriesOf(notes, BACKGROUND_CONTEXT)).filter((entry) => entry.kind === "rph.fixture")).toHaveLength(1);
  expect(await seats.copy(OWNER, "never.sqlite")).toEqual({ copied: false, reason: "none" });
  same.release();
  await seats.close();
  expect(seats.inMemory).toBe(0);
  expect(await seats.stored(OWNER)).toBe(false);
});
