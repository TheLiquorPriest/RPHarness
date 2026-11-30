// Going on with a turn's run that ended unfinished (`TurnRequest.resume`, `Harness.resumable`), and a
// job that failed or was cancelled (`JobsApi.resume`), under `resume` in a config file: whether a
// turn's run that ended unfinished is kept to be gone on with, for how long, and whether one whose
// work no session database holds may be gone on with from the session file, without its thinking.
// Nothing goes on by itself: each is the host's press.

import { worded } from "./entry";
import { RESUME_WORDS } from "./resume-words";

export const RESUME = worded(
  {
    // The owner's word: a turn that ran for an hour is not thrown away for one failure; he goes on with it.
    turns: { key: "resume.turns", takes: { type: "yesNo" }, default: true, perConnection: false, at: "resume.turns" },
    // None: nothing of a run is held in memory to be gone on with, so age alone frees nothing; the session's next run, or its turn leaving the path, lets it go.
    keepHours: { key: "resume.keepHours", takes: { type: "whole", least: 1 }, default: null, orNone: true, none: "until the session's next run, or the turn leaves the path", perConnection: false, at: "resume.keepHours" },
    // A lossy hour of work is better than none: its calls, their answers and its text are as they were.
    fromRebuilt: { key: "resume.fromRebuilt", takes: { type: "yesNo" }, default: true, perConnection: false, at: "resume.fromRebuilt" },
  },
  RESUME_WORDS,
);
