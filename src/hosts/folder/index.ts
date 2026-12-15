// The folder host (§13.6): a host for RPH over one directory and a tools manifest. It is what RPH's
// own tests run on, and it shows that a host other than RPE can give RPH an environment.
//
// The directory:
//
//   files/                                 the agents' tree (§5), its levels and kinds (view.ts)
//   files/chats/<character>/<chat>/PROMPT-MAP.md, LORE-INDEX.md  generated: the map the chat runs under, the lore it is bound to
//   files/chats/<character>/<chat>/windows/  the chat's own shared windows (`Places.windows`), which RPH writes as itself
//   files/jobs/<hash>/                     a user's jobs of no chat: their notes and sessions
//   host/chats/<chat>/chat.json            the chat: its character folder, preset, settings, named stretches, its user, the lore it is bound to, the characters it keeps (`names.played`)
//   host/chats/<chat>/messages.jsonl       its active path, one message per line, oldest first; a reply the command line kept names its turn (`turn`)
//   host/chats/<chat>/system.md            what a turn played from the command line (`rph-folder`, cli.ts) opens its prompt with: the preset and the card
//   host/chats/<chat>/turns/<turn>/        the prompt given for a turn, where RPH found its slices, agents' writes
//   host/chats/<chat>/turns.jsonl          each turn given a prompt, after the turn its request follows, and each that left the path: the chat's line (`chat.line`)
//   host/chats/<chat>/sessions/<session>/  the session's list of tools
//   host/chats/<chat>/events.jsonl         what RPH told the host
//   host/chats/<chat>/trace.jsonl          everything RPH did; deltas/<run>.jsonl, each run's streamed text
//   host/chats/<chat>/asks/, answers/      a Confirm's question and its answer (approvals.ts)
//   host/lore/*.json                       lore entries, one per file
//   host/facts.json                        the facts the host declares, and their values by chat
//   host/carried.json                      the keys of the config files carried into the agents' files and the profiles' folders (`FilesPort.carried`): { "carried": [{ "level", "key": [], "value" }] }, written by a person or a test
//   host/tools.json                        the tools manifest, unless the host is given another; a tool naming `command` runs once switched on
//   host/maps/<preset>.json                prompt maps, one per preset
//   host/config.json                       the host's own limits (config.ts) and its web search's address (web.ts)
//   host/permissions.json                  each lane's Auto, Confirm or Never, by chat or `*` (approvals.ts)
//   host/switches.json                     what is switched on or off, the operator's alone (switches.ts)
//   host/stores/<store>/                   the other stores `archive_search` searches (stores.ts)
//   host/records/<name>/                   the searchers `gap_check` looks in, by folder (stores.ts)
//   host/user/<hash>/user.json             a user's folder is named by the SHA-256 of his name in hex, never by the name: two names never share a folder, whatever the disk's rule on case, and a name of any length or letters fits; the file keeps the name, checked when the folder is first used
//   host/user/<hash>/models/, secrets/     the model layer's documents, each user's in his own folder
//   host/user/<hash>/store/                small durable state, each user's in his own folder
//   host/user/<hash>/jobs/<started>~<id>.json  the store's typed part for job records, the file's name starting with the job's start so a page is read as a page
//   host/user/<hash>/events.jsonl, trace.jsonl, sessions/  a job of no chat's records
//   host/user/<name>/                      never read: folders made under the name itself are not this layout's, and only tests made them
//   host/log.jsonl                         the log
//
// It serves one user or several; a chat whose `chat.json` names its user is refused to anyone else.
// Two users' chats are told apart by their ids: one chat id is one chat.
//
// Built on Pi: every port does its work on the disk through one environment of Pi's (`FolderHost.disk`,
// this machine's `NodeExecutionEnv` unless another is given), and its tools run their commands in it.

