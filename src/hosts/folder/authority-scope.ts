// §5.revisions. Enrollment is a local operator capability. Only this side
// of the boundary sees actual file names, definitions and admission tickets.
import { join } from "node:path";
import type {
  AgentRef, AuthorityLease, AuthorityLimits, AuthorityUse, Basis, ContractsPort, Control, HostUserScope,
  OwnerCandidate, OwnerCommand, Ref, RunAs, RunScope, SourceMaterial, TrustedRunScope, WorkEdge, WorkEvent,
  WorkLimits, WorkOrigin,
} from "../../contract";
import { loadGuidance, maySpeak, mayStart } from "../../files";
import { rightState } from "../../files/rights";
import { digest, named, reference, same, validLimits } from "../../harness/authority";
import { readJson, readLines, safeId, sha256 } from "./disk";
import { chatRecord } from "./shape";
import type { FolderHost } from "./index";
import type { Site } from "./site";

export type Registry = Awaited<ReturnType<ContractsPort["registry"]>>;
type Access = Exclude<AuthorityUse, { kind: "recover" | "effect" }> |
  { kind: "effect"; action: string; bindingRev: string; op: string; index: number; target: string; argsDigest: string };

export function destination(v: OwnerCommand, control: Control, generation: string) {
  if ("run" in v) check(named(v.run) && v.run === control.run);
  if ("turn" in v && v.turn !== undefined) check(v.turn === control.turn);
  if ("target" in v) {
    check(v.target.rev === control.expectedRev);
    if ("key" in v.target) {
      check(named(v.target.incarnation) && v.target.incarnation === control.sessionIncarnation);
      return v.target.key;
    }
    check(v.target.generation === generation && v.target.run === (control.run ?? null));
    return "job" in v.target ? v.target.job : v.target.id;
  }
  if ("key" in v) {
    check(named(v.incarnation) && v.incarnation === control.sessionIncarnation);
    return v.key;
  }
  switch (v.kind) {
    case "tell": return v.to;
    case "answer": return v.question;
    case "retry": case "runOn": return v.agent;
    case "stopTalk": check(v.generation === generation && v.rev === control.expectedRev); return v.session;
    case "pauseLane": case "letGoLane": case "stopLane": return v.lane;
    case "pauseTurn": case "letGoTurn": case "stopTurn": return v.turn;
    case "pause": case "letGo": case "say": return v.run;
  }
}

export type FolderEnrollment = RunScope & {
  chat: string | undefined;
  root: string;
  space: string;
  principal: string;
  generation: string;
  grant: string;
  revision: string;
  expires: number;
  checkpoint: string;
  origin: WorkOrigin;
  run?: string;
  agent?: AgentRef;
  as?: RunAs;
  rights?: { right: string; state: string }[];
  files: string[];
  workflows: string[];
  access: Access;
  delegation?: { recipient: AgentRef; generation: string; limits: WorkLimits; submission?: WorkEdge["submission"]; as?: RunAs };
};

export interface FolderGrant {
  readonly scope: TrustedRunScope;
  readonly basis: Basis;
  readonly store: string;
  run<T>(call: (scope: TrustedRunScope) => Promise<T>): Promise<T>;
  press<T>(variant: OwnerCommand, control: Control, call: (candidate: OwnerCandidate) => Promise<T>): Promise<T>;
  effect<T>(intent: Extract<AuthorityUse, { kind: "effect" }>["intent"], call: (scope: TrustedRunScope) => Promise<T>): Promise<T>;
  publish<T>(event: WorkEvent, call: (scope: TrustedRunScope) => Promise<T>): Promise<T>;
  revoke(): Promise<void>;
  barrier<T>(observe: (scope: HostUserScope) => T): Promise<T>;
}

export interface FolderController {
  enroll(input: FolderEnrollment): Promise<FolderGrant>;
  /** Scan before admitting writers. Consume every batch, including empty ones. */
  pending(user: string, store: string, scan: number): AsyncIterable<readonly { op: string; index: number }[]>;
  recover<T>(user: string, store: string, op: string, index: number, apply: (scope: TrustedRunScope) => Promise<T>): Promise<T>;
  disconnect(): void;
}

export interface Pin {
  current(): boolean;
  release(): void;
}

