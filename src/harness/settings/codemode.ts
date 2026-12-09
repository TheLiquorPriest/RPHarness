// The settings of code mode (4.96), under `codemode` in a config file: what one script an agent runs may hold, print,
// keep and spend, read when the script starts and kept with it, so that a script taken up after a restart runs under the
// values it began with. Each is one of Pi's code mode's values made the user's (`@earendil-works/pi-durable/codemode`,
// `@earendil-works/pi-codemode`), at Pi's own value where Pi has one.
//
// No default cuts a script's work short: it has no deadline (its time is mostly its tools' and the owner's word, which
// may be days; a stop of its turn or job ends it at once) and no budget on what it prints (the door holds what the
// model reads of its answer, and keeps the whole where the agent can read it). Its heap is bounded by default, since the
// script runs on a thread of the harness's own process and an unbounded one takes the process with it; none is a value
// it takes. Its output and store keep Pi's bounds against a runaway, past which a print or a store fails in the script.
//
// WORDS: the names and words of these settings in `codemode-words.ts` are stand-ins, to be replaced byte for byte.

import { worded } from "./entry";
import { CODEMODE_WORDS } from "./codemode-words";

export const CODEMODE = worded(
  {
    // Pi's own four, under each connection's own `throttles.atOnce`, which is the real bound on a provider.
    modelCallsAtOnce: { key: "codemode.modelCallsAtOnce", takes: { type: "whole", least: 1 }, default: 4, perConnection: false, at: "codemode.modelCallsAtOnce" },
    // None: a script's own first line may set its deadline; a stop ends it.
    scriptSeconds: { key: "codemode.scriptSeconds", takes: { type: "whole", least: 1 }, default: null, orNone: true, none: "no deadline", perConnection: false, at: "codemode.scriptMs", ms: true },
    // 256 MiB: far past glue over tool results (Pi's sandbox elsewhere gives 32 MiB), short of what endangers the process the script runs in.
    heapBytes: { key: "codemode.heapBytes", takes: { type: "whole", least: 1 }, advise: { below: 8_388_608 }, default: 268_435_456, orNone: true, none: "no bound", perConnection: false, at: "codemode.heapBytes" },
    // Pi's: past them a print in a loop fills the process's memory; the door decides what the model reads.
    outputChars: { key: "codemode.outputChars", takes: { type: "whole", least: 1 }, default: 16_777_216, perConnection: false, at: "codemode.outputChars" },
    outputItems: { key: "codemode.outputItems", takes: { type: "whole", least: 1 }, default: 100_000, perConnection: false, at: "codemode.outputItems" },
    // None: Pi's cut of an answer stays unset, as for every tool (4.84); a script's own first line may set one.
    outputTokens: { key: "codemode.outputTokens", takes: { type: "whole", least: 1 }, default: null, orNone: true, none: "no budget", perConnection: false, at: "codemode.outputTokens" },
    // None: every declaration the section lists is listed whole; a bound names the rest in one line.
    listedTokens: { key: "codemode.listedTokens", takes: { type: "whole", least: 0 }, default: null, orNone: true, none: "every one listed", perConnection: false, at: "codemode.listedTokens" },
    // Pi's: the store is kept in the session's database for every later script.
    storeValueChars: { key: "codemode.storeValueChars", takes: { type: "whole", least: 1 }, default: 262_144, perConnection: false, at: "codemode.storeValueChars" },
    storeChars: { key: "codemode.storeChars", takes: { type: "whole", least: 1 }, default: 1_048_576, perConnection: false, at: "codemode.storeChars" },
  },
  CODEMODE_WORDS,
);
