// A turn's `task` batches on its session's seat (build 2's design, §2 "Jobs and batches", for a turn):
// each batch of a `task` call of the turn's agents is kept in the seat's database as it ends, in a
// record of the turn's own (`rph.turn`), until its call is answered. A run of the turn that goes on
// with one a stop, a failure or a restart cut off (`TurnRequest.resume`) is given them: a call that
// asks for the same batches again is answered with those that had ended, which are never run again,
// and the call that was cut off is answered as cut off. Any other run of the turn starts with none.
// A job keeps its batches in its task's checkpoint instead (`jobs.ts`); a turn has no task that
// outlives its run, so its record is a document of the database's own, which a stop and a restart
// both leave as it was last written. A turn with no seat keeps the same record as a file of its own
// folder (`cache/batches.json`), which its run writes as each batch ends. Its reads and writes run
// under the seat's own context (`Seat.own`): a batch's record is kept whoever stops waiting for it.
import { defineDocFamily, type JsonObject } from "@earendil-works/pi-durable";
import type { FilesPort, Log, Scope } from "../contract";
import type { Batches } from "../agents/team";
import { batchesOf, JobBatches, type StoredBatch } from "./jobs";
import type { Seat } from "./seat";

/** Each turn's batches, by its turn's id: `{ batches: StoredBatch[] }`, as JSON. */
const TURNS = defineDocFamily<JsonObject, null>({
  kind: "rph.turn",
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({ batches: [] }),
  checkpointWhen: () => true,
});

/** A turn's batches on its seat: what it was given, and what it keeps, written in order; `settled` once every write asked for so far is done. */
export interface TurnBatches {
  batches: Batches;
  settled(): Promise<void>;
}

/**
 * The batches of a turn's run on its session's seat: those a run of the turn that ended unfinished
 * kept, where this run goes on with it (`goesOn`); else none, and the record is emptied first.
 */
export async function turnBatches(seat: Seat, turn: string, goesOn: boolean, log: Log): Promise<TurnBatches> {
  const context = seat.own;
  const kept = goesOn ? batchesOf(await seat.harness.snapshot(TURNS, turn, context)) : [];
  let chain: Promise<void> = Promise.resolve();
  const write = (batches: StoredBatch[]): void => {
    chain = chain
      .then(() =>
        seat.harness.commit(async (tx) => {
          const doc = await tx.doc(TURNS, turn, null);
          doc.batches = JSON.parse(JSON.stringify(batches)) as JsonObject[];
        }, context),
      )
      .catch((error: unknown) => log.warn("A turn's batches could not be kept in its session's database; going on with the turn may run them again.", { turn, error: error instanceof Error ? error.message : String(error) }));
  };
  if (!goesOn) write([]);
  return { batches: new JobBatches(kept, { checkpoint: write }), settled: () => chain };
}

/** Where a turn with no seat keeps its batches, inside its folder. */
const BATCHES_FILE = "cache/batches.json";

/**
 * The batches of a turn's run with no seat, kept in the turn's folder (`turn`, ending in "/"): those a
 * run of the turn that ended unfinished kept, where this run goes on with it (`goesOn`); else none,
 * and a record an earlier run of the turn left is emptied first.
 */
export async function folderBatches(files: Pick<FilesPort, "read" | "write">, scope: Scope, turn: string, log: Log, goesOn: boolean): Promise<TurnBatches> {
  const path = `${turn}${BATCHES_FILE}`;
  const read = await files.read(scope, path).catch(() => undefined);
  let found: StoredBatch[] = [];
  if (read?.status === "read") {
    try {
      found = batchesOf(JSON.parse(read.text));
    } catch {
      found = [];
    }
  }
  let chain: Promise<void> = Promise.resolve();
  const failed = "A turn's batches could not be kept in its folder; going on with the turn may run them again.";
  const write = (batches: StoredBatch[]): void => {
    const text = JSON.stringify({ batches });
    chain = chain
      .then(() => files.write(scope, path, { op: "write", text }, "harness"))
      .then(
        (written) => {
          if (written.status !== "written") log.warn(failed, { path, status: written.status });
        },
        (error: unknown) => log.warn(failed, { path, error: error instanceof Error ? error.message : String(error) }),
      );
  };
  if (!goesOn && found.length > 0) write([]);
  return { batches: new JobBatches(goesOn ? found : [], { checkpoint: write }), settled: () => chain };
}
