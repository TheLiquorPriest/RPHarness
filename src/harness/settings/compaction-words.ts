export const COMPACTION_WORDS = {
  "compaction.reserveTokens": { name: "Room kept for the answer", about: "Tokens kept free for the answer: a run is compacted when any call of any agent would not fit its model's window less this. A request is counted from its provider's own count of the call before it and, for what was added since, at the connection's characters to a token." },
  "compaction.keepTurns": { name: "Turns kept whole", about: "The newest of a session's earlier turns that a summary never stands for." },
  "compaction.recordsTokens": { name: "Records before folding", about: "Tokens of records the records mode carries before a compaction folds them into the summary." },
  "compaction.saveCalls": { name: "Calls before a compaction", about: "Model calls the lead makes at the moment before a compaction; the tools of the last of them run, and nothing after them." },
  "compaction.overflowTries": { name: "Tries after a too-long refusal", about: "Times in a row a call the provider refused as too long is made smaller and sent again — by turning large answers into their lines without summarizing where that suffices, or by summarizing older work; past them the run ends as the provider answered." },
  "compaction.keepRecentTokens": { name: "Newest work kept whole", about: "Tokens of a run's newest calls and results kept as they are when its own older calls are summarized." },
  "compaction.keepRecentShare": { name: "Largest share of room kept whole", about: "Largest share of a model's room (its window less the reserve) that the newest work kept whole may take when older calls of a run are summarized, so a small-window model still leaves work to summarize." },
  "compaction.backgroundTokens": { name: "Tokens ahead for background compaction", about: "Starts summarizing older calls of a run in the background once a request passes the model's window less the reserve and this many tokens, while the run goes on; 0 switches background compaction off." },
};
