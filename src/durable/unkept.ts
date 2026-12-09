// What a run tells of a session's database it could not open (a `session` record's `unkept`): the
// failure as a code and its data, never a sentence. The three failures of the open's own (the copy
// that could not be made, a reader's database below pi durable's schema, pi durable's refusal to move
// it on) carry their data; any other is `seat_unopened`, with its own words and the database's path
// where the hold had found it.
import type { SeatUnkept } from "../contract";
import { errorWords } from "../model/words";
import { failedOpen } from "./seats";
import { SeatBehind, SeatCopyFailed, SeatMigrationRefused } from "./sqlite";

export function unkeptOf(error: unknown): SeatUnkept {
  if (error instanceof SeatCopyFailed) return { code: "seat_copy_failed", path: error.path, to: error.to, cause: errorWords(error.cause) };
  if (error instanceof SeatBehind) return { code: "seat_behind", path: error.path, version: error.version, current: error.current };
  if (error instanceof SeatMigrationRefused) return { code: "seat_migration_refused", path: error.path, version: error.version, current: error.current, cause: errorWords(error.cause) };
  return { code: "seat_unopened", ...failedOpen(error), cause: errorWords(error) };
}
