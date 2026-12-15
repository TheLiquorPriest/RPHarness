// Rights evaluation and unsectioned-run detection (`4.01-definitions.md`, sections 4, 5 and 8.2):
// maps a tool's declared `right` (`permissions.yml` key) to whether it is open to an agent's
// scenario-resolved definition and what state it resolves to (`"yes"`, `"own"`, `"perceive"`,
// `"write"`, `"lent"`, `"own-table"`, `"reply"`, `"merge"`).

import type { AgentWay, RunAs } from "../contract/index";
import type { AgentDefinition } from "./api";
import { EVERY, FOLDER_FILES } from "./folder";

/** Exact non-window right keys in `permissions.yml` (`4.01-definitions.md`, section 5). */
const KNOWN_RIGHTS = new Set([
  "speak",
  "start",
  "draw",
  "reply.mend",
  "reply.release",
  "sessions",
  "sessions.read",
  "sessions.pause",
  "sessions.stop",
  "sessions.tidy",
  "records.world",
  "records.story",
  "records.cast",
]);

/** Whether `right` is a valid `permissions.yml` right key (`speak`, `start`, `draw`, `windows.<name>`, `reply.*`, `sessions*`, `records.*`). */
export function isKnownRight(right: string): boolean {
  if (KNOWN_RIGHTS.has(right)) return true;
  if (right.startsWith("windows.")) return right.length > "windows.".length;
  return false;
}

/** Minimal tool shape needed to check whole-file record rights without circular imports. */
export interface RightTool {
  readonly name: string;
  readonly family: string;
  readonly right?: string;
  readonly from?: "rph" | "host" | "owner";
  readonly rightStates?: readonly string[];
  readonly reading?: true;
}

/** Minimal registry shape for checking whether a whole-file definition holds or reaches a record tool. */
export interface RightRegistry {
  all(): readonly RightTool[];
}

/** Whether a tool is held or reachable by a definition's `tools` / `outOfReach` / `toolStates` (ignoring rights). */
function wholeFileReaches(definition: Pick<AgentDefinition, "tools" | "outOfReach" | "toolStates">, tool: RightTool): boolean {
  if (definition.tools.includes(tool.name)) return true;
  if (definition.toolStates !== undefined && definition.toolStates.sections.length > 0) {
    for (const section of definition.toolStates.sections) {
      const own = section.tools[tool.name];
      if (own !== undefined) return own !== "off";
      const fam = section.families[tool.family];
      if (fam !== undefined) return fam !== "out";
      if (section.every !== undefined) return section.every !== "off";
    }
    return true;
  }
  return !definition.outOfReach.includes(tool.family);
}

/**
 * The resolved state of `right` for `definition`, or `undefined` when the right is closed.
 *
 * - Folder definitions (`form === "folder"`) read `permissions.yml` via `definition.keys`.
 * - Whole-file definitions (`form === "file"`) follow `4.01-definitions.md` section 8.2:
 *   `speaks:` and `starts:` as written; record rights open where it holds or reaches a tool naming
 *   that right; reply and window rights by window membership; none over another session unless
 *   explicitly held in `tools:`.
 * - Played-person invariant: a session playing a person (`played: true`) NEVER holds any `sessions*` right.
 */
export function rightState(
  definition: Pick<AgentDefinition, "form" | "keys" | "tools" | "outOfReach" | "toolStates" | "starts" | "speaks" | "draw" | "reply" | "sessions">,
  right: string,
  options: { registry?: RightRegistry; tool?: RightTool; played?: boolean; reading?: boolean } = {},
): string | undefined {
  // Played-person invariant: code enforces that a played character can never inspect or control other sessions.
  if (options.played === true && (right === "sessions" || right.startsWith("sessions."))) return undefined;

  if (right === "speak") {
    if (definition.form === "file") return definition.speaks === undefined || definition.speaks.length > 0 ? "yes" : undefined;
    if (definition.keys.entry("permissions", "speak", [EVERY])?.state === "yes") return "yes";
    return definition.keys.entries("permissions", "speak").some((e) => e.state === "yes") ? "yes" : undefined;
  }

  if (right === "start") {
    if (definition.form === "file") return definition.starts === undefined || definition.starts.length > 0 ? "yes" : undefined;
    if (definition.keys.entry("permissions", "start", [EVERY])?.state === "yes") return "yes";
    return definition.keys.entries("permissions", "start").some((e) => e.state === "yes") ? "yes" : undefined;
  }

  if (right === "draw") {
    return definition.draw === "yes" || definition.draw === "reply" ? definition.draw : undefined;
  }

  if (right.startsWith("windows.")) {
    const windowName = right.slice("windows.".length);
    if (definition.form === "file") return "write";
    const st = definition.keys.entry("permissions", "windows", [windowName])?.state;
    if (options.reading === true || options.tool?.reading === true) return st === "read" || st === "write" || st === "lent" ? st : undefined;
    return st === "write" || st === "lent" ? st : undefined;
  }

  if (right === "reply.mend") {
    if (definition.form === "file") return "yes";
    const st = definition.keys.key("permissions", "reply.mend")?.value;
    return st === "yes" || st === "lent" ? st : undefined;
  }

  if (right === "reply.release") {
    if (definition.form === "file") return "yes";
    return definition.keys.key("permissions", "reply.release")?.value === "yes" ? "yes" : undefined;
  }

  if (right === "sessions") {
    if (definition.form === "file") return definition.tools.includes("session") ? "yes" : undefined;
    for (const op of ["read", "pause", "stop", "tidy"] as const) {
      const v = definition.keys.key("permissions", `sessions.${op}`)?.value;
      if (v === "yes" || v === "own-table") return v;
    }
    return undefined;
  }

  if (right.startsWith("sessions.")) {
    if (definition.form === "file") {
      if (options.tool !== undefined) return definition.tools.includes(options.tool.name) ? "yes" : undefined;
      if (options.registry !== undefined) return options.registry.all().some((t) => t.right === right && definition.tools.includes(t.name)) ? "yes" : undefined;
      return undefined;
    }
    const v = definition.keys.key("permissions", right)?.value;
    if (right === "sessions.tidy") return v === "yes" ? "yes" : undefined;
    return v === "yes" || v === "own-table" ? v : undefined;
  }

  if (right === "records.world" || right === "records.story" || right === "records.cast") {
    if (definition.form === "file") {
      if (options.tool !== undefined) return wholeFileReaches(definition, options.tool) ? "yes" : undefined;
      if (options.registry !== undefined) return options.registry.all().some((t) => t.right === right && wholeFileReaches(definition, t)) ? "yes" : undefined;
      return "yes";
    }
    const v = definition.keys.key("permissions", right)?.value;
    if (right === "records.cast") return v === "yes" || v === "own" || v === "perceive" ? v : undefined;
    if (right === "records.world" && v === "merge") {
      const tool = options.tool;
      return tool?.from === "host" && tool.right === right && tool.rightStates?.includes(v) ? v : undefined;
    }
    return v === "yes" ? "yes" : undefined;
  }

  // Fallback for any custom/future right key on a folder definition.
  if (definition.form === "folder") {
    const v = definition.keys.key("permissions", right)?.value;
    return typeof v === "string" && v !== "no" && v !== "merge" ? v : undefined;
  }
  return options.tool !== undefined && definition.tools.includes(options.tool.name) ? "yes" : undefined;
}

