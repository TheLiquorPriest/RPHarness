// A turn's records on its session's seat: the pictures drawn to go with the turn's reply
// (`rph.turn-pictures`), so that the reply of a run that goes on with the turn carries them. Their
// reads and writes run under the seat's own context (`Seat.own`): a turn's record is kept whoever
// stops waiting for it.
import { defineDocFamily, type JsonObject } from "@earendil-works/pi-durable";
import type { Log } from "../contract";
import type { Seat } from "./seat";

/** The key of a turn's records (`rph.turn-pictures`): its root session (an id with no ":") and the turn's id, which a forget of that session finds them by. */
export function turnKey(session: string, turn: string): string {
  return `${session}:${turn}`;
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
