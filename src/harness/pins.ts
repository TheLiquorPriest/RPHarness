// A file pinned for an agent, handed again before its next request when it changed (series 1.2's
// 4.103, ruling 2): each holder (the lead, a sub-agent, a job's agent) is handed its pins whole at
// its run's start (R-174); from then the harness's watches say which of them were reported changed
// (`Watches.pinned`), each such one is read again as the holder read it, and one whose text is not
// what the holder was handed is handed again: its holder lays it (its given part's words for what has
// changed, as a continued sub-agent is laid them) after all its work so far, in the place of the
// copy before it in its window, which leaves under the window's `replaced` line. The start of its
// requests does not move.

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
  /** Reads the items named as the holder read them at its start. */
  find(names: readonly string[]): Promise<HandedText[]>;
  /** Lays the items that changed for the holder: the message that goes into its work, placed in its window where it has one. */
  lay(items: readonly HandedText[]): Promise<AgentMessage>;
}

/** The runner's `again`: before each request after its first, its pinned files that changed, handed again; none where it has no pinned file. */
export function pinsAgain(o: PinsAgainOptions): (() => Promise<AgentMessage | undefined>) | undefined {
  if (o.pins.length === 0) return undefined;
  const pathOf = (name: string) => name.slice(FILE.length);
  const changed = o.watches.pinned(o.scope, o.pins.map(pathOf));
  const held = new Map(o.handed.filter((item) => o.pins.includes(item.name)).map((item) => [item.name, item.text] as const));
  return async () => {
    const told = changed();
    const touched = (path: string) => told.all || [...told.paths].some((reported) => reported === path || reported === "" || path.startsWith(`${reported}/`));
    const names = o.pins.filter((name) => touched(pathOf(name)));
    if (names.length === 0) return undefined;
    const found = (await o.find(names)).filter((item) => held.get(item.name) !== item.text);
    if (found.length === 0) return undefined;
    for (const item of found) held.set(item.name, item.text);
    return o.lay(found);
  };
}

/**
 * The message that hands `items` again, laid by the given part (`part`: its words for what has changed
 * since the agent was last given it, each item marked changed; without it, the texts one after
 * another), after the agent's work so far; where it has a window, each item a thing of it in the
 * place of the copy before it, which leaves under the window's `replaced` line.
 */
export async function layAgain(items: readonly HandedText[], part: TemplatePart | undefined, window: Window | undefined, at: number): Promise<AgentMessage> {
  const text = part?.render({ again: true, attachments: headed(items).map((item) => ({ ...item, changed: true })) }).text ?? items.map((item) => item.text).join("\n\n");
  const message = madeAs(userMessage(text.trimEnd(), at), "brief");
  if (window === undefined) return message;
  const homes: PlacedHome[] = [];
  window.place(homes, givenThings(message, items, homes, "brief").map((thing) => ({ ...thing, replaces: true as const })));
  return window.lay(message);
}
