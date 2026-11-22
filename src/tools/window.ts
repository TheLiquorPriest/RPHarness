// `window` (series 1.2's plan, its section 7.2): an agent's hand on what its own requests carry. Asked
// with nothing, it lists its window (`Window.ledger`); asked to let things go, bring them back or hand
// off, it answers with what each change comes to and what the changes spare on each later call and
// cost once, and the window puts them in place at the agent's next request. Code refuses nothing and
// decides nothing for the agent: a change that cannot be made says why. Its answers are the lines of
// `.prompts/window.md`; its description and arguments are `.tools/window.md`.
import type { AgentRef, JsonObject, JsonValue } from "../contract";
import type { Asked, LedgerRow, Window, WindowAsk } from "../loop/window";
import { answer, argumentsOf, fieldsOf, type OwnTool, text, type ToolText, type Words } from "./kit";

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
    ...row.what,
    [row.kind]: true,
    [row.state]: true,
    ...(row.note !== undefined ? { note: row.note } : {}),
    ...(row.left !== undefined ? { [row.left]: true } : {}),
    ...(row.within !== undefined ? { within: row.within } : {}),
  };
}

/** What a call's changes come to, as lines: each change, the handoff, and what they spare and cost; each line given the fields it says. */
function said(asked: Asked, words: Words, weights: { cached: number; write: number }): string[] {
  const out: (string | undefined)[] = [];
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
  if (asked.handoff !== undefined) {
    out.push(words("handoff", { kept: asked.handoff.keep, ...(asked.handoff.keep.length > 0 ? { keeps: true } : {}) }));
    for (const name of asked.handoff.unknown) out.push(words("handoff_unknown", { name }));
  }
  if (asked.queued) {
    const fields = { following: asked.following, cost: asked.cost, write_weight: weights.write };
    out.push(asked.spared >= 0 ? words("spared", { ...fields, spared: asked.spared, saved: asked.saved, cached_weight: weights.cached }) : words("added", { ...fields, added: -asked.spared }));
  }
  return out.filter((line): line is string => line !== undefined && line !== "");
}

export function windowTool(deps: WindowToolDeps): OwnTool {
  return {
    name: WINDOW,
    family: WINDOW,
    tier: "read",
    description: deps.text?.description ?? "",
    parameters: argumentsOf(
      {
        let_go: { type: "array", items: { type: "object", properties: { name: { type: "string" }, note: { type: "string" } }, required: ["name"] } },
        bring_back: { type: "array", items: { type: "string" } },
        handoff: { type: "object", properties: { note: { type: "string" }, keep: { type: "array", items: { type: "string" } } }, required: ["note"] },
      },
      [],
      deps.text,
    ),
    async run(args, ctx) {
      const words = await deps.words();
      const window = deps.of(ctx.agent);
      if (window === undefined) return answer(words("no_window"), true);
      const given = fieldsOf(args);
      const handoff = given["handoff"] === undefined || given["handoff"] === null ? undefined : fieldsOf(given["handoff"]);
      const asked: WindowAsk = {
        letGo: names(given["let_go"]),
        bringBack: names(given["bring_back"]).map((item) => item.name),
        ...(handoff !== undefined ? { handoff: { note: text(handoff, "note") ?? "", keep: names(handoff["keep"]).map((item) => item.name) } } : {}),
      };
      if (asked.letGo.length === 0 && asked.bringBack.length === 0 && asked.handoff === undefined) {
        const { rows, tokens } = window.ledger();
        if (rows.length === 0) return answer(words("nothing"));
        const lines = [words("ledger", { count: rows.length, tokens }), ...rows.map((row) => words("item", rowFields(row)))];
        return answer(lines.filter((line): line is string => line !== undefined && line !== "").join("\n"));
      }
      const outcome = await window.ask(asked, ctx.callId);
      return answer(said(outcome, words, deps.weights()).join("\n"), !outcome.queued);
    },
  };
}
