export const TRACE_WORDS = {
  "trace.requests": { name: "Requests kept", about: "Which model calls have what they were sent kept in the turn's folder: each agent's first, all of them, or none." },
  "trace.keepRefused": { name: "Refused requests kept", about: "A request the provider refused under its own policy is kept whole in the turn's folder, beside the requests kept, under a name that says which call of which agent it was: its messages as sent, thinking and tool calls among them, and its tools as declared. The trace's record of the refusal names the file." },
  "live.backlog": { name: "Live view backlog", about: "Items of one run a page following it live may have yet to take; past that, the page is cut off and told so, and no run waits on a slow page." },
};
