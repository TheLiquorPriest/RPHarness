// The harness a host builds over its environment (Appendix A `createHarness`): it answers turns,
// cancels a turn's work and its jobs when the turn leaves the path, puts an earlier attempt back on
// it when the host shows that attempt again, keeps each session's file (§11), opens and closes
// sessions when the host says so, and compacts one at a turn's start when the lead's first call
// would not fit (or its provider refused it as too long) or the host asked; it runs the jobs agents
// and the user start (§13.5); and it gives the pages their ways in: the live view, usage,
// definitions, rules, models and jobs. Where the host gives each root session a database, the user talks with an agent outside a turn (`talk`). Each lead's
// opening block is kept in the session's file, and what the rules remembered at each turn's end in
// the host's store, so a restart, or a session open again after a close, goes on with both. A job a
// restart cut off is found in the host's store.
import { existsSync } from "node:fs";
import { guardedLive } from "../loop/telemetry-guard";
import type { Environment, GeneralRunView, HandedPart, Harness, HarnessOptions, JsonObject, JsonSchema, RunAs, Scope, Usage, UserScope } from "../contract";
import { jobSpentKey, type JobSpent, readJobSpent } from "../jobs/run";
import { addUsage, costless, emptyUsage } from "../loop/budget";
import { hookSettings, Hooks, type HookTrace, scopeJson } from "../external/hooks";
import { filterPermittedTools, listFacts, loadGuidance, PartFields, partsApi } from "../files";
import { shareTreeWatches, treeScopeKey } from "../files/tree";
import { GeneralRuns } from "./general-runs";
import { accounted } from "../durable/activity";
import { checkAuthority } from "./authority";
import { localControls, localHubs } from "./local-controls";
import { localArtifacts } from "./local-artifacts";
import { localEvidence } from "./local-evidence";
import { localWork } from "./local-work";
import { localWindows } from "./local-windows";
import { localHost } from "./local-host";
import { createStockEvidence } from "./stock-evidence";
import { mountWorkTools } from "./stock-work-tools";
import { workDestination } from "./stock-work-proof";
import { mountStockSpeech } from "./stock-speech";
import { stockProducer } from "./stock-producer";
import { mountStockWork } from "./stock-work-mount";
import { stockReply } from "./stock-reply";
import { mountContracts } from "./stock-contract-tools";
import { limitsWritten } from "../files/definitions";
import { readMoves } from "../files/moved";
import { workflowView } from "../files/workflows";
import { createModelLayer, modelTexts } from "../model";
import type { Provider } from "@earendil-works/pi-ai";
import type { ModelSource } from "../model/source";
import { retryTermsOf } from "../model/failure";
import { Ratios } from "../model/ratio";
import { charsTokens, tokensOf } from "../model/tokens";
import { keptPrompt, promptMapApi, promptSlice, type TurnPrompt } from "../prompt";
import { Jobs } from "../jobs";
import { machineEnv } from "../hosts/disk";
import { Watches } from "./watches";
import { HostWatches } from "./host-watches";
import { seatOwnerOf, TraceRecorder } from "../durable/trace";
import { External } from "../external";
import { type SessionChange, sessionsApi } from "../sessions/api";
import { SessionListing } from "../sessions/listing";
import { PiSessionStore, standingClosingOf } from "../durable/session-record";
import { RunRecords } from "../durable/runs";
import type { Seat } from "../durable/seat";
import { placeOf, type SeatSettings, Seats } from "../durable/seats";
import { requireBunFloor } from "../durable/sqlite";
import { approvalsApi } from "../durable/approvals";
import { earlierRoots, sessionRoots } from "../durable/sessions";
import { type Owners, takenBy } from "../durable/forget";
import { type AgentStart, answersOfCalls, attributedFiles, foldersOf, heldOutside, stayingSplit, takeOutside, windowsOf, writersOf } from "./forgotten";
import { pairedJobs } from "../jobs/controls";
import { projectStop } from "./controls/talk";
import { stockForget } from "./stock-forget";
import { createLiveHub, publicControls, stockControls } from "./stock-controls";
import { connectionOf, definitionRun, lines as linesPart, runMeans, type RunsOnDeps, template } from "./means";
import { HarnessClosed } from "./closed";
import { leadOpening, openingOf, ownFolderOf } from "./opening";
import { listedTools, ownTexts } from "./own";
import { keptOpening, type Opening, Sessions } from "./sessions";
import { rebuildRequest } from "./requests";
import { switchRule, testRule } from "./ruletest";
import { classifierCannotView, questionsCannot } from "./judge";
import { DEFAULT_SETTINGS, formFor, isConnectionOwn, readModelSettings, readSettings, readSettingsOf, type Settings } from "./settings";
import { DURABLE } from "./settings/durable";
import { SESSIONS } from "./settings/sessions";
import { unreadOf, unreadProblems } from "./settings/carried";
import { comparing } from "./compare";
import { definitionSkills } from "./skills";
import { keepTurnScratch, LeftStops, type OpenTurn, Turn, type TurnCore } from "./turn";
import { haltedRun, resumableOf, tooOld } from "./resume";
import { Talks } from "./talk";
import { Registry } from "../tools";
import { leavingOutProblems, namedToolsProblems, worded } from "../tools/registry";
import { CODEMODE, codemodeAllowed, codemodeState } from "../tools/codemode";
import { codemodeNotOn } from "../files/folder";
import { problemAt } from "../files/header";
import { emitDeadTrace, flushTurnDead, UsageBook } from "./usage";
import { StandingRecords, standingSession } from "../durable/standing";
import { standingSummaries } from "../durable/standing-summary";
import { Standing, standingAgentsOf, standingKeysOf } from "../standing/standing";
import { carryTurnWindows, type EarlierTurnFolder, openWindows, ProcessWindows, type SharedWindows, windowReader } from "../windows";
import { RunTrace } from "../loop";
import { type JobCore, prepareJob } from "../jobs/run";
import { pathTurns } from "../sessions/carry";
import type { PictureMeans } from "../tools/picture";
import { Images, type PicturePlaces } from "./images";
import { type ScriptPlaces, Scripts } from "./scripts";

export { SHIPPED_GUIDANCE } from "./shipped";
export { DEFAULT_SETTINGS, type Settings } from "./settings";

/** What `createHarness` takes beyond the contract's `HarnessOptions`. */
export interface CreateHarnessOptions extends HarnessOptions {
  /** The models agents run on, in place of the model layer's: the rig's scripted models, in tests. */
  models?: ModelSource;
  /** How the model layer's HTTP goes out (a provider's calls, a server's list of its models): `globalThis.fetch` when absent. */
  fetch?: typeof globalThis.fetch;
  /** The name the app goes by where a provider's sign-in page shows one; the host's id when absent. */
  appName?: string;
  /** The ratios every count is made at (`model/ratio.ts`), in place of the process's own: a test hears each call through it. */
  ratios?: Ratios;
  /**
   * Where the picture processor's two files lie, for a host that ships the harness inside one built
   * file, which carries no package to find them in: `module`, pi-images' `pi-images.wasm`; `worker`,
   * the file the host built from Pi's worker entry (`@earendil-works/pi-durable/images/pi-images/node-worker`).
   * Each a path, or one relative to the built file. `module` stands over `RPH_IMAGES_WASM`, which a run
   * from source may set. Where the module cannot be loaded, it is looked for where the installed
   * package resolves, and where it is nowhere the log says so once and pictures go as they came; where
   * no worker can start, pictures are fitted on the harness's own thread, which the log says once.
   */
  pictures?: PicturePlaces;
  /**
   * Where code mode's two files lie (4.96), for a host that ships the harness inside one built file:
   * `module`, `quickjs-wasi`'s `quickjs.wasm`; `worker`, the file the host built from
   * `@earendil-works/pi-codemode/worker`. Each a path, or one relative to the built file. Where none is
   * given, each is where the installed packages resolve it.
   */
  codemode?: ScriptPlaces;
}

function turnKey(scope: Scope): string {
  return JSON.stringify([scope.user, scope.chat, scope.turn ?? null]);
}

function chatKey(user: string, chat: string): string {
  return JSON.stringify([user, chat]);
}

/** Whether two scopes are of one session: a run of it under way keeps an earlier one of it from being gone on with. */
/** A session's line of turns, by its user, chat and session. */
function sessionLine(scope: Scope): string {
  return JSON.stringify([scope.user, scope.chat, scope.session]);
}

function sameSession(a: Scope, b: Scope): boolean {
  return a.user === b.user && a.chat === b.chat && a.session === b.session;
}

/** The user a call of the host's is for: its first argument, a user's name or a scope, or a turn's request that holds one. */
function userOf(first: unknown): string {
  if (typeof first === "string") return first;
  const scope = first as { user?: unknown; scope?: { user?: unknown } } | null;
  const user = scope?.user ?? scope?.scope?.user;
  return typeof user === "string" ? user : "";
}

/** What the testing entry's `createTestHarness` takes beyond `CreateHarnessOptions`: nothing a host needs. */
export interface TestHarnessOptions extends CreateHarnessOptions {
  /** pi-ai providers that stand in for the built-in ones of the same id (`ModelLayerDeps.providers`): a test's own server for a provider whose client takes no fetch (Bedrock's, whose AWS SDK sends over its own HTTP/2 handler). */
  providers?: readonly Provider[];
}

export function createHarness(env: Environment, options: CreateHarnessOptions = {}): Harness {
  // A host's options carry no stand-ins by their type; any that reach here all the same (from JavaScript, or by a cast) are not used: a host's calls go to its connections' own providers.
  const { providers: _standIns, ...given } = options as TestHarnessOptions;
  return harnessOf(env, given);
}

/** A harness as `createHarness` makes it, its model layer's providers stood in for by a test's: the testing entry's (`rp-harness/testing/rig`), never a host's. */
export function createTestHarness(env: Environment, options: TestHarnessOptions = {}): Harness {
  return harnessOf(env, options);
}

