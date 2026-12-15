// `window` (series 1.2's plan, its section 7.2): an agent's hand on what its own requests carry. Asked
// with nothing, it lists its window (`Window.ledger`); asked to let things go, bring them back or hand
// off, it answers with what each change comes to and what the changes spare on each later call and
// cost once, and the window puts them in place at the agent's next request. Code refuses nothing and
// decides nothing for the agent: a change that cannot be made says why. Its answers are the lines of
// `.prompts/window.md`; its description and arguments are `.tools/window.md`.
//
// On a model that loads the tools `tool_search` finds (`LoopToolCtx.loads`), each tool it loaded is
// a thing of the window too, `tool:<name>`: listed after the rest, let go of (no longer offered to
// the model) and brought back (offered again) as the others are, each change standing from the next
// request; what it spares and costs is said by how the model takes it. A handoff keeps them.
//
// Shared windows (release 1.2.2's design, section 6) are rooms it opens into its own window (`open`,
// `close`) and, as their owner, makes, locks and changes the members of (`make`, `lock`, `members`);
// what one call asks of them is done first, in that order, then what it asks of its own window.
import type { AgentRef, JsonObject, JsonValue, Receipt } from "../contract";
import type { LoadedTools } from "../loop/types";
import type { Asked, LedgerRow, Window, WindowAsk } from "../loop/window";
import type { SharedWindows, WindowAnswer, WindowLife, WindowMember } from "../windows/api";
import { listOnce } from "../files/template";
import { answer, argumentsOf, DATA, fieldsOf, type OwnTool, text, type ToolText, type Words } from "./kit";

/** The tool's name, and its family's. */
export const WINDOW = "window";

export interface WindowToolDeps {
  /** The window of the agent that calls, where it has one. */
  of(agent: AgentRef): Window | undefined;
  /** The lines of its answers (`.prompts/window.md`). */
  words(): Promise<Words>;
  text: ToolText | undefined;
  /** `limits.cachedWeight` and `limits.cacheWriteWeight`, which its answers name. */
  weights(): { cached: number; write: number };
  /** The run's shared windows; none: there are none here. */
  shared?: SharedWindows;
  /** A member as written (`@<definition>:<name>`, a definition's name, `*`), as the window keeps it: a session's name as the key the host finds for it, or nobody, with the nearest names it gives. None: kept as written. */
  member?(who: string): Promise<{ who: string } | { nobody: true; near?: string[] }>;
}

const LIVES: readonly WindowLife[] = ["turn", "scene", "chat"];

/** The members a list argument gives: each `{who, as}`, `as` a writer or a reader (a writer where it says neither). */
function membersOf(value: JsonValue | undefined): WindowMember[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const fields = fieldsOf(item);
    const who = typeof item === "string" ? item : text(fields, "who");
    if (who === undefined || who.trim() === "") return [];
    return [{ who: who.trim(), as: text(fields, "as") === "reader" ? ("reader" as const) : ("writer" as const) }];
  });
}

/** A shared window's refusal as its line (`shared_<why>`), with what it names. */
export function refusedLine(refused: Exclude<WindowAnswer, { ok: unknown }>, words: Words): string | undefined {
  return words(`shared_${refused.refused}`, { window: refused.window, ...(refused.part !== undefined ? { part: refused.part } : {}), ...(refused.owner !== undefined ? { owner: refused.owner } : {}), ...(refused.times !== undefined ? { times: refused.times } : {}), ...(refused.who !== undefined ? { who: refused.who } : {}), ...(refused.near !== undefined ? { near: listOnce(refused.near) } : {}) });
}

/** The members a change names, each as the window keeps it (`WindowToolDeps.member`); the first that names nobody refuses the whole change. */
async function membersNamed(whos: readonly string[], window: string, member: WindowToolDeps["member"]): Promise<string[] | Exclude<WindowAnswer, { ok: unknown }>> {
  if (member === undefined) return [...whos];
  const kept: string[] = [];
  for (const who of whos) {
    const got = await member(who);
    if ("nobody" in got) return { refused: "no_member", window, who, ...(got.near !== undefined ? { near: got.near } : {}) };
    kept.push(got.who);
  }
  return kept;
}

