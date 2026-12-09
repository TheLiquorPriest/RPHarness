// The chat's own layered parts for the Prompts page (C17, C-12; §14): a prompt part, a tool's
// description or a skill read as the chat's levels give it; a part rendered with given values, or
// previewed from a draft with the values it was last rendered with for an agent of the chat; and the
// keepers of those values, one for each run, which a run's guidance tells each render
// (`GuidanceOptions.rendered`), kept in the host's store by user, chat and part. A harness holds the
// keepers' writes that have not landed, so that it writes nothing more once it is closed. Everything
// here reads, save the keepers' own record.

import type { Environment, FilesPort, FileText, JsonObject, JsonValue, Log, PartFileKind, PartsApi, RunScope, Scope, StorePort } from "../contract/index";
import { textHash } from "../prompt/text";
import { keySegment } from "../keys";
import type { Fields, GuidanceOptions, PartKind, PromptPart, Template } from "./api";
import { loadGuidance } from "./guidance";
import { parsePart } from "./parts";

/** The store's key of a part's last fields in a chat, or, for a job of no chat, the user's own: the part's name a key segment for each of its pieces (`keySegment`). */
function fieldsKey(chat: string | undefined, kind: PartKind, name: string): string {
  return `parts/fields/${chat === undefined ? "user" : textHash(chat)}/${kind}/${name.split("/").map((piece) => keySegment(piece)).join("/")}`;
}

/** The store's key of which sessions wrote each of a chat's parts' last values, by the fields' key: the sessions a forget looks for. */
function writersKey(chat: string | undefined): string {
  return `parts/written/${chat === undefined ? "user" : textHash(chat)}`;
}

/**
 * Notes that `session`'s run wrote the values at `key`, at `turn` (`<session>@<turn>` beside it):
 * alone where it wrote them whole, beside the others where it wrote one line of them.
 */
async function wrote(store: StorePort, user: string, chat: string | undefined, key: string, session: string, turn: string | undefined, whole: boolean): Promise<void> {
  const by = [session, ...(turn !== undefined ? [`${session}@${turn}`] : [])];
  await store.update({ user }, writersKey(chat), (current) => {
    const writers = typeof current === "object" && current !== null && !Array.isArray(current) ? current : {};
    const before = Array.isArray(writers[key]) ? (writers[key] as string[]) : [];
    return { ...writers, [key]: whole ? by : [...new Set([...before, ...by])] };
  });
}

/** A helper a forget takes that ran in another session's run: its handle, and that run's session and turn. */
export interface HelperRan {
  handle: string;
  session: string;
  turn: string;
}

/**
 * Takes, or with `plan` counts, the chat's parts' last values that any of `sessions` wrote: their
 * render's whole values, the session's words among them. A helper is its starter's: values a run
 * of a session that stays wrote for one of `helpers` (written at that run's turn, for that agent)
 * go too. Values no note names a writer of (kept before the notes were) may be any session's, and
 * go too. Answers how many records.
 */
export async function forgetFields(store: StorePort, user: string, chat: string, sessions: ReadonlySet<string>, plan: boolean, helpers: readonly HelperRan[] = []): Promise<number> {
  const prefix = `parts/fields/${textHash(chat)}/`;
  const keys = await store.list({ user }, prefix);
  const current = await store.get({ user }, writersKey(chat));
  const writers = typeof current === "object" && current !== null && !Array.isArray(current) ? current : {};
  const gone: string[] = [];
  for (const key of keys) {
    const by = writers[key];
    if (!Array.isArray(by) || by.some((one) => typeof one === "string" && sessions.has(one))) {
      gone.push(key);
      continue;
    }
    const ran = helpers.filter((helper) => by.includes(`${helper.session}@${helper.turn}`));
    if (ran.length === 0) continue;
    const value = await store.get({ user }, key);
    const agent = typeof value === "object" && value !== null && !Array.isArray(value) ? value["agent"] : undefined;
    if (ran.some((helper) => helper.handle === agent)) gone.push(key);
  }
  if (plan || gone.length === 0) return gone.length;
  for (const key of gone) await store.delete({ user }, key);
  await store.update({ user }, writersKey(chat), (now) => {
    if (typeof now !== "object" || now === null || Array.isArray(now)) return now;
    return Object.fromEntries(Object.entries(now).filter(([key]) => !gone.includes(key)));
  });
  return gone.length;
}

const KIND: Record<"prompt" | "tool", PartKind> = { prompt: "prompts", tool: "tools" };

/** Values as JSON: a field left undefined is left out. */
function asJson(fields: Fields): JsonObject {
  return JSON.parse(JSON.stringify(fields)) as JsonObject;
}

/**
 * The keepers of the values parts were rendered with, for one harness. A run's guidance is given one
 * (`keeper`): each render's values, kept as the part's last (of a part of lines, by the line's name),
 * written to the store once the render's moment has passed, so a part rendered many times in one step
 * is written once. What is not yet written is held here until it has landed (`settled`): a harness
 * that closes waits for it, so its host can move or delete its data the moment `close()` returns.
 */
export class PartFields {
  /** The writes that are due or under way, each until it has landed. */
  readonly #writing = new Set<Promise<void>>();

