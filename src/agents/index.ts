// Sub-agents (§13.4, §10.5): the turn's team, and the tools over it, which the harness adds to RPH's
// own tools. `delegate`, `task`, `agent_message` and `agent_drop` are the lead's (any agent may hold
// them); `ask_author` is a sub-agent's; `say` and `listen` speak to standing sessions and into shared
// windows (release 1.2.2). What an agent is given by name is found by `attach`, for a sub-agent and
// the lead alike. `Team.stretch` makes a standing session's agent for each stretch of its work.
export { attach } from "./attachments";
export { listenTool } from "./listen";
export { sayTool } from "./say";
export { fieldsOf, laneOf, type ReaderSettings, readerSettingsOf, Team, type TeamDeps, type TeamLoops } from "./team";
export { AGENT_TOOLS, agentDrop, agentMessage, askAuthor, type AskCall, type ConsentArgument, delegate, type DelegateCall, type DropCall, type ListenCall, type MessageCall, type SayCall, task, type TaskCall, type TaskPiece, type TeamWork } from "./tools";