function harnessOf(given: Environment, options: TestHarnessOptions): Harness {
  // Where the host gives each chat a place for its database, the Bun this runs on must free a database at its close (`BUN_FLOOR`): refused here, before anything of the harness is made and no database opened, so nothing is half done. A seat in memory is not held to it.
  if (given.durable !== undefined) requireBunFloor();
  checkAuthority(given);
  const paired = given.authority !== undefined;
  // The watches on the files guidance is loaded from, where the host gives a watch: what an agent's work reads of them before each request is read again only where a file changed. Every write through the files port is told to them as it answers (`Watches.writes`).
  const turns = new Map<string, Turn>();
  const watches = new Watches(given.files, given.log);
  const watchedFiles = watches.writes(given.files);
  const files = new Proxy(watchedFiles, {
    get: (target, key) => {
      if (key !== "write") {
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      }
      return async (...args: Parameters<typeof target.write>) => {
        const [scope, path, _op, by] = args;
        const openTurn = "chat" in scope && scope.chat !== undefined && scope.turn !== undefined ? turns.get(turnKey({ user: scope.user, chat: scope.chat, session: scope.session, turn: scope.turn })) : undefined;
        if (openTurn !== undefined && by !== "owner") openTurn.standingWriting(path, by);
        const written = await target.write(...args);
        if (openTurn !== undefined && by !== "owner" && written.status === "written") await openTurn.standingWritten(by, written.path);
        return written;
      };
    },
  });
  shareTreeWatches(watchedFiles, files);
  // The talk core overlays this exact environment with its own trace port.
  const installation = Symbol();
  const originalApprovals = paired ? given.approvals : undefined;
  let pairedApprovals: Environment["approvals"];
  const env: Environment = new Proxy(given, {
    get: (target, key) => {
      if (key === installation) return env;
      if (key === "approvals" && pairedApprovals) return pairedApprovals;
      if (key === "files") return files;
      // The host's own members, on the host's own object, as a host of a class needs them.
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const perScope = <T>(read: (scope: Scope | UserScope) => Promise<T>): ((scope: Scope | UserScope) => Promise<T>) => {
    const readers = new Map<string, (current: Scope | UserScope) => Promise<T>>();
    return (scope) => {
      if (env.files.watch === undefined) return read(scope);
      const key = treeScopeKey(scope);
      let kept = readers.get(key);
      if (kept === undefined) {
        let latest = scope;
        const run = watches.fresh(scope, () => read(latest));
        kept = (current) => {
          latest = current;
          return run();
        };
        readers.set(key, kept);
        while (readers.size > 64) {
          const oldest = readers.keys().next().value;
          if (oldest === undefined) break;
          readers.delete(oldest);
        }
      }
      return kept(scope);
    };
  };
  const cachedModelTexts = perScope((scope) => modelTexts(env.files, scope));
  const cachedModelSettings = perScope((scope) => readModelSettings(env.files, scope, env.log));
  const cachedSettings = perScope((scope) => readSettings(loadGuidance(env.files, scope), env, scope));
  const cachedDurableSettings = perScope((scope) => readSettingsOf([DURABLE] as const, { layers: () => env.files.layers(scope) }, env.files, scope, env.log));
  const ids = options.ids ?? (() => crypto.randomUUID());
  // The ratio of characters to tokens each connection's own reports show (`model/ratio.ts`): every count of the harness's is made at it.
  const ratios = options.ratios ?? new Ratios();
  // The host's telemetry, wrapped once in the harness's own context (`telemetry-guard.ts`) for the seats and the model layer alike: one sink, its failures said once each. A span it has not opened within `telemetry.sinkWaitSeconds` is let go (the seats, made below before any work, hold the setting as last read).
  const telemetry = env.telemetry !== undefined ? guardedLive(env.telemetry, (text, fields) => env.log.warn(text, fields), () => seats.latest.telemetry?.sinkWaitMs) : undefined;
  const layer = createModelLayer({
    ratios,
    store: env.models,
    now: () => env.clock.now(),
    id: ids,
    uuid: () => crypto.randomUUID(),
    log: (text, fields) => env.log.info(text, fields),
    warn: (text, fields) => env.log.warn(text, fields),
    fetch: options.fetch ?? globalThis.fetch,
    ...(options.providers !== undefined ? { providers: options.providers } : {}),
    setTimeout: (run, ms) => env.clock.setTimeout(run, ms),
    clearTimeout: (handle) => env.clock.clearTimeout(handle),
    // What a search by meaning spent, in the user's day (the book is made below, before any call).
    embedded: (user, spent) => usage.embedded(user, spent),
    ...(telemetry !== undefined ? { telemetry } : {}),
    appName: options.appName ?? env.id,
    texts: (scope) => cachedModelTexts(scope),
    settings: (scope) => cachedModelSettings(scope),
    ...(env.switches !== undefined ? { switches: env.switches } : {}),
  });
  // The owner's pause of a session, and of a job's run, is kept in the host's store past a restart.
  const local = paired ? undefined : localHost(env, () => seats, () => closing);
  const localBooks = local && localArtifacts(local);
  const localLive = local && localControls(local, () => seats, options.models ?? layer, () => closing, () => traceRecorder!);
  if (localLive) localHubs.set(localLive.hub, localLive);
  const hub = localLive?.hub ?? createLiveHub(env, paired, () => seats, options.models ?? layer, () => closing, () => given.approvals === originalApprovals);
  const controls = stockControls(hub);
  if (controls?.approvals) {
    pairedApprovals = controls.approvals.port;
    controls.attach({ approval: controls.approvals.approval });
  }
  const storageReads = HostWatches.storage(env, () => closing);
  hub.activity = storageReads?.activity;
  const usage = new UsageBook({ activity: storageReads?.activity, store: env.store, clock: env.clock, log: env.log, files: env.files });
  // Each chat's index of its sessions, brought up to date whenever a session's file changes, so the Sessions page lists without reading them.
  const listing = new SessionListing(env.store, env.log);
  // The one picture processor of the harness, found and compiled at its first use: what `picture_draw` works with, and what fits every picture an agent's model reads.
  const images = new Images(env.log, options.pictures);
  // The one sandbox agents' scripts run in, made at the first script, where the owner has switched code mode on (4.96).
  const scripts = new Scripts(options.codemode);
  let traceRecorder: TraceRecorder | undefined;
  // Every agent runs on pi durable, on a seat for each chat at work (task 4.112): over the chat's database where the host gives each a place (its `durable` port), the sessions' lines kept there, and each earlier build's database of the chat's root sessions carried into it at its open; in memory where it gives none, which keeps nothing.
  // What is at work or waits on each database is kept in the host's store, so a read of what waits finds it with the database closed, after a restart too.
  const assignments = mountStockWork(env, {
    seats: () => seats,
    settings: async user => (await cachedDurableSettings({ user })).durable as unknown as SeatSettings,
  });
  const speech = mountStockSpeech(env, hub, () => seats, () => evidence, () => closing);
  const details = local && localEvidence(local, () => talks.api);
  const localAssignments = local && localLive && details && localWork(local, localLive, details);
  const seats: Seats = new Seats(env.durable, env.log, DEFAULT_SETTINGS.durable, assignments?.open ?? localAssignments?.open, {
    speech: speech?.speech ?? localLive?.speech,
    activity: storageReads?.activity,
    models: (user) => (options.models ?? layer).models?.(user) ?? layer.models(user),
    ...(env.durable !== undefined ? { records: new RunRecords(env.store, env.log, env.durable) } : {}),
    ...(env.approvals !== undefined ? { approvals: env.approvals } : {}),
    ...(telemetry !== undefined ? { telemetry } : {}),
    pictures: (user) => images.fitting(env.clock, async () => (await cachedModelSettings({ user })).pictureFit),
    onAgentConversation: (info) => { if (!storageReads) traceRecorder?.attachConversation(info); },
    // Once the close has begun no seat is held for new work, and once it is done no database is opened: what asked is told the harness has closed.
    refused: (owner) => closedError("database", owner.user, "database", { session: owner.session }),
  });
  const traceDeps = { seats, store: env.store, log: env.log };
  traceRecorder = new TraceRecorder(storageReads ? { ...traceDeps, project: record => storageReads.project(record) ?? projectStop(record), writable: (scope, seat, proof) => proof?.(scope, seat) === true } : local ? {
    ...traceDeps, project: local.project, writable: local.writer.writable,
  } : traceDeps);
  storageReads?.attach(seats, traceRecorder);
  seats.onSeatOpened = (owner) => traceRecorder.notifySeatOpened(owner);
  seats.beforeClose = (seat, owner) => traceRecorder.flushOnSeat(seat, owner);
  hub.recordWith((record) => traceRecorder.record(record), local?.stream.bind(local, traceRecorder));
  const hostWatches = new HostWatches({ seats, trace: traceRecorder, hub, log: env.log, stock: storageReads, reads: local?.reads });
  // A chat's earlier databases: those the host's port finds where they lie, and those its store names, each once.
  const durablePort = env.durable;
  seats.roots = async (user, chat) => [...new Set([...(await earlierRoots(env.store, user, chat)), ...(durablePort !== undefined ? await durablePort.earlierSessions({ user, chat }) : [])])].sort();
  seats.now = () => env.clock.now();
  seats.clock = env.clock;
  // Pi's retries on a user's seats are given his terms for making a failed call again, read as each opens.
  seats.retryOf = async (user) => retryTermsOf(await cachedModelSettings({ user }));
  seats.compactionOf = async (user) => {
    const s = await cachedSettings({ user });
    return {
      reserveTokens: s.compaction.reserveTokens,
      keepRecentTokens: s.compaction.keepRecentTokens,
      keepRecentShare: s.compaction.keepRecentShare,
      backgroundTokens: s.compaction.backgroundTokens,
      overflowTries: s.compaction.overflowTries,
    };
  };
  seats.named = (user, chat) => sessionRoots(env.store, user, chat);
  // A database's every open reads its user's own durable settings, the first of a process too, whoever holds it first: so a run cut off is counted against the limit he set (`durable.restartLimit`) whether a turn, a page or a read of what waits opens it.
  seats.settingsOf = async (user) => (await cachedDurableSettings({ user })).durable as unknown as SeatSettings;
  seats.tokensOf = async (user) => {
    const s = await cachedSettings({ user });
    return { charsPerToken: s.tokens.charsPerToken, pictureTokens: s.tokens.pictureTokens };
  };
  // What a forget took is taken out of the host's keeping too: its store's records of it, and what the host was told of it; and out of this process's: no read of it after the forget answers from a copy.
  const keeping = {
    env,
    listing,
    inProcess: (user: string, chat: string, sessions: ReadonlySet<string>) => {
      sessionStore.forgotten(user, chat, sessions);
      core.sessions.forgotten(user, chat, sessions);
      standing.forgotten(user, chat, sessions);
      traceRecorder.forgotten(user, chat, sessions);
    },
  };
  seats.outside = (user, chat, taken) => takeOutside(keeping, user, chat, { sessions: new Set(taken.sessions), jobs: new Set(taken.jobs), folders: taken.folders, files: taken.files, helpers: taken.helpers });
  // The carry of a chat's earlier databases at its open is a run of its own, with no agent, told at each root from its start to its end to the host's trace and the chat's live view (`carry`).
  const carries = new Map<string, { run: string; seq: number }>();
  seats.carrying = ({ user, chat }, progress) => {
    const key = JSON.stringify([user, chat]);
    let carry = carries.get(key);
    if (carry === undefined || progress.done === 0) carries.set(key, (carry = { run: ids(), seq: 0 }));
    carry.seq += 1;
    const scope: Scope = { user, chat, session: progress.root };
    hub.tee(env.trace, scope).event({ seq: carry.seq, run: carry.run, scope, at: env.clock.now(), event: { kind: "carry", ...progress } });
    if (progress.done >= progress.of) carries.delete(key);
  };
  seats.ancestors = async ({ user, chat, session }) => {
    const out: string[] = [];
    const source = env.chat.source;
    if (source === undefined) return out;
    for (let at = chat; ; ) {
      const from = await source.call(env.chat, { user, chat: at, session });
      if (from === undefined || from.chat === chat || out.includes(from.chat)) return out;
      out.push(from.chat);
      at = from.chat;
    }
  };
  // Single Pi-backed session store (task 4.90): reads and writes sessions on their chat's `Seat` (or in-memory `Seat`), never writing `.jsonl`, while reading Build 4 `.jsonl` and Build 2/3 `session:<id>` seamlessly.
  const sessionStore = new PiSessionStore({
    seats,
    ...(env.durable !== undefined ? { port: env.durable } : {}),
    files: env.files,
    store: env.store,
    log: env.log,
    ids,
    now: () => env.clock.now(),
    settings: () => seats.latest,
    changed: (scope, view, left) => {
      listing.keep(scope, view, left);
    },
  });
  // Make up dead runs from crashed processes into RunUsage, the user's day book, the host trace, and jobs/spent/<job>.
  // (Turn SpentEntry marks are recorded in Turn.run / endParkedTurn outside Seat.open() so PiSessionStore never re-enters Seat.open().)
  seats.dead = async (dead) => {
    const { scope } = dead;
    const jobId = dead.agent.job ?? ("job" in scope && typeof scope.job === "string" ? scope.job : undefined);
    if (jobId !== undefined && (dead.what === "job" || dead.agent.job !== undefined)) {
      const keptSpent = await readJobSpent(env.store, scope.user, jobId);
      const past = keptSpent?.through;
      const untold = await usage.madeUp(scope.user, dead.run, dead.calls, past);
      emitDeadTrace(dead, untold, (record) => hub.tee(env.trace, scope).event(record), env.clock.now());
      const nextThrough: Record<string, number> = { ...(past ?? {}) };
      const added = emptyUsage();
      for (const call of dead.calls) {
        if (call.key.call <= (past?.[call.key.agent] ?? 0)) continue;
        addUsage(added, call.usage);
        nextThrough[call.key.agent] = Math.max(nextThrough[call.key.agent] ?? 0, call.key.call);
      }
      if (added.calls > 0 || keptSpent === undefined) {
        const storedJob = keptSpent === undefined ? await env.store.jobs.get({ user: scope.user }, jobId) : undefined;
        const nextUsage: Usage = { ...(keptSpent?.usage ?? storedJob?.usage ?? emptyUsage()) };
        const baseCounted = keptSpent?.counted ?? storedJob?.counted ?? storedJob?.usage ?? emptyUsage();
        const nextCounted: Usage = costless(baseCounted);
        addUsage(nextUsage, added);
        addUsage(nextCounted, costless(added));
        const nextSpent: JobSpent = { usage: nextUsage, counted: nextCounted, through: nextThrough };
        await accounted(storageReads?.activity, scope.user, "pendingWrites", () =>
          env.store.set({ user: scope.user }, jobSpentKey(jobId), nextSpent as unknown as JsonObject));
      }
      return;
    }
    const untold = await usage.madeUp(scope.user, dead.run, dead.calls);
    emitDeadTrace(dead, untold, (record) => hub.tee(env.trace, scope).event(record), env.clock.now());
  };
  // The environment of this machine (Pi Durable's), made once: his commands, hooks and rules' commands run through it, in the folder the harness runs in.
  const machine = machineEnv();
  const external = new External({ files: env.files, switches: env.switches, secret: (user, name) => layer.toolSecret(user, name), log: env.log, shell: machine, kept: (user) => layer.serverSignIns(user) });
  // The harness's picture processor and the model layer's draw: what `picture_draw` works with in every run.
  const pictures: PictureMeans = { draw: (ask, call, signal) => layer.draw(ask, call, signal), images };
  // The values parts were rendered with are written a moment after the render; they are held here until they have landed.
  const fields = new PartFields();
  // The chat's standing sessions (release 1.2.2), each a root of its own with its record on its own seat, where the host gives each root session a database.
  const records = env.durable !== undefined ? new StandingRecords(seats, env.durable, () => seats.latest, env.log, env.clock) : undefined;
  // The newest turn each chat was asked in this process, and its scene's session: the chat's head as the harness knows it; after a restart, its newest scene's file says.
  const heads = new Map<string, { session: string; turn: string }>();
  const head = async (user: string, chat: string): Promise<{ session: string; turn?: string }> => {
    const known = heads.get(chatKey(user, chat));
    if (known !== undefined) return known;
    const scene = ((await listing.all(user, chat)) ?? []).filter((view) => view.kind === "scene").sort((a, b) => b.opened - a.opened)[0];
    if (scene === undefined) return { session: "" };
    const turn = await sessionStore.read({ user, chat, session: scene.id }).then((loaded) => pathTurns(loaded.log, loaded.log.leaf).at(-1)?.entry.turn).catch(() => undefined);
    return { session: scene.id, ...(turn !== undefined ? { turn } : {}) };
  };
  // Every run's shared windows in this process: one line of each window, numbered once in the order its changes land, and one draft of each turn's reply.
  const replies = paired ? stockReply(env) : undefined;
  const mounted = paired ? mountContracts(env, seats, () => closing, {
    line: s => standing.line(s), earlierTurns: s => earlierTurnsOf(s),
  }, replies) : undefined;
  const contractTools = mounted?.mount ?? localBooks?.mount;
  const inProcess = mounted?.windows.process ?? new ProcessWindows();
  // Earlier turns on `where`'s line (newest first), for read-only fallback on carryable turn windows (`outline`, `play/*`, `sandbox`, `told`; never `reply`, 4.51).
  const earlierTurnsOf = async (where: Scope): Promise<EarlierTurnFolder[]> => {
    const loaded = await sessionStore.read(where).catch(() => undefined);
    if (loaded === undefined) return [];
    const tip = where.turn !== undefined ? (loaded.log.tip(where.turn) ?? loaded.log.leaf) : loaded.log.leaf;
    const onPath = pathTurns(loaded.log, tip)
      .filter((t) => t.entry.turn !== where.turn)
      .reverse();
    const out: EarlierTurnFolder[] = [];
    for (const t of onPath) {
      const turnScope: Scope = {
        user: where.user,
        chat: t.entry.played?.chat ?? where.chat,
        session: t.entry.played?.session ?? where.session,
        turn: t.entry.turn,
      };
      const turnPlaces = await env.files.places(turnScope).catch(() => undefined);
      if (turnPlaces?.turn !== undefined) out.push({ turn: t.entry.turn, folder: turnPlaces.turn, scope: turnScope });
    }
    return out;
  };
  // The chat's shared windows in `where`'s session, on the line of its turn; those its turn keeps too, where `turn` names their folder.
  const windowsIn = async (where: Scope, trace: RunTrace, track: (write: Promise<unknown>) => void, turn?: string, windowRight?: import("../windows/api").OpenWindowsDeps["windowRight"]): Promise<SharedWindows> => {
    // What `text` lays a window out by: the window-kept part, as the files for the scope stand.
    const layout = async () => {
      const kept = template(await loadGuidance(env.files, where).part("window-kept"));
      return kept === undefined ? undefined : (fields: JsonObject) => kept.render(fields).text;
    };
    // The names that moved, read before the windows open, so a call that names a window by an old name finds the new from the first.
    return openWindows({ files: env.files, scope: where, matched: paired, ...(turn !== undefined ? { turn } : {}), places: () => env.files.places(where), line: standing.line(where), trace, track, log: env.log, inProcess, moves: await readMoves(env.files, where), earlierTurns: () => earlierTurnsOf(where), ...(windowRight !== undefined ? { windowRight } : {}) }, layout);
  };
  // A job's shared windows as they stand at the chat's head (its scenes' and its own), on the line of `scope`'s turn where it names one; a stretch's (`ofTurn`), in the session its waking words were said in, with those the turn it is tagged with keeps.
  const windowsAt = async (scope: Scope, trace: RunTrace, track: (write: Promise<unknown>) => void, ofTurn = false, windowRight?: import("../windows/api").OpenWindowsDeps["windowRight"]): Promise<SharedWindows> => {
    if (paired || ofTurn) return windowsIn(scope, trace, track, scope.turn !== undefined ? (await env.files.places(scope)).turn : undefined, windowRight);
    const at = await head(scope.user, scope.chat);
    const turn = scope.turn ?? at.turn;
    const where: Scope = { user: scope.user, chat: scope.chat, session: at.session !== "" ? at.session : scope.session, ...(turn !== undefined ? { turn } : {}) };
    return windowsIn(where, trace, track, undefined, windowRight);
  };
  // Where the owner's words go outside a turn: the session and turn the host names, else the chat's head; none where neither names a session.
  const ownerAt = async (user: string, chat: string, at: { session?: string; turn?: string }): Promise<Scope | undefined> => {
    const known = at.session !== undefined && at.turn !== undefined ? undefined : await head(user, chat);
    const session = at.session ?? known?.session ?? "";
    const turn = at.turn ?? known?.turn;
    return session === "" ? undefined : { user, chat, session, ...(turn !== undefined ? { turn } : {}) };
  };
  // What a window is read whole by, outside any run (`Harness.windows.read`): its files as the line of the scope's turn stands, falling back to earlier turns on the same line for carryable turn windows (4.51).
  const readWindow = mounted?.windows.read ?? windowReader({ files: env.files, places: (scope) => env.files.places(scope), line: (scope) => standing.line(scope), earlierTurns: earlierTurnsOf });
  const hostWord = (scope: Scope, events: readonly import("../contract").TraceEvent[]): void => {
    const port = hub.tee(env.trace, scope);
    const run = ids();
    events.forEach((event, at) => port.event({ seq: at + 1, run, scope, at: env.clock.now(), event }));
  };
  // Tracks turns that have emitted `turn_settled` (bounded so long chats stay bounded in memory),
  // turns that actually had a standing stretch or turn-tagged job, and serializes settlement checks per turn.
  const settledTurns = new Set<string>();
  const taggedTurns = new Set<string>();
  const settling = new Map<string, Promise<void>>();
  const markTurnActive = (scope: Scope): void => {
    if (scope.turn === undefined) return;
    settledTurns.delete(turnKey(scope));
  };
  const markTurnTagged = (scope: Scope): void => {
    if (scope.turn === undefined) return;
    const key = turnKey(scope);
    settledTurns.delete(key);
    taggedTurns.add(key);
    while (taggedTurns.size > 128) {
      const oldest = taggedTurns.values().next().value;
      if (oldest === undefined) break;
      taggedTurns.delete(oldest);
    }
  };
  const checkTurnSettled = (scope: Scope, keepScratch = false): Promise<void> => {
    if (closing || scope.turn === undefined) return Promise.resolve();
    const key = turnKey(scope);
    const release = storageReads?.activity.begin(scope.user, "uncheckpointed");
    const prev = settling.get(key) ?? Promise.resolve();
    const next = prev
      .catch(() => undefined)
      .then(async () => {
        if (closing || scope.turn === undefined) return;
        if (keepScratch) {
          await accounted(storageReads?.activity, scope.user, "pendingWrites", () =>
            keepTurnScratch(env, sessionStore, scope)).catch((error: unknown) => env.log.warn("Post-release turn scratch could not be kept.", { ...(scope.turn !== undefined ? { turn: scope.turn } : {}), error: error instanceof Error ? error.message : String(error) }));
        }
        if (turns.has(key)) return;
        if (jobs.hasActiveForTurn(scope.user, scope.chat, scope.turn)) return;
        if (standing.hasActiveForTurn(scope.user, scope.chat, scope.turn)) return;
        if (!keepScratch && !taggedTurns.has(key)) {
          standing.forgetTurn(scope.user, scope.chat, scope.turn);
          return;
        }
        if (records?.hasLiveTurnWork !== undefined && (await records.hasLiveTurnWork(scope.user, scope.chat, scope.turn).catch(() => false))) return;
        if (settledTurns.has(key)) return;
        taggedTurns.delete(key);
        settledTurns.add(key);
        while (settledTurns.size > 128) {
          const oldest = settledTurns.values().next().value;
          if (oldest === undefined) break;
          settledTurns.delete(oldest);
        }
        standing.forgetTurn(scope.user, scope.chat, scope.turn);
        hostWord(scope, [{ kind: "turn_settled", turn: scope.turn }]);
        await env.events.settled?.(scope);
      })
      .finally(() => {
        if (settling.get(key) === next) settling.delete(key);
        release?.();
      });
    settling.set(key, next);
    return next;
  };
  // Each stretch of a standing session is a run of its own, stopped when the harness closes.
  const owners = new AbortController();
  const standing: Standing = new Standing({
    activity: storageReads?.activity,
    chat: env.chat,
    turnScene: (scope) => (scope.turn !== undefined ? turns.get(turnKey(scope))?.scene : undefined),
    ...(env.names !== undefined ? { names: env.names } : {}),
    store: env.store,
    now: () => env.clock.now(),
    ids,
    log: env.log,
    ...(records !== undefined ? { records } : {}),
    guidance: (scope) => loadGuidance(env.files, scope),
    head,
    // Each stretch is a run of its own, recorded under the turn it is tagged with (one of a chat that has played none, a run of no turn). While the run that binds it is open (the job whose words woke it, else that turn), it counts against that run's limits and is held while that run is; while the turn is open and binds it, the turn lends it what it gave the pieces it ran as its guests.
    ownerRun: async (scope, _key, definition, piece) => {
      const { job } = piece;
      const open = (): OpenTurn | undefined => (scope.turn === "" ? undefined : turns.get(turnKey(scope))?.open());
      const at: Scope = scope.turn !== "" ? scope : { user: scope.user, chat: scope.chat, session: scope.session };
      if (at.turn !== undefined) markTurnTagged(at);
      return prepareJob(jobCore, {
        id: piece.id,
        scope: at,
        call: { agent: definition, brief: "", attach: [] },
        spend: await usage.spend(scope.user),
        owner: {
          signal: owners.signal,
          cause: piece.cause,
          numbers: core.sessions.of(at).handles,
          ...(job !== undefined ? { bond: () => job.bond?.(), ...(job.ids.job !== undefined ? { job: job.ids.job } : {}) } : { bond: open, turn: open }),
        },
      });
    },
    hostWord,
    holds: hub.holds,
    ended: (user, session) => (options.models ?? layer).ended?.(user, session),
    onStretchEnded: (scope) => checkTurnSettled(scope, true),
    windowRatio: async (scope) => (await cachedSettings(scope)).tokens.charsPerToken,
  });
  const deletion = records ? stockForget(env, seats, records, standing, paired, () => closing) : undefined;
  if (deletion) stockControls(hub)!.attach({ forgetReceipt: deletion.receipt });
  // Tracks runs whose agent's files had no section for their way or purpose and fell back to general keys (`4.01-definitions.md`, section 4).
  const generalRuns = new GeneralRuns();
  const recordGeneralRun = (entry: GeneralRunView): void => generalRuns.record(entry);
  const destination = workDestination(mounted?.destination);
  const producers = paired ? stockProducer(env, () => closing, (binding, seat) => ({
    ...destination.destination(binding, seat),
    pendingSpeech: speech?.destination(binding, seat),
  }), traceRecorder) : undefined;
  const evidence = producers && storageReads ? createStockEvidence({
    env, seats, settings: scope => seats.settingsOf!(scope.user), producer: producers.producer,
    traceDetail: producers.trace(storageReads), talkEnv: candidate => Reflect.get(candidate, installation) === env,
  }) : undefined;
  const workTools = mountWorkTools(env, assignments, evidence, destination);
  if (evidence) {
    mounted?.connect(evidence);
    env.evidence?.connectOutbox?.(evidence.outbox);
  }
  const jobs = new Jobs({ env, jobTrace: storageReads?.job.bind(storageReads), workTools, evidence, contractTools, controlProducer: producers?.producer, ids, models: options.models ?? layer, pictures, scripts, connections: layer.api, hub, usage, sessions: sessionStore, external, fields, seats, watches, standing, sharedWindows: windowsAt, ratios, recordGeneralRun, onTurnJobStarted: markTurnTagged, onTurnJobEnded: (scope) => void checkTurnSettled(scope, true) }, controls?.registerJobs.bind(controls));
  const jobCore: JobCore = { env, workTools, evidence, contractTools, ids, models: options.models ?? layer, pictures, scripts, connections: layer.api, hub, usage, sessions: sessionStore, external, fields, seats, watches, standing, sharedWindows: windowsAt, jobs, ratios, recordGeneralRun, onTurnJobStarted: markTurnTagged, onTurnJobEnded: (scope) => void checkTurnSettled(scope, true) };
  // The owner's stops of the turns a close leaves: waited for before the seats close, and none counts after.
  const leftStops = new LeftStops();
  const core: TurnCore = { env, localBooks, workTools, turn: producers?.turn, replies, evidence, contractTools, ids, models: options.models ?? layer, pictures, scripts, connections: layer.api, hub, usage, sessions: new Sessions(), sessionStore, jobs, external, fields, seats, watches, standing, windows: inProcess, ratios, leftStops, recordGeneralRun };
  // A talk uses the same Pi seat as its history. In-memory threads last for this harness.
  const talks = new Talks({ stock: storageReads, index: local && { writer: local.writer, host: local.reads,
    live: (s, run) => hub.running(s.user).some(v => v.run === run && v.scope.chat === s.chat && v.scope.session === s.session) ? "active" : "unknown" }, core: { env, evidence, contractTools, ids, models: options.models ?? layer, pictures, scripts, connections: layer.api, hub, usage, sessions: sessionStore, jobs, external, fields, seats, watches, standing, sharedWindows: windowsAt, ratios, recordGeneralRun }, seats, starting: (user) => layer.turnStarting(user) });
  /** The harness's close has begun: nothing new starts, and nothing more is written for the owner's word (`ApprovalsApi.answer`). */
  let closing = false;
  /** The error a closed harness answers with, in the words of the user's file (`.prompts/harness-closed.md`, `line` of it, filled with `fields`): its code and what it refused alone where that file says nothing or cannot be read. */
  const closedError = async (entry: string, user: string, line: "entry" | "database", fields: Record<string, string>): Promise<HarnessClosed> => {
    let words: string | undefined;
    try {
      words = linesPart(await loadGuidance(env.files, { user }).part("harness-closed"))?.line(line, fields);
    } catch (error) {
      env.log.warn("The words of a closed harness's refusal could not be read; it carries its code alone.", { entry, error: error instanceof Error ? error.message : String(error) });
    }
    return new HarnessClosed(entry, words?.trim() ?? "");
  };
  const refuse = async (entry: string, user: string): Promise<never> => {
    throw await closedError(entry, user, "entry", { entry });
  };
  // Only direct host writes need this wait. Runs, jobs and live holds have their own close.
  // Seats own the bounded wait for database steps, including reads made on the way to an edit.
  const writing = new Set<Promise<unknown>>();
  const write = <A extends unknown[], T>(entry: string, call: (...args: A) => Promise<T>) => (...args: A): Promise<T> => {
    if (closing) return refuse(entry, userOf(args[0]));
    const pending = call(...args);
    writing.add(pending);
    const done = () => writing.delete(pending);
    void pending.then(done, done);
    return pending;
  };
  // Gate only the host's calls, including methods it held before close. Internal callers keep the
  // original service for cleanup. A sign-in's user belongs to the handle, never to the flow id.
  type AsyncMember<T> = { [K in keyof T]-?: T[K] extends (...args: never[]) => Promise<unknown> ? K : never }[keyof T] & string;
  const shut = <T extends object>(api: T, at: string, { starts, writes, user }: { starts?: readonly AsyncMember<T>[]; writes?: readonly AsyncMember<T>[]; user?: string }): T => {
    const made = new Map<PropertyKey, unknown>();
    return new Proxy(api, {
      get(target, key) {
        const value: unknown = Reflect.get(target, key, target);
        if (typeof value !== "function") return value;
        let member = made.get(key);
        if (member === undefined) {
          const name = String(key) as AsyncMember<T>;
          const entry = `${at}.${name}`;
          const own = value.bind(target);
          if (writes?.includes(name)) member = write(entry, own);
          else if (starts?.includes(name)) member = (...args: unknown[]) => closing ? refuse(entry, user ?? userOf(args[0])) : own(...args);
          else member = own;
          made.set(key, member);
        }
        return member;
      },
    });
  };
  // The owner's hand on the chat's standing sessions and its shared windows: those of its turn at work, else those at its head.
  // The lists of what waits name the owner's holds as the hub holds them: his pause of a run, or of its session.
  seats.records?.holds(async (user, entry) => {
    await hub.holds.ready(user);
    if (entry.scope.chat !== undefined && entry.scope.turn !== undefined && hub.holds.turnHeld(user, entry.scope.chat, entry.scope.turn)) return true;
    if (entry.what === "stretch") return entry.scope.chat !== undefined && entry.agent.key !== undefined && hub.holds.sessionHeld(user, entry.scope.chat, entry.agent.key);
    if (entry.what === "job" && hub.holds.jobCauseHeld(user, entry.run)) return true;
    return hub.holds.reasonOf(entry.run) === "paused";
  });
  hub.connect({
    standing,
    closing: () => closing,
    // A run listed in a database no seat of this process has open waits to be taken up.
    waiting: async (user, chat) => (await seats.records?.waiting(user, chat, (owner) => seats.opened(owner))) ?? [],
    holdsChanged: async (user, at) => seats.records?.holdsChanged({ user, ...(at.chat !== undefined ? { chat: at.chat } : {}), session: "standing" in at ? (records?.sessionOf(at.standing) ?? at.standing) : at.session }),
    windows: async (user, chat, at = {}) => {
      for (const turn of turns.values()) if (turn.scope.user === user && turn.scope.chat === chat && (at.session === undefined || turn.scope.session === at.session) && turn.windows !== undefined) return turn.windows;
      const scope = await ownerAt(user, chat, at);
      return scope === undefined ? undefined : windowsIn(scope, new RunTrace(hub.tee(env.trace, scope), scope, ids(), env.clock), () => undefined);
    },
    life: async (user, chat, window, at = {}) => {
      const scope = await ownerAt(user, chat, at);
      return scope === undefined ? undefined : (await readWindow(scope, window))?.life;
    },
    stopTurn: async (user, chat, turn, options) => {
      let hit = false;
      if (options?.only !== "owed") {
        const open = turns.get(turnKey({ user, chat, session: "", turn }));
        if (open !== undefined && options?.atNextRequest !== true) {
          open.stop();
          hit = true;
        }
      }
      const jobsStopping = jobs.stopTurn(user, chat, turn, options);
      const standingStopping = standing.stopTurn(user, chat, turn, options);
      const [jobsHit, standingHit] = await Promise.all([jobsStopping, standingStopping]);
      if (jobsHit || standingHit) hit = true;
      return hit;
    },
    ownsJob: (user, job) => jobs.ownsJob(user, job),
    pokeJobs: () => jobs.poke(),
  });
  /** The seat of a session's chat (its root's, of no chat), held for `work` alone, where the host keeps databases; none, and nothing opened, where it keeps none. */
  const onSessionSeat = async <T>(scope: Scope, work: (seat: Seat) => Promise<T>): Promise<T | undefined> => {
    if (!seats.kept) return undefined;
    const held = await seats.hold({ user: scope.user, ...(scope.chat !== undefined ? { chat: scope.chat } : {}), session: scope.session }, seats.latest);
    try {
      return await work(held.seat);
    } finally {
      await held.letGo();
    }
  };
  /** Whether the session's lead's run, which a restart cut, is parked as it stood, to be taken up whole: its database is opened to see. */
  const parkedLead = async (scope: Scope, leadDefinition?: string, turn?: string): Promise<boolean> => {
    const leadParked =
      (await onSessionSeat(scope, async (seat) => {
        const conversation = await seat.find(scope.session, seat.own);
        if (conversation !== undefined && (await seat.parked(conversation, seat.own))) return true;
        if (leadDefinition !== undefined && leadDefinition !== "") {
          for (const candidate of [`standing:${leadDefinition}`, standingSession(leadDefinition)]) {
            const standingConv = await seat.find(candidate, seat.own);
            if (standingConv === undefined || !(await seat.parked(standingConv, seat.own))) continue;
            if (turn === undefined) return true;
            const about = await seat.about(standingConv, seat.own);
            if (about?.scope.turn === turn) return true;
            const live = await seat.liveGeneration(standingConv, seat.own);
            if (live !== undefined) {
              const placed = await seat.placedSaidOf(standingConv, live.inputs, seat.own);
              if (placed.some((one) => one.data.turn === turn)) return true;
            }
          }
        }
        return false;
      })) ?? false;
    if (leadParked) return true;
    if (scope.chat !== undefined && turn !== undefined && records !== undefined) {
      return await records.hasLiveTurnWork(scope.user, scope.chat, turn);
    }
    return false;
  };
  /**
   * Ends the lead's run of the turn that a restart left parked, by what the chat's database holds
   * (its run's record of what it is): opened where it is there, as a stop of a session opens one, and
   * none made by looking. The store's list of what waits is set right as the run ends.
   */
  const endParkedTurn = async (scope: Scope): Promise<void> => {
    const turn = scope.turn;
    // Once the harness has closed nothing is at work, and no database is opened to look.
    if (turn === undefined || env.durable === undefined || !seats.kept || seats.ended) return;
    const owner = { user: scope.user, ...(scope.chat !== undefined ? { chat: scope.chat } : {}), session: scope.session };
    // A database the host has removed holds nothing: the list that names its runs is let go.
    if (!existsSync(await placeOf(env.durable, owner))) {
      await seats.records?.forget(owner);
      return;
    }
    await onSessionSeat(scope, async (seat) => {
      const conversation = await seat.find(scope.session, seat.own);
      if (conversation !== undefined) {
        const about = await seat.about(conversation, seat.own);
        if (about?.what === "turn" && "turn" in about.scope && about.scope.turn === turn) {
          if (await seat.endParked(conversation, seat.own)) env.log.info("A turn's run left parked by a restart was ended: its turn left the chat's path.", { session: scope.session, turn });
        }
      }
      if (scope.chat !== undefined) {
        if (await seat.stopTurnGenerations(turn, seat.own, { excludeJobs: true })) {
          env.log.info("A standing turn's run left parked by a restart was ended: its turn left the chat's path.", { session: scope.session, turn });
        }
      }
      await flushTurnDead(sessionStore, seat, seat.takeTurnDead());
    });
  };
  const answering = new Set<Promise<unknown>>();
  /** Each session's line of turns: the end of the last turn asked of it, which the next waits for. */
  const lines = new Map<string, Promise<void>>();
  // A change of a session made on the host's word, outside any agent's work, is a run of its own,
  // numbered 1, with no agent (S-1), told to the host's trace and the chat's live view as it happens.
  const told = (scope: Scope, change: SessionChange): void => {
    hub.tee(env.trace, scope).event({ seq: 1, run: ids(), scope, at: env.clock.now(), event: { kind: "session", ...change } });
  };
  // A session that closed: what the harness keeps of it beside its file is let go, and what pi keeps for the lead's session (its prompt cache), once until it opens again.
  const sessionClosed = (scope: Scope): void => {
    core.sessions.drop(scope);
    core.models.ended?.(scope.user, scope.session);
  };
  // The registry as a run builds it for a scope, for the pages: RPH's own tools as a page lists them, and the host's. A scope of no chat is given no host tool.
  const registryOf = async (scope: Scope | UserScope) => {
    const guidance = loadGuidance(env.files, scope);
    const [settings, texts] = await Promise.all([readSettings(guidance, env, scope), ownTexts(guidance, contractTools, !!workTools)]);
    // Code mode is listed where the owner has switched it on for the user, as his runs are given it.
    const listedScripts = (await codemodeAllowed(env.switches, scope.user)) ? scripts : undefined;
    const [ownTools, hostTools] = [listedTools(env, guidance, texts, settings, jobs, listedScripts, contractTools, !!workTools), "chat" in scope ? await env.tools.all(scope) : []];
    return { guidance, settings, registry: new Registry(ownTools, hostTools, await external.tools(guidance, settings, () => undefined, [...ownTools, ...hostTools].map((tool) => tool.name))) };
  };
  // An agent's opening block as the one builder makes it for a run starting now, for the pages: its stack, for a lead (the agent given
  // the briefing) the reply contract in the form its connection's replies take, its tools as its definition words them, each family
  // guide and held tool's description, the skills' index, and the briefing's parts with the situations that add them.
  const blockFor = async (scope: Scope, agent: string, opts?: { situations?: readonly string[]; run?: RunAs }) => {
    const run = opts?.run;
    const { guidance, settings, registry } = await registryOf(scope);
    const [definition, contract] = await Promise.all([guidance.definition(agent, run), guidance.part("reply-contract")]);
    const lead = definition?.given.includes("briefing") === true ? template(contract) : undefined;
    const form = lead === undefined || definition === undefined ? undefined : formFor(settings, await connectionOf({ connections: layer.api, scope, log: env.log, guidance, settings }, agent, run ?? {})).form;
    const permitted = definition === undefined ? [] : filterPermittedTools(registry.hold(definition.tools).tools, definition, { registry, played: run?.playsUser === true });
    const tools = definition === undefined ? [] : await worded(permitted, guidance.as(agent));
    // Its own folder as its host gives an agent of the definition that plays no one.
    const own = await ownFolderOf(env.files, scope, { id: agent, definition: agent }, tools);
    const ratio = await ratioFor(scope, agent, guidance, settings, run);
    const block = await openingOf({ guidance, agent, definition, tools, ratio, isTool: (name) => registry.has(name), skills: definition?.skills, ...(opts?.situations !== undefined ? { situations: opts.situations } : {}), ...(lead !== undefined && form !== undefined ? { contract: { part: lead, form } } : {}), ...(own !== undefined ? { own } : {}), ...(run !== undefined ? { run } : {}) });
    return { block, tools, settings, registry, ratio };
  };
  // The characters to a token an agent of the definition is counted at, as its runs count it: its connection's own reports' ratio, else `tokens.charsPerToken`.
  const ratioFor = async (scope: Scope, agent: string, guidance: RunsOnDeps["guidance"], settings: RunsOnDeps["settings"] & Pick<Settings, "tokens">, run?: RunAs): Promise<number> => {
    const connection = await connectionOf({ connections: layer.api, scope, log: env.log, guidance, settings }, agent, run ?? {}).catch(() => undefined);
    return (connection !== undefined ? ratios.of(scope.user, connection.label) : undefined) ?? settings.tokens.charsPerToken;
  };
  // A lead's opening as its session holds it, where the session in the scope is open: what its runs send until Apply now or a new session.
  const openedOf = async (scope: Scope, agent: string): Promise<Opening | undefined> => core.sessions.of(scope).openings.get(agent) ?? keptOpening((await sessionStore.read(scope)).log, agent);
  // A tool as a request declares it: what `toolTokens` counts.
  const declarationOf = (tool: { name: string; description: string; parameters: JsonSchema }) => ({ name: tool.name, description: tool.description, parameters: tool.parameters });
  const serverSignIn = external.signIn.bind(external);
  const signInChanges = ["start", "finish", "cancel", "out"] as const;
  const stock = mounted?.stock ?? localBooks;
  const pages = local && details && localBooks && localWindows(local, readWindow, details, localBooks.pages);

  return {
    ...(details && localBooks && { evidence: {
      ...details.api,
      async range(s, ref, field, q) {
        if (local?.current(s) && s.turn && s.chat && ref.kind === "window-part" && ref.id !== "reply" && !ref.id.startsWith("reply/")) {
          const result = await localBooks.pages.range(s, ref, field, q);
          if (result.unavailable !== "unknown") return result;
        }
        return details.api.range(s, ref, field, q);
      },
    } }),
    ...(evidence && { evidence: {
      ...evidence.api,
      range: (s, ref, field, q) => mounted && (ref.kind === "window-part" || ref.kind === "window-speech")
        ? mounted.windows.range(s, ref, field, q) : evidence.api.range(s, ref, field, q),
    } }),
    ...(localAssignments && { work: localAssignments.work }),
    ...(assignments && { work: assignments.work }),
    ...(stock && { artifacts: stock.artifacts, contracts: stock.contracts }),
    ...(storageReads ? { activity: storageReads.activity.snapshot } : {}),
    kept() {
      const live = hub.heldNow();
      const held = core.sessions.heldNow();
      const jobsHeld = jobs.heldNow();
      return [
        { name: "Turns being answered", count: turns.size, chars: null },
        { name: "Runs going on", count: live.runs, chars: null },
        { name: "Sessions' opening blocks held", count: held.openings, chars: held.openingChars },
        { name: "Sessions' rule memories held", count: held.memories, chars: null },
        { name: "Live view listeners", count: live.listeners, chars: null },
        { name: "Live items waiting for a listener", count: live.waiting, chars: null },
        { name: "Jobs held in memory", count: jobsHeld.live, chars: null },
        { name: "Jobs waiting for a place", count: jobsHeld.queued, chars: null },
        { name: "Session databases open", count: seats.size, chars: null },
        { name: "Sessions held in memory alone", count: seats.inMemory, chars: null },
        { name: "Talks with a run going on", count: talks?.size ?? 0, chars: null },
      ];
    },
    external: { list: (scope) => external.list(scope), signIn: (user) => shut(serverSignIn(user), "external.signIn", { starts: signInChanges, user }) },
    parts: shut(partsApi(env), "parts", { writes: ["keep"] }),
    approvals: controls ? {
      decide: controls.hooks.decide,
      async answer() { return { answered: false, why: closing ? "closed" : "unknown" }; },
    } : approvalsApi(seats, env.durable, () => closing),
    // A talk asked once the close has begun starts nothing: its caller is told the application stopped, as a talk the close left is.
    async talk(scope, agent, message, sink, signal, options) {
      if (closing) return sink.error({ code: "closed", agent });
      await producers?.talk();
      watches.invalidate(scope);
      return talks.talk(scope, agent, message, sink, signal, options);
    },
    talks: shut(talks.api, "talks", { starts: ["close"] }),

    async answer(req, sink, signal) {
      // A turn asked once the close has begun starts nothing: its caller is told the application stopped, as a turn the close left is.
      if (closing) {
        const error = { code: "closed" as const };
        sink.error(error);
        return { status: "failed", released: false, error, usage: { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, reply: "" };
      }
      // A request that would go on with the turn's earlier run, while that turn is itself at work, does not: nothing of it runs.
      if (req.resume !== undefined && turns.has(turnKey(req.scope))) {
        const error = { code: "resume" as const, resume: { refused: "running" as const } };
        sink.error(error);
        return { status: "failed", released: false, error, usage: { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, reply: "" };
      }
      // The turns of one session are answered one after another, however many are asked at once: each waits for the end of the one asked before it, then is answered. A run a turn goes on with is taken up whole by it, never let go by the one after.
      const line = sessionLine(req.scope);
      const before = lines.get(line) ?? Promise.resolve();
      const turn = new Turn(core, req, sink);
      heads.set(chatKey(req.scope.user, req.scope.chat), { session: req.scope.session, turn: req.scope.turn });
      const key = turnKey(req.scope);
      markTurnActive(req.scope);
      turns.set(key, turn);
      // The connections are read again first, so a hand edit made since holds from this turn's first
      // call. What the read has to say goes to the log, never to an agent: the layer writes each line
      // there once, through the `log` it was given. The turn is already registered, so it can be left.
      const answered = Promise.all([layer.turnStarting(req.scope.user), hub.holds.ready(req.scope.user), before]).then(() => {
        watches.invalidate(req.scope);
        return turn.answer(signal);
      });
      const ended = answered.then(
        () => undefined,
        () => undefined,
      );
      lines.set(line, ended);
      answering.add(answered);
      try {
        return await answered;
      } finally {
        answering.delete(answered);
        if (lines.get(line) === ended) lines.delete(line);
        if (turns.get(key) === turn) turns.delete(key);
        await checkTurnSettled(req.scope, false);
        await traceRecorder.flush(seatOwnerOf(req.scope));
      }
    },

    async resumable(scope) {
      const guidance = loadGuidance(env.files, scope);
      const settings = await readSettings(guidance, env, scope);
      if (!settings.resume.turns || [...turns.values()].some((turn) => sameSession(turn.scope, scope))) return undefined;
      const loaded = await sessionStore.read(scope);
      const run = haltedRun(loaded.log);
      if ("refused" in run || tooOld(run.at, settings.resume.keepHours, env.clock.now())) return undefined;
      const whole = (run.halted?.whole ?? true) && seats.kept;
      if (!whole && !settings.resume.fromRebuilt) return undefined;
      // A run a restart cut off left no mark of what its lead ran on: its connection and model as they resolve now.
      let lead = run.halted?.lead;
      if (lead === undefined) {
        const name = loaded.log.turn(run.turn)?.lead ?? "";
        const now = await runMeans({ connections: layer.api, scope, log: env.log, guidance, settings }, name, {});
        lead = { definition: name, connection: now.connection.name ?? "default", model: now.resolved.model.value ?? "" };
      }
      return resumableOf(loaded.log, scope, run, lead, whole, whole && run.cause === "restart" && (await parkedLead(scope, lead.definition, run.turn)));
    },

    async turnLeft(scope) {
      if (closing) return refuse("turnLeft", scope.user);
      turns.get(turnKey(scope))?.stop();
      // Its lead's run a restart left parked, which nothing of this process runs, ends: no Go on takes it up now.
      await endParkedTurn(scope);
      await jobs.turnLeft(scope);
      // What the turn's words woke stops; its words stay, off every line without it.
      await standing.turnLeft(scope);
      if (heads.get(chatKey(scope.user, scope.chat))?.turn === scope.turn) heads.delete(chatKey(scope.user, scope.chat));
      // The session record keeps the turn's entries, and marks it off the path: a session it closed is open again (§11), and that is told.
      const turn = scope.turn;
      if (turn === undefined) return;
      const before = await sessionStore.read(scope);
      if (before.log.tip(turn) === undefined) return;
      const was = standingClosingOf(before.log);
      await sessionStore.markTurnLeft({ ...scope, turn });
      if (was !== undefined) {
        const after = await sessionStore.read(scope);
        if (standingClosingOf(after.log) === undefined) told(scope, { session: scope.session, change: "reopened", turn });
      }
    },

    async turnShown(scope) {
      if (closing) return refuse("turnShown", scope.user);
      // Re-submit passively any queued `rph.said` words moved off-line when this turn was left.
      await standing.turnShown?.(scope);
      // The session record marks the attempt shown again; what followed the attempts it replaces follows it (§6.3). A session one of them closed is open again, one the attempt shown closed is closed again, and that is told.
      const turn = scope.turn;
      if (turn === undefined) return;
      const before = await sessionStore.read(scope);
      if (before.log.tip(turn) === undefined) return;
      const was = standingClosingOf(before.log);
      await sessionStore.markTurnShown({ ...scope, turn });
      const after = await sessionStore.read(scope);
      const now = standingClosingOf(after.log);
      if ((now === undefined) === (was === undefined)) return;
      if (now === undefined) return told(scope, { session: scope.session, change: "reopened", turn });
      sessionClosed(scope);
      told(scope, { session: scope.session, change: "closed", ...(now.turn !== undefined ? { turn: now.turn } : {}), ...(now.by !== undefined ? { by: now.by } : {}) });
    },

    sessions: shut(sessionsApi(sessionStore, {
      ...(deletion && { standingDeletion: deletion }),
      ...(records && { summaries: standingSummaries(seats, standing, hub, owners.signal, async (user, chat) => {
        // A cold host can have a Pi file before its scene folders are available.
        const scope = { user, chat, session: "any" };
        const settings = await readSettingsOf([SESSIONS], { layers: () => env.files.layers(scope) }, env.files, scope, env.log)
          .catch(() => DEFAULT_SETTINGS);
        return settings.sessions.page;
      }) }),
      files: env.files,
      now: () => env.clock.now(),
      keepTurns: async (scope) => (await readSettings(loadGuidance(env.files, scope), env, scope)).compaction.keepTurns,
      pageSize: async (scope) => (await readSettings(loadGuidance(env.files, scope), env, scope)).sessions.page,
      carriedPart: async (scope) => template(await loadGuidance(env.files, scope).part("carried")),
      carriedResults: async (scope, lead) => {
        const guidance = loadGuidance(env.files, scope);
        const settings = await readSettings(guidance, env, scope);
        const charsPerToken = lead !== undefined ? await ratioFor(scope, lead, guidance, settings) : settings.tokens.charsPerToken;
        return { charsPerToken, ...(settings.sessions.carriedResult !== null ? { resultTokens: settings.sessions.carriedResult } : {}) };
      },
      listing,
      closed: sessionClosed,
      ...(env.durable !== undefined
        ? {
            copyStore: (owner, to) => seats.copy(owner, to),
            earlier: (user, chat) => seats.earlier(user, chat, seats.latest),
            forget: async (scope, plan) => {
              if (scope.chat === undefined) return { session: scope.session, refused: "none" as const, earlier: [] };
              // Values of parts its turns rendered that are not written yet land first, so the forget finds and takes them.
              await fields.settled();
              const uncarried = await sessionStore.unkept(scope);
              const owners = await ownersOf(env.store, scope.user, scope.chat);
              const taken = takenBy(scope.session, owners);
              // Every agent session of the chat, by what its start says: whose it is, its definition and handle, and the run it ran in, whose folder holds its files.
              const agentSessions = ((await listing.all(scope.user, scope.chat)) ?? []).filter((view) => view.kind !== "scene" && view.kind !== "standing").map((view) => view.id);
              const all = await Promise.all([...new Set([...taken.sessions, ...agentSessions])].map(async (session) => ({ session, ...(await sessionStore.read({ user: scope.user, chat: scope.chat!, session }).then((loaded): AgentStart => loaded.header ?? {}).catch((): AgentStart => ({}))) })));
              const starts = all.filter((one) => taken.sessions.has(one.session));
              // The taken helpers that ran in a kept session's run: a helper is its starter's, whatever run it ran in.
              const helpers = starts.flatMap((start) => (start.handle !== undefined && start.ranIn?.turn !== undefined && !taken.sessions.has(start.ranIn.session) ? [{ handle: start.handle, session: start.ranIn.session, turn: start.ranIn.turn }] : []));
              const outsideHolds = await heldOutside(keeping, scope.user, scope.chat, { ...taken, helpers });
              const sessionFolders = await foldersOf(env.files, scope.user, scope.chat, taken.sessions);
              // What is shared with a session that stays stays whole: a taken folder holding such a window is named file by file around it; a chat-level window only the taken standing sessions held goes whole.
              const keys = await standingKeysOf(env.store, scope.user, scope.chat);
              const takenKeys = new Set(keys.filter((key) => taken.sessions.has(standingSession(key))));
              const tree = await windowsOf(env.files, scope.user, scope.chat, scope.session, sessionFolders, new Set(keys.filter((key) => !takenKeys.has(key))), takenKeys);
              // What is a staying session's stays wherever it lies: a folder goes whole only where every file in it is what the forget takes (`stayingSplit`), once the calls of what stays are known.
              // Each file of what it takes in a folder that stays, by who wrote it as the records say: every agent session's agent, and every standing session's stretch where its record says where it ran. A folder it cannot be sure of is given, its files not named.
              const agents = await standingAgentsOf(env.store, scope.user, scope.chat);
              const ran = (await records?.ranOf(scope.user, scope.chat, agents.map((one) => one.key))) ?? [];
              const stretches = ran.flatMap((one) => {
                const agent = agents.find((two) => two.key === one.key);
                return agent !== undefined && one.ran !== undefined ? [{ session: agent.session, definition: agent.definition, ran: one.ran }] : [];
              });
              const legacy = agents.filter((agent) => taken.sessions.has(agent.session) && ran.some((one) => one.key === agent.key && one.ran === undefined));
              const writers = await writersOf(env.files, scope.user, scope.chat, all, stretches);
              const attributed = await attributedFiles(env.files, scope.user, scope.chat, writers, taken.sessions, sessionFolders, legacy);
              const treeOf = async (calls: readonly string[], kept: ReadonlySet<string>) => {
                const split = await stayingSplit(env.files, { user: scope.user, chat: scope.chat!, session: scope.session }, writers, taken.sessions, kept, tree);
                const answers = await answersOfCalls(env.files, scope.user, scope.chat!, scope.session, calls, kept, sessionFolders);
                return { folders: split.folders, files: [...split.files, ...answers.files], unattributed: [...split.unattributed, ...answers.unattributed] };
              };
              return seats.forget({ user: scope.user, chat: scope.chat, session: scope.session }, { plan, owners, outsideHolds, folders: tree.folders, files: attributed.files, unattributed: attributed.unattributed, treeOf, helpers, ...(uncarried !== undefined ? { uncarried } : {}) });
            },
            compactStore: async (user, chat) => seats.compact(user, chat, await ownersOf(env.store, user, chat)),
          }
        : {}),
      standing,
      sceneOf: async (scope) => (await env.chat.scene?.(scope).catch(() => undefined)) ?? scope.session,
      log: env.log,
      told,
      // His session-close hooks: a run of the host's word of its own, as `told`'s, with no agent.
      closing: async (scope, facts) => {
        const guidance = loadGuidance(env.files, scope);
        const settings = await readSettings(guidance, env, scope);
        const port = hub.tee(env.trace, scope);
        const run = ids();
        let seq = 0;
        const trace: HookTrace = { event: (agent, parent, event) => port.event({ seq: ++seq, run, scope, at: env.clock.now(), ...(agent !== undefined ? { agent } : {}), ...(parent !== undefined ? { parent } : {}), event }) };
        return new Hooks({ hooks: () => guidance.hooks(), switches: env.switches, shell: machine, user: scope.user, settings: hookSettings(settings), trace, log: env.log }).run("session-close", { scope: scopeJson(scope), ...facts }, {});
      },
    }), "sessions", {
      starts: ["open", "opensWith", "close", "reopen", "fork", "compact", "uncompact", "copyStore", "forget", "compactStore", "beginAt", "sceneClosed", "letGo", "handoff"],
    }),

    rules: {
      // A question rule whose question cannot be put is listed as not in force, with what it lacks (§17.2), never left to answer "no"; one whose question would go to a classifier that cannot answer it (it names no judge of its own) stays in force, with why its questions go to the judging model.
      list: async (scope) => {
        const guidance = loadGuidance(env.files, scope);
        const views = await guidance.rules(env.switches);
        if (!views.some((view) => view.trigger === "question" && view.inForce)) return views;
        const settings = await readSettings(guidance, env, scope);
        const judge = await questionsCannot(guidance, layer.api, scope.user, settings.judge);
        if (judge !== undefined) return views.map((view) => (view.trigger === "question" && view.inForce ? { ...view, inForce: false, why: "judge" as const, judge } : view));
        const classifier = await classifierCannotView(guidance, options.models ?? layer, scope.user, settings.classifier);
        if (classifier === undefined) return views;
        return Promise.all(
          views.map(async (view) => {
            if (view.trigger !== "question" || !view.inForce) return view;
            const when = (await guidance.rule(view.name))?.when;
            return when?.trigger === "question" && when.judge !== undefined ? view : { ...view, classifier };
          }),
        );
      },
      // One writer per fact: a host fact under one of RPH's names is listed marked, and said in the log.
      facts: async () => {
        const facts = listFacts(env.facts);
        for (const fact of facts) if (fact.clash === true) env.log.warn("A host fact takes the name of one of RPH's own facts; rules read RPH's.", { fact: fact.name });
        return facts;
      },
      switch: write("rules.switch", (scope, rule, on, level) => switchRule(env, scope, rule, on, level)),
      test: (scope, rule, turn) => closing ? refuse("rules.test", scope.user) : testRule({ env, shell: machine, sessions: sessionStore, hub, models: options.models ?? layer, connections: layer.api, ids, seats }, scope, rule, turn),
    },

    // A message to a standing session starts its work: none once the close has begun.
    live: (() => {
      const gated = shut(hub, "live", { starts: ["tell"] });
      const api = publicControls(gated);
      if (paired) return api;
      return new Proxy(api, {
        get: (target, key) => {
          if (key === "tell") {
            return (user: string, chat: string, ...rest: Parameters<typeof hub.tell> extends [string, string, ...infer R] ? R : never) => {
              if (!closing) watches.invalidate({ user, chat, session: "" });
              return target.tell(user, chat, ...rest);
            };
          }
          const value: unknown = Reflect.get(target, key, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    })(),
    watches: shut(hostWatches, "watches", { starts: ["watchConversation", "watchLive", "watchTaskGraph", "watchTrace"] }),
    windows: {
      read: readWindow,
      ...pages,
      ...(mounted && { head: mounted.windows.head, page: mounted.windows.page }),
      carry: async (from, to, options) => {
        if (closing) return refuse("windows.carry", from.user);
        if (replies) return replies.carry(from, to, options);
        const release = await sessionStore.releasePoint(from);
        return carryTurnWindows(
          env.files,
          from,
          to,
          options,
          release !== undefined ? { at: release.at, ...(release.windows !== undefined ? { windows: release.windows } : {}) } : undefined,
          async (toTurnFolder) => inProcess.refresh(to, toTurnFolder),
        );
      },
    },
    usage,
    // The jobs' own close settles the starts and switch writes already admitted.
    jobs: (() => {
      const gated = shut(jobs, "jobs", { starts: ["start", "owe", "again", "carryOn", "resume", "answer", "tagCheck", "cancel", "hold", "letGo", "setSwitches"] });
      const api = new Proxy(gated, {
        get: (target, key) => {
          if (key === "start") {
            return (scope: Parameters<typeof jobs.start>[0], ...rest: Parameters<typeof jobs.start> extends [unknown, ...infer R] ? R : never) => {
              if (!closing) watches.invalidate(scope);
              return target.start(scope, ...rest);
            };
          }
          const value: unknown = Reflect.get(target, key, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      return paired ? pairedJobs(api) : api;
    })(),

    definitions: {
      ...(stock && { effectiveWorkflows: stock.effectiveWorkflows }),
      // Each with what it runs on and is held to at the scope in its general run, as the one order resolves them (`runMeans`): its files, the profile in force, its connection's effort setting; with where each comes from.
      list: async (scope, run) => {
        const guidance = loadGuidance(env.files, scope);
        const [views, connections, settings] = await Promise.all([guidance.definitions(run), layer.api.list(scope.user), readSettings(guidance, env, scope)]);
        return Promise.all(
          views.map(async (view) => {
            const means = await runMeans({ connections: { list: async () => connections }, scope, log: env.log, guidance, settings }, view.name, run ?? {});
            const resolved = definitionRun(means.resolved);
            // The level its model is really sent: the nearest it has where it has none as high as the one set.
            const sent = resolved.connection === null || resolved.effort === null ? null : await layer.sentEffort({ user: scope.user, scope, connectionId: resolved.connection.id, model: isConnectionOwn(resolved.from.model) ? null : resolved.model, effort: resolved.effort });
            return { ...view, runsOn: { ...resolved, sent, ...(means.limits !== undefined ? { limits: limitsWritten(means.limits) } : {}) } };
          }),
        );
      },
      // Every part of what the agent gets, as the one builder makes it for a run.
      stack: async (scope, agent, options) => (await blockFor(scope, agent, options)).block.parts,
      // "Apply now", at the press (R-119): each lead whose block the session holds has its block made
      // afresh now, from the files as they stand (its definition's tool list and `given:` included),
      // and kept in the session file as its newest, so the first run of it that starts after the press
      // takes that block, over a restart too; a run already going keeps the block it started with. A
      // lead whose block cannot be made now (its definition is gone or off, or its form is the tags and
      // the contract names none) is logged, and the press's mark puts its old block out of force, so its
      // next run makes one and says why it cannot. A sub-agent's and a job's agent's blocks are made at
      // each start already.
      apply: async (scope) => {
        if (closing) return refuse("definitions.apply", scope.user);
        watches.invalidate(scope);
        const leads = (await sessionStore.read(scope)).log.openings().map((entry) => entry.lead);
        if (leads.length === 0) return;
        const { guidance, settings, registry } = await registryOf(scope);
        const contract = template(await guidance.part("reply-contract"));
        // What a definition's `opening:` names of the prompt is read from the session's newest kept prompt.
        let prompt: Promise<TurnPrompt | undefined> | undefined;
        const slice = promptSlice(() => (prompt ??= keptPrompt(env, scope).then((kept) => kept?.prompt)), guidance);
        const made = new Map<string, Opening>();
        for (const lead of leads) {
          const definition = await guidance.definition(lead);
          const opened = definition === undefined ? undefined : await leadOpening({ env, scope, lead: { id: ids(), definition: lead }, guidance, definition, registry, settings, ratio: await ratioFor(scope, lead, guidance, settings), connection: await connectionOf({ connections: layer.api, scope, log: env.log, guidance, settings }, lead, {}), contract, slice });
          if (opened === undefined || opened === "no-tags") env.log.warn("Apply now could not make a lead's opening block afresh; its next run makes it.", { agent: lead, why: opened === undefined ? "no-definition" : opened });
          else made.set(lead, opened);
        }
        await sessionStore.recordApplied(scope, new Map([...made].map(([lead, opening]) => [lead, opening as unknown as JsonObject])));
        const memory = core.sessions.of(scope).openings;
        memory.clear();
        for (const [lead, opening] of made) memory.set(lead, opening);
      },
      // What an agent's requests carry as its fixed list, as a run declares it: a lead's as its session opened it, else its definition's as the registry holds it now, worded as its definition words it; with its size.
      declared: async (scope, agent, run) => {
        const { guidance, settings, registry } = await registryOf(scope);
        const opening = run === undefined ? await openedOf(scope, agent) : undefined;
        let held;
        if (opening !== undefined) {
          held = registry.opened(opening.tools, opening.declared, async () => ({ content: [], error: true })).tools;
        } else {
          const def = await guidance.definition(agent, run);
          const permitted = def === undefined ? [] : filterPermittedTools(registry.hold(def.tools).tools, def, { registry, played: run?.playsUser === true });
          held = await worded(permitted, guidance.as(agent));
        }
        const tools = held.map(declarationOf);
        return { tools, tokens: tokensOf(JSON.stringify(tools), await ratioFor(scope, agent, guidance, settings, run)), most: settings.fixedTokens };
      },
      tools: async (scope) => {
        const { registry } = await registryOf(scope);
        return registry
          .all()
          .map(({ name, family, from }) => ({ name, family, from }))
          .sort((a, b) => a.name.localeCompare(b.name));
      },
      // How each skill stands before each definition's agents, for the Agents page's grid.
      skills: (scope) => definitionSkills(env, scope),
      workflows: async (scope) => (await loadGuidance(env.files, scope).workflows()).map(workflowView),
      // What an agent is handed before it does anything, counted as the runner counts a call: each part of its opening by its text (a
      // held tool's description is its declaration's, counted with its tool; what `opening:` names is counted as the open session holds
      // it, and outside one has no text yet), the block whole as `openingTokens` counts it; each declared tool and the list whole as
      // `toolTokens` counts it. A part the briefing is handed for a situation is listed with its situations and counted in neither.
      handed: async (scope, agent, run) => {
        const [{ block, tools, settings, registry, ratio: per }, opened] = await Promise.all([blockFor(scope, agent, run !== undefined ? { run } : undefined), run === undefined ? openedOf(scope, agent) : Promise.resolve(undefined)]);
        const sized = (text: string) => ({ chars: text.length, tokens: tokensOf(text, per) });
        const parts = block.parts.flatMap((part): HandedPart[] => {
          if (part.left !== undefined || part.kind === "description") return [];
          const chars = part.text?.length ?? (part.kind === "given" ? (opened?.items?.find((item) => item.name === part.part)?.chars ?? 0) : 0);
          return [{ kind: part.kind, part: part.part, path: part.path, level: part.level, where: part.where, ...(part.situations !== undefined ? { situations: [...part.situations] } : {}), chars, tokens: charsTokens(chars, per) }];
        });
        const declarations = tools.map(declarationOf);
        const list = tools.map((tool, i) => ({ name: tool.name, family: tool.family, ...sized(JSON.stringify(declarations[i])) }));
        const opening = { parts, ...sized(block.text) };
        const whole = sized(JSON.stringify(declarations));
        const kept = opened === undefined ? undefined : { opening: tokensOf(opened.text, per), tools: tokensOf(JSON.stringify(registry.opened(opened.tools, opened.declared, async () => ({ content: [], error: true })).tools.map(declarationOf)), per) };
        return { agent, opening, tools: { list, ...whole, most: settings.fixedTokens }, total: opening.tokens + whole.tokens, ...(kept !== undefined ? { kept } : {}) };
      },
      generalRuns: async (scope) => generalRuns.list(scope),
      // The order of today against the one order of the agent's files (`compare.ts`), as a host runs it at install.
      compare: async (scope, agent, run) => {
        const guidance = loadGuidance(env.files, scope);
        return (await comparing(guidance, env, scope, await layer.api.list(scope.user).catch(() => undefined))).one(agent, run);
      },
      compareAll: async (scope) => {
        const guidance = loadGuidance(env.files, scope);
        return (await comparing(guidance, env, scope, await layer.api.list(scope.user).catch(() => undefined))).all();
      },
      // The keys a config file sets where they are no longer read, each with where it lives now: what a host's carry writes and records (`carried.ts`).
      unread: (scope) => unreadOf(loadGuidance(env.files, scope), env, scope),
    },

    models: shut({ ...layer.api, signIn: (user: string) => shut(layer.api.signIn(user), "models.signIn", { starts: signInChanges, user }) }, "models", {
      writes: ["save", "remove", "setDefault", "setToolSecret"],
      // Listing a provider's models can make a request and keep the limits it reports.
      starts: ["models", "test", "embed", "draw", "pass"],
    }),
    promptMap: shut(promptMapApi(env), "promptMap", { writes: ["edit"] }),

    rebuildRequest(scope, file) {
      return rebuildRequest(env.files, scope, file);
    },

    telemetry(scope) {
      return seats.telemetry({ user: scope.user, ...(scope.chat !== undefined ? { chat: scope.chat } : {}), session: scope.session });
    },

    async problems(scope) {
      watches.invalidate(scope);
      const guidance = loadGuidance(env.files, scope);
      // A per-agent key a config file sets where it is no longer read, which the host did not carry, is a problem of that file.
      const [found, leaving, named, unread] = await Promise.all([guidance.problems(), guidance.leavingOut(), guidance.toolsNamed(new Set([CODEMODE])), unreadProblems(guidance, env, scope)]);
      if (leaving.length === 0 && named.length === 0) return [...found, ...unread];
      // A tool file that leaves arguments out is judged against its tool as this scope's runs are given it, and a tool or a family an agent's folder names against those tools.
      const tools = (await registryOf(scope)).registry.all();
      // Code mode named where the owner has not switched it on is a problem of its own: the tool is there, and waits for him.
      const scriptsState = named.some((one) => one.what === "tool" && one.name === CODEMODE) ? await codemodeState(env.switches, scope.user) : "on";
      const stands = scriptsState === "on" ? undefined : scriptsState;
      const waits = stands === undefined ? [] : named.filter((one) => one.what === "tool" && one.name === CODEMODE);
      return [...found, ...unread, ...leavingOutProblems(leaving, tools), ...namedToolsProblems(named.filter((one) => !waits.includes(one)), tools), ...(stands === undefined ? [] : waits.map((one) => problemAt({ path: one.path, level: one.level }, one.line, codemodeNotOn(one.mapping, one.name, stands))))];
    },

    async close() {
      closing = true;
      localLive?.close();
      assignments?.close();
      mounted?.windows.close();
      if (mounted) await mounted.stock.close(() => talks?.close());
      // From now no seat is held for new work, and a step that opens a database answers once it is closed again.
      seats.begin();
      // Every job is left for the next start or stopped, as its own close says; every turn, talk and piece of a standing session at work is left where it stands, its run parked in its database for the next start to take up, as a restart leaves it, never stopped: its seat is closed under it, and its caller told so (`closed`). One the owner stopped stays stopped; one whose seat keeps nothing, or not yet at work, is stopped. No other begins.
      const standingClosing = standing.close();
      await Promise.allSettled([standingClosing, jobs.close(), ...[...turns.values()].map((turn) => turn.leave()), mounted ? undefined : talks?.close()]);
      // The close waits for each to its end, never for an answer.
      await Promise.allSettled([...answering, ...writing]);
      // And every run of the owner's words to a standing session, its pieces left already.
      owners.abort();
      // What the turns' and jobs' ends gave the standing sessions (a lead's words kept for its next run, an answer given back) is written too, and the runs of the owner's words ended.
      await standing.close();
      // What the turns and jobs rendered is still on its way to the store: a closed harness writes nothing more.
      await fields.settled();
      await external.close();
      await watches.close();
      await usage.settled();
      await Promise.allSettled([...settling.values()]);
      await hostWatches.close();
      await traceRecorder.settled();
      traceRecorder.close();
      await storageReads?.close();
      // The owner's stops of the turns it left that the store would not keep are made in their databases before those close; one after is kept alone.
      leftStops.seats = false;
      await leftStops.settled();
      // Every root session's database, once its work has ended and what the turns wrote of it is kept.
      await seats.close();
      // Every script still running in the sandbox is ended: the seats' close ended each one's call, so none is left but one no call holds.
      await scripts.close();
      // The owner's pauses and lettings go, kept as he pressed them.
      await hub.settled();
      // The chats' indexes of their sessions are written after their files: a process that ends lists them as they stand next time.
      await listing.settled();
      await env.trace.flush();
      await layer.close();
      // An owner's stop that landed while the close went on is kept before it is done, and a turn it won marked stopped in its session's record; one after it keeps nothing.
      leftStops.open = false;
      await leftStops.settled();
      // And every database a stop or a read opened while the close went on is closed: nothing of the harness holds one once it is done, and none is opened after.
      await seats.close(true);
      await seats.records?.close();
    },
  };
}

/**
 * Each session of the chat's root; each job of the chat by its id, with its own session and the
 * session it was started in: what a forget finds a session's conversations, records and jobs by. A
 * job an earlier build kept names no session it was started in: it is found only where its record
 * names that session beyond doubt, as a job's job names the job that started it, whose own session
 * it was started in; never by the turn its record names, since turn ids repeat across a chat's
 * sessions. One that names none is taken by no forget but of its own session.
 */
async function ownersOf(store: Environment["store"], user: string, chat: string): Promise<Owners> {
  const jobs = new Map<string, string>();
  const started = new Map<string, string>();
  const byJob = new Map<string, string>();
  let cursor: string | undefined;
  do {
    const page = await store.jobs.list({ user }, { chat, ...(cursor !== undefined ? { cursor } : {}) });
    for (const job of page.jobs) {
      jobs.set(job.id, job.scope.session);
      if (job.startedIn !== undefined) started.set(job.id, job.startedIn);
      else if (job.startedBy !== "user" && typeof job.startedBy.job === "string") byJob.set(job.id, job.startedBy.job);
    }
    cursor = page.next;
  } while (cursor !== undefined);
  for (const [id, parent] of byJob) {
    const session = jobs.get(parent);
    if (session !== undefined) started.set(id, session);
  }
  return { roots: await sessionRoots(store, user, chat), jobs, started };
}
