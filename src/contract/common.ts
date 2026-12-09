// What every part of the contract uses: where a call happens (`Scope`, or `UserScope` for a call
// that acts for a user and no chat), which agent acts (`AgentRef`), what model calls cost in tokens
// (`Usage`), how hard a model reasons (`Effort`), a found thing (`SearchHit`), time (`Clock`) and
// diagnostics (`Log`).

import type { JsonValue } from "./json";

/**
 * Where a call happens: whose it is, which chat, which session of that chat, and which turn when
 * there is one. Every port call that reads or writes for an agent carries one, and the host limits
 * what it gives to that user's data (§4.4: every read is limited to its own user's rows).
 */
export interface Scope {
  /** The user the host serves. */
  user: string;
  /** The chat. */
  chat: string;
  /**
   * The session the work belongs to: for a turn, the session of the scene it is played in (§11);
   * for a job or a talk with an agent, the session that run opened.
   */
  session: string;
  /**
   * The turn, when the work belongs to one: the turn being answered, or the turn that started a job
   * (§13.5: jobs are tied to a turn when they come from one). Absent for work tied to no turn: a job
   * the user started, a talk with an agent.
   */
  turn?: string;
}

/**
 * The scope of a call that acts for a user and no chat (READINGS R-52; Appendix B: every table
 * carries the user): what is the user's across his chats, as his day's counts, his connections and
 * his keys. Every `Scope` is one too, so a call made for a chat may be given where this is taken; the
 * host keeps what it holds for one user apart from every other user's.
 */
export interface UserScope {
  /** The user the host serves. */
  user: string;
}

/**
 * Where a job the owner starts for no chat runs (C-23; the Build page's model jobs), or a talk
 * thread of no chat (a world built before any chat exists): the user and the job's or the thread's
 * own session, which sits at the user's level; no chat and no turn. Its files are the shipped and
 * global levels (C19).
 */
export interface UserSessionScope extends UserScope {
  /** The job's or the thread's own session, at the user's level. */
  session: string;
  chat?: undefined;
  turn?: undefined;
}

/**
 * Where a run's work happens: a chat's (`Scope`), or that of a job or a talk thread of no chat
 * (`UserSessionScope`). Every port and tool a job's or a talk's run reaches takes this, and one that
 * cannot do its work without a chat says so in its own words; `answer` and a turn's own work keep a
 * chat.
 */
export type RunScope = Scope | UserSessionScope;

/** One agent of a run, as RPH names it to the host: for the record of who wrote what, for dropping one agent's staged writes, and for who reads lore. */
export interface AgentRef {
  /** The agent's handle, unique within its run (a turn, a job or a talk). The lead continues a sub-agent by it (§13.4). */
  id: string;
  /** The definition it runs as: the name of its definition file (`gm` for `agents/gm.md`). */
  definition: string;
  /** The handle of the agent that started it; absent for the agent its run started with (a turn's lead, a job's agent). */
  parent?: string;
  /** The job it runs in, when it runs in one. */
  job?: string;
  /**
   * The character it plays, by the host's id for that character, when it plays one (a character's
   * agent, §13.4), as the agent that started it said. Absent for an agent that plays none (the lead,
   * the GM). A host that keeps who may know a lore entry reads by it (`LorePort`, §9.4).
   */
  plays?: string;
  /**
   * The standing session the agent is (`character:c-12`, `gm`), or for a turn's lead its definition's
   * name (`author`): the address it is spoken to by. Absent for every other agent: a one-off helper
   * (the session it works for is the one its `parent` names), a job's first agent of a definition
   * that does not stand, a talk's agent. A warm read made for an agent carries that agent's.
   */
  key?: string;
  /** Its definition's department: its header's `lane:`, absent where it gives none or `none`. */
  agentLane?: string;
  /** Its definition's tier: its header's `tier:` (as shipped `top`, `head`, `staff`, `cast`), absent where it gives none or `none`. */
  tier?: string;
}

/**
 * Model calls and their tokens: one call's, one agent's, or a whole run's. Limits (§10.11) and the
 * window gauge are counted from these.
 */
