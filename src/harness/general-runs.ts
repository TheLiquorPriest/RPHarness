// Tracks runs whose agent's files had no section for their way or purpose and fell back to their
// general keys (`4.01-definitions.md`, section 4): listed by `DefinitionsApi.generalRuns`.

import type { AgentRef, GeneralRunView, Log, RunAs, RunScope, Scope, UserScope } from "../contract";
import type { AgentDefinition } from "../files/api";
import { unsectionedFor } from "../files/rights";

const MAX_GENERAL_RUNS = 500;

/** Records a run that fell back to its definition's general keys. */
export type RecordGeneralRun = (entry: GeneralRunView) => void;

/** Bounded in-memory log of runs that fell back to general keys, filtered by scope for `DefinitionsApi.generalRuns`. */
export class GeneralRuns {
  readonly #entries: GeneralRunView[] = [];

  record(entry: GeneralRunView): void {
    this.#entries.push(entry);
    if (this.#entries.length > MAX_GENERAL_RUNS) this.#entries.splice(0, this.#entries.length - MAX_GENERAL_RUNS);
  }

  list(scope: Scope | UserScope): GeneralRunView[] {
    return this.#entries
      .filter((entry) => {
        if (entry.scope.user !== scope.user) return false;
        if ("chat" in scope) return "chat" in entry.scope && entry.scope.chat === scope.chat;
        return true;
      })
      .map((entry) => ({
        ...entry,
        run: { ...entry.run, ...(entry.run.ways !== undefined ? { ways: [...entry.run.ways] } : {}) },
        missing: { ...(entry.missing.ways !== undefined ? { ways: [...entry.missing.ways] } : {}), ...(entry.missing.purpose !== undefined ? { purpose: entry.missing.purpose } : {}) },
      }));
  }
}

/**
 * Checks whether `run` fell back to `definition`'s general keys (`unsectionedFor`), records it when
 * it did, and logs an informational notice naming the agent and missing way/purpose.
 */
export function noteGeneralRun(
  definition: Pick<AgentDefinition, "name" | "form" | "keys" | "purposes">,
  run: RunAs,
  info: { scope: RunScope; at: number; startedBy: AgentRef | "user" | "host"; log?: Log; record?: RecordGeneralRun },
): { ways?: GeneralRunView["missing"]["ways"]; purpose?: string } | undefined {
  const missing = unsectionedFor(definition, run);
  if (missing === undefined) return undefined;
  const entry: GeneralRunView = {
    agent: definition.name,
    run: { ...run, ...(run.ways !== undefined ? { ways: [...run.ways] } : {}) },
    missing,
    at: info.at,
    scope: info.scope,
    startedBy: info.startedBy,
  };
  info.record?.(entry);
  info.log?.info("An agent ran on its general keys because its files have no section for this run.", {
    agent: definition.name,
    ...(missing.ways !== undefined ? { missingWays: missing.ways } : {}),
    ...(missing.purpose !== undefined ? { missingPurpose: missing.purpose } : {}),
  });
  return missing;
}