/**
 * The members a change takes out, each as the window keeps it: a session's name as the key the host
 * finds for it, and as written too where the window holds it so; one the host finds nobody for, as
 * written. Taking out is never refused for a name.
 */
async function removed(whos: readonly string[], agent: AgentRef, window: string, shared: SharedWindows, member: WindowToolDeps["member"]): Promise<string[]> {
  if (member === undefined || whos.length === 0) return [...whos];
  const view = await shared.read(agent, window);
  const held = "ok" in view ? new Set([view.ok.members.owner, ...view.ok.members.writers, ...view.ok.members.readers]) : new Set<string>();
  const out = new Set<string>();
  for (const who of whos) {
    const got = await member(who);
    if ("nobody" in got) out.add(who);
    else {
      out.add(got.who);
      if (held.has(who)) out.add(who);
    }
  }
  return [...out];
}

/** What one call asks of shared windows, done in order: each answer's line, and whether any was refused. */
async function sharedAsked(given: Readonly<Record<string, JsonValue>>, agent: AgentRef, window: Window | undefined, shared: SharedWindows | undefined, member: WindowToolDeps["member"], words: Words, receipts: Receipt[]): Promise<{ lines: string[]; refused: boolean; asked: boolean }> {
  const make = given["make"] === undefined || given["make"] === null ? undefined : fieldsOf(given["make"]);
  const members = given["members"] === undefined || given["members"] === null ? undefined : fieldsOf(given["members"]);
  const lock = given["lock"] === undefined || given["lock"] === null ? undefined : fieldsOf(given["lock"]);
  const open = names(given["open"]).map((item) => item.name.trim());
  const close = names(given["close"]).map((item) => item.name.trim());
  const asked = make !== undefined || members !== undefined || lock !== undefined || open.length > 0 || close.length > 0;
  const lines: (string | undefined)[] = [];
  let refused = false;
  if (!asked) return { lines: [], refused, asked };
  if (shared === undefined) return { lines: [words("no_shared") ?? ""].filter((line) => line !== ""), refused: true, asked };
  /** An answer's line: what it did (`done`, with the fields it says), or why it was refused. */
  const said = (got: WindowAnswer, done: string, fields: JsonObject): void => {
    if (got.receipt) receipts.push(got.receipt);
    if ("ok" in got) lines.push(words(done, fields));
    else if (got.receipt?.state === "committed") lines.push(words("shared_committed_unavailable", { window: got.window }));
    else {
      refused = true;
      lines.push(refusedLine(got, words));
    }
  };
  if (make !== undefined) {
    const name = text(make, "name")?.trim() ?? "";
    const life = LIVES.find((one) => one === text(make, "life")) ?? "turn";
    const parts = Array.isArray(make["parts"]) ? make["parts"].flatMap((item) => {
      const fields = fieldsOf(item);
      const part = text(fields, "name");
      return part === undefined ? [] : [{ name: part.trim(), text: text(fields, "text") ?? "" }];
    }) : [];
    const asked = membersOf(make["members"]);
    const named = await membersNamed(asked.map((one) => one.who), name, member);
    // Made weighty, a piece woken through it runs on its purpose's weighty profile where one is named.
    const weighty = make["weighty"] === true ? { weighty: true as const } : {};
    const got = Array.isArray(named) ? await shared.make(agent, name, { life, ...weighty, members: asked.map((one, at) => ({ who: named[at] ?? one.who, as: one.as })), parts }) : named;
    said(got, "made", { window: name, life, [life]: true, parts: "ok" in got ? got.ok.parts.length : 0 });
  }
  if (members !== undefined) {
    const name = text(members, "name")?.trim() ?? "";
    const asked = membersOf(members["add"]);
    const named = await membersNamed(asked.map((one) => one.who), name, member);
    const add = Array.isArray(named) ? asked.map((one, at) => ({ who: named[at] ?? one.who, as: one.as })) : [];
    const remove = Array.isArray(named) ? await removed(names(members["remove"]).map((item) => item.name.trim()), agent, name, shared, member) : [];
    const got = Array.isArray(named) ? await shared.members(agent, name, { ...(add.length > 0 ? { add } : {}), ...(remove.length > 0 ? { remove } : {}) }) : named;
    said(got, "members_changed", { window: name, ...(add.length > 0 ? { added: listOnce(add.map((one) => `${one.who} (${one.as})`)) } : {}), ...(remove.length > 0 ? { removed: listOnce(remove) } : {}) });
  }
  if (lock !== undefined) {
    const name = text(lock, "name")?.trim() ?? "";
    const part = text(lock, "part")?.trim();
    const got = await shared.lock(agent, name, part === "" ? undefined : part);
    said(got, "locked", { window: name, ...(part !== undefined && part !== "" ? { part } : {}) });
  }
  for (const name of open) {
    if (window === undefined) {
      refused = true;
      lines.push(words("no_window"));
      break;
    }
    const admitted = await shared.reopen?.(agent, name);
    let got: WindowAnswer;
    if (admitted && "refused" in admitted) got = admitted;
    else if (admitted?.receipt?.state === "committed") {
      try {
        got = { ...await window.open(name), receipt: admitted.receipt };
      } catch {
        got = { refused: "unavailable", window: name, receipt: admitted.receipt };
      }
    } else got = await window.open(name);
    const role = "ok" in got ? shared.role(agent, name) : undefined;
    said(got, "opened", "ok" in got ? { window: name, life: got.ok.life, [got.ok.life]: true, parts: got.ok.parts.length, said: got.ok.conversation.length, ...(role !== undefined ? { role, [role]: true } : {}) } : {});
  }
  for (const name of close) {
    if (window?.close(name) === true) lines.push(words("closed", { window: name }));
    else {
      refused = true;
      lines.push(words("not_open", { window: name }));
    }
  }
  return { lines: lines.filter((line): line is string => line !== undefined && line !== ""), refused, asked };
}