export interface FolderAuthorityOptions {
  /** Installation secret, provisioned outside the folder and its store. */
  key: Uint8Array;
  connect(controller: FolderController): void;
  limits(scope: RunScope): AuthorityLimits;
  registry(scope: RunScope): Registry;
  /** Exclude external writers and hold the actual admission generation,
   * authenticated origin and target revision until the operation settles. */
  hold(enrollment: FolderEnrollment): Promise<Pin | undefined>;
  /** Read only the original Pi operation's durable refusal or acknowledgement.
   * The private assembly supplies this from its existing authenticated hold. */
  receipt?(scope: TrustedRunScope, op: string, index: number): Promise<
    { identity: string; denied: string } | { identity: string; confirmed: string } | undefined
  >;
  /** Includes producer admissions, recovery and writer ownership, including
   * unopened databases. Missing proof leaves activity unknown. */
  inventory(user: string, files: readonly string[]): Promise<Pin | undefined>;
}

export function check(value: unknown): asserts value {
  if (!value) throw new Error("forbidden");
}

export type Facts = Pick<AuthorityLease, "scope" | "basis" | "store" | "root" | "actor" | "agent" | "run" | "limits" | "origin" | "checkpoint">;
export interface Snapshot {
  facts: Facts;
  materials: SourceMaterial[];
  registry: Registry;
}

export function checkScope(input: FolderEnrollment, site: Site) {
  site.check(input);
  const { root, space, principal, generation, grant, revision, checkpoint, chat, origin, run, agent, access } = input;
  check(Object.hasOwn(input, "chat") && (chat !== undefined || input.turn === undefined) &&
    [root, space, principal, generation, grant, revision, checkpoint, input.session].every(named));
  safeId("session", root);
  check("root" in origin ? reference(origin.root, space) :
    [origin.assignment, origin.attempt].every(named) && (!origin.run || origin.run === run) && (!origin.session || origin.session === input.session));
  if (agent) check([run, agent.id, agent.definition].every(named) && agent.id !== principal && access.kind !== "command");
  else check(!input.as && !input.rights?.length);
  switch (access.kind) {
    case "effect":
      check([access.action, access.bindingRev, access.target, access.argsDigest, access.op].every(named) &&
        Number.isSafeInteger(access.index) && access.index >= 0 && !("root" in origin));
      break;
    case "summary": case "detail": check(reference(access.target, space) && (access.field === undefined || named(access.field))); break;
    case "command": check(named(access.action) && named(access.op) && reference(access.target, space)); break;
    case "artifact":
      check(reference(access.target, space) && ["definitionAt", "list", "read", "attestations", "history", "diff", "create", "revise", "lock", "amend",
        "sign", "share", "bind", "resolve", "bindings", "check", "rebind"].includes(access.action));
      break;
    case "evidence":
      check(reference(access.target, space) && ["range", "coverage", "refresh", "record", "publish"].includes(access.action));
      break;
    case "work":
      check(reference(access.target, space) && ["start", "read", "list", "details", "events", "result", "check", "subscribe",
        "unsubscribe", "join", "detach", "transfer", "steer", "answer", "cancel", "resume", "retry", "admit", "deliver",
        "effect", "ask", "settle", "publishPartial"].includes(access.action));
      break;
    default: check(false);
  }
}

async function branch(site: Site, host: FolderHost, input: FolderEnrollment) {
  const { user, chat, session, turn } = input;
  if (chat === undefined) {
    check(input.agent?.plays === undefined && input.delegation?.recipient.plays === undefined);
    return digest([user, input.root, input.space]);
  }
  const scope = { user, chat, session };
  const record = await site.chat(scope);
  for (const actor of [input.agent, input.delegation?.recipient]) {
    if (actor?.plays !== undefined) check(record.characters?.filter(c => c.id === actor.plays).length === 1);
  }
  check(record.user === user || (record.user === undefined && site.users.length === 1));
  const dir = site.chatRecords(chat);
  const turns = await readLines(site.disk, join(dir, "turns.jsonl"));
  if (turn !== undefined) {
    check(typeof host.chat.line === "function" && (await host.chat.line(scope, [turn]))[0] != null &&
      !turns.some(t => (t as { turn?: string })?.turn === turn && (t as { left?: boolean }).left));
  }
  return digest([chat, record, turns, await site.disk.info(join(dir, "messages.jsonl")) ?? null]);
}

export async function storeFor(site: Site, host: FolderHost, scope: RunScope, root: string) {
  const { user, chat } = scope;
  const identity = await site.disk.folderIdentity(site.dir);
  check(identity && host.durable && !host.durable.readOnly);
  return digest([identity, user, chat ?? null, await host.durable.file(chat === undefined ? { user, session: root } : { user, chat })]);
}

