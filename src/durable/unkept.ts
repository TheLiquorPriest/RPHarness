// What a run tells of a session's database it could not open (a `session` record's `unkept`): the
// failure as a code and its data, never a sentence. The three failures of the open's own (the copy
// that could not be made, a reader's database below pi durable's schema, pi durable's refusal to move
// it on) carry their data; any other is `seat_unopened`, with its own words and the database's path
// where the hold had found it. And where a run fails for one of the three, the reason a user reads:
// its line of `.prompts/tool-notices.md`, filled with its data, or its code alone where the line is
// gone.
import type { SeatUnkept } from "../contract";
import { errorWords } from "../model/words";
import type { Words } from "../tools/kit";
import { SeatCarryPending } from "./carry";
import { failedOpen } from "./seats";
import { SeatBehind, SeatCopyFailed, SeatHeld, SeatMigrationRefused } from "./sqlite";

export function unkeptOf(error: unknown): SeatUnkept {
  if (error instanceof SeatCopyFailed) return { code: "seat_copy_failed", path: error.path, to: error.to, cause: errorWords(error.cause) };
  if (error instanceof SeatBehind) return { code: "seat_behind", path: error.path, version: error.version, current: error.current };
  if (error instanceof SeatMigrationRefused) return { code: "seat_migration_refused", path: error.path, version: error.version, current: error.current, cause: errorWords(error.cause) };
  if (error instanceof SeatCarryPending) return { code: "seat_carry_pending", path: error.path };
  if (error instanceof SeatHeld) return { code: "seat_held", path: error.path };
  return { code: "seat_unopened", ...failedOpen(error), cause: errorWords(error) };
}

/** Why a run failed, for a user, where it failed for one of the three: its line (`session_copy_failed`, `session_behind`, `session_refused`), else its code; none for any other failure. */
export function seatFailureWords(error: unknown, words: Words): string | undefined {
  if (error instanceof SeatCopyFailed) return words("session_copy_failed", { path: error.path, cause: errorWords(error.cause) }) ?? error.code;
  if (error instanceof SeatBehind) return words("session_behind", { path: error.path, version: error.version, current: error.current }) ?? error.code;
  if (error instanceof SeatMigrationRefused) return words("session_refused", { path: error.path, cause: errorWords(error.cause) }) ?? error.code;
  return undefined;
}