  /** The keeper a run's guidance is given (`GuidanceOptions.rendered`). */
  keeper(store: StorePort, scope: RunScope, log: Log): NonNullable<GuidanceOptions["rendered"]> {
    const pending = new Map<string, { whole?: JsonObject; lines: Record<string, JsonObject> }>();
    let flushing = false;
    const flush = async (): Promise<void> => {
      flushing = false;
      const writes = [...pending.entries()];
      pending.clear();
      for (const [key, kept] of writes) {
        try {
          // Who wrote it, first: values whose writer is noted are taken by that session's forget alone.
          await wrote(store, scope.user, scope.chat, key, scope.session, scope.turn, kept.whole !== undefined);
          if (kept.whole !== undefined) await store.set({ user: scope.user }, key, kept.whole);
          else await store.update({ user: scope.user }, key, (current) => ({ ...(typeof current === "object" && current !== null && !Array.isArray(current) ? current : {}), ...kept.lines }));
        } catch (error) {
          log.warn("The values a part was rendered with could not be kept; its preview shows the ones before.", { key, error: error instanceof Error ? error.message : String(error) });
        }
      }
    };
    return (kind, name, fields, line) => {
      const key = fieldsKey(scope.chat, kind, name);
      const kept = pending.get(key) ?? { lines: {} };
      if (line === undefined) kept.whole = asJson(fields);
      else kept.lines[line] = asJson(fields);
      pending.set(key, kept);
      if (flushing) return;
      flushing = true;
      // Once the step that rendered is over; `flush` keeps its own failures, so the write never rejects.
      const { promise: later, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      const written = later.then(flush);
      this.#writing.add(written);
      void written.finally(() => this.#writing.delete(written));
    };
  }

  /** Resolves once every value kept so far is written; a value kept while it waits is waited for too. */
  async settled(): Promise<void> {
    while (this.#writing.size > 0) await Promise.allSettled([...this.#writing]);
  }
}

/** Every field a part names, in the order first named; of a part of lines, every line's. */
function fieldsOf(part: PromptPart): string[] {
  const templates: Template[] = part.format === "template" ? [part.template] : part.names.flatMap((n) => [part.lines.get(n)].filter((t): t is Template => t !== undefined));
  return [...new Set(templates.flatMap((template) => template.fields))];
}

/** A part rendered: a template with `values`; a part of lines line by line, each with its own values where `values` holds them by the line's name, else with `values`. */
function rendered(part: PromptPart, values: JsonObject): { text: string; missing: string[] } {
  if (part.format === "template") return part.render(values);
  const missing = new Set<string>();
  const lines: string[] = [];
  for (const name of part.names) {
    const own = values[name];
    const template = part.lines.get(name);
    if (template === undefined) continue;
    const done = template.render({ ...part.header, ...(typeof own === "object" && own !== null && !Array.isArray(own) ? own : values) });
    for (const field of done.missing) missing.add(field);
    lines.push(`${name}: ${done.text}`);
  }
  return { text: lines.join("\n"), missing: [...missing] };
}

export function partsApi(env: Pick<Environment, "files" | "store">): PartsApi {
  const files: FilesPort = env.files;
  const lastFields = async (scope: Scope, kind: "prompt" | "tool", name: string): Promise<JsonObject | undefined> => {
    const value: JsonValue | undefined = await env.store.get({ user: scope.user }, fieldsKey(scope.chat, KIND[kind], name));
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value : undefined;
  };
  return {
    async read(scope, kind: PartFileKind, name) {
      const found = await loadGuidance(files, scope).layered(kind === "skill" ? "skills" : KIND[kind], name);
      if (found === undefined) return undefined;
      const why = found.off ? "off" : found.broken ? "broken" : undefined;
      return { kind, name, text: found.text, path: found.path, level: found.level, inForce: why === undefined, ...(why !== undefined ? { why } : {}) };
    },

    async render(scope, kind, name, fields) {
      const guidance = loadGuidance(files, scope);
      const part = kind === "prompt" ? await guidance.part(name) : await guidance.tool(name);
      if (part === undefined) return undefined;
      return { fields: fieldsOf(part), ...rendered(part, fields), problems: [] };
    },

    async preview(scope, kind, name, text, fields) {
      const found = await loadGuidance(files, scope).layered(KIND[kind], name);
      const given = text ?? found?.text ?? "";
      const at = { path: found?.path ?? `${name}.md`, level: found?.level ?? "chat" };
      const lines = given.split("\n").length;
      const file: FileText = { status: "read", ...at, kind: "yours", text: given, start: 1, end: lines, lines, bytes: Buffer.byteLength(given, "utf8"), hash: textHash(given), modified: 0 };
      const { part, problems } = parsePart(file, name, KIND[kind], []);
      const shown = problems.map((p) => ({ ...(p.line !== undefined ? { line: p.line } : {}), message: p.message }));
      if (part === undefined) return { fields: [], missing: [], problems: shown };
      const values = fields ?? (await lastFields(scope, kind, name)) ?? {};
      return { fields: fieldsOf(part), ...rendered(part, values), problems: shown };
    },

    lastFields,

    async keep(scope, kind, name, fields) {
      const key = fieldsKey(scope.chat, KIND[kind], name);
      await wrote(env.store, scope.user, scope.chat, key, scope.session, scope.turn, true);
      await env.store.set({ user: scope.user }, key, fields);
    },
  };
}
