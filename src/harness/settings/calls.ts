// The settings that hold each model call (§10.2 l.1165, §10.11, Appendix D.1 l.2419, l.2421): the
// least room an answer is given, under which no call is made (`limits.minAnswerTokens`); the
// characters per token every estimate before a provider counts is made at (`tokens.charsPerToken`);
// and, declared here for the list and for the agents' files (`file`), an agent's own sampling
// (`agents.<definition>.sampling`), which an agent's `config.yml` sets now and no config file is read
// for (`GROUPS`); none set, each provider's own defaults hold. The Author's own sampling is its
// definition's; a preset's goes only where the reply's settings say.

import { CALLS_WORDS } from "./calls-words";
import { DEFINITION, worded } from "./entry";

/** Where a definition's own sampling is set: each parameter a number its provider takes or leaves out (§10.2: "as each provider takes them"). */
const SAMPLED = `agents.${DEFINITION}.sampling` as const;

/** Where it lands: by the definition, each parameter under the name its provider takes it by. */
const LANDED = `sampling.${DEFINITION}` as const;

/** What an unset sampling parameter means, on the Settings page. */
const PROVIDERS_OWN = "the provider's own";

export const CALLS = worded(
  {
    // Today's answer floor (LumiAH settings.ts:124-125,386): a call with less room left than this is not made.
    answerFloor: { key: "limits.minAnswerTokens", takes: { type: "whole", least: 1 }, default: 256, perConnection: false, at: "answerFloor" },
    // Today's `loop.charsPerToken`: the ratio a connection that has reported no call is counted at. Zero or below has no meaning (a prompt of endless tokens); a hundredth stands for that bound.
    charsPerToken: { key: "tokens.charsPerToken", takes: { type: "number", least: 0.01 }, advise: { below: 2 }, default: 3.2, perConnection: false, at: "tokens.charsPerToken" },
    // A connection's ratio follows its last calls: enough that one odd call does not move it far.
    ratioCalls: { key: "tokens.ratioCalls", takes: { type: "whole", least: 1 }, default: 20, perConnection: false, at: "tokens.ratioCalls" },
    // Pi's own count of a picture (4,800 characters at its 3.5), rounded up: a picture costs the same whatever a connection's text ratio, so it is counted in tokens and given to pi-ai's estimate as the characters that come to at the count's own ratio.
    pictureTokens: { key: "tokens.pictureTokens", takes: { type: "whole", least: 0 }, default: 1372, perConnection: false, at: "tokens.pictureTokens" },
    // Each unset by default: the provider's own. `~` lifts in a chat what the global file sets. A bound a provider keeps is advice: another provider may take more.
    temperature: { key: `${SAMPLED}.temperature`, takes: { type: "number", least: 0 }, advise: { above: 2 }, default: null, orNone: true, none: PROVIDERS_OWN, perConnection: false, at: `${LANDED}.temperature`, file: { file: "config.yml", key: "sampling.temperature" } },
    topP: { key: `${SAMPLED}.topP`, takes: { type: "number", least: 0, most: 1 }, default: null, orNone: true, none: PROVIDERS_OWN, perConnection: false, at: `${LANDED}.top_p`, file: { file: "config.yml", key: "sampling.topP" } },
    topK: { key: `${SAMPLED}.topK`, takes: { type: "whole", least: 0 }, default: null, orNone: true, none: PROVIDERS_OWN, perConnection: false, at: `${LANDED}.top_k`, file: { file: "config.yml", key: "sampling.topK" } },
    frequencyPenalty: { key: `${SAMPLED}.frequencyPenalty`, takes: { type: "number" }, advise: { below: -2, above: 2 }, default: null, orNone: true, none: PROVIDERS_OWN, perConnection: false, at: `${LANDED}.frequency_penalty`, file: { file: "config.yml", key: "sampling.frequencyPenalty" } },
    presencePenalty: { key: `${SAMPLED}.presencePenalty`, takes: { type: "number" }, advise: { below: -2, above: 2 }, default: null, orNone: true, none: PROVIDERS_OWN, perConnection: false, at: `${LANDED}.presence_penalty`, file: { file: "config.yml", key: "sampling.presencePenalty" } },
    repetitionPenalty: { key: `${SAMPLED}.repetitionPenalty`, takes: { type: "number", least: 0 }, default: null, orNone: true, none: PROVIDERS_OWN, perConnection: false, at: `${LANDED}.repetition_penalty`, file: { file: "config.yml", key: "sampling.repetitionPenalty" } },
  },
  CALLS_WORDS,
);
