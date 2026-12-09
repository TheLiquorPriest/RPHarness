// The limits on one turn (§10.11: "every one is a setting"; Appendix D.1), shared by every agent of
// the turn, under `limits.turn` in a config file, and the limits every agent is held to where its
// definition sets none of its own, under `limits`. A time is in seconds. No default cuts an agent's
// work short (§2.1 point 4): calls, tool rounds, tokens and time have none, and one he sets is held.
// What waits for a place (sub-agents and tool calls at once) queues work and cuts none.

import { worded } from "./entry";
import { LIMITS_WORDS } from "./limits-words";

const NO_LIMIT = "no limit";

export const LIMITS = worded(
  {
    // §2.1 point 4 (17 Nov): no default limit on the calls of a turn; D.1's 40 gives way to it.
    calls: { key: "limits.turn.calls", takes: { type: "whole", least: 0 }, advise: { below: 1 }, default: null, orNone: true, none: NO_LIMIT, perConnection: false, at: "turn.calls" },
    // Every limit whose default is none takes `~` too, so a chat lifts for itself a limit the global
    // file sets (§5.4: limits per chat and global; §5.2: the nearer level's value is the one in force).
    tokensIn: { key: "limits.turn.tokensIn", takes: { type: "whole", least: 0 }, advise: { below: 1 }, default: null, orNone: true, none: NO_LIMIT, perConnection: false, at: "turn.tokensIn" },
    tokensOut: { key: "limits.turn.tokensOut", takes: { type: "whole", least: 0 }, advise: { below: 1 }, default: null, orNone: true, none: NO_LIMIT, perConnection: false, at: "turn.tokensOut" },
    time: { key: "limits.turn.seconds", takes: { type: "whole", least: 0 }, advise: { below: 1 }, default: null, orNone: true, none: NO_LIMIT, perConnection: false, at: "turn.time", ms: true },
    // Today's build's own (LumiAH's `turn.toolTurns`, none): the answers that call tools, across all the turn's agents.
    toolRounds: { key: "limits.turn.toolRounds", takes: { type: "whole", least: 0 }, advise: { below: 1 }, default: null, orNone: true, none: NO_LIMIT, perConnection: false, at: "turn.toolRounds" },
    // Today's build's own (LumiAH's `delegation.depth` and `delegation.perRun`), kept as §10.11 says;
    // the count of sub-agents a turn starts has no default (§2.1 point 4). Series 1.2 (its plan's
    // section 7.3) ships three levels: a lead's pieces, theirs, and theirs again.
    // `depth: 0` and `agents: 0` start no sub-agent at all.
    depth: { key: "limits.turn.depth", takes: { type: "whole", least: 0 }, default: 3, perConnection: false, at: "subAgents.depth" },
    agents: { key: "limits.turn.agents", takes: { type: "whole", least: 0 }, default: null, orNone: true, none: NO_LIMIT, perConnection: false, at: "subAgents.agents" },
    // Series 1.2 (its plan's section 7.3) ships six where the build before had three (LumiAH's `delegation.atOnce`): a task's pieces run side by side, and an agent waiting for its own holds none. One more waits for a place; at 0 none would ever start.
    agentsAtOnce: { key: "limits.turn.agentsAtOnce", takes: { type: "whole", least: 1 }, default: 6, perConnection: false, at: "subAgents.agentsAtOnce" },
    // Release 1.2.2's design (its section 6): the agents at work at once in one chat, across its turn, its jobs and its standing sessions' stretches, with all they start; sixteen, since every piece of a session's work and every job of the chat takes a place. One more waits for a place, and an agent waiting on another holds none; at 0 none would ever start.
    chatAgentsAtOnce: { key: "limits.chat.agentsAtOnce", takes: { type: "whole", least: 1 }, default: 16, perConnection: false, at: "chat.agentsAtOnce" },
    // Today's build's own (LumiAH's `concurrency`, 4): an answer's tools that run at once, for an agent whose definition sets none; one more waits for a place; at 0 none would ever run.
    toolsAtOnce: { key: "limits.toolsAtOnce", takes: { type: "whole", least: 1 }, default: 4, perConnection: false, at: "toolsAtOnce" },
    // The same call with the same arguments this many times in a row, nothing written between, ends the agent's run: the one guard against a run that loops, at 10 so it does not end a run that was working (§2.1, 17 Nov).
    repeats: { key: "limits.repeats", takes: { type: "whole", least: 1 }, advise: { below: 2 }, default: 10, orNone: true, none: NO_LIMIT, perConnection: false, at: "repeats" },
    // Today's build's own (LumiAH's `spend.cachedWeight`, a tenth): a share of a token; 1 counts it in full, and more counts it for more.
    cachedWeight: { key: "limits.cachedWeight", takes: { type: "number", least: 0 }, advise: { above: 1 }, default: 0.1, perConnection: false, at: "cachedWeight" },
    // The terms of the provider the owner uses, where a token written to its cache costs a quarter more than one sent anew: what the window's answers weigh the write a change costs at (series 1.2's plan, its section 7.2).
    cacheWriteWeight: { key: "limits.cacheWriteWeight", takes: { type: "number", least: 0 }, default: 1.25, perConnection: false, at: "cacheWriteWeight" },
  },
  LIMITS_WORDS,
);
