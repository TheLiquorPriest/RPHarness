// `todo` (§6.8): the agent's own list of the steps it set itself for this turn, ticked as it goes.
// Nothing in code waits on it. The list is a document of the agent's conversation (`KeptDocs.todo`),
// kept for the work it was written in (its turn, whatever run of it, or its job's or talk's run): a
// restart finds it, a fork has it as it stood, a handoff and a compaction leave it. It is shown in
// the live view, and its open items are a fact a rule can test (`todo.open`).
import type { AgentRef, TodoItem } from "../contract";
import { answer, argumentsOf, fieldsOf, type OwnTool, type ToolText, type Words } from "./kit";

export interface TodoDeps {
  words: Words;
  text: ToolText | undefined;
  /** The list changed: for the live view. */
  changed(agent: AgentRef, items: readonly TodoItem[]): void;
}

export function todo(deps: TodoDeps): OwnTool {
  return {
    name: "todo",
    // It changes the agent's own list: calls of one answer that change it take effect in the answer's order.
    touches: () => ["todo"],
    family: "todo",
    tier: "read",
    description: deps.text?.description ?? "",
    parameters: argumentsOf(
      {
        items: {
          type: "array",
          items: { type: "object", properties: { text: { type: "string" }, done: { type: "boolean" } }, required: ["text"] },
        },
      },
      ["items"],
      deps.text,
    ),
    async run(args, ctx) {
      const given = fieldsOf(args)["items"];
      const items: TodoItem[] = (Array.isArray(given) ? given : []).flatMap((item) => {
        const fields = fieldsOf(item);
        const itemText = fields["text"];
        return typeof itemText === "string" ? [{ text: itemText, done: fields["done"] === true }] : [];
      });
      await ctx.kept?.todo.write(ctx, items);
      deps.changed(ctx.agent, items);
      const open = items.filter((item) => !item.done).length;
      return answer(deps.words("todo", { open, done: items.length - open }));
    },
  };
}