/** The names a list argument gives, each as written: a text, or an object's `name`. */
function names(value: JsonValue | undefined): { name: string; note?: string }[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (typeof item === "string") return item.trim() === "" ? [] : [{ name: item }];
    const fields = fieldsOf(item);
    const name = text(fields, "name");
    const note = text(fields, "note");
    return name === undefined || name.trim() === "" ? [] : [{ name, ...(note !== undefined && note.trim() !== "" ? { note } : {}) }];
  });
}

/** A ledger row as its line's fields: its name, size and age, what it is, and where it stands, each a flag the line can test. */
function rowFields(row: LedgerRow): JsonObject {
  return {
    name: row.name,
    tokens: row.tokens,
    age: row.age,
    [row.kind]: true,
    ...row.what,
    [row.state]: true,
    ...(row.note !== undefined ? { note: row.note } : {}),
    ...(row.left !== undefined ? { [row.left]: true } : {}),
    ...(row.within !== undefined ? { within: row.within } : {}),
  };
}

/** The prefix of a tool a search loaded, as the window names it. */
const TOOL = "tool:";

/** The tool a window name names, where it is one a search loaded (`tool:<name>`). */
function toolOf(name: string): string | undefined {
  const written = name.trim();
  return written.startsWith(TOOL) ? written.slice(TOOL.length).trim() : undefined;
}

/** A tool a search loaded, as the list's line for it says it. */
function toolRow(tool: ReturnType<LoadedTools["list"]>[number]): JsonObject {
  return { name: `${TOOL}${tool.name}`, tokens: tool.tokens, age: tool.age, loaded: true, [tool.offered ? "carried" : "let_go"]: true, ...(tool.note !== undefined ? { note: tool.note } : {}) };
}

