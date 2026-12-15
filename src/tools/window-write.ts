// `window_write` (release 1.2.2's design, section 6): a part of a shared window written whole, or
// mended by a passage and what replaces it, by its owner or a writer; a part locked is the owner's
// alone to write, with a reason, kept as an amendment. The reply's parts are written so through the
// window `reply`, as `reply_edit` mends them, and after the reply went out, as `reply_edit`, not at
// all. Its answers are the lines of `.prompts/window.md`, that one `.prompts/tool-notices.md`'s; its
// description and arguments are `.tools/window_write.md`.
import type { PartEdit } from "../reply/draft";
import type { SharedWindows } from "../windows/api";
import { answer, argumentsOf, fieldsOf, type OwnTool, text, type ToolText, type Words } from "./kit";
import { refusedLine, WINDOW } from "./window";

/** The tool's name; its family is `window`'s. */
export const WINDOW_WRITE = "window_write";

export interface WindowWriteDeps {
  /** The run's shared windows; none: there are none here. */
  shared?: SharedWindows;
  /** The lines of its answers (`.prompts/window.md`). */
  words(): Promise<Words>;
  /** The lines of the tools' answers (`.prompts/tool-notices.md`): a part of the reply written after it went out is answered as `reply_edit` answers it (`second_reply`). */
  notices: Words;
  text: ToolText | undefined;
}

export function windowWriteTool(deps: WindowWriteDeps): OwnTool {
  return {
    name: WINDOW_WRITE,
    // It writes a window of the agent's: calls of one answer that change its windows take effect in the answer's order.
    touches: () => ["windows"],
    family: WINDOW,
    tier: "read",
    description: deps.text?.description ?? "",
    parameters: argumentsOf(
      {
        window: { type: "string" },
        part: { type: "string" },
        text: { type: "string" },
        old: { type: "string" },
        new: { type: "string" },
        all: { type: "boolean" },
        reason: { type: "string" },
      },
      ["window", "part"],
      deps.text,
    ),
    async run(args, ctx) {
      const words = await deps.words();
      if (deps.shared === undefined) return answer(words("no_shared"), true);
      const given = fieldsOf(args);
      const window = text(given, "window")?.trim() ?? "";
      const part = text(given, "part")?.trim() ?? "";
      const whole = text(given, "text");
      const old = text(given, "old");
      const change: PartEdit | undefined = whole !== undefined ? { text: whole } : old !== undefined ? { old, new: text(given, "new") ?? "", all: given["all"] === true } : undefined;
      if (change === undefined) return answer(words("write_nothing", { window, part }), true);
      const reason = text(given, "reason")?.trim();
      const rooms = deps.shared.forCall ? deps.shared.forCall(ctx.admission) : deps.shared;
      const got = await rooms.write(ctx.agent, window, part, change, reason === "" ? undefined : reason);
      const evidence = got.receipt ? { receipts: [got.receipt] } : {};
      const newest = "ok" in got ? got.ok.parts.find((one) => one.name === part)?.versions.at(-1) : undefined;
      if (!newest && got.receipt?.state === "committed") {
        return { ...answer(words("shared_committed_unavailable", { window })), ...evidence };
      }
      if (!("ok" in got)) return { ...answer(got.refused === "released" ? deps.notices("second_reply") : got.refused === "part_out" ? deps.notices("part_out", { part }) : refusedLine(got, words), true), ...evidence };
      const line = newest?.reason !== undefined ? "amended" : "text" in change ? "wrote" : "edited";
      return { ...answer(words(line, { window, part, version: newest?.version ?? 0, ...(newest?.reason !== undefined ? { reason: newest.reason } : {}), ...(newest !== undefined ? { length: newest.text.length } : {}) })), ...evidence };
    },
  };
}
