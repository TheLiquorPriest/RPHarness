// What RPH's base tools over the host's ports are made with (§6.8, Appendix A), and the words they
// answer in: the lines of the prompt part `base-tools`, read through the turn's guidance when a tool
// is called. Each tool's description and its arguments' are its own file in `.tools/`, read by the
// harness with its other tools' files (`BASE_TOOLS`).
import type { AgentRef, Environment, JsonValue, LanePermission, LoreEntry, RunAs, Scope, Switchable, ToolAdmission, ToolCtx, WebSearchPort } from "../../contract";
import type { ExternalTerms } from "../../external/tools";
import type { Guidance } from "../../files/api";
import type { LoopToolResult } from "../../loop/types";
import { answer, type ToolText, type Words } from "../kit";
import type { SizesOf } from "../pull";
import type { KeptSession } from "./sessions";
import type { WorkflowDeps } from "./workflow";

/** The prompt part that holds every line these tools answer with (`.prompts/base-tools.md`). */
export const BASE_PART = "base-tools";

/** The tool answers every tool shares (`.prompts/tool-notices.md`): among them, why a path an agent names is refused. */
const NOTICES_PART = "tool-notices";

/** What the base tools are made with. */
export interface BaseToolsDeps {
  /** The host's ports they work over. */
  env: Pick<Environment, "chat" | "lore" | "searchers" | "stores" | "files" | "events" | "log" | "id" | "approvals" | "switches" | "webFetch" | "bash">;
  /** The matched run's limits and checkpoint verifier. Without these only legacy search is available. */
  outside?: {
    limits: Pick<ExternalTerms, "commandTimeout" | "httpTimeout" | "answerMax">;
    /** Read-only. Match the live invocation, parent, agent, grant, post-hook arguments and any
     * required external approval against the authenticated record. Called again before exec. */
    authorize(call: Pick<ToolCtx, "agent" | "run" | "callId" | "signal"> & {
      admission: ToolAdmission;
      tool: "web_search" | "web_fetch" | "bash";
      args: JsonValue;
      permission: LanePermission;
      switchable?: Switchable;
    }): Promise<boolean>;
  };
  /** The guidance of the scope the tools serve: the answers' lines, the skills `skill_load` gives, the workflows `workflow` gives, and the definition of the agent that asks for one, read for its run. */
  guidance: Pick<Guidance, "part" | "skill" | "definition" | "workflow" | "workflows">;
  /** The run an agent was made for, which its definition is read for: how skills stand before it is its files' `skills` for that run. The general run for an agent no team of the run made. */
  runOf(agent: AgentRef): RunAs;
  /** The skills a rule that fired has put before an agent, whole, in this run (`RuleRun.skillsGiven`); none: no rule puts any before it. */
  skillsGiven?(agent: AgentRef): readonly string[];
  /** What `workflow` keeps of each agent's run, where it records each choice and phase, and what a briefing was handed; none: it keeps each run's choice for as long as these tools are, and records nothing. */
  workflows?: WorkflowDeps;
  /** Each tool's file, by tool name. */
  texts: ReadonlyMap<string, ToolText>;
  /** Makes a gap check's id. */
  ids(): string;
  /** The host's web searcher; without one there is no `web_search`. */
  web?: WebSearchPort;
  /** The hits `gap_check` takes from each place when the agent names no limit (the user's `tools.gap.hits`). */
  gapHits: number;
  /**
   * The most one call takes (the user's `tools.perCall`): the messages `chat_read` gives, the
   * entries `lore_read` reads, and the hits a search asks each place for and keeps. A limit the
   * agent names is held to it before the host is asked, and what comes back past it is not kept.
   */
  perCall: number;
  /** How much a part of a text holds when a read names no end (the user's `tools.partTokens`), and the ratio a size is told at: the calling agent's, its connection's ratio. */
  sizes: SizesOf;
  /** Each lore entry an agent read in full, kept in the session's cache (§11, R-111); the turn keeps only what an agent that plays no character read. */
  keepLore?(ctx: ToolCtx, entry: LoreEntry): void;
  /** The chat's earlier sessions whose lines a database keeps (build 2), for `archive_search`; none: every session is its file. */
  keptSessions?(scope: Scope): Promise<KeptSession[]>;
}

/** A lines part's lines as the guidance has them; a line the file does not have is no words. */
export async function linesOf(guidance: Pick<Guidance, "part">, name: string): Promise<Words> {
  const part = await guidance.part(name);
  const lines = part?.format === "lines" ? part : undefined;
  return (line, fields) => lines?.line(line, fields);
}

/** The answers' lines as the guidance has them; a line the file does not have is no words. */
export function wordsOf(guidance: Pick<Guidance, "part">): Promise<Words> {
  return linesOf(guidance, BASE_PART);
}

/** The tool answers' lines every tool shares, as the guidance has them. */
export function noticesOf(guidance: Pick<Guidance, "part">): Promise<Words> {
  return linesOf(guidance, NOTICES_PART);
}

/**
 * The call's scope as a chat's, for a tool that works in one (the chat, its lore, its suggestions,
 * its gap checks); or, in a job of no chat (C-23), the answer that says it has none to work in, in
 * the tool answers' words (`no_chat`).
 */
export async function inChat(guidance: Pick<Guidance, "part">, ctx: ToolCtx, tool: string): Promise<{ scope: Scope } | { answer: LoopToolResult }> {
  const scope = ctx.scope;
  if (scope.chat !== undefined) return { scope };
  return { answer: answer((await noticesOf(guidance))("no_chat", { tool }), true) };
}

/** Lines in order, those the file does not have (or that came out empty) left out. */
export function shown(lines: readonly (string | undefined)[]): string[] {
  return lines.filter((line): line is string => line !== undefined && line !== "");
}

/** An answer made of lines of the file, in order, those it does not have left out. */
export function linesAnswer(lines: readonly (string | undefined)[], between: string, error = false): LoopToolResult {
  const kept = shown(lines);
  return answer(kept.length === 0 ? undefined : kept.join(between), error);
}

/** A limit the agent named, held to the most one call takes. None named stays none, so the host's own cap holds. */
export function heldLimit(named: number | undefined, most: number): number | undefined {
  return named === undefined ? undefined : Math.min(named, most);
}

/** The texts of a list argument; anything else is none. */
export function textsOf(value: JsonValue | undefined): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}