import { join } from "node:path";
import type { Clock, Environment, Harness, Log, Scope } from "../../contract/index";
import type { FolderAuthorityOptions } from "./authority-scope";
import { installFolderAssignments } from "./authority-work";
import { attachAuthority } from "./authority";
import { folderApprovals } from "./approvals";
import packageJson from "../../../package.json";
import { fileLog, machineClock } from "./basics";
import { folderChat } from "./chat";
import { folderNames, folderTurns } from "./turns";
import { type ExecutionEnv, type HostDisk, hostDisk, machineEnv } from "../disk";
import { Appender, safeId, sha256, writeJson } from "./disk";
import { diskConfig } from "./config";
import { backPlan, folderEvents, putBack } from "./events";
import { JOBS_FOLDER, NOTES_FOLDER, SESSIONS_FOLDER } from "./view";
import { folderFacts } from "./facts";
import { folderFiles } from "./files";
import { folderLore } from "./lore";
import { folderModels } from "./models";
import { folderPrompt, promptPath } from "./prompt";
import type { GivenPrompt } from "./shape";
import { givenPrompt } from "./shape";
import { Site } from "./site";
import { folderStore } from "./store";
import { folderSearchers, folderStores } from "./stores";
import { folderSwitches } from "./switches";
import type { ToolHandler } from "./tools";
import { folderTools } from "./tools";
import { folderTrace } from "./trace";
import { folderWeb } from "./web";

export type { FolderAuthorityOptions, FolderController, FolderEnrollment, FolderGrant } from "./authority-scope";
export type { GivenMessage, GivenPrompt } from "./shape";
export type { ToolHandler } from "./tools";

export interface FolderHostOptions {
  /** Local trusted attachment for the paired APIs. Omit for standalone use. */
  authority?: FolderAuthorityOptions;
  /** The directory. */
  dir: string;
  /** The users the host serves (one, or several); a scope of anyone else's is refused. The first is whom its command line acts for. */
  user: string | readonly string[];
  /** The tools manifest; `host/tools.json` in the directory when absent. */
  manifest?: string;
  /** What runs each of the manifest's tools, by name. */
  tools?: Readonly<Record<string, ToolHandler>>;
  /** The machine's clock when absent. */
  clock?: Clock;
  /** Lines of `host/log.jsonl` when absent. */
  log?: Log;
  /** Runs the harness's agents on pi durable (build 2), as it does unless this is `false`: each root session's database is `sessions/<session>/rph.sqlite` in its chat's folder, or in the user's jobs folder for a job of no chat. `"read"`: every database is opened to read alone, for a host that only looks. `false`: every agent runs on a seat in memory and every session is its `.jsonl` file, as before build 2. */
  durable?: boolean | "read";
  /** The environment of Pi's every port of the host does its work on the disk through, and its tools run their commands in: this machine's (`machineEnv`, a watch as `host/config.json` sets it) when absent. */
  env?: ExecutionEnv;
}

export interface FolderHost extends Environment {
  /** The directory. */
  readonly dir: string;
  /** Where its ports do their work on the disk: Pi's environment (`disk.env`) and what is done there through it. */
  readonly disk: HostDisk;
  /** Gives the host the prompt it received for a turn (`scope.turn`): what its prompt port lays out and its lore port says activated. `parent`: the turn the request follows, as `TurnRequest.parent` writes it; absent, the newest turn on the chat's line. The turn joins the line there (`chat.line`). */
  givePrompt(scope: Scope, prompt: GivenPrompt, parent?: string | null): Promise<void>;
  /** A turn left the path (a swipe, a delete): the notes agents wrote in it read as they stood before it, save one changed since. The host tells RPH too (`Harness.turnLeft`). */
  turnLeft(scope: Scope): Promise<{ restored: string[]; kept: string[] }>;
  /** Hands each answer found beside a question this host keeps (`answers/<name>.json`) to `harness`: the harness made over this host. */
  answering(harness: Pick<Harness, "approvals">): void;
  /** Waits for every trace event and log line given so far to be written. */
  close(): Promise<void>;
}

/** The disk of the folder host over `dir`: on `env`, this machine's when absent, made with a watch as `host/config.json` sets it; its keys of the disk read once, as it is made. */
export async function folderDisk(dir: string, env?: ExecutionEnv): Promise<HostDisk> {
  const config = await diskConfig(env ?? machineEnv(), join(dir, "host"));
  return hostDisk(env ?? machineEnv({ watch: config.watch }), { flushFolders: config.flushFolders });
}

