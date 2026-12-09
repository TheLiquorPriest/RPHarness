// A turn's `task` batches on its session's seat (build 2's design, §2 "Jobs and batches", for a turn):
// each batch of a `task` call of the turn's agents is kept in the seat's database as it ends, in a
// record of the turn's own (`rph.turn`), until its call is answered. A run of the turn that goes on
// with one a stop, a failure or a restart cut off (`TurnRequest.resume`) is given them: a call that
// asks for the same batches again is answered with those that had ended, which are never run again,
// and the call that was cut off is answered as cut off. Any other run of the turn starts with none.
// A job keeps its batches in its task's checkpoint instead (`jobs.ts`); a turn has no task that
// outlives its run, so its record is a document of the database's own, which a stop and a restart
// both leave as it was last written. A turn with no seat keeps the same record as a file of its own
// folder (`cache/batches.json`), which its run writes as each batch ends. Beside them, on a seat alone,
// the pictures drawn to go with the turn's reply (`rph.turn-pictures`), so that the reply of a run that
// goes on with the turn carries them. Their reads and writes run under the seat's own context
// (`Seat.own`): a turn's record is kept whoever stops waiting for it.
import { defineDocFamily, type JsonObject } from "@earendil-works/pi-durable";
import type { FilesPort, Log, Scope } from "../contract";
import type { Batches } from "../agents/team";
import { batchesOf, JobBatches, type StoredBatch } from "./jobs";
import type { Seat } from "./seat";

/** The key of a turn's records (`rph.turn`, `rph.turn-pictures`): its root session (an id with no ":") and the turn's id, which a forget of that session finds them by. */
export function turnKey(session: string, turn: string): string {
  return `${session}:${turn}`;
}

/** Each turn's batches, by `turnKey`: `{ batches: StoredBatch[] }`, as JSON. */
export const TURNS = defineDocFamily<JsonObject, null>({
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
export async function turnBatches(seat: Seat, session: string, turn: string, goesOn: boolean, log: Log): Promise<TurnBatches> {
  const context = seat.own;
  const key = turnKey(session, turn);
  const kept = goesOn ? batchesOf(await seat.harness.snapshot(TURNS, key, context)) : [];
  let chain: Promise<void> = Promise.resolve();
  const write = (batches: StoredBatch[]): void => {
    chain = chain
      .then(() =>
        seat.harness.commit(async (tx) => {
          const doc = await tx.doc(TURNS, key, null);
          doc.batches = JSON.parse(JSON.stringify(batches)) as JsonObject[];
        }, context),
      )
      .catch((error: unknown) => {
        const words = error instanceof Error ? error.message : String(error);
        if (seat.chat !== undefined) log.warn("A turn's batches could not be kept in its chat's database; going on with the turn may run them again.", { turn, chat: seat.chat, error: words });
        else log.warn("A turn's batches could not be kept in its session's database; going on with the turn may run them again.", { turn, error: words });
      });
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

/** Each turn's pictures to go with its reply (4.106), by `turnKey`: `{ pictures: { path, agent }[] }`, as JSON. */
export const PICTURES = defineDocFamily<JsonObject, null>({
  kind: "rph.turn-pictures",
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({ pictures: [] }),
  checkpointWhen: () => true,
});

/** A picture drawn to go with a turn's reply: its path in the agents' view, and the agent that drew it (whose drop takes it off). */
export interface ReplyPicture {
  path: string;
  agent: string;
}

/** A turn's pictures for its reply on its seat: those it was given, and the list kept as it changes, written in order; `settled` once every write asked for so far is done. */
export interface TurnPictures {
  pictures: ReplyPicture[];
  keep(pictures: readonly ReplyPicture[]): void;
  settled(): Promise<void>;
}

function picturesOf(kept: unknown): ReplyPicture[] {
  if (typeof kept !== "object" || kept === null || !("pictures" in kept) || !Array.isArray(kept.pictures)) return [];
  return kept.pictures.flatMap((one: unknown) => (typeof one === "object" && one !== null && "path" in one && typeof one.path === "string" && "agent" in one && typeof one.agent === "string" ? [{ path: one.path, agent: one.agent }] : []));
}

/**
 * The pictures for a turn's reply on its session's seat: those a run of the turn that ended unfinished
 * kept, where this run goes on with it (`goesOn`); else none, and the record is emptied first. Like the
 * batches, a document of the database's own, which a stop and a restart leave as it was last written.
 */
export async function turnPictures(seat: Seat, session: string, turn: string, goesOn: boolean, log: Log): Promise<TurnPictures> {
  const context = seat.own;
  const key = turnKey(session, turn);
  const kept = goesOn ? picturesOf(await seat.harness.snapshot(PICTURES, key, context)) : [];
  let chain: Promise<void> = Promise.resolve();
  const keep = (pictures: readonly ReplyPicture[]): void => {
    const copy = pictures.map(({ path, agent }) => ({ path, agent }));
    chain = chain
      .then(() =>
        seat.harness.commit(async (tx) => {
          const doc = await tx.doc(PICTURES, key, null);
          doc.pictures = copy;
        }, context),
      )
      .catch((error: unknown) => {
        const words = error instanceof Error ? error.message : String(error);
        if (seat.chat !== undefined) log.warn("A turn's pictures for its reply could not be kept in its chat's database; going on with the turn may send its reply without them.", { turn, chat: seat.chat, error: words });
        else log.warn("A turn's pictures for its reply could not be kept in its session's database; going on with the turn may send its reply without them.", { turn, error: words });
      });
  };
  if (!goesOn) keep([]);
  return { pictures: kept, keep, settled: () => chain };
}