/** Whether `tool` is permitted by `definition`'s rights (`4.01-definitions.md`, section 5): true when `tool.right` is unset or open. */
export function canUseTool(
  definition: Pick<AgentDefinition, "form" | "keys" | "tools" | "outOfReach" | "toolStates" | "starts" | "speaks" | "draw" | "reply" | "sessions">,
  tool: RightTool,
  options: { registry?: RightRegistry; played?: boolean } = {},
): boolean {
  return tool.right === undefined || rightState(definition, tool.right, { ...options, tool }) !== undefined;
}

/** Filters `tools` to those whose declared `right` (if any) is open to `definition`. */
export function filterPermittedTools<T extends RightTool>(
  tools: readonly T[],
  definition: Pick<AgentDefinition, "form" | "keys" | "tools" | "outOfReach" | "toolStates" | "starts" | "speaks" | "draw" | "reply" | "sessions">,
  options: { registry?: RightRegistry; played?: boolean } = {},
): T[] {
  return tools.filter((tool) => canUseTool(definition, tool, options));
}

/**
 * Shared-window right for an agent (`4.01-definitions.md`, section 5):
 * - `"open"` for whole-file definitions (membership rules apply as before, section 8.2).
 * - `"read" | "write" | "lent" | undefined` for folder definitions from `permissions.yml` `windows.<name>`.
 */
export function windowRight(definition: Pick<AgentDefinition, "form" | "keys">, windowName: string): "read" | "write" | "lent" | "open" | undefined {
  if (definition.form === "file") return "open";
  const st = definition.keys.entry("permissions", "windows", [windowName])?.state;
  return st === "read" || st === "write" || st === "lent" ? st : undefined;
}

/**
 * Checks whether `run` asked for a way or purpose that `definition`'s files have no section for
 * (`4.01-definitions.md`, section 4):
 * - Whole-file definitions only flag an unknown explicit `purpose` (`purposes:` header).
 * - Folder definitions scan every non-agent YAML file's sections across the agent's chain:
 *   flags `purpose` when no file has `for.<purpose>`, and flags `ways` when none of `run.ways` has
 *   `as.<way>` AND no other specific section (`for.<purpose>`, `playing.user`, `session.<key>`) matched.
 */
export function unsectionedFor(definition: Pick<AgentDefinition, "form" | "keys" | "purposes">, run: RunAs): { ways?: AgentWay[]; purpose?: string } | undefined {
  if (definition.form === "file") {
    if (run.purpose === undefined) return undefined;
    if (definition.purposes !== undefined && Object.hasOwn(definition.purposes, run.purpose)) return undefined;
    return { purpose: run.purpose };
  }
  const sections = new Set<string>();
  for (const kind of FOLDER_FILES) {
    if (kind === "agent") continue;
    for (const s of definition.keys.sections(kind)) sections.add(s);
  }
  const missingPurpose = run.purpose !== undefined && !sections.has(`for.${run.purpose}`) ? run.purpose : undefined;
  const matchedPurpose = run.purpose !== undefined && missingPurpose === undefined;
  const matchedPlaysUser = run.playsUser === true && sections.has("playing.user");
  const matchedSession = run.session !== undefined && sections.has(`session.${run.session}`);
  const ways = run.ways ?? [];
  const matchedWay = ways.length > 0 && ways.some((w) => sections.has(`as.${w}`));
  const missingWays = ways.length > 0 && !matchedWay && !matchedPurpose && !matchedPlaysUser && !matchedSession ? [...ways] : undefined;
  if (missingPurpose === undefined && missingWays === undefined) return undefined;
  return {
    ...(missingWays !== undefined ? { ways: missingWays } : {}),
    ...(missingPurpose !== undefined ? { purpose: missingPurpose } : {}),
  };
}
