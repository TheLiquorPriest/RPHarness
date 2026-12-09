// The folder host's line of turns and its names (release 1.2.2's design, section 6): each turn it
// was given a prompt for, after the turn its request follows, kept in `host/chats/<chat>/turns.jsonl`
// across the chat's sessions, with the turns that left the path; and the characters its chat keeps,
// which a `plays` is found among. It makes no branches.

import { join } from "node:path";
import type { AgentRef, ChatPort, NamesPort, Scope } from "../../contract/index";
import { isRecord } from "../../contract/json";
import type { Turn } from "../disk";
import { readLines } from "./disk";
import type { Site } from "./site";

/** A line of `turns.jsonl`: a turn met, after `parent` (null: after none); or a turn that left the path. */
type TurnLine = { turn: string; parent: string | null; at: number } | { turn: string; left: true; at: number };

/** The chat's turns as their records stand: each turn's parent, in the order met, and those that left the path. */
interface Turns {
  parents: Map<string, string | null>;
  left: Set<string>;
}

export interface FolderTurns {
  /** Where the chat's records of its turns are: the file `asked` and `left` change, for a door that takes their turn in its own place. */
  path(chat: string): string;
  /** A turn the host was given a prompt for, after the turn its request follows: `parent` as `TurnRequest.parent` writes it, absent for the newest turn on the path. A turn met before keeps its first record. In the records' turn taken now, or in `turn`, taken by its door. */
  asked(scope: Scope & { turn: string }, parent?: string | null, turn?: Turn): Promise<void>;
  /** A turn that left the path; in the records' turn taken now, or in `turn`. */
  left(scope: Scope & { turn: string }, turn?: Turn): Promise<void>;
  line: NonNullable<ChatPort["line"]>;
  source: NonNullable<ChatPort["source"]>;
}

export function folderTurns(site: Site, now: () => number): FolderTurns {
  const path = (chat: string): string => join(site.chatRecords(chat), "turns.jsonl");
  // One chat's records are read and written one change at a time (the file's own turns, `HostDisk.one`), so a turn is met once.
  const one = <T>(chat: string, change: () => Promise<T>, turn?: Turn): Promise<T> => (turn !== undefined ? turn.run(change) : site.disk.one(path(chat), change));

  async function write(chat: string, line: TurnLine): Promise<void> {
    await site.disk.append(path(chat), `${JSON.stringify(line)}\n`);
  }

  async function read(chat: string): Promise<Turns> {
    const turns: Turns = { parents: new Map(), left: new Set() };
    for (const raw of await readLines(site.disk, path(chat))) {
      if (!isRecord(raw) || typeof raw.turn !== "string") continue;
      if (raw.left === true) turns.left.add(raw.turn);
      else if (!turns.parents.has(raw.turn) && (typeof raw.parent === "string" || raw.parent === null)) turns.parents.set(raw.turn, raw.parent);
    }
    return turns;
  }

  /** The newest turn met that has not left the path. */
  function head(turns: Turns): string | null {
    let found: string | null = null;
    for (const turn of turns.parents.keys()) if (!turns.left.has(turn)) found = turn;
    return found;
  }

  /** The turns `turn` was made after, oldest first, and itself; a turn not met follows the head. */
  function lineOf(turns: Turns, turn: string | null): string[] {
    const line: string[] = [];
    const seen = new Set<string>();
    let at = turn;
    if (at !== null && !turns.parents.has(at)) {
      line.push(at);
      seen.add(at);
      at = head(turns);
    }
    while (at !== null && !seen.has(at)) {
      line.unshift(at);
      seen.add(at);
      at = turns.parents.get(at) ?? null;
    }
    return line;
  }

  return {
    path,

    asked(scope, parent, turn) {
      return one(
        scope.chat,
        async () => {
          const turns = await read(scope.chat);
          if (!turns.parents.has(scope.turn)) await write(scope.chat, { turn: scope.turn, parent: parent === undefined ? head(turns) : parent, at: now() });
        },
        turn,
      );
    },

    left(scope, turn) {
      return one(scope.chat, () => write(scope.chat, { turn: scope.turn, left: true, at: now() }), turn);
    },

    async line(scope, asked) {
      await site.chat(scope);
      const turns = await one(scope.chat, () => read(scope.chat));
      const line = lineOf(turns, scope.turn ?? head(turns));
      const place = new Map(line.map((turn, i) => [turn, i]));
      return asked.map((turn) => place.get(turn) ?? null);
    },

    async source(scope) {
      await site.chat(scope);
      return undefined;
    },
  };
}

/** The folder host's names: an agent by its definition's name, as without a names port; a `plays` by the chat's characters, by id or by name, else the words as both. */
export function folderNames(site: Site): NamesPort {
  return {
    agent: (_scope: Scope, agent: AgentRef) => ({ name: agent.definition }),

    async played(scope, plays) {
      const words = plays.trim();
      if (words === "") return undefined;
      const { characters = [] } = await site.chat(scope);
      const lower = words.toLowerCase();
      const found = characters.find((c) => c.id === words) ?? characters.find((c) => c.name.toLowerCase() === lower);
      return found !== undefined ? { id: found.id, name: found.name } : { id: words, name: words };
    },
  };
}
