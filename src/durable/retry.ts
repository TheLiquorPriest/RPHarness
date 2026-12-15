import type { Api, Model, ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { RunOnChange } from "../contract";
import { GenerationTask, LiveDoc, type ConversationId, type EntryId, type GenerationCheckpoint, type Harness, type Tx } from "@earendil-works/pi-durable";

/** Pin the first placed submission, generation task, failed attempt and original delay with the command's revision. */
export type RetryDelay = Parameters<Harness["interruptGenerationRetry"]>[1];

/**
 * Called inside the admitted control writer before other table writes. Recheck the exact live owner,
 * claim, attempt, holds and cancellation synchronously after Pi has read its records. An unavailable
 * delay grants no permission to start a request or restart a stretch.
 */
export async function retryNow(tx: Tx, harness: Harness, delay: RetryDelay,
  check: (expected: RetryDelay) => "owned" | "held" | "unknown"): Promise<"now" | null> {
  const expected = Object.freeze({ ...delay });
  return await harness.interruptGenerationRetry(tx, expected, () => check(expected) === "owned") ? "now" : null;
}

export type RequestPin = Pick<RetryDelay, "conversationId" | "taskId" | "submissionId" | "attempt">;
export type GenerationPin = RequestPin & (
  | { phase: "prepare" | "request" }
  | { phase: "retry"; from: number; at: number }
);

/** A host revision must cover this observation. Never resolve a press by
 * looking up the newest attempt in place of the observed one. */
export async function generationPin(tx: Tx, conversationId: ConversationId): Promise<GenerationPin | undefined> {
  const { run, generation } = await tx.doc(LiveDoc, conversationId);
  const submissionId = run?.inputs[0];
  if (!run || !submissionId || run.afterRun || run.yield) return;
  const { taskId } = run;
  const [task, submission] = await Promise.all([tx.task(taskId), tx.submission(submissionId)]);
  if (submission?.status !== "placed" || submission.conversationId !== conversationId ||
    task?.conversationId !== conversationId || task.kind !== GenerationTask.definition.name ||
    task.version !== GenerationTask.definition.version || task.owner !== undefined || task.background || task.abortRequested) return;
  const checkpoint = task.state.checkpoint as GenerationCheckpoint | undefined;
  if (!checkpoint || !("attempt" in checkpoint) || !Number.isSafeInteger(checkpoint.attempt) || checkpoint.attempt <= 0) return;
  const { phase, attempt } = checkpoint;
  const pin = { conversationId, taskId, submissionId, attempt };
  if (phase === "prepare" || phase === "request") return { ...pin, phase };
  if (phase === "retry" && !checkpoint.poll && !checkpoint.retryNow && task.state.status === "sleeping" &&
    generation?.attempt === attempt && generation.retry && generation.retry.at === checkpoint.until &&
    task.state.until === checkpoint.until) {
    return { ...pin, phase, from: generation.retry.from, at: generation.retry.at };
  }
}

export interface RequestCut {
  current(): boolean;
  on?: { model: Model<Api>; thinkingLevel: ModelThinkingLevel };
  verify(tx: Tx): Promise<void>;
  start(): void;
}

export interface RequestGate {
  readonly owner: object;
  readonly binding: string;
  current(): boolean;
  held(): boolean;
  reserved(): boolean;
  supports(on: Required<RunOnChange>): boolean;
  prepare(tx: Tx, pin: RequestPin, current: () => boolean): Promise<RequestCut>;
  settled(): Promise<void>;
  floor(): EntryId | undefined;
}