export async function snapshot(site: Site, host: FolderHost, options: FolderAuthorityOptions, input: FolderEnrollment): Promise<Snapshot> {
  checkScope(input, site);
  const { user, chat, session, turn, principal, generation, space, root, agent, run, origin, checkpoint, delegation } = input;
  const scope: RunScope = chat === undefined ? { user, chat, session } : { user, chat, session, ...(turn && { turn }) };
  const store = await storeFor(site, host, scope, root);
  const limits = structuredClone(options.limits({ ...scope }));
  const registry = structuredClone(options.registry({ ...scope }));
  check(validLimits(limits) && named(registry.rev) && [registry.actions, registry.predicates, registry.roles].every(items =>
    items.every(named) && new Set(items).size === items.length && items.length <= limits.scan));
  const path = {
    space, branch: await branch(site, host, input), epoch: generation, ...(turn && { turn }),
    ...("root" in origin ? {} : { attempt: origin.attempt }),
  };
  check(input.files.length + input.workflows.length <= limits.scan);
  const guidance = loadGuidance(host.files, scope);
  const definition = agent && await guidance.definition(agent.definition, input.as);
  if (agent) {
    check(definition && input.rights?.length);
    for (const { right, state } of input.rights) {
      check(named(state) && rightState(definition, right, { played: agent.plays !== undefined, reading: input.access.kind === "summary" || input.access.kind === "detail" }) === state);
    }
  }
  const recipient = delegation && await guidance.definition(delegation.recipient.definition, delegation.as);
  if (delegation) {
    check(recipient && [delegation.recipient.id, delegation.generation].every(named));
    check(input.access.kind === "work" && input.access.target.id === delegation.recipient.id);
    if (definition) {
      if (input.access.action === "start" || input.access.action === "retry") {
        check(input.rights?.some(r => r.right === "start" && r.state === "yes") && mayStart(definition, recipient.name));
      }
      if (["steer", "answer", "ask", "deliver"].includes(input.access.action)) {
        check(input.rights?.some(r => r.right === "speak" && r.state === "yes") && await maySpeak(definition, [recipient.name]));
      }
    }
    for (const right of delegation.limits.rightsLimit) {
      check(rightState(recipient, right, { played: delegation.recipient.plays !== undefined }) === "yes" &&
        (!agent || input.rights?.some(r => r.right === right && r.state === "yes")));
    }
  }
  const materials: SourceMaterial[] = [];
  for (const id of input.files) {
    const file = await host.files.read(scope, id, { start: 1, end: 1 });
    check(file.status === "read" && file.path === id && file.bytes <= limits.documentBytes);
    const source = { space, kind: "file", id, rev: file.hash, digest: file.hash };
    materials.push({ source, size: file.bytes, unit: "bytes", mode: "reference" });
  }
  const contracts: Ref[] = [];
  if (input.workflows.length) {
    for (const id of input.workflows) {
      const found = await guidance.workflow(id);
      check(found && found.name === id && Buffer.byteLength(found.body) <= limits.documentBytes);
      const { source } = found;
      contracts.push({ space, kind: "workflow", id, rev: source.hash, digest: digest(source) });
    }
  }
  const basis: Basis = { scope: path, sources: materials.map(m => m.source), contracts, reads: [] };
  const proof = digest([store, input, basis, registry, limits, definition?.source ?? null, definition?.sources ?? null,
    recipient?.source ?? null, recipient?.sources ?? null]);
  const grant = { space, kind: "grant", id: input.grant, rev: input.revision, digest: proof };
  const trusted: TrustedRunScope = { ...scope, chat, host: host.id, principal, generation, path, grant } as TrustedRunScope;
  return { facts: { scope: trusted, store, root, actor: agent?.id ?? principal, origin, checkpoint, limits, basis,
    ...(agent && { agent }), ...(run && { run }) }, materials, registry };
}

export async function databases(site: Site, user: string) {
  const files: string[] = [];
  const directories = async (base: string) => {
    const entries = await site.disk.list(base) ?? [];
    check(!entries.some(e => e.kind === "symlink"));
    return entries.filter(e => e.kind === "directory").map(e => join(base, e.name));
  };
  async function add(dir: string) {
    const file = join(dir, "rph.sqlite");
    const info = await site.disk.info(file);
    if (info) {
      check(info.kind === "file");
      files.push(file);
    }
  }
  async function sessions(base: string) {
    for (const dir of await directories(join(base, "sessions"))) await add(dir);
  }
  await sessions(join(site.files, "jobs", sha256(user)));
  for (const character of await directories(join(site.files, "chats"))) {
    for (const dir of await directories(character)) {
      const before = files.length;
      await add(dir);
      await sessions(dir);
      if (before === files.length) continue;
      const chat = dir.slice(character.length + 1);
      const file = join(site.chatRecords(chat), "chat.json");
      const owner = chatRecord(file, await readJson(site.disk, file));
      check(owner.user !== undefined || site.users.length === 1);
      if (owner.user !== undefined && owner.user !== user) files.length = before;
      else check(same(dir, await site.chatLevel({ user, chat })));
    }
  }
  return files.sort();
}
