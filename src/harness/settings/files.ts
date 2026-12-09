// Whether and how RPH watches the files guidance is loaded from (Pi's watch, through the host's
// `FilesPort.watch`), under `files` in a config file: whether it watches, how long a chat's watch is
// kept after its last run, and whether a watch is kept where it can only look at the files again and
// again. Bounds of the process: one watch serves every chat of a user, so only the shipped and global
// levels set them.

import { worded } from "./entry";
import { FILES_WORDS } from "./files-words";

const PROCESS = ["shipped", "global"] as const;

export const FILES = worded(
  {
    // On: a watch tells RPH of a change as it is made, so an agent's check before each request reads nothing where nothing changed. Off, or where the host gives no watch, the files are read again before each request, as before.
    watch: { key: "files.watch", takes: { type: "yesNo" }, default: true, perConnection: false, levels: PROCESS, at: "files.watch" },
    // Ten minutes, as a session's database: a chat played at its usual pace keeps its watch between runs. Setting one costs a look at every file it covers (about 20 µs a file, 40 ms over 300 files, 110 ms over 3,000), and until it stands every check reads.
    idle: { key: "files.watchIdleSeconds", takes: { type: "whole", least: 0 }, default: 600, orNone: true, none: "None: kept while RPH runs.", perConnection: false, levels: PROCESS, at: "files.watchIdle", ms: true },
    // Off: a watch that can only poll looks at every file it covers at each interval (about a fifth of a core over 20,000 files every two seconds), more than the reads it spares.
    polling: { key: "files.watchPolling", takes: { type: "yesNo" }, default: false, perConnection: false, levels: PROCESS, at: "files.watchPolling" },
  },
  FILES_WORDS,
);
