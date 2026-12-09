// How a model's API takes a tool added in the middle of a conversation, as pi-ai writes its requests
// (4.84): natively, in place, by Anthropic's own blocks (`native`); in place, with no words, by an
// OpenAI chat-completions server's system tools or a Responses server's tool search (`additions`);
// or not at all (`none`). A Responses server that takes tools only as `additional_tools` items with
// pi-ai's own notices before them is `none` too: what pi-ai would say there is words of its own to
// a model. A model that takes them is one a tool `tool_search` finds is loaded on (it becomes one of
// the agent's own); any other keeps `tool_use`.
//
// The case for code of RPH's own (RULES, "Built on Pi"): pi-ai decides this inside each API's
// request code from the model's compat and does not export the decision whole. Its rules are read
// here as each API reads them, the Responses one through pi-ai's own exported function, and
// `test/model/tool-changes.test.ts` asks pi-ai's request code itself for each outcome, so a change of
// pi-ai's rules fails there.
import type { Api, Model } from "@earendil-works/pi-ai";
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
