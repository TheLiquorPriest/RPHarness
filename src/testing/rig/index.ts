// The scripted-model rig (`rp-harness/testing/rig`): models that answer from a script, standing
// wherever a real one does, the clock their waits run on, and a seat in memory for agents a test makes.

export { FakeClock } from "./clock";
export { gate, rigModels, scriptedModel, scriptedSource } from "./scripted";
export { memoryJobs } from "./jobs";
export { type MemorySeat, memorySeat } from "./seat";
export type { Answer, Gate, Piece, PushedPiece, RecordedOptions, RecordedRequest, Reply, ReplyUsage, ScriptedModel, ScriptedOptions, ScriptedSource } from "./scripted";
export type { AgentChoice, AgentModel, ModelSource, UserChoice } from "../../model/source";
