// What RPH's seat on pi durable is run with (build 2's design, §5), under `durable` in a config file:
// how long a root session's database stays open with nothing at work, how many times in a row a task
// may be cut off by a crash before it ends, whether a job cut off by a restart goes on by itself, how
// often a piece of an answer being written is stored, and SQLite's own pacing and safety. Bounds of
// the process: one database holds the work of many chats' agents in turn, so only the shipped and
// global levels set them. A turn's run a restart cut off is ended when its database is opened again,
// and the turn is kept to be gone on with at the user's press where `resume.turns` is on.

import { worded } from "./entry";
import { DURABLE_WORDS } from "./durable-words";

const PROCESS = ["shipped", "global"] as const;

export const DURABLE = worded(
  {
    // Ten minutes: a scene played at its usual pace keeps its database open between turns.
    idle: { key: "durable.idleSeconds", takes: { type: "whole", least: 0 }, default: 600, orNone: true, none: "kept open while RPH runs", perConnection: false, levels: PROCESS, at: "durable.idle", ms: true },
    contextRetention: { key: "durable.contextRetentionMs", takes: { type: "whole", least: 0 }, default: 0, perConnection: false, levels: PROCESS, at: "durable.contextRetentionMs" },
    contextBytes: { key: "durable.contextBytes", takes: { type: "whole", least: 1 }, default: 33554432, perConnection: false, levels: PROCESS, at: "durable.contextBytes" },
    contextReads: { key: "durable.contextReads", takes: { type: "whole", least: 1 }, default: 2, perConnection: false, levels: PROCESS, at: "durable.contextReads" },
    // A task interrupted repeatedly during startup must not prevent the next start.
    restartLimit: { key: "durable.restartLimit", takes: { type: "whole", least: 1 }, default: 5, orNone: true, none: "no limit", perConnection: false, levels: PROCESS, at: "durable.restartLimit" },
    // A read or a write of a database takes milliseconds; ten seconds is long past any that is only slow, and a close of the application should not wait longer on one.
    closeStep: { key: "durable.closeStepSeconds", takes: { type: "whole", least: 1 }, default: 10, perConnection: false, levels: PROCESS, at: "durable.closeStepMs", ms: true },
    resumeJobs: { key: "durable.resumeJobs", takes: { type: "yesNo" }, default: true, perConnection: false, levels: PROCESS, at: "durable.resumeJobs" },
    // `normal`, as SQLite's own WAL advice: a crash of the process loses nothing committed; a power loss or a crash of the machine may lose the last commits. `full` loses none of them, and every commit waits on the disk.
    synchronous: { key: "durable.synchronous", takes: { type: "oneOf", values: ["normal", "full"] }, default: "normal", perConnection: false, levels: PROCESS, at: "durable.synchronous" },
    // One process holds each database alone, so a statement waits only on its own process's work.
    busyTimeout: { key: "durable.busyTimeoutMs", takes: { type: "whole", least: 0 }, default: 5000, orNone: true, none: "no limit", perConnection: false, levels: PROCESS, at: "durable.busyTimeout" },
    // A process that reads a database alone (a host that opens it to read) holds it whole from its open to its close, and lets it go as soon as its read is done: measured on invented chats' databases of 3 and 92 MB, a read of a session's lines held it about 1 ms (at most 9 ms alone, 40 ms beside a writer); a writer's open beside a reader looking back to back got the database within 90 ms every time, where without a wait it was refused 37 times in 40.
    readerWait: { key: "durable.readerWaitMs", takes: { type: "whole", least: 0 }, default: 2000, perConnection: false, levels: PROCESS, at: "durable.heldWaitMs" },
    // SQLite's own: a larger WAL makes fewer, longer folds into the file and a larger file beside it between them.
    checkpointPages: { key: "durable.checkpointPages", takes: { type: "whole", least: 1 }, default: 1000, orNone: true, none: "only at close", perConnection: false, levels: PROCESS, at: "durable.checkpointPages" },
    // pi durable's own pacing of what it stores of an answer and of a tool's output as they come.
    progress: { key: "durable.progressMs", takes: { type: "whole", least: 0 }, default: 100, perConnection: false, levels: PROCESS, at: "durable.progressMs" },
    // pi durable's own: about this much of an answer is what a crash may lose.
    persistWithin: { key: "durable.persistWithinMs", takes: { type: "whole", least: 0 }, default: 1000, perConnection: false, levels: PROCESS, at: "durable.persistWithinMs" },
    // A chat's database grows with its chat: measured on invented chats of two shapes (a long chat whose lead keeps its whole prompt each turn, and sixty-four agents' sessions of two hundred turns), at 16 KB a page a forget with its vacuum, the copy a branch begins as and each turn's commit were the fastest of 1, 4, 8 and 16 KB, for a file 7 to 10 % larger than at 1 KB. SQLite takes powers of two from 512 to 65536.
    pageBytes: { key: "durable.pageBytes", takes: { type: "whole", least: 512, most: 65536 }, default: 16384, perConnection: false, levels: PROCESS, at: "durable.pageBytes" },
    // The carry of an earlier build's databases into a chat's holds about a commit's worth of records in memory at a time, and the process some times that, whatever the database's size: measured on invented earlier databases of one root whose records are large (answers of a quarter of a megabyte), at 1 MiB roots of 10 MB, 100 MB and 1 GB peaked at about 80, 130 and 210 MB; the 1 GB root at a quarter of a MiB at 160 MB and a third slower, at 4 MiB at 400 MB and at 16 MiB at 590 MB, barely faster.
    carryCommit: { key: "durable.carryCommitBytes", takes: { type: "whole", least: 0 }, default: 1048576, perConnection: false, levels: PROCESS, at: "durable.carryCommitBytes" },
    // What a carry reads and writes it leaves behind as garbage the collector is not prompted to take while the carry runs (nothing of it is kept): given back once the process has grown by this much since the carry began or since the last time. One collection at 64 MiB on the largest real chat (142 MB) was ruled the better trade than five at 16 MiB (100 MB).
    carryRoom: { key: "durable.carryRoomBytes", takes: { type: "whole", least: 1048576 }, default: 67108864, perConnection: false, levels: PROCESS, at: "durable.carryRoomBytes" },
    // A database of no chat (a job's or a talk's own) mostly holds little: empty, it measured about 35 KB at 1 KB a page and 464 KB at 16 KB.
    ownPageBytes: { key: "durable.ownPageBytes", takes: { type: "whole", least: 512, most: 65536 }, default: 1024, perConnection: false, levels: PROCESS, at: "durable.ownPageBytes" },
    // Pi's telemetry kept beside each database where the host keeps none (chord's recorder): a week, chord's own, is about 15 MB at a hundred turns a day.
    telemetryDays: { key: "telemetry.keepDays", takes: { type: "whole", least: 0 }, advise: { above: 30 }, default: 7, perConnection: false, levels: PROCESS, at: "durable.telemetry.keepDays" },
    // chord's own bound on what waits to be stored: an ordinary turn makes about 34 records, stored once a second.
    telemetryQueue: { key: "telemetry.queuedSpans", takes: { type: "whole", least: 1 }, advise: { below: 100 }, default: 10_000, perConnection: false, levels: PROCESS, at: "durable.telemetry.queuedSpans" },
    // A host's context opens a span at once; ten seconds is long past any that is only slow.
    telemetryWait: { key: "telemetry.sinkWaitSeconds", takes: { type: "whole", least: 1 }, default: 10, perConnection: false, levels: PROCESS, at: "durable.telemetry.sinkWaitMs", ms: true },
  },
  DURABLE_WORDS,
);
