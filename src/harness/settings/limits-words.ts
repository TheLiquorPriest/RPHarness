export const LIMITS_WORDS = {
  "limits.turn.calls": { name: "Calls in a turn", about: "Model calls all the agents of one turn may make between them.", below: "At 0 no call is made, and the turn ends with no reply." },
  "limits.turn.tokensIn": { name: "Tokens sent in a turn", about: "Tokens sent to models across all the agents of one turn.", below: "At 0 no call can be sent, and the turn ends with no reply." },
  "limits.turn.tokensOut": { name: "Tokens written in a turn", about: "Tokens models write across all the agents of one turn.", below: "At 0 no answer can be written, and the turn ends with no reply." },
  "limits.turn.seconds": { name: "Time for a turn", about: "Seconds one turn may take, all its agents' work included.", below: "At 0 the turn ends as it starts, with no reply." },
  "limits.turn.toolRounds": { name: "Tool rounds in a turn", about: "Answers that call tools, across all the agents of one turn; past it the turn's work ends at this limit.", below: "At 0 the turn's work ends at its first answer that calls a tool." },
  "limits.turn.depth": { name: "Sub-agent depth", about: "How deep sub-agents, a task's pieces among them, may go: at 1 only the lead starts them, at 2 they may start their own, at 0 none is started." },
  "limits.turn.agents": { name: "Sub-agents in a turn", about: "Sub-agents, a task's pieces among them, one turn may start in all." },
  "limits.turn.agentsAtOnce": { name: "Sub-agents at once", about: "Sub-agents of one run at work at the same time; one more waits for a place, first come first served. An agent waiting for those it started holds no place while it waits." },
  "limits.toolsAtOnce": { name: "Tool calls at once for every agent", about: "An answer's tool calls that run at the same time, for an agent whose definition sets none of its own; one more waits for a place." },
  "limits.repeats": { name: "Same call in a row", about: "The same tool call with the same arguments this many times in a row, with nothing written by any agent between, ends that agent's work at this limit.", below: "At 1 an agent's work ends at its first tool call." },
  "limits.cachedWeight": { name: "Weight of a cached token", about: "What a token read again from a provider's cache counts for against every limit on tokens sent: an agent's, a turn's, a job's and a day's; 1 counts it in full.", above: "Above 1 a token read again from the cache counts for more than one sent anew." },
  "limits.cacheWriteWeight": { name: "Weight of a token written to the cache", about: "What a token a provider writes to its cache counts for, beside one sent anew: the window tool weighs the write a change to an agent's window costs at it. 1 counts it as one sent anew." },
};
