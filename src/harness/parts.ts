// What a request holds by part (series 1.2's plan, its section 4: RPH reports, for every model call,
// its request by part), and what each agent was handed. The runner measures each message of a
// request once and tells apart the agent's own work itself; this tells it apart what the harness
// placed in the request (`requests.ts` `placed`): the agent's opening block where it stands among
// the messages (the writer's), the line that frames the chat's prompt, each message of the prompt by
// the host's own kinds of the slices it holds (lore, history, and the rest as the prompt map gives
// them), what the session carries, the briefing by the host's named blocks it holds, each item given
// by name, and the brief, with the items it holds. A block is found in a message by its text: the
// briefing is one message its template lays out, and the template's own words around the host's
// blocks are the briefing's; the given part's words and a brief's around the items are the given
// part's and the brief's.
import { contentText, type Message } from "@earendil-works/pi-ai";
import type { RequestPartKind, SentItem } from "../contract";
import type { Wanted } from "../agents/attachments";
import type { DescribeMessage, PartSize } from "../loop";
import { countRanges } from "../loop/window-source";
import { tokensOf } from "../model/tokens";
import type { TurnPrompt } from "../prompt/prompt";
import { placedAs } from "./requests";

/** A named text an agent was handed: a block of the host's briefing, an item given by name. */
export interface NamedText {
  name: string;
  text: string;
}

/** What the harness placed in an agent's requests, for telling them apart. */
export interface PartsOf {
  /** The chat's prompt as the requests carry it: each of its messages by its place in the host's prompt, and the turn's prompt, its slices found (none: the prompt's messages are not told apart by kind). */
  prompt?: { at: ReadonlyMap<Message, number>; turn: TurnPrompt | undefined };
  /** The host's named blocks of the briefing (`TurnRequest.briefing`). */
  briefing?: readonly NamedText[];
  /** Each item handed by name, as it was found: in the message the given part lays out, or in a brief. A sub-agent's grows with the items given again as it is continued. */
  given?: readonly NamedText[];
}

/**
 * What an agent was handed by name, item by item (`agent_started.sent`): each item found, with its
 * size in tokens at `ratio` and who chose it, as the list it was asked for by names it (`wanted`; a
 * `delegate` call or a job's start is the caller).
 */
export function sentOf(found: readonly NamedText[], wanted: readonly Wanted[], ratio: number): SentItem[] {
  return found.map(({ name, text }) => {
    const from = wanted.find((item) => item.ref === name)?.from ?? "definition";
    return { name, tokens: tokensOf(text, ratio), from: from === "delegate" ? "caller" : from };
  });
}

/** The blocks a message is placed as that are a part of their own; any other names the items given by name the message holds. */
const PLACED: Readonly<Record<string, RequestPartKind>> = { opening: "opening", frame: "frame", prompt: "prompt", "session:carry": "carry", briefing: "briefing", brief: "brief" };

/** Tells apart the messages the harness placed in an agent's requests, by what `of` says it placed; a message the runner made as what the agent is continued with, by the items given by name it holds. */
export function partsOf(of: PartsOf): DescribeMessage {
  /** Each prompt message's characters by the kinds of the slices in it, by its place in the prompt: found once, the first time a prompt message is told apart. */
  let kinds: Map<number, Map<string, number>> | undefined;
  const kindsAt = (index: number): PartSize[] => {
    if (kinds === undefined) {
      kinds = new Map();
      const counts = new Map<number, ReturnType<typeof countRanges>>();
      for (const slice of of.prompt?.turn?.slices ?? []) {
        for (const span of slice.spans) {
          const byKind = kinds.get(span.message) ?? new Map<string, number>();
          const count = counts.get(span.message) ?? countRanges();
          counts.set(span.message, count);
          byKind.set(slice.kind, (byKind.get(slice.kind) ?? 0) + count(span.start, span.end));
          kinds.set(span.message, byKind);
        }
      }
    }
    return [...(kinds.get(index) ?? [])].map(([kind, chars]) => ({ part: "prompt", name: kind, chars }));
  };
  return (message, made) => {
    const block = placedAs(message);
    const part: RequestPartKind | undefined = block === undefined ? (made === "brief" ? "brief" : undefined) : Object.hasOwn(PLACED, block) ? PLACED[block] : "given";
    if (part === undefined) return undefined;
    if (part === "prompt") {
      const at = of.prompt?.at.get(message);
      return { part, ...(at !== undefined ? { pieces: kindsAt(at) } : {}) };
    }
    const named = part === "briefing" ? of.briefing : part === "given" || part === "brief" ? of.given : undefined;
    if (named === undefined || named.length === 0) return block === undefined ? undefined : { part };
    const sent = message as Message;
    return { part, pieces: found(sent.role === "assistant" ? "" : contentText(sent.content), named, part === "briefing" ? "briefing" : "given") };
  };
}

/** The pieces of `text` that are the texts of `named`, as `part` by each one's name: each found once, where it overlaps no other found before it. */
function found(text: string, named: readonly NamedText[], part: RequestPartKind): PartSize[] {
  const taken: [number, number][] = [];
  const pieces: PartSize[] = [];
  for (const { name, text: whole } of named) {
    const sought = whole.trim();
    if (sought === "") continue;
    for (let at = text.indexOf(sought); at >= 0; at = text.indexOf(sought, at + 1)) {
      const end = at + sought.length;
      if (taken.some(([from, to]) => at < to && end > from)) continue;
      taken.push([at, end]);
      pieces.push({ part, name, chars: sought.length });
      break;
    }
  }
  return pieces;
}