export interface Usage {
  /** Model calls made. */
  calls: number;
  /** Tokens sent, cached ones included. */
  input: number;
  /** Of `input`, the tokens the provider read from its cache. */
  cacheRead: number;
  /** Of `input`, the tokens the provider wrote to its cache. */
  cacheWrite: number;
  /** Tokens written, reasoning and pictures included. */
  output: number;
  /** Of `output`, the model's reasoning, where the provider reported it. */
  reasoning?: number;
  /** Of `output`, the tokens of pictures a model drew, where the provider reported them (pi-ai's `imageOutput`). */
  imageOutput?: number;
  /** What the calls cost, in US dollars; absent where no call of them was priced. */
  cost?: UsageCost;
  /**
   * Of `calls`, those whose provider reported no usage at all for an answer that came whole, with the
   * harness's own estimate of what they sent (`input`) and wrote (`output`), made as every request's
   * tokens are estimated. Kept apart: nothing of it is in the counts above or in `cost`, which stay
   * what the providers said, as Pi's ledger keeps them. Absent where every call was reported.
   */
  estimated?: { calls: number; input: number; output: number };
}

/**
 * What model calls cost, in US dollars, as pi-ai reckons it: from the model's price (its dollars per
 * million tokens: the user's, pi's catalog, an earlier catalog of pi's, or what the connection's
 * server listed), or from the provider's own bill where it gives one (pi-ai's `Usage["cost"]`). Each
 * part is what that part of the calls' tokens cost: `input`, the tokens sent that the cache neither
 * read nor wrote; `output`, the tokens written; `cacheRead` and `cacheWrite`, what the cache read and
 * wrote.
 */
export interface UsageCost {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
  /** Every call summed here was billed by its provider (pi-ai's `totalFromProvider`): `billed` is all of them. Absent, `total` is reckoned from prices for some or all. */
  totalFromProvider?: true;
  /** Of `Usage.calls`, those their provider billed: their cost here is the provider's bill. */
  billed?: number;
  /** Of the calls summed here, those no price was known for: their tokens are counted, nothing of them is in this cost. A warm read is among them where it was unpriced, though it is no call a limit on calls holds. */
  unpriced?: number;
}

/** How hard a model reasons on a call: pi's levels (`ThinkingLevel`), from off to the most the model offers. */
export type Effort = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

/**
 * One thing a search found, in any store a search reaches (the host's other stores, the searchers
 * `gap_check` uses). What was searched and what came back is saved as evidence (§10.5), so a hit
 * carries what an agent needs to read it again.
 */
export interface SearchHit {
  /** What was found, by the name the store reads it again by (an entry's id, a record's path). */
  ref: string;
  /** Its title or name. */
  title: string;
  /** The words around the match. */
  snippet: string;
  /** How it matched: by the names and words given, or by meaning where the host has that set up (§10.5). */
  how: "words" | "meaning";
}

/**
 * Time, as the host keeps it. Everything in RPH that waits, times out or stamps a time goes through
 * here, so a test can run the clock by hand.
 */
export interface Clock {
  /** Now, in milliseconds since 1970 (UTC). */
  now(): number;
  /** Runs `run` once after `ms` milliseconds; the handle cancels it. A silent turn's progress line (§10.7) and every wait are built on this. */
  setTimeout(run: () => void, ms: number): unknown;
  /** Cancels a `setTimeout` that has not run yet; a handle already run or cancelled is passed over. */
  clearTimeout(handle: unknown): void;
}

/** How serious a log line is. */
export type LogLevel = "debug" | "info" | "warn" | "error";

/**
 * The host's log, for whoever runs the host. Never shown to an agent and never sent to a model.
 * `fields` carry the facts of the line (ids, counts, codes); never a secret.
 */
export interface Log {
  debug(message: string, fields?: Record<string, JsonValue>): void;
  info(message: string, fields?: Record<string, JsonValue>): void;
  warn(message: string, fields?: Record<string, JsonValue>): void;
  error(message: string, fields?: Record<string, JsonValue>): void;
}
