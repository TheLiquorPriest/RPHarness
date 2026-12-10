// The scripted-model rig (`rp-harness/testing/rig`): models that answer from a script, each a provider
// on pi-ai standing wherever a real one does, a classifier that answers a rule's question from a script, the clock their waits run on, and a seat in memory for
// agents a test makes.

export { FakeClock } from "./clock";
export { gate, RECEIVED_WITHIN_MS, rigModels, scriptedModel, scriptedSource } from "./scripted";
export { type ClassifiedRequest, type ClassifierAnswer, type ScriptedClassifier, type ScriptedClassifierOptions, scriptedClassifier } from "./classifier";
export { memoryJobs } from "./jobs";
export { type MemorySeat, type MemorySeatOptions, memorySeat } from "./seat";
export type { Answer, Gate, Piece, PushedPiece, RecordedOptions, RecordedRequest, Reply, ReplyUsage, RigRoute, ScriptedCall, ScriptedModel, ScriptedOptions, ScriptedSource } from "./scripted";
export type { AgentChoice, AgentModel, ModelSource, UserChoice } from "../../model/source";
export { createTestHarness, type TestHarnessOptions } from "../../harness/index";