/** What a call's changes of loaded tools come to: each change's lines, what they spare each later call and what the next writes again, and whether any was made. */
interface ToolsDone {
  lines: string[];
  spared: number;
  following: number;
  /** A change was made; one on a model that takes it in its place says its cost itself (`native_change`), and is not summed. */
  made: boolean;
  summed: boolean;
}

/** Lets go of and brings back the loaded tools a call asks for, in the order asked: each refused as any thing is, else put in place from the next request. */
async function toolsChanged(asks: readonly { op: "let_go" | "bring_back"; name: string; note?: string }[], loads: LoadedTools | undefined, words: Words): Promise<ToolsDone> {
  const done: ToolsDone = { lines: [], spared: 0, following: 0, made: false, summed: false };
  const asked = new Set<string>();
  for (const { op, name, note } of asks) {
    const shown = name.trim();
    const bare = toolOf(shown) ?? "";
    const tool = loads?.list().find((one) => one.name === bare);
    const refused = asked.has(bare) ? "twice" : tool === undefined ? "unknown" : op === "let_go" && !tool.offered ? "already" : op === "bring_back" && tool.offered ? "not_let_go" : undefined;
    if (refused !== undefined || tool === undefined || loads === undefined) {
      done.lines.push(words(refused ?? "unknown", { name: shown }) ?? "");
      continue;
    }
    asked.add(bare);
    const noted = note === undefined ? undefined : { note, line: words("note_line", { name: shown, tokens: tool.tokens, note }) ?? "" };
    const got = await loads.offer(bare, op === "bring_back", noted);
    done.made = true;
    done.lines.push(words(op === "bring_back" ? "tool_back" : noted !== undefined ? "tool_noted" : "tool_let_go", { name: shown, tokens: tool.tokens, ...(noted !== undefined ? { line: got.line } : {}) }) ?? "");
    if (loads.changes === "native") done.lines.push(words("native_change", { tokens: got.block }) ?? "");
    else {
      done.spared += got.spared;
      done.following = Math.max(done.following, got.following);
      done.summed = true;
    }
  }
  done.lines = done.lines.filter((line) => line !== "");
  return done;
}

/** What a call's changes come to, as lines: each change, then the loaded tools' (`tools`), the handoff, and what they spare and cost together; each line given the fields it says. */
function said(asked: Asked | undefined, tools: ToolsDone, loaded: string[], words: Words, weights: { cached: number; write: number }): string[] {
  const out: (string | undefined)[] = [];
  if (asked === undefined) {
    out.push(...tools.lines);
    if (tools.summed) out.push(summary(tools.spared, tools.following, words, weights));
    return out.filter((line): line is string => line !== undefined && line !== "");
  }
  for (const change of asked.changes) {
    if (!change.ok) {
      out.push(words(change.why, { name: change.name, ...(change.within !== undefined ? { within: change.within } : {}) }));
      continue;
    }
    // What stands in its place while it is let go, in tokens: what the request holds of it less what each later call is spared by it.
    if (change.op === "let_go") out.push(words(change.note === true ? "noted" : "let_go", { name: change.name, tokens: change.tokens, line: change.tokens - change.spared }));
    else if (change.after === true) out.push(words("back_after", { name: change.name, added: -change.spared }));
    else out.push(words("back", { name: change.name, tokens: change.tokens, line: change.tokens + change.spared, ...(change.still !== undefined ? { partly: true, inside: change.still } : {}) }));
  }
  out.push(...tools.lines);
  if (asked.handoff !== undefined) {
    out.push(words("handoff", { kept: asked.handoff.keep, ...(asked.handoff.keep.length > 0 ? { keeps: true } : {}), ...(loaded.length > 0 ? { loaded } : {}) }));
    for (const name of asked.handoff.unknown) out.push(words("handoff_unknown", { name }));
  }
  if (asked.queued || tools.summed) out.push(summary(asked.spared + tools.spared, Math.max(asked.following, tools.following), words, weights));
  return out.filter((line): line is string => line !== undefined && line !== "");
}

