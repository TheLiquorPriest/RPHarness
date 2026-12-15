// The prompt map's tools (§4.8 "Tools and names"): `prompt`, which gives the map or the text of any
// part of the prompt by name, and `prompt_map_write`, by which a mapper saves the map it learned.
// Each one's description and its arguments' are its file in `.tools/`, read by the harness with its
// other tools' files (`PROMPT_TOOLS`); every answer is a line of `.prompts/prompt-map.md`. A name is
// read as the lead's window has the lore (series 1.2's plan, its section 6.2): `kind(lore)` gives an
// entry the lead let go as its line, and the map says of each entry which.
import type { AgentRef, Environment, JsonValue, SliceBehaviour, SliceKind, ToolCtx } from "../contract";
import type { KindSlice } from "../agents/attachments";
import type { Guidance } from "../files/api";
import { answer, argumentsOf, fieldsOf, type OwnTool, text, type ToolText, type Words } from "../tools/kit";
import { wordsOf } from "../tools/base/deps";
import { LoreRefused } from "../tools/base/lore";
import { BEHAVIOURS, learn, type WrittenSlice } from "./learn";
import { activatedEntries, findName, findNames, promptName, type Reading, SLICE_KINDS } from "./names";
import { keepSceneMap, type SceneMap } from "./memory";
import type { TurnPrompt } from "./prompt";
import { laid, type ListedEntry, listing, noticeWords, promptWords } from "./words";

/** The names of these tools, whose files the harness reads with its other tools' (`.tools/<name>.md`). */
export const PROMPT_TOOLS = ["prompt", "prompt_map_write"] as const;

/** What the prompt map's tools are made with. */
export interface PromptToolsDeps {
  /** The prompt the calling agent's work serves: this turn's, the turn's a job was started from, or the chat's newest kept for a job of the chat no turn started. None: there is no prompt in view. */
  prompt(ctx: ToolCtx): Promise<TurnPrompt | undefined>;
  /** The guidance of the scope the tools serve: the lines of the prompt map's words. */
  guidance: Pick<Guidance, "part">;
  /** Each tool's file, by tool name. */
  texts: ReadonlyMap<string, ToolText>;
  env: Pick<Environment, "prompt">;
  /** How a name is read: what the turn's lead keeps whole of the lore (none in a job's run), and the ratio sizes are told at. */
  reading: Reading;
  /** The scene's copy of the map, which a saved map replaces from this turn on; absent: the host's map alone is kept. */
  sceneMap?: SceneMap;
}

/** The map as `prompt` lays it out for `reader`: with each activated entry it may read, which the host is asked for; a refusal never lists hidden ids. */
async function mapFor(deps: PromptToolsDeps, prompt: TurnPrompt, words: Words, notices: Words, reader: AgentRef, signal: AbortSignal): Promise<string> {
  const ids = prompt.facts.activated.map((entry) => entry.id);
  const entries = await activatedEntries(prompt, ids, reader, signal);
  const lore: ListedEntry[] = entries.map((entry) => {
    const kept = deps.reading.kept?.(entry.id);
    return { entry, ...(kept !== undefined ? { kept } : {}) };
  });
  return listing(prompt, words, notices, deps.reading.sizes(reader, "prompt"), lore);
}

export function promptTool(deps: PromptToolsDeps): OwnTool {
  const own = deps.texts.get("prompt");
  return {
    name: "prompt",
    // It gives the prompt map, which `prompt_map_write` saves: a call of one answer after a save of the map reads what was saved.
    touches: () => ["prompt-map"],
    family: "prompt",
    tier: "read",
    // It reads the turn's prompt: run again after a crash cut it off, it does so again and changes nothing anyone keeps.
    replay: "safe",
    reading: true,
    description: own?.description ?? "",
    parameters: argumentsOf({ names: { type: "array", items: { type: "string" } } }, [], own),
    async run(args, ctx) {
      const [prompt, words, notices] = await Promise.all([deps.prompt(ctx), promptWords(deps.guidance), noticeWords(deps.guidance)]);
      if (prompt === undefined) return answer(words("no_prompt"), true);
      const given = fieldsOf(args)["names"];
      const names = [...new Set(Array.isArray(given) ? given.filter((name): name is string => typeof name === "string" && name.trim() !== "") : [])];
      let found;
      try {
        if (names.length === 0) return answer(await mapFor(deps, prompt, words, notices, ctx.agent, ctx.signal));
        found = await findNames(prompt, names, ctx.agent, { ...deps.reading, signal: ctx.signal });
      } catch (error) {
        if (!(error instanceof LoreRefused)) throw error;
        return answer((await wordsOf(deps.guidance))("lore_refused", error.fields), true);
      }
      const texts = found.map(({ name, items }) => (items === undefined ? words("no_part", { name }) : laid(items, words)));
      const shown = texts.filter((text): text is string => text !== undefined && text !== "");
      return answer(shown.length === 0 ? undefined : shown.join("\n\n"), found.every(({ items }) => items === undefined));
    },
  };
}

