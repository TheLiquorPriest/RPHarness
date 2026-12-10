// Shared read-only session types and scope helpers (task 4.90): new sessions are kept exclusively
// in Pi entries and Pi documents (`src/durable/session-record.ts`), never written to `.jsonl`
// files. The legacy types here (`CarriedFile`, `SessionPiece`, `CarriedDrift`, `Unreadable`) are
// retained for dual-form reading of earlier builds' `.jsonl` and `rph.session` records.
import type { RunScope } from "../contract";

/** A session's own scope within a run's: the user, the chat where there is one (none for a job of no chat, C-23), and the session. */
export function sessionScope(scope: RunScope, session: string): RunScope {
  return scope.chat === undefined ? { user: scope.user, session } : { user: scope.user, chat: scope.chat, session };
}

/** The file of an earlier build a session's lines were read from: its path, and its size and hash as far as the record holds its lines. */
export interface CarriedFile {
  path: string;
  bytes: number;
  hash: string;
}

/** A piece of a session's lines as an earlier build's database kept it: whole lines; and for one taken from a `.jsonl` file, that file as far as it was taken. */
export interface SessionPiece {
  lines: string;
  carried?: CarriedFile;
}

/** A carried `.jsonl` file that no longer holds what was carried from it: its size and hash now, against what was carried. Its later lines are not taken in. */
export interface CarriedDrift {
  path: string;
  carried: CarriedFile;
  bytes: number;
  hash: string;
}

/** Why an earlier build's `.jsonl` session file could not be read: a refusal/error, or lines that could not be parsed. */
export type Unreadable = { reason: string } | { lines: number[] };
