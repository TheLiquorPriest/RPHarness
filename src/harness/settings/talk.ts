// How the user talks with an agent outside a turn (§13.4; `harness.talk`, `harness.talks`), under
// `talk` in a config file: how a message to a thread whose agent is at work joins that work, and how
// many threads and entries a page of the Assistant's lists holds when it asks for no number.

import { worded } from "./entry";
import { TALK_WORDS } from "./talk-words";

export const TALK = worded(
  {
    // `steer`: the message goes into the work at its next call, as pi-agent-core's steer does. `follow-up`: it waits until the agent would end, then the work goes on with it.
    whileBusy: { key: "talk.whileBusy", takes: { type: "oneOf", values: ["steer", "follow-up"] }, default: "steer", perConnection: false, at: "talk.whileBusy" },
    // Threads in one page of a list of threads when the page asks for no number.
    page: { key: "talk.page", takes: { type: "whole", least: 1 }, default: 50, perConnection: false, at: "talk.page" },
    // Entries of a thread in one page of its read when the page asks for no number.
    entriesPage: { key: "talk.entriesPage", takes: { type: "whole", least: 1 }, default: 100, perConnection: false, at: "talk.entriesPage" },
  },
  TALK_WORDS,
);
