// A seat in memory for a test's agents (`rp-harness/testing/rig`): pi durable's memory storage, the
// seat a host with no `durable` port gives every root session, which keeps nothing past its close.
// Every agent runs on a seat's work; a test that makes a runner itself takes one here, each a fresh
// conversation of its own, on the test's clock where it gives one. Closing it is the caller's.
import type { Report } from "@earendil-works/pi-durable";
import { Seat } from "../../durable/seat";
import { DEFAULT_SETTINGS } from "../../harness/settings";
import type { LoopClock, WorkMaker } from "../../loop/types";

export interface MemorySeat {
  seat: Seat;
  /** A fresh conversation of its own on the seat, under `key` (one made anew each time where none is given), and its work: give it as the runner's `loop`. */
  loop(key?: string): Promise<WorkMaker>;
  /** What pi durable reported on the seat that failed no call: a hook that threw, a task that faulted, the storage failing. */
  readonly reports: Report[];
  close(): Promise<void>;
}

/** How a test's seat is opened: the clock Pi runs on (the test's, so that its waits are the test's), and pi durable's own pacing, where the test sets its own. */
export interface MemorySeatOptions {
  /** The clock Pi is opened with, which its waits and wakes run on (`SeatOptions.clock`). Absent: Pi's own. */
  clock?: LoopClock;
  /** `durable.progressMs`; absent: the harness's default. */
  progressMs?: number;
  /** `durable.persistWithinMs`; absent: the harness's default. */
  persistWithinMs?: number;
}

/** A seat in memory, with pi durable's own pacing at the harness's defaults (`durable.progressMs`, `durable.persistWithinMs`) unless the test sets its own. */
export async function memorySeat(options: MemorySeatOptions = {}): Promise<MemorySeat> {
  const reports: Report[] = [];
  const seat = await Seat.open({ memory: true, restartLimit: Number.POSITIVE_INFINITY, progressMs: options.progressMs ?? DEFAULT_SETTINGS.durable.progressMs, persistWithinMs: options.persistWithinMs ?? DEFAULT_SETTINGS.durable.persistWithinMs, ...(options.clock !== undefined ? { clock: options.clock } : {}), report: (report) => reports.push(report) });
  let made = 0;
  return {
    seat,
    reports,
    loop: async (key) => seat.loop(await seat.side(key ?? `rig:${++made}`), { fresh: true }, seat.own),
    close: () => seat.close(),
  };
}
