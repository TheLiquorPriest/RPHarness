// When a session's earlier turns are summarized (§11), under `compaction` in a config file: the tokens
// kept free for the answer, how many of the newest turns are kept as they were, the tokens of carried
// records past which the records mode folds them into the summary, and the model calls the lead makes
// in its call at the moment before a compaction.

import { worded } from "./entry";
import { COMPACTION_WORDS } from "./compaction-words";

export const COMPACTION = worded(
  {
    // Appendix D.1: the reserve pi's coding agent keeps (16,384 tokens), the newest 3 turns kept as they
    // are, and records folded once they pass 6,000 tokens. §11: the lead gets one call with the rule's
    // text before anything is summarized.
    reserve: { key: "compaction.reserveTokens", takes: { type: "whole", least: 0 }, default: 16_384, perConnection: false, at: "compaction.reserveTokens" },
    keepTurns: { key: "compaction.keepTurns", takes: { type: "whole", least: 0 }, default: 3, perConnection: false, at: "compaction.keepTurns" },
    records: { key: "compaction.recordsTokens", takes: { type: "whole", least: 1 }, default: 6_000, perConnection: false, at: "compaction.recordsTokens" },
    saveCalls: { key: "compaction.saveCalls", takes: { type: "whole", least: 1 }, default: 1, perConnection: false, at: "compaction.saveCalls" },
    // pi's coding agent compacts and sends a refused call again once, and keeps its newest 20,000 tokens whole (`keepRecentTokens`).
    overflowTries: { key: "compaction.overflowTries", takes: { type: "whole", least: 0 }, default: 1, perConnection: false, at: "compaction.overflowTries" },
    keepRecent: { key: "compaction.keepRecentTokens", takes: { type: "whole", least: 0 }, default: 20_000, perConnection: false, at: "compaction.keepRecentTokens" },
    // At most this share of the model's room (window less reserve) is kept whole when a run's own older work is summarized, so a small-window model still leaves work to summarize.
    keepRecentShare: { key: "compaction.keepRecentShare", takes: { type: "number", least: 0, most: 1 }, default: 0.5, perConnection: false, at: "compaction.keepRecentShare" },
    // Background compaction begins this many tokens below the blocking threshold while the run goes on; 0 switches it off.
    background: { key: "compaction.backgroundTokens", takes: { type: "whole", least: 0 }, default: 0, perConnection: false, at: "compaction.backgroundTokens" },
  },
  COMPACTION_WORDS,
);
