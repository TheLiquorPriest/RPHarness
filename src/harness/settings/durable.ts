// What RPH's seat on pi durable is run with (build 2's design, §5), under `durable` in a config file:
// how long a root session's database stays open with nothing at work, how many times in a row a task
// may be cut off by a crash before it ends, whether a job or a turn cut off by a restart goes on by
// itself, and how often a piece of an answer being written is stored. Bounds of the process: one
// database holds the work of many chats' agents in turn, so only the shipped and global levels set them.

import { worded } from "./entry";
import { DURABLE_WORDS } from "./durable-words";

const PROCESS = ["shipped", "global"] as const;

export const DURABLE = worded(
  {
    // Ten minutes: a scene played at its usual pace keeps its database open between turns.
    idle: { key: "durable.idleSeconds", takes: { type: "whole", least: 0 }, default: 600, orNone: true, none: "kept open while RPH runs", perConnection: false, levels: PROCESS, at: "durable.idle", ms: true },
    // pi durable's own: a task that kills the process each time it is resumed would otherwise keep the host from ever starting.
    restartLimit: { key: "durable.restartLimit", takes: { type: "whole", least: 1 }, default: 5, orNone: true, none: "no limit", perConnection: false, levels: PROCESS, at: "durable.restartLimit" },
    resumeJobs: { key: "durable.resumeJobs", takes: { type: "yesNo" }, default: true, perConnection: false, levels: PROCESS, at: "durable.resumeJobs" },
    // Off until the host can release what a turn goes on to write: the reply it streamed to is gone.
    resumeTurns: { key: "durable.resumeTurns", takes: { type: "yesNo" }, default: false, perConnection: false, levels: PROCESS, at: "durable.resumeTurns" },
    // pi durable's own pacing of what it stores of an answer and of a tool's output as they come.
    progress: { key: "durable.progressMs", takes: { type: "whole", least: 0 }, default: 100, perConnection: false, levels: PROCESS, at: "durable.progressMs" },
    // pi durable's own: about this much of an answer is what a crash may lose.
    persistWithin: { key: "durable.persistWithinMs", takes: { type: "whole", least: 0 }, default: 1000, perConnection: false, levels: PROCESS, at: "durable.persistWithinMs" },
    // A small page keeps a new database small: an empty one is about 34 KB at 1 KB a page, 120 KB at SQLite's 4 KB, and every job has one. SQLite takes powers of two from 512 to 65536.
    pageBytes: { key: "durable.pageBytes", takes: { type: "whole", least: 512, most: 65536 }, default: 1024, perConnection: false, levels: PROCESS, at: "durable.pageBytes" },
  },
  DURABLE_WORDS,
);
