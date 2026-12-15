// The folder host's own limits (Appendix D's rule: every limit a setting), from `host/config.json`
// as it stands each time one is used, today's numbers where it sets none; its keys follow the one
// convention for setting keys (a size ends with its unit, a ceiling is `max<Thing>`):
//
//   { "files": { "findHits": 200, "grepBytes": 1048576, "grepLineChars": 1000, "listDepth": 1,
//                "flushFolders": true, "watchMaxFolders": 10000, "watchPollMs": 2000 },
//     "search": { "hits": 20, "snippetChars": 80 },
//     "tools": { "commandTimeoutSeconds": 30, "maxAnswerBytes": 1048576 } }
//
// Only positive whole numbers, a boolean for `flushFolders` and Pi's "native" or "polling" for
// `watchMode` override the defaults. The disk keys are read once when the host makes its environment.

import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { isRecord } from "../../contract/json";
import type { ExecutionEnv, NodeWatchOptions } from "../disk";
import { readJson } from "./disk";
import type { Site } from "./site";

export interface HostLimits {
  /** The most hits a find gives when its query names no limit. */
  findLimit: number;
  /** Files larger than this many bytes are passed over by grep. */
  grepBytes: number;
  /** A grep hit's line is cut to this many UTF-16 code units. */
  grepLine: number;
  /** How many folders deep a list goes when its query names no depth. */
  listDepth: number;
  /** The most hits a chat or lore search gives when its query names no limit. */
  searchHits: number;
  /** How much text a snippet shows on each side of the first word it matched. */
  snippet: number;
  /** Seconds one of the manifest's command tools may run. */
  commandTimeout: number;
  /** The most bytes read of a command tool's answer. */
  answerMax: number;
}

/** Today's numbers. */
export const HOST_LIMITS: Readonly<HostLimits> = Object.freeze({ findLimit: 200, grepBytes: 1024 * 1024, grepLine: 1000, listDepth: 1, searchHits: 20, snippet: 80, commandTimeout: 30, answerMax: 1024 * 1024 });

function whole(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : fallback;
}

/** The limits as `host/config.json` sets them now. */
export async function hostLimits(site: Site): Promise<HostLimits> {
  const raw: unknown = await readJson(site.disk, join(site.host, "config.json")).catch(() => undefined);
  const group = (name: string): Record<string, unknown> => (isRecord(raw) && isRecord(raw[name]) ? raw[name] : {});
  const files = group("files");
  const search = group("search");
  const tools = group("tools");
  return {
    findLimit: whole(files.findHits, HOST_LIMITS.findLimit),
    grepBytes: whole(files.grepBytes, HOST_LIMITS.grepBytes),
    grepLine: whole(files.grepLineChars, HOST_LIMITS.grepLine),
    listDepth: whole(files.listDepth, HOST_LIMITS.listDepth),
    searchHits: whole(search.hits, HOST_LIMITS.searchHits),
    snippet: whole(search.snippetChars, HOST_LIMITS.snippet),
    commandTimeout: whole(tools.commandTimeoutSeconds, HOST_LIMITS.commandTimeout),
    answerMax: whole(tools.maxAnswerBytes, HOST_LIMITS.answerMax),
  };
}

/** How the host's disk is made: whether a folder is flushed after a file is replaced in it (so the rename survives a power loss; true when unset), and the watch's bounds, Pi's own where unset. */
export interface DiskConfig {
  flushFolders: boolean;
  watch: NodeWatchOptions;
}

/** The keys of the disk as `host/config.json` (in the host's folder `host`) sets them, read through `env` before the host's disk is made. */
export async function diskConfig(env: ExecutionEnv, host: string): Promise<DiskConfig> {
  const read = await env.readTextFile(join(host, "config.json"), BACKGROUND_CONTEXT);
  let raw: unknown;
  try {
    raw = read.ok ? JSON.parse(read.value) : undefined;
  } catch {
    raw = undefined;
  }
  const files = isRecord(raw) && isRecord(raw.files) ? raw.files : {};
  const max = whole(files.watchMaxFolders, 0);
  const poll = whole(files.watchPollMs, 0);
  return {
    flushFolders: typeof files.flushFolders === "boolean" ? files.flushFolders : true,
    watch: {
      ...(files.watchMode === "native" || files.watchMode === "polling" ? { mode: files.watchMode } : {}),
      ...(max > 0 ? { maxDirectories: max } : {}),
      ...(poll > 0 ? { pollIntervalMs: poll } : {}),
    },
  };
}
