// The settings of the tools agents call (§6.8, §13.2): how much of a tool's answer the model reads,
// under `results` in a config file, and what one call of a tool gives and shows, under `tools`.

import { worded } from "./entry";
import { TOOLS_WORDS } from "./tools-words";

export const TOOLS = worded(
  {
    // A tool's answer is cut only where the whole would not fit the call that reads it (§10.2); this is the owner's own ceiling, none by default.
    // About a long lore entry with room to spare (plan 3.2 of release 3.2.2, its context's section 5.1): past it an answer is laid as one line and its outline, the whole kept in a file; `~` lays every answer whole.
    door: { key: "results.doorTokens", takes: { type: "whole", least: 0 }, advise: { below: 1_000 }, default: 6_000, orNone: true, none: "whole", perConnection: false, at: "doorTokens" },
    // Unset, a tool takes the door for every tool; `~` lays its answers whole. Shipped so for the tools whose answer is guidance asked for by name, a window's own list and what it brings back, another agent's answer, and a part of the reply as it was written.
    doorFor: {
      key: "results.door.<tool>",
      takes: { type: "whole", least: 0 },
      default: null,
      defaults: { skill_load: null, workflow: null, tool_search: null, window: null, task: null, delegate: null, agent_message: null, say: null, listen: null, ask_author: null, write_reply: null },
      orNone: true,
      none: "whole",
      unset: "the door for every tool",
      noneKept: true,
      perConnection: false,
      at: "doors.<tool>.tokens",
    },
    // Enough to see the shape of a long answer at a glance; `~` lays the whole outline.
    doorOutline: { key: "results.doorOutlineLines", takes: { type: "whole", least: 0 }, default: 30, orNone: true, none: "the whole outline", perConnection: false, at: "doorOutlineLines" },
    // A heading or the first line of a paragraph reads as what it is within 120 characters, and thirty such lines come to about a fifth of the shipped door; `~` lays each line whole.
    doorOutlineLine: { key: "results.doorOutlineLineChars", takes: { type: "whole", least: 0 }, default: 120, orNone: true, none: "each line whole", perConnection: false, at: "doorOutlineLineChars" },
    clip: { key: "results.clipChars", takes: { type: "whole", least: 1 }, default: null, orNone: true, none: "no ceiling", perConnection: false, at: "clipChars" },
    // A handful of tools an agent reads at a glance.
    search: { key: "tools.search", takes: { type: "whole", least: 1 }, default: 8, perConnection: false, at: "searchHits" },
    // At about 200 characters a hit, a check of three places comes to about the 12,000 characters of a
    // result the model reads whole by default.
    gapCheck: { key: "tools.gap.hits", takes: { type: "whole", least: 1 }, default: 20, perConnection: false, at: "gapHits" },
    // The longest stretch the history window holds under Appendix D.1's settings (40 messages, a step
    // of 20, and 40 more held for the story's record), and five times the hits a gap check takes from
    // a place by default.
    perCall: { key: "tools.perCall", takes: { type: "whole", least: 1 }, default: 100, perConnection: false, at: "perCall" },
    // About the size of a long lore entry or a scene of the chat: a part read with no end named is one such stretch.
    partTokens: { key: "tools.partTokens", takes: { type: "whole", least: 1 }, default: 2_000, perConnection: false, at: "partTokens" },
    // Series 1.2 (its plan's section 7.3): what an agent reads of each piece's answer to its task, the whole kept in a file; `~` gives each whole.
    taskReceipt: { key: "tools.taskReceiptTokens", takes: { type: "whole", least: 0 }, default: 1_500, orNone: true, none: "whole", perConnection: false, at: "taskReceiptTokens" },
    // The same share as a piece's receipt: an agent reads as much of any answer handed back to it; `~` gives each whole.
    answerReceipt: { key: "tools.answerReceiptTokens", takes: { type: "whole", least: 0 }, default: 1_500, orNone: true, none: "whole", perConnection: false, at: "answerReceiptTokens" },
    // Series 1.2 (its plan's section 7.4): the definition whose agent answers a question a reading tool is asked with; `~`: no reader, and a question is answered with why not.
    reader: { key: "tools.reader", takes: { type: "text" }, default: "reader", orNone: true, none: "no reader", perConnection: false, at: "reader" },
    // Below this total source size, a reading tool asked with a question skips spawning a reader and returns the source text directly; 0 spawns a reader for any size.
    readerMinTokens: { key: "tools.readerMinTokens", takes: { type: "whole", least: 0 }, default: 0, perConnection: false, at: "readerMinTokens" },
    // Whether unkept disposable task pieces may spawn readers; false strips `question` from their tool schemas and returns sources directly.
    readerInTasks: { key: "tools.readerInTasks", takes: { type: "yesNo" }, default: true, perConnection: false, at: "readerInTasks" },
    // Up to this total source size, a reader receives all handed sources whole inline and answers in one tool-less call; `~` doors sources past `results.doorTokens` as usual.
    readerInlineTokens: { key: "tools.readerInlineTokens", takes: { type: "whole", least: 0 }, default: null, orNone: true, none: "the door", perConnection: false, at: "readerInlineTokens" },
    // Ceiling on model calls for a reader running with tools; `~` leaves the reader's own definition limit in force.
    readerMaxCalls: { key: "tools.readerMaxCalls", takes: { type: "whole", least: 1 }, default: null, orNone: true, none: "no ceiling", perConnection: false, at: "readerMaxCalls" },
    // How many reader sub-agents may run concurrently in a chat or team; `~` imposes no separate reader ceiling.
    readersAtOnce: { key: "tools.readersAtOnce", takes: { type: "whole", least: 1 }, default: 3, orNone: true, none: "no ceiling", perConnection: false, at: "readersAtOnce" },
    // How many readers one caller piece/stretch may spawn before further questions return the source text directly; `~` imposes no per-stretch ceiling.
    readersPerStretch: { key: "tools.readersPerStretch", takes: { type: "whole", least: 1 }, default: null, orNone: true, none: "no ceiling", perConnection: false, at: "readersPerStretch" },
    // About 190 tokens: the schema of a tool of two or three arguments with their descriptions, as RPH's
    // own file tools are; a tool of many arguments, whose schema costs more to read than the call cost
    // to write, is answered with what did not fit alone.
    schemaShown: { key: "tools.schemaShownChars", takes: { type: "whole", least: 0 }, default: 600, perConnection: false, at: "schemaShown" },
    // Appendix D.1: the fixed list's tools under 8,000 tokens. A list over it is marked, never refused.
    fixedTokens: { key: "tools.fixedTokens", takes: { type: "whole", least: 0 }, default: 8_000, perConnection: false, at: "fixedTokens" },
    // §16: a command he writes answers in seconds or has hung; half a minute leaves room for a slow one.
    commandTimeout: { key: "tools.commandTimeoutSeconds", takes: { type: "whole", least: 1 }, default: 30, perConnection: false, at: "commandTimeout", ms: true },
    // The same half minute for an address's answer.
    httpTimeout: { key: "tools.httpTimeoutSeconds", takes: { type: "whole", least: 1 }, default: 30, perConnection: false, at: "httpTimeout", ms: true },
    // 1 MiB: far past what a model reads of one answer, and short of what a runaway could fill memory with.
    answerMax: { key: "tools.maxAnswerBytes", takes: { type: "whole", least: 1 }, default: 1_048_576, perConnection: false, at: "answerMax" },
  },
  TOOLS_WORDS,
);