/** What the changes of a call spare each later call (less than 0: what they add) and what the next call writes to the cache again, once. */
function summary(spared: number, following: number, words: Words, weights: { cached: number; write: number }): string | undefined {
  const fields = { following, cost: Math.round(following * weights.write), write_weight: weights.write };
  return spared >= 0 ? words("spared", { ...fields, spared, saved: Math.round(spared * weights.cached), cached_weight: weights.cached }) : words("added", { ...fields, added: -spared });
}

/**
 * What the window tool gives a program, the same thing its words say: an answer that gives its list,
 * the list (each item with the fields its line names, and the tokens they hold); any other, each line
 * it said, by the line's name in its file and the fields it was said with.
 */
const LIST_DATA = {
  oneOf: [
    DATA.object({ tokens: DATA.count, items: DATA.list(DATA.object({ name: DATA.string, tokens: DATA.count }, ["name", "tokens"])) }, ["tokens", "items"]),
    DATA.object({ lines: DATA.list(DATA.object({ line: DATA.string, fields: { type: "object" } }, ["line", "fields"])) }, ["lines"]),
  ],
};

/** The ledger line name for a row's kind: `piece_item`, `scene_item`, `thinking_item`, else `item`. */
function itemLine(row: LedgerRow, lines: Words): string | undefined {
  const fields = rowFields(row);
  if (row.kind === "piece") return lines("piece_item", fields) ?? lines("item", fields);
  if (row.kind === "scene") return lines("scene_item", fields) ?? lines("item", fields);
  if (row.kind === "thinking") return lines("thinking_item", fields) ?? lines("item", fields);
  return lines("item", fields);
}

/** The window's list as a value: its items' fields as their lines name them, loaded tools last. */
function listOf(window: Window | undefined, loads: LoadedTools | undefined): JsonValue {
  const { rows, tokens } = window?.ledger() ?? { rows: [], tokens: 0, underWay: { words: 0, thinking: 0, args: 0, answers: 0 } };
  return { tokens, items: [...rows.map(rowFields), ...(loads?.list() ?? []).map(toolRow)] };
}

