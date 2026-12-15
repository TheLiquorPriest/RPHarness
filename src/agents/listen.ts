// `listen` (release 1.2.2's design, section 6.2): the words said to the caller, or into the shared
// windows it owns or writes, that it has not heard yet; it waits for the next while what it woke is at
// work, or until the sessions it names are idle. Described by `.tools/listen.md`; what it does is the
// team's (`TeamWork.listen`).
import type { JsonValue } from "../contract";
import { argumentsOf, fieldsOf, type OwnTool, type ToolText } from "../tools/kit";
import { type ListenCall, namesOf, type TeamWork } from "./tools";

/** A list of names, or one name written alone. */
function oneOrMany(args: Readonly<Record<string, JsonValue>>, name: string): string[] {
  const value = args[name];
  const names = typeof value === "string" ? [value] : namesOf(args, name);
  return [...new Set(names.map((each) => each.trim()).filter((each) => each !== ""))];
}

export function listenTool(work: TeamWork, own: ToolText | undefined): OwnTool {
  const names = { type: "array", items: { type: "string" } };
  return {
    name: "listen",
    family: "agents",
    tier: "read",
    replay: "safe",
    description: own?.description ?? "",
    parameters: argumentsOf({ from: names, until: names }, [], own),
    run: (args, ctx) => {
      const given = fieldsOf(args);
      const call: ListenCall = { from: oneOrMany(given, "from"), until: oneOrMany(given, "until") };
      return work.listen(call, ctx);
    },
  };
}
