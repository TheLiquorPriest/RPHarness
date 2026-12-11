// `say` (release 1.2.2's design, section 6.2): words to a standing session of the chat (`@gm`,
// `@character:Mara`, the turn's lead as `@<its definition>`) or into a shared window by its name,
// with what goes with them by name. Described by `.tools/say.md`; what it does is the team's
// (`TeamWork.say`).
import type { JsonValue } from "../contract";
import { argumentsOf, fieldsOf, type OwnTool, text, type ToolText } from "../tools/kit";
import { filled, namesOf, type SayCall, type TeamWork, yesNo } from "./tools";

export function sayTool(work: TeamWork, own: ToolText | undefined): OwnTool {
  const names = { type: "array", items: { type: "string" } };
  return {
    name: "say",
    // It says words to whom its `to` names, as it finds them (a session by its name or the host's id for it, or a shared window): calls of one answer to the same one take effect in the answer's order.
    touches: (args, agent, callId) => work.named("say", text(fieldsOf(args), "to") ?? "", agent, callId),
    family: "agents",
    tier: "read",
    right: "speak",
    replay: "safe",
    description: own?.description ?? "",
    parameters: argumentsOf(
      {
        to: { type: "string" },
        text: { type: "string" },
        attach: names,
        hear: names,
        wait: { type: "boolean" },
        wake: { type: "boolean" },
        urgent: { type: "boolean" },
        for: { type: "string" },
        leave: names,
      },
      ["to", "text"],
      own,
    ),
    run: (args, ctx) => {
      const given: Readonly<Record<string, JsonValue>> = fieldsOf(args);
      const purpose = filled(given, "for");
      const leave = namesOf(given, "leave");
      const hear = Array.isArray(given["hear"]) ? namesOf(given, "hear") : undefined;
      const wait = yesNo(given, "wait");
      const wake = yesNo(given, "wake");
      const urgent = yesNo(given, "urgent");
      const call: SayCall = {
        to: (text(given, "to") ?? "").trim(),
        text: text(given, "text") ?? "",
        attach: namesOf(given, "attach"),
        ...(hear !== undefined ? { hear } : {}),
        ...(wait !== undefined ? { wait } : {}),
        ...(wake !== undefined ? { wake } : {}),
        ...(urgent !== undefined ? { urgent } : {}),
        ...(purpose !== undefined ? { for: purpose.trim() } : {}),
        ...(leave.length > 0 ? { leave } : {}),
      };
      return work.say(call, ctx);
    },
  };
}
