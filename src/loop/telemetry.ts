// The harness's own spans in Pi's telemetry (4.87 (c)): one for each run (`rph.run`) and one for each
// run of an agent's work (`rph.agent`), carrying ids alone, as Pi's own carry nothing of content. Pi
// Durable starts a root trace for each submission that starts a run and links it to the span of its
// caller, so each agent's work in Pi (its phases, and pi-ai's span of every model call beneath) is
// found from its agent's span.
//
// On Pi: the vocabulary is declared as Pi's is (`defineTelemetrySchema`) and its spans are started by
// Pi's typed starter (`createTypedSpanStarter`) on the context the seat opened Pi with; a submission is
// made in its agent's span by chord's `withTelemetry`. Kept as the harness's own: a run and an agent
// are the harness's, which Pi knows nothing of.

import { createTypedSpanStarter, defineTelemetrySchema, type TelemetryContext, type TelemetrySpan } from "@earendil-works/pi-telemetry";

export const RPH_TELEMETRY_SCHEMA = defineTelemetrySchema({
  version: 1,
  spans: {
    "rph.run": {
      description: "One run of the harness (a turn, a job, a talk, a standing session's stretch), from the first of its agents' work on a seat to its end. Ids only.",
      parents: { kind: "root_or_external" },
      startAttributes: {
        "run.id": { type: "string", required: true, description: "The run's id, as its trace records name it.", cardinality: "high" },
        "run.kind": { type: "string", required: false, values: ["turn", "job", "talk", "stretch"], description: "What the run is." },
        "turn.id": { type: "string", required: false, description: "The turn the run answers or was started by.", cardinality: "high" },
      },
      endAttributes: {
        "run.status": { type: "string", description: "How the run ended (its outcome's status)." },
      },
      status: { default: "ok", errorWhen: "The run failed." },
    },
    "rph.agent": {
      description: "One run of an agent's work on its conversation, under its run's span; Pi's trace of the work is linked to it.",
      parents: { kind: "any" },
      startAttributes: {
        "agent.id": { type: "string", required: true, description: "The agent's handle in its run.", cardinality: "high" },
        operation: { type: "string", required: false, description: "What the agent's calls are for (the trace's `agent_started.operation`)." },
        "conversation.id": { type: "number", required: true, description: "The agent's conversation in Pi Durable.", cardinality: "high" },
      },
      endAttributes: {},
      status: { default: "ok", errorWhen: "The agent's work threw." },
    },
  },
});

/** Starts the harness's spans under `parent`. */
export function rphSpans(parent: TelemetryContext) {
  return createTypedSpanStarter(parent, [RPH_TELEMETRY_SCHEMA]);
}

/**
 * Makes a run of an agent's work in its agent's span (`rph.agent`) on the telemetry its seat opened Pi
 * with: what the runner gives its loop, and the loop its seat, which makes the submission that starts
 * the run in the span it is handed.
 */
export type AgentSpan = <T>(telemetry: TelemetryContext, conversation: number, work: (span: TelemetrySpan) => Promise<T>) => Promise<T>;