export async function createFolderHost(options: FolderHostOptions): Promise<FolderHost> {
  const disk = await folderDisk(options.dir, options.env);
  const env = disk.env;
  const site = new Site(options.dir, options.user, disk);
  const clock = options.clock ?? machineClock;
  // A line the log cannot write has nowhere else to go but the process's own error stream.
  const appender = new Appender(site.disk, (path, error) => console.error(`The folder host could not write to ${path}:`, error));
  const log = options.log ?? fileLog(join(site.host, "log.jsonl"), appender, clock);
  const files = folderFiles(site, log);
  const switches = folderSwitches(site);
  const turns = folderTurns(site, () => clock.now());
  const approvals = folderApprovals(site, log);

  const host: FolderHost = {
    id: "folder",
    version: packageJson.version,
    dir: options.dir,
    disk,
    files,
    chat: { ...folderChat(site), line: turns.line, source: turns.source },
    names: folderNames(site),
    lore: folderLore(site),
    prompt: folderPrompt(site, clock),
    stores: folderStores(site),
    tools: folderTools(site, files, options.manifest ?? join(site.host, "tools.json"), options.tools ?? {}, log, switches, env),
    searchers: await folderSearchers(site),
    web: folderWeb(site),
    approvals,
    answering: (harness) => approvals.answering(harness),
    switches,
    facts: await folderFacts(site),
    models: folderModels(site),
    store: folderStore(site),
    trace: folderTrace(site, appender, log),
    events: folderEvents(site, clock, appender),
    clock,
    log,
    // Each chat's database in the chat's folder, beside its sessions, and each root session's of no chat in its own folder under the user's jobs; where an earlier build kept a root session's, in that session's folder. Unless the host is made to run its agents in memory.
    ...(options.durable !== false
      ? {
          durable: {
            async file(owner: { user: string; chat: string } | { user: string; session: string }) {
              site.serves(owner);
              if ("chat" in owner) return join(await site.chatLevel(owner), "rph.sqlite");
              return join(site.files, JOBS_FOLDER, sha256(owner.user), SESSIONS_FOLDER, safeId("session", owner.session), "rph.sqlite");
            },
            async earlier(owner: { user: string; chat?: string; session: string }) {
              site.serves(owner);
              const base = owner.chat !== undefined ? await site.chatFolder({ user: owner.user, chat: owner.chat, session: owner.session }) : join(site.files, JOBS_FOLDER, sha256(owner.user));
              return join(base, SESSIONS_FOLDER, safeId("session", owner.session), "rph.sqlite");
            },
            async earlierSessions(owner: { user: string; chat: string }) {
              const folder = join(await site.chatLevel(owner), SESSIONS_FOLDER);
              const names = ((await disk.list(folder)) ?? []).map((entry) => entry.name);
              const found = await Promise.all(names.map(async (name) => ((await disk.info(join(folder, name, "rph.sqlite"))) !== undefined ? [name] : [])));
              return found.flat().sort();
            },
            ...(options.durable === "read" ? { readOnly: true as const } : {}),
          },
        }
      : {}),

    givePrompt(scope, prompt, parent) {
      // The prompt's file and the line of turns take their turns in the place it was given in.
      return site.disk.inOrder(async (place) => {
        await site.chat(scope);
        if (scope.turn === undefined) throw new Error("A prompt is given for a turn, and this scope names none.");
        const path = promptPath(site, scope.chat, scope.turn);
        const kept = givenPrompt(path, prompt);
        const [given, line] = await place.turns([path, turns.path(scope.chat)]);
        await given!.run(() => writeJson(site.disk, path, kept));
        await turns.asked({ ...scope, turn: scope.turn }, parent, line);
      });
    },

    turnLeft(scope) {
      return site.disk.inOrder(async (place) => {
        await site.chat(scope);
        if (scope.turn === undefined) throw new Error("A turn leaves the path, and this scope names none.");
        const plan = await backPlan(site, scope, scope.turn, (line) => line.path.startsWith(`${NOTES_FOLDER}/`));
        const [line, ...back] = await place.turns([turns.path(scope.chat), ...plan.back.map((b) => b.disk)]);
        await turns.left({ ...scope, turn: scope.turn }, line);
        return putBack(site, plan, back);
      });
    },

    close: () => appender.flush(),
  };
  const authority = options.authority;
  if (authority) attachAuthority(host, site, appender, {
    key: authority.key,
    limits: s => authority.limits(s),
    registry: s => authority.registry(s),
    hold: i => authority.hold(i),
    inventory: (user, files) => authority.inventory(user, files),
    receipt: authority.receipt?.bind(authority),
    connect(controller) {
      installFolderAssignments(host, controller);
      authority.connect(controller);
    },
  });
  return host;
}
