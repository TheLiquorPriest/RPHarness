// `lore_read` and `lore_search` (§6.8, §9.4), over the host's lore: entries by id, in full or as
// much of each as the call asks for (its gist, a part of its text by lines; plan 3.2 §7.1), or read
// by a reader that answers the call's question about them (§7.4), and a search of every source
// attached to the chat, both as the calling agent may read them. The host
// decides what a reader may know (an agent that plays a character is given only what that character
// may know) and renders an entry's secrets in its text (§9.6); these tools mark who may know each
// entry, which is how the lead and the GM see every one. One call takes at most the user's
// `tools.perCall` entries or hits.
import type { JsonValue, LoreEntry } from "../../contract";
import { answer, argumentsOf, DATA, fieldsOf, type OwnTool, text, whole, type Words } from "../kit";
import { firstLine, gistLine, lineCount, partLine, partWithLine, type Pull, PULL_PROPERTIES, pullOf, type PullSizes, QUESTION_PROPERTY, questionOf, readerAnswer } from "../pull";
import { type BaseToolsDeps, heldLimit, inChat, linesAnswer, noticesOf, shown, textsOf, wordsOf } from "./deps";

/**
 * An entry as the call asks for it, under its head (its id, title, source and keys, and who may know
 * it where its source says): its text in full; a part of it by lines; or its gist, which is the
 * host's own line for it, and its first line where the host keeps none. What is not the whole ends
 * with the line that says how much it is of how much.
 */
function laid(words: Words, notices: Words, entry: LoreEntry, pull: Pull, sizes: PullSizes): string {
  const knowing = entry.knowing;
  const head = [
    words("lore_entry", { id: entry.id, title: entry.title, source: entry.source, keys: entry.keys.join(", ") }),
    knowing?.by === "characters" ? words("lore_known_by", { names: knowing.names }) : undefined,
    knowing?.by === "gate" ? words("lore_gate", { gate: knowing.gate, ...(knowing.open ? { open: true } : {}) }) : undefined,
  ];
  if (pull.how === "part") {
    // Held with its line and the entry's head to the part's size.
    const { part, note } = partWithLine(entry.text, pull, sizes, (cut) => partLine(notices, "lore_read", cut, entry.text.length, sizes), shown(head).join("\n").length + 1);
    return shown([...head, part.text, note]).join("\n");
  }
  if (pull.how === "gist") {
    const kept = entry.gist !== undefined && entry.gist.trim() !== "";
    const first = firstLine(entry.text);
    // A text of one line with no gist kept: that line is all of it, and nothing more is said.
    if (kept || first.lines > 1) return shown([...head, kept ? entry.gist : first.text, gistLine(notices, "lore_read", kept, lineCount(entry.text), entry.text.length, sizes)]).join("\n");
  }
  return shown([...head, entry.text]).join("\n");
}

export function loreRead(deps: BaseToolsDeps): OwnTool {
  const own = deps.texts.get("lore_read");
  return {
    name: "lore_read",
    family: "lore",
    tier: "read",
    // It reads the lore: run again after a crash cut it off, it does so again and changes nothing anyone keeps.
    replay: "safe",
    reading: true,
    description: own?.description ?? "",
    parameters: argumentsOf({ ids: { type: "array", items: { type: "string" } }, ...PULL_PROPERTIES, ...QUESTION_PROPERTY }, ["ids"], own),
    async run(args, ctx) {
      const at = await inChat(deps.guidance, ctx, "lore_read");
      if ("answer" in at) return at.answer;
      const given = fieldsOf(args);
      const pull = pullOf(given);
      const named = [...new Set(textsOf(given["ids"]))];
      // One read takes the first ids up to the bound; the rest are named, to be asked for again.
      const ids = named.slice(0, deps.perCall);
      const unread = named.slice(deps.perCall);
      const [words, notices, entries] = await Promise.all([wordsOf(deps.guidance), noticesOf(deps.guidance), ids.length === 0 ? [] : deps.env.lore.read(at.scope, ids, ctx.agent)]);
      const left = unread.length > 0 ? words("lore_unread", { most: deps.perCall, ids: unread }) : undefined;
      if (entries.length === 0) return ids.length === 0 ? answer(words("none_found"), true) : linesAnswer([...ids.map((id) => words("no_entry", { id })), left], "\n", true);
      const byId = new Map(entries.map((entry) => [entry.id, entry]));
      // Asked a question, a reader reads the entries whole, each under its id, and answers it: nothing of them is the caller's to keep.
      const question = questionOf(given);
      if (question !== undefined) {
        const sources = ids.flatMap((id) => {
          const entry = byId.get(id);
          return entry === undefined ? [] : [{ name: entry.id, text: laid(words, notices, entry, {}, deps.sizes(ctx.agent, "lore_read")) }];
        });
        return readerAnswer(ctx, notices, "lore_read", question, sources, [...ids.filter((id) => !byId.has(id)).map((id) => words("no_entry", { id })), left]);
      }
      // Each entry read in full is kept in the session's cache, where the turn keeps it (§11, R-111); a gist or a part is not the entry.
      if (pull.how === undefined || pull.how === "whole") for (const entry of entries) deps.keepLore?.(ctx, entry);
      // In the order asked: an entry the reader may not know is left out by the host, and said here as one it does not have.
      return linesAnswer(
        [
          ...ids.map((id) => {
            const entry = byId.get(id);
            return entry === undefined ? words("no_entry", { id }) : laid(words, notices, entry, pull, deps.sizes(ctx.agent, "lore_read"));
          }),
          left,
        ],
        "\n\n",
      );
    },
  };
}

/** What `lore_search` gives a program: its hits as their lines name them (`meaning` found by meaning). */
const LORE_SEARCH_DATA = DATA.object({ hits: DATA.list(DATA.object({ id: DATA.string, title: DATA.string, source: DATA.string, snippet: DATA.string, meaning: DATA.boolean }, ["id", "title", "source", "snippet"])) }, ["hits"]);

export function loreSearch(deps: BaseToolsDeps): OwnTool {
  const own = deps.texts.get("lore_search");
  return {
    name: "lore_search",
    family: "lore",
    tier: "read",
    // It searches the lore: run again after a crash cut it off, it does so again and changes nothing anyone keeps.
    replay: "safe",
    reading: true,
    description: own?.description ?? "",
    parameters: argumentsOf({ query: { type: "string" }, sources: { type: "array", items: { type: "string" } }, limit: { type: "integer", minimum: 1 } }, ["query"], own),
    dataSchema: LORE_SEARCH_DATA,
    async run(args, ctx) {
      const at = await inChat(deps.guidance, ctx, "lore_search");
      if ("answer" in at) return at.answer;
      const given = fieldsOf(args);
      const sources = textsOf(given["sources"]);
      const limit = heldLimit(whole(given, "limit"), deps.perCall);
      const query = { text: text(given, "query") ?? "", ...(sources.length > 0 ? { sources } : {}), ...(limit !== undefined ? { limit } : {}) };
      const [words, found] = await Promise.all([wordsOf(deps.guidance), deps.env.lore.search(at.scope, query, ctx.agent)]);
      const hits = found.slice(0, limit ?? deps.perCall);
      const fields = hits.map((hit) => ({ id: hit.id, title: hit.title, source: hit.source, snippet: hit.snippet, ...(hit.how === "meaning" ? { meaning: true as const } : {}) }));
      const data: JsonValue = { hits: fields };
      if (hits.length === 0) return { ...answer(words("none_found")), data };
      return { ...linesAnswer(fields.map((hit) => words("lore_hit", hit)), "\n"), data };
    },
  };
}