export function windowTool(deps: WindowToolDeps): OwnTool {
  const member = { type: "object", properties: { who: { type: "string" }, as: { type: "string", enum: ["writer", "reader"] } }, required: ["who"] };
  return {
    name: WINDOW,
    // The model's alone: it lets go of and brings back what the agent's own window holds, which a script has none of.
    callers: ["model"],
    // It opens, lets go of and brings back the agent's windows: calls of one answer that change its windows take effect in the answer's order.
    touches: () => ["windows"],
    family: WINDOW,
    tier: "read",
    description: deps.text?.description ?? "",
    ...(deps.text?.describedWith !== undefined ? { describedWith: deps.text.describedWith } : {}),
    parameters: argumentsOf(
      {
        let_go: { type: "array", items: { type: "object", properties: { name: { type: "string" }, note: { type: "string" } }, required: ["name"] } },
        bring_back: { type: "array", items: { type: "string" } },
        handoff: { type: "object", properties: { note: { type: "string" }, keep: { type: "array", items: { type: "string" } } }, required: ["note"] },
        open: { type: "array", items: { type: "string" } },
        close: { type: "array", items: { type: "string" } },
        make: {
          type: "object",
          properties: { name: { type: "string" }, life: { type: "string", enum: [...LIVES] }, members: { type: "array", items: member }, parts: { type: "array", items: { type: "object", properties: { name: { type: "string" }, text: { type: "string" } }, required: ["name", "text"] } }, weighty: { type: "boolean" } },
          required: ["name", "life"],
        },
        lock: { type: "object", properties: { name: { type: "string" }, part: { type: "string" } }, required: ["name"] },
        members: { type: "object", properties: { name: { type: "string" }, add: { type: "array", items: member }, remove: { type: "array", items: { type: "string" } } }, required: ["name"] },
      },
      [],
      deps.text,
    ),
    dataSchema: LIST_DATA,
    async run(args, ctx) {
      const lines = await deps.words();
      // Each line said, by its name and its fields: what an answer that gives no list gives a program.
      const told: JsonValue[] = [];
      const words: Words = (name, fields) => {
        told.push({ line: name, fields: Object.fromEntries(Object.entries(fields ?? {}).filter((entry): entry is [string, JsonValue] => entry[1] !== undefined)) });
        return lines(name, fields);
      };
      const window = deps.of(ctx.agent);
      const given = fieldsOf(args);
      const rooms = deps.shared?.forCall ? deps.shared.forCall(ctx.admission) : deps.shared;
      const receipts: Receipt[] = [];
      const shared = await sharedAsked(given, ctx.agent, window, rooms, deps.member, words, receipts);
      const evidence = receipts.length ? { receipts } : {};
      const handoff = given["handoff"] === undefined || given["handoff"] === null ? undefined : fieldsOf(given["handoff"]);
      // A loaded tool (`tool:<name>`) is let go of and brought back by its agent's hand on its tools, every other thing by its window.
      const letGo = names(given["let_go"]);
      const bringBack = names(given["bring_back"]).map((item) => item.name);
      const toolAsks = [...letGo.filter((item) => toolOf(item.name) !== undefined).map((item) => ({ op: "let_go" as const, ...item })), ...bringBack.filter((name) => toolOf(name) !== undefined).map((name) => ({ op: "bring_back" as const, name }))];
      const asked: WindowAsk = {
        letGo: letGo.filter((item) => toolOf(item.name) === undefined),
        bringBack: bringBack.filter((name) => toolOf(name) === undefined),
        ...(handoff !== undefined ? { handoff: { note: text(handoff, "note") ?? "", keep: names(handoff["keep"]).map((item) => item.name) } } : {}),
      };
      const own = asked.letGo.length > 0 || asked.bringBack.length > 0 || asked.handoff !== undefined;
      if (shared.asked && !own && toolAsks.length === 0) return { ...answer(shared.lines.join("\n"), shared.refused), ...evidence, data: { lines: told } };
      if (window === undefined) return { ...evidence, ...answer([...shared.lines, words("no_window")].filter((line) => line !== undefined && line !== "").join("\n"), true) };
      if (!own && toolAsks.length === 0) {
        const { rows, tokens, underWay } = window.ledger();
        const tools = ctx.loads?.list() ?? [];
        const hasUnderWay = underWay.words + underWay.thinking + underWay.args + underWay.answers > 0 || rows.some((row) => row.kind === "piece");
        if (rows.length === 0 && tools.length === 0 && !hasUnderWay) return { ...answer(lines("nothing")), data: listOf(window, ctx.loads) };
        const listed = [
          lines("ledger", { count: rows.length + tools.length, tokens }),
          ...rows.map((row) => itemLine(row, lines)),
          ...tools.map((tool) => lines("item", toolRow(tool))),
          ...(hasUnderWay ? [lines("under_way", { ...underWay })] : []),
        ];
        return { ...answer(listed.filter((line): line is string => line !== undefined && line !== "").join("\n")), data: listOf(window, ctx.loads) };
      }
      const outcome = own ? await window.ask(asked, ctx.callId) : undefined;
      const tools = await toolsChanged(toolAsks, ctx.loads, words);
      // A handoff keeps the tools loaded and offered, and names them.
      const loaded = (ctx.loads?.list() ?? []).flatMap((tool) => (tool.offered ? [`${TOOL}${tool.name}`] : []));
      // A handoff asked is its engine's own: the message its agent's work goes on from, in place of its whole context from this round's end.
      const handed = outcome?.handoff !== undefined ? window.handedText() : undefined;
      return { ...answer([...shared.lines, ...said(outcome, tools, loaded, words, deps.weights())].join("\n"), shared.refused || !(outcome?.queued === true || tools.made)), ...evidence, data: { lines: told }, ...(handed !== undefined ? { handoff: handed } : {}) };
    },
  };
}
