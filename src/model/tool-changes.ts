// How a model's API takes a tool added in the middle of a conversation, as pi-ai writes its requests
// (4.84): natively, in place, by Anthropic's own blocks (`native`); in place, with no words, by an
// OpenAI chat-completions server's system tools or a Responses server's tool search (`additions`);
// or not at all (`none`). A Responses server that takes tools only as `additional_tools` items with
// pi-ai's own notices before them is `none` too: what pi-ai would say there is words of its own to
// a model. A model that takes them is one a tool `tool_search` finds is loaded on (it becomes one of
// the agent's own); any other keeps `tool_use`.
//
// Each call is made on its own model, which may not be the one its agent's tools were loaded on (a
// call carried to the connection for refused calls, a stand-in for a gone connection, a model set
// for one call): where the call's model takes none (`none`), its request declares the tools later
// system messages added with the opening's, as they stand at the call, and those messages carry
// nothing of tools (`declaredFor`). So such a model is offered the loaded tools, and no request ever
// carries pi-ai's own words of a tool change.
//
// The case for code of RPH's own (RULES, "Built on Pi"): pi-ai decides this inside each API's
// request code from the model's compat and does not export the decision whole. Its rules are read
// here as each API reads them, the Responses one through pi-ai's own exported function, and
// `test/model/tool-changes.test.ts` asks pi-ai's request code itself for each outcome, so a change of
// pi-ai's rules fails there.
import { type Api, contentText, getCurrentTools, type Message, type Model } from "@earendil-works/pi-ai";
import { getResponsesToolSupport } from "@earendil-works/pi-ai/api/openai-responses-shared";
import { compatSays } from "./transcript";

/** How a model takes a tool added in the middle of a conversation. */
export type ToolChanges = "native" | "additions" | "none";

/** How `model` takes a tool added in the middle of a conversation, as its API's request code decides. */
export function toolChangesOf(model: Model<Api>): ToolChanges {
  const on = (flag: string): boolean => compatSays(model, flag);
  switch (model.api) {
    case "anthropic-messages":
      return on("supportsMidConvoSystemMessages") && on("supportsMidConvoToolChanges") ? "native" : "none";
    case "openai-completions":
      return on("supportsMidConvoSystemMessages") && on("supportsMidConvoToolAdditions") ? "additions" : "none";
    case "openai-responses":
    case "azure-openai-responses":
    case "openai-codex-responses":
      return getResponsesToolSupport({ supportsMidConvoSystemMessages: on("supportsMidConvoSystemMessages"), supportsAdditionalTools: on("supportsAdditionalTools"), supportsToolSearch: on("supportsToolSearch") }) === "additions" ? "additions" : "none";
    default:
      return "none";
  }
}

/**
 * A call's messages as `model` takes the tools its later system messages add and take away: as they
 * are where it takes them there; else the opening (the leading system message) declares the tools
 * as they stand at the call (pi-ai's `getCurrentTools`), and each later message keeps its text alone,
 * one that held nothing else left out. The messages themselves where nothing is to be moved.
 */
export function declaredFor(messages: readonly Message[], model: Model<Api>): readonly Message[] {
  const changes = (message: Message): boolean => message.role === "system" && ((message.toolsAdded?.length ?? 0) > 0 || (message.toolsRemoved?.length ?? 0) > 0);
  const [opening] = messages;
  if (opening?.role !== "system" || !messages.some((message, at) => at > 0 && changes(message)) || toolChangesOf(model) !== "none") return messages;
  const tools = getCurrentTools(messages);
  return messages.flatMap((message, at): Message[] => {
    if (at === 0) return [{ ...opening, toolsAdded: tools }];
    if (message.role !== "system" || !changes(message)) return [message];
    const { toolsAdded: _added, toolsRemoved: _removed, ...kept } = message;
    return contentText(kept.content) === "" && kept.sections === undefined ? [] : [kept];
  });
}