/** The slices as the model sent them; what is not text is taken as none, for `learn` to say what is missing. */
function writtenOf(args: JsonValue): WrittenSlice[] {
  const given = fieldsOf(args)["slices"];
  return (Array.isArray(given) ? given : []).map((item) => {
    const fields = fieldsOf(item);
    const parts = fields["parts"];
    const starts = text(fields, "starts");
    return {
      marker: text(fields, "marker") ?? "",
      kind: (text(fields, "kind") ?? "") as SliceKind,
      line: text(fields, "line") ?? "",
      behaviour: (text(fields, "behaviour") ?? "") as SliceBehaviour,
      parts: Array.isArray(parts) ? parts.filter((part): part is string => typeof part === "string") : [],
      ...(starts !== undefined ? { starts } : {}),
    };
  });
}

/** `prompt_map_write`, made with how many characters of each slice's start its signature keeps (`prompt.signatureChars`). */
export function promptMapWrite(deps: PromptToolsDeps & { signatureHead: number }): OwnTool {
  const own = deps.texts.get("prompt_map_write");
  const slice = {
    type: "object",
    properties: {
      marker: { type: "string" },
      kind: { type: "string", enum: [...SLICE_KINDS] },
      line: { type: "string" },
      behaviour: { type: "string", enum: [...BEHAVIOURS] },
      parts: { type: "array", items: { type: "string" } },
      starts: { type: "string" },
    },
    required: ["marker", "kind", "line", "behaviour", "parts"],
  };
  return {
    name: "prompt_map_write",
    // It writes the map of the prompt: calls of one answer that change it take effect in the answer's order.
    touches: () => ["prompt-map"],
    family: "prompt",
    tier: "write",
    description: own?.description ?? "",
    parameters: argumentsOf({ slices: { type: "array", items: slice } }, ["slices"], own),
    async run(args, ctx) {
      const [prompt, words, notices] = await Promise.all([deps.prompt(ctx), promptWords(deps.guidance), noticeWords(deps.guidance)]);
      if (prompt === undefined) return answer(words("no_prompt"), true);
      const learned = learn(prompt, writtenOf(args), deps.signatureHead);
      if ("problems" in learned) {
        const said = learned.problems.flatMap((problem) => words(problem.line, problem.fields) ?? []);
        return answer(said.length === 0 ? undefined : said.join("\n"), true);
      }
      if (ctx.scope.chat === undefined) return answer(notices("no_chat", { tool: "prompt_map_write" }), true);
      await deps.env.prompt.saveMap(ctx.scope, learned.map, ctx.agent);
      if (deps.sceneMap !== undefined) await keepSceneMap(deps.sceneMap, learned.map);
      prompt.remap(learned.map);
      const name = learned.map.preset.name ?? learned.map.preset.id;
      // What changed, then the map as it now stands, laid out as `prompt` lays it out (the player's kept slices and any text of no slice among it), so no read is needed after (§6.8).
      const said = [
        words("write_saved", { preset: name, count: learned.map.slices.length }),
        learned.kept.length > 0 ? words("write_kept", { markers: learned.kept }) : undefined,
        await mapFor(deps, prompt, words, notices, ctx.agent, ctx.signal).catch(async (error: unknown) => {
          if (!(error instanceof LoreRefused)) throw error;
          return (await wordsOf(deps.guidance))("lore_refused", error.fields);
        }),
      ].filter((line): line is string => line !== undefined && line !== "");
      return answer(said.length === 0 ? undefined : said.join("\n"));
    },
  };
}

/**
 * A part of the prompt by its name as `delegate` attaches it and a definition's `given:` names it
 * (`prompt:persona`, `prompt:kind(style)`): its text as `prompt` gives it, read as `reading` says
 * (`prompt:kind(lore)` holds the entries the lead keeps whole and the lines of the rest), or
 * undefined when the prompt has nothing of that name, which the attachment then lists as not found.
 * This is the `slice` a team and its attachments are made with.
 */
export function promptSlice(prompt: () => Promise<TurnPrompt | undefined>, guidance: Pick<Guidance, "part">, reading?: Reading): (ref: string, reader: AgentRef, signal?: AbortSignal) => Promise<string | undefined> {
  return async (ref, reader, signal) => {
    const name = promptName(ref);
    if (name === undefined) return undefined;
    const [turn, words] = await Promise.all([prompt(), promptWords(guidance)]);
    const items = turn === undefined ? undefined : await findName(turn, name, reader, reading, signal);
    return items === undefined ? undefined : laid(items, words);
  };
}

/**
 * Each slice of a kind (`style`) by itself, in prompt order, as `at-hand:prompt:kind(<kind>)` gives
 * them: its name (`prompt:<marker>`), its text as `prompt` gives it by its marker, and the line the
 * prompt's map keeps for it. None where there is no prompt or no slice of the kind.
 */
export function promptSlices(prompt: () => Promise<TurnPrompt | undefined>, guidance: Pick<Guidance, "part">, reading?: Reading): (kind: string, reader: AgentRef) => Promise<KindSlice[]> {
  return async (kind, reader) => {
    const [turn, words] = await Promise.all([prompt(), promptWords(guidance)]);
    if (turn === undefined) return [];
    const out: KindSlice[] = [];
    for (const slice of turn.slices) {
      if (slice.kind !== kind || slice.marker === "") continue;
      const items = await findName(turn, slice.marker, reader, reading);
      if (items === undefined) continue;
      out.push({ name: `prompt:${slice.marker}`, text: laid(items, words), ...(slice.line !== undefined ? { title: slice.line } : {}) });
    }
    return out;
  };
}
