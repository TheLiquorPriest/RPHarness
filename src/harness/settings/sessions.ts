// What a session keeps from turn to turn (§11), under `sessions` in a config file: the scratch files its cache keeps as they stand (R-111, D-155).

import { worded } from "./entry";
import { SESSIONS_WORDS } from "./sessions-words";

export const SESSIONS = worded(
  {
    // The scene sheet, which the shipped sandbox skill and the GM's definition name.
    carried: { key: "sessions.carried", takes: { type: "texts" }, default: ["scratch/scene.md"], perConnection: false, at: "sessions.carried" },
    // Sessions whose file the harness keeps read in memory between their turns, the one used least recently let go first; 0 reads each turn's file afresh.
    held: { key: "sessions.held", takes: { type: "whole", least: 0 }, default: 8, perConnection: false, at: "sessions.held" },
    // Sessions in one page of the Sessions page's list when the page asks for no number.
    page: { key: "sessions.page", takes: { type: "whole", least: 1 }, default: 50, perConnection: false, at: "sessions.page" },
    // A few lines: enough to tell what a call gave, with the file that holds the rest named beside it. None carries each answer whole.
    carriedResult: { key: "sessions.carriedResultTokens", takes: { type: "whole", least: 0 }, default: 300, orNone: true, none: "each answer whole", perConnection: false, at: "sessions.carriedResult" },
    // Mebibytes of session lines held in memory, every session's, while their files cannot be written (a full disk, a folder taken away, a host that refuses); past them, a turn or a job whose own file cannot be written stops and ends failed, and what is held stays held. A bound of the process, so a chat's own file does not set it.
    unwrittenMost: { key: "sessions.maxUnwrittenMiB", takes: { type: "whole", least: 1 }, default: 64, perConnection: false, levels: ["shipped", "global"], at: "sessions.unwrittenMost" },
    // Share of a lead's new opening block and declared tools that may change before the next turn remakes the opening afresh rather than keeping the cached start and sending changed parts as updates after the briefing. 0 remakes on every change; none remakes only on Apply now.
    openingChangedShare: { key: "sessions.openingChangedShare", takes: { type: "number", least: 0 }, default: 0.25, orNone: true, none: "only at Apply now", perConnection: false, at: "sessions.openingChangedShare" },
  },
  SESSIONS_WORDS,
);
