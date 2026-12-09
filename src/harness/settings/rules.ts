// The settings of the rules that trigger (§5.4 "Rules"), under `rules` in a config file.

import { worded } from "./entry";
import { RULES_WORDS } from "./rules-words";

const MODES = ["stop", "remind"] as const;

export const RULES = worded(
  {
    // R-55: a pattern may see the whole of what is written; he narrows it here if he wants.
    window: { key: "rules.windowChars", takes: { type: "whole", least: 1 }, default: null, orNone: true, none: "the whole text", perConnection: false, at: "ruleWindow" },
    // R-55, D-127: a pattern runs where it can be stopped. 1,000 checks of a 2,000-character text take some 15 ms in all on Bun, so 50 ms stops only a runaway.
    patternTime: { key: "rules.patternMs", takes: { type: "whole", least: 1 }, default: 50, perConnection: false, at: "patternTime" },
    // §18.1 row 0.2's fallback: a stream rule that interrupts stops the call, or, on a connection where a stopped reply cannot go on cleanly, reminds instead.
    interrupt: { key: "rules.interrupt", takes: { type: "oneOf", values: MODES }, default: "stop", perConnection: false, at: "ruleInterrupt" },
    interrupts: { key: "connections.<connection>.rules.interrupt", takes: { type: "oneOf", values: MODES }, default: null, orNone: true, none: "as rules.interrupt says", perConnection: true, at: "ruleInterrupts.<connection>" },
    // §5.4: the judging model for `question:` rules is a connection the user chooses, in the global
    // config alone. None by default: the Author's connection (Appendix D.1), until you choose another.
    judge: { key: "rules.judge", takes: { type: "text" }, default: null, orNone: true, none: "the Author's connection", perConnection: false, levels: ["shipped", "global"], at: "judge" },
    // 4.94: nothing is asked of a classifier, and nothing spent on one, until he names its connection and its model, as
    // a picture's are named; in the global config alone, as the judging model is.
    classifierConnection: { key: "rules.classifier.connection", takes: { type: "text" }, default: null, orNone: true, none: "None: questions go to the judging model.", perConnection: false, levels: ["shipped", "global"], at: "classifier.connection" },
    classifierModel: { key: "rules.classifier.model", takes: { type: "text" }, default: null, orNone: true, none: "None: questions go to the judging model.", perConnection: false, levels: ["shipped", "global"], at: "classifier.model" },
    classifierApi: { key: "rules.classifier.api", takes: { type: "text" }, default: null, orNone: true, none: "As the list of models says.", perConnection: false, levels: ["shipped", "global"], at: "classifier.api" },
    // At 0.5 a rule fires where yes is more likely than no, which is what the judging model's one word says: a rule means the same whichever answers it. A probability past 0 or 1 means nothing.
    classifierBar: { key: "rules.classifier.bar", takes: { type: "number", least: 0, most: 1 }, default: 0.5, perConnection: false, at: "classifier.bar" },
    // A rule's command answers yes or no about the moment; ten seconds is long for that and short of holding a turn up.
    commandTimeout: { key: "rules.commandTimeoutSeconds", takes: { type: "whole", least: 1 }, default: 10, perConnection: false, at: "ruleCommandTimeout", ms: true },
  },
  RULES_WORDS,
);
