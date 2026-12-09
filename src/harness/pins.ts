// A file pinned for an agent, handed again before its next request when it changed (series 1.2's
// 4.103, ruling 2): each holder (the lead, a sub-agent, a job's agent) is handed its pins whole at
// its run's start (R-174); from then the harness's watches say which of them were reported changed
// (`Watches.pinned`), each such one is read again as the holder read it, and one whose text is not
// what the holder was handed is handed again: its holder lays it (its given part's words for what has
// changed, as a continued sub-agent is laid them) after all its work so far, in the place of the
// copy before it in its window, which leaves under the window's `replaced` line. The start of its
// requests does not move. A pinned file that is gone is laid once by the part's line for what could
// not be found, in the place of the copy before it as a changed one is; one that comes back after is
// handed again, marked new.

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Scope } from "../contract";
import { headed } from "../agents/attachments";
import type { TemplatePart } from "../files/api";
import { madeAs } from "../loop/runner";
import type { PlacedHome, Window } from "../loop/window";
import { userMessage } from "./prompt";
import { givenThings, type HandedText } from "./window";
import type { Watches } from "./watches";

/** The name a pinned file is handed under (`pinsOf`). */
const FILE = "file:";

export interface PinsAgainOptions {
  watches: Watches;
  scope: Scope;
  /** The holder's items as it was handed them at its start; those of pinned files are what it holds of them. */
  handed: readonly { name: string; text: string }[];
  /** The names of its pinned files (`file:<path>`). */
  pins: readonly string[];
  /** Reads the items named as the holder read them at its start: those found, and the names of those nothing could be found for. */
  find(names: readonly string[]): Promise<{ found: HandedText[]; missing: readonly string[] }>;
  /** Lays what changed for the holder (`Again`): the message that goes into its work, placed in its window where it has one. */
  lay(again: Again): Promise<AgentMessage>;
}

/** What is handed again: the items that changed, those of them that come back after they were gone (`back`, by name), and the names of those now gone. */
export interface Again {
  items: readonly HandedText[];
  back: ReadonlySet<string>;
  gone: readonly string[];
}

/** The runner's `again`: before each request after its first, its pinned files that changed, handed again; none where it has no pinned file. */
export function pinsAgain(o: PinsAgainOptions): (() => Promise<AgentMessage | undefined>) | undefined {
  if (o.pins.length === 0) return undefined;
  const pathOf = (name: string) => name.slice(FILE.length);
  const changed = o.watches.pinned(o.scope, o.pins.map(pathOf));
  // What the holder holds of each pinned file: its text, or null where it was told the file could not be found (at its start too).
  const handed = new Map(o.handed.map((item) => [item.name, item.text] as const));
  const held = new Map(o.pins.map((name) => [name, handed.get(name) ?? null] as const));
  return async () => {
    const told = changed();
    const touched = (path: string) => told.all || [...told.paths].some((reported) => reported === path || reported === "" || path.startsWith(`${reported}/`));
    const names = o.pins.filter((name) => touched(pathOf(name)));
    if (names.length === 0) return undefined;
    const now = await o.find(names);
    const items = now.found.filter((item) => held.get(item.name) !== item.text);
    const gone = now.missing.filter((name) => names.includes(name) && held.get(name) !== null);
    if (items.length === 0 && gone.length === 0) return undefined;
    const back = new Set(items.filter((item) => held.get(item.name) === null).map((item) => item.name));
    for (const item of items) held.set(item.name, item.text);
    for (const name of gone) held.set(name, null);
    return o.lay({ items, back, gone });
  };
}

/**
 * The message that hands `again` to the holder, laid by the given part (`part`: its words for what has
 * changed since the agent was last given it, each item marked changed, or new where it comes back, and
 * its line for each that could not be found; without it, the texts one after another), after the
 * agent's work so far; where it has a window, each a thing of it in the place of the copy before it,
 * which leaves under the window's `replaced` line: an item by its text, one gone by the line that
 * names it.
 */
export async function layAgain(again: Again, part: TemplatePart | undefined, window: Window | undefined, at: number): Promise<AgentMessage> {
  const attachments = headed(again.items).map((item) => ({ ...item, ...(again.back.has(item.name) ? { new: true } : { changed: true }) }));
  const text = part?.render({ again: true, ...(attachments.length > 0 ? { attachments } : {}), ...(again.gone.length > 0 ? { missing: [...again.gone] } : {}) }).text ?? again.items.map((item) => item.text).join("\n\n");
  const message = madeAs(userMessage(text.trimEnd(), at), "brief");
  if (window === undefined) return message;
  const homes: PlacedHome[] = [];
  const named = [...again.items, ...again.gone.map((name) => ({ name, text: name }))];
  window.place(homes, givenThings(message, named, homes, "brief").map((thing) => ({ ...thing, replaces: true as const })));
  return window.lay(message);
}
