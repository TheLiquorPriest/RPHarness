// Each agent's connection, model, effort and limits, by its definition (§2.1 point 5, 17 Nov: "each
// agent's effort and limits included"; Q5: its connection and model read as its effort is), as they
// were set under `agents.<definition>` in a config file. They are declared here for the Settings list
// and for the agents' files, each with where it lives now (`file`, `4.01-definitions.md`, section
// 8.1): no config file is read for them (`GROUPS`); what an agent runs on is read from its own files
// by the one order (`../runs-on.ts`). `seconds` and `callSeconds` stand for the header's `time` and
// `callTime`, in seconds as the header writes them. How they were read, the order of today, is kept
// as the comparison's reference alone (`profiles.ts`).
//
// Beside them, and read from a config file still, the effort every agent on a connection thinks at,
// by the connection's name or id (`connections.<connection>.effort`; plan §20: "low effort on the
// floor model, set per connection, the shipped definitions unchanged"): it stands over ours, and an
// agent's own files and the profile in force stand over it. Not under `models`: a host keeps the
// model layer's connections there.
//
// And, declared alike, how each skill stands before a definition's agents
// (`agents.<definition>.skills`, series 1.2.1's design of agents, item 5), now an agent's `skills.yml`;
// the profile an agent of a definition runs on as a job's first agent (`agents.<definition>.jobs.profile`,
// now its `as.job` section's `profile`); and how many jobs whose first agent is of that definition run
// at once (`agents.<definition>.jobs.atOnce`, now its `config.yml`'s `jobs.atOnce`): one past it waits
// for a place, as one past `jobs.atOnce` does, and `jobs.atOnce` still counts every job.

import type { Effort } from "../../contract";
import { SKILL_MODES } from "../../files/api";
import { AGENTS_WORDS } from "./agents-words";
import { CONNECTION, DEFINITION, worded } from "./entry";

/** Every effort a definition's `effort:` takes, which the settings take too. */
export const EFFORTS: Record<Effort, true> = { off: true, minimal: true, low: true, medium: true, high: true, xhigh: true, max: true };

const OWN = `agents.${DEFINITION}` as const;
const LIMIT = `${OWN}.limits` as const;
const JOBS = `${OWN}.jobs` as const;
const SIZES = `${OWN}.sizes` as const;
const NO_LIMIT = "no limit";
const AS_ITS_DEFINITION = "as its definition says";

/** Where a key of this group now lives: in the agent's `config.yml`, at `key` (`4.01-definitions.md`, section 8.1). */
function inConfig<const K extends string>(key: K) {
  return { file: "config.yml", key } as const;
}

/** Where a size of this group now lives: in the agent's `context.yml`, at `key`. */
function inContext<const K extends string>(key: K) {
  return { file: "context.yml", key } as const;
}

