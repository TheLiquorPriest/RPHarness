// A seat in memory for a test's agents (`rp-harness/testing/rig`): pi durable's memory storage, the
// seat a host with no `durable` port gives every root session, which keeps nothing past its close.
// Every agent runs on a seat's loop; a test that makes a runner itself takes one here, each loop a
// fresh conversation of its own. Closing it is the caller's.
import type { Report } from "@earendil-works/pi-durable";
import { Seat } from "../../durable/seat";
import type { LoopMaker } from "../../loop/types";

export interface MemorySeat {
  seat: Seat;
  /** A fresh conversation of its own on the seat, under `key` (one made anew each time where none is given), and its loop: give it as the runner's `loop`. */
  loop(key?: string): Promise<LoopMaker>;
  /** What pi durable reported on the seat that failed no call: a hook that threw, a task that faulted, the storage failing. */
  readonly reports: Report[];
  close(): Promise<void>;
}

/** A seat in memory, with pi durable's own pacing at the harness's defaults (`durable.progressMs`, `durable.persistWithinMs`). */
export async function memorySeat(): Promise<MemorySeat> {
  const reports: Report[] = [];
  const seat = await Seat.open({ memory: true, restartLimit: Number.POSITIVE_INFINITY, progressMs: 100, persistWithinMs: 1000, report: (report) => reports.push(report) });
  let made = 0;
  return {
    seat,
    reports,
    loop: async (key) => seat.loop(await seat.side(key ?? `rig:${++made}`), { fresh: true }, seat.own),
    close: () => seat.close(),
  };
}