export const AGENTS = worded(
  {
    // Q5: the connection, by its name or id (`default`, the user's default), over the profile's and the header's `model:`; `~` takes back what farther levels set, the profile's then holding.
    runsOn: { key: `${OWN}.connection`, takes: { type: "text" }, default: null, orNone: true, none: "as the profile in force, else its definition, says", perConnection: false, at: `${OWN}.connection`, file: inConfig("connection") },
    // Q5: the model on that connection, over the profile's; `~` leaves it at its connection's own, whatever the profile names.
    model: { key: `${OWN}.model`, takes: { type: "text" }, default: null, orNone: true, none: "its connection's own", unset: "as the profile in force, else its connection's own", perConnection: false, at: `${OWN}.model`, noneKept: true, file: inConfig("model") },
    effort: { key: `${OWN}.effort`, takes: { type: "oneOf", values: Object.keys(EFFORTS) as Effort[] }, default: null, orNone: true, none: "its connection's", unset: "as the profile in force, its connection's effort setting, else its definition, says", perConnection: false, at: `${OWN}.effort`, noneKept: true, file: inConfig("effort") },
    connection: { key: `connections.${CONNECTION}.effort`, takes: { type: "oneOf", values: Object.keys(EFFORTS) as Effort[] }, default: null, orNone: true, none: "as each agent's definition says", perConnection: true, at: `efforts.${CONNECTION}` },
    // Series 1.2 (its plan's section 5.1): the lifetime asked of the cache for this definition's agents, over its connection's and `calls.cacheRetention` (`models.ts`); none follows them.
    cacheRetention: { key: `${OWN}.cacheRetention`, takes: { type: "oneOf", values: ["none", "short", "long", "auto"] }, default: null, orNone: true, none: "as its connection's, else calls.cacheRetention", perConnection: false, at: `${OWN}.cacheRetention`, file: inConfig("cacheRetention") },
    deferred: { key: `${OWN}.deferred`, takes: { type: "oneOf", values: ["on", "off"] }, default: null, orNone: true, none: "as its connection's, else calls.deferred", perConnection: false, at: `${OWN}.deferred`, file: inConfig("deferred") },
    // `~` at a level takes back what the farther levels set, every skill as its definition says.
    skills: { key: `${OWN}.skills`, takes: { type: "choices", values: SKILL_MODES }, default: null, orNone: true, none: AS_ITS_DEFINITION, perConnection: false, at: `${OWN}.skills`, file: { file: "skills.yml", key: "skills" } },
    // A job's first agent of this definition runs on this profile, its rows over the agent's own settings and the profile in force; a name no table has is no profile.
    jobsProfile: { key: `${JOBS}.profile`, takes: { type: "text" }, default: null, orNone: true, none: "no profile of its own", perConnection: false, at: `${JOBS}.profile`, file: inConfig("as.job.profile") },
    // Jobs whose first agent is of this definition at work at once; one past it waits for a place. At least 1: a job waiting keeps the settings it was queued with, so at 0 it would wait for good.
    jobsAtOnce: { key: `${JOBS}.atOnce`, takes: { type: "whole", least: 1 }, default: null, orNone: true, none: "no limit of its own", perConnection: false, at: `${JOBS}.atOnce`, file: inConfig("jobs.atOnce") },
    calls: { key: `${LIMIT}.calls`, takes: { type: "whole", least: 0 }, advise: { below: 1 }, default: null, orNone: true, none: NO_LIMIT, unset: AS_ITS_DEFINITION, perConnection: false, at: `${LIMIT}.calls`, noneKept: true, file: inConfig("limits.calls") },
    tokensIn: { key: `${LIMIT}.tokensIn`, takes: { type: "whole", least: 0 }, advise: { below: 1 }, default: null, orNone: true, none: NO_LIMIT, unset: AS_ITS_DEFINITION, perConnection: false, at: `${LIMIT}.tokensIn`, noneKept: true, file: inConfig("limits.tokensIn") },
    tokensOut: { key: `${LIMIT}.tokensOut`, takes: { type: "whole", least: 0 }, advise: { below: 1 }, default: null, orNone: true, none: NO_LIMIT, unset: AS_ITS_DEFINITION, perConnection: false, at: `${LIMIT}.tokensOut`, noneKept: true, file: inConfig("limits.tokensOut") },
    time: { key: `${LIMIT}.seconds`, takes: { type: "whole", least: 0 }, advise: { below: 1 }, default: null, orNone: true, none: NO_LIMIT, unset: AS_ITS_DEFINITION, perConnection: false, at: `${LIMIT}.time`, ms: true, noneKept: true, file: inConfig("limits.seconds") },
    callTokensIn: { key: `${LIMIT}.callTokensIn`, takes: { type: "whole", least: 0 }, advise: { below: 1 }, default: null, orNone: true, none: NO_LIMIT, unset: AS_ITS_DEFINITION, perConnection: false, at: `${LIMIT}.callTokensIn`, noneKept: true, file: inConfig("limits.callTokensIn") },
    callTokensOut: { key: `${LIMIT}.callTokensOut`, takes: { type: "whole", least: 0 }, advise: { below: 1 }, default: null, orNone: true, none: NO_LIMIT, unset: AS_ITS_DEFINITION, perConnection: false, at: `${LIMIT}.callTokensOut`, noneKept: true, file: inConfig("limits.callTokensOut") },
    callTime: { key: `${LIMIT}.callSeconds`, takes: { type: "whole", least: 0 }, advise: { below: 1 }, default: null, orNone: true, none: NO_LIMIT, unset: AS_ITS_DEFINITION, perConnection: false, at: `${LIMIT}.callTime`, ms: true, noneKept: true, file: inConfig("limits.callSeconds") },
    toolRounds: { key: `${LIMIT}.toolRounds`, takes: { type: "whole", least: 0 }, advise: { below: 1 }, default: null, orNone: true, none: NO_LIMIT, unset: AS_ITS_DEFINITION, perConnection: false, at: `${LIMIT}.toolRounds`, noneKept: true, file: inConfig("limits.toolRounds") },
    toolsPerAnswer: { key: `${LIMIT}.toolsPerAnswer`, takes: { type: "whole", least: 0 }, advise: { below: 1 }, default: null, orNone: true, none: NO_LIMIT, unset: AS_ITS_DEFINITION, perConnection: false, at: `${LIMIT}.toolsPerAnswer`, noneKept: true, file: inConfig("limits.toolsPerAnswer") },
    // None here is `limits.toolsAtOnce`, every agent's; 0 would run no tool at all.
    toolsAtOnce: { key: `${LIMIT}.toolsAtOnce`, takes: { type: "whole", least: 1 }, default: null, orNone: true, none: "as limits.toolsAtOnce says", unset: AS_ITS_DEFINITION, perConnection: false, at: `${LIMIT}.toolsAtOnce`, noneKept: true, file: inConfig("limits.toolsAtOnce") },
    // 0: a sub-agent is sent no message after its first answer.
    messages: { key: `${LIMIT}.messages`, takes: { type: "whole", least: 0 }, default: null, orNone: true, none: NO_LIMIT, unset: AS_ITS_DEFINITION, perConnection: false, at: `${LIMIT}.messages`, noneKept: true, file: inConfig("limits.messages") },
    // Release 1.2.2's patch 4.04 (tasks file, section 4.1): what kind of agent it is (`agent.yml`) and its sizes (`context.yml`), each as its definition says where no level sets it.
    hearsAtWork: { key: `${OWN}.hearsAtWork`, takes: { type: "yesNo" }, default: null, unset: AS_ITS_DEFINITION, perConnection: false, at: `${OWN}.hearsAtWork`, file: { file: "agent.yml", key: "hearsAtWork" }, filesOnly: true },
    thinkingCrosses: { key: `${SIZES}.thinkingCrosses`, takes: { type: "yesNo" }, default: null, unset: AS_ITS_DEFINITION, perConnection: false, at: `${SIZES}.thinkingCrosses`, file: inContext("sizes.thinkingCrosses"), filesOnly: true },
    tellTokens: { key: `${SIZES}.tellTokens`, takes: { type: "whole", least: 0 }, default: null, orNone: true, none: "never told", unset: AS_ITS_DEFINITION, perConnection: false, at: `${SIZES}.tellTokens`, file: inContext("sizes.tellTokens"), filesOnly: true },
    tellAtSceneEnd: { key: `${SIZES}.tellAtSceneEnd`, takes: { type: "yesNo" }, default: null, unset: AS_ITS_DEFINITION, perConnection: false, at: `${SIZES}.tellAtSceneEnd`, file: inContext("sizes.tellAtSceneEnd"), filesOnly: true },
    compactAtCloseTokens: { key: `${SIZES}.compactAtCloseTokens`, takes: { type: "whole", least: 0 }, default: null, orNone: true, none: "nothing summarized at a close", unset: AS_ITS_DEFINITION, perConnection: false, at: `${SIZES}.compactAtCloseTokens`, file: inContext("sizes.compactAtCloseTokens"), filesOnly: true },
    compactAtWorkTokens: { key: `${SIZES}.compactAtWorkTokens`, takes: { type: "whole", least: 0 }, default: null, orNone: true, none: "only when a request would not fit its model", unset: AS_ITS_DEFINITION, perConnection: false, at: `${SIZES}.compactAtWorkTokens`, file: inContext("sizes.compactAtWorkTokens"), filesOnly: true },
  },
  AGENTS_WORDS,
);
