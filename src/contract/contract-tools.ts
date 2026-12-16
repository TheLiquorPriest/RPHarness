// §5.contracts. Only the host that enrolled the operation supplies these
// comparisons. Window names and references select within a held directory.
// Pi owns the writer and task. Neither crosses this boundary.
import type { AuthorityLease, AuthorityUse } from "./authority";
import type { AgentRef } from "./common";
import type { ActionId, ArtifactsApi, Attestation, Definition } from "./contracts";
import type { Id, Ref, ReleaseCut, Revision } from "./evidence";
import type { CarryWindowsOptions, SharedWindowView, WindowsApi } from "./harness";
import type { WindowRow } from "./reads";
import type { ToolAdmission } from "./tools";
import type { ReleaseForm } from "./turn";

type WriteName = "artifact_create" | "artifact_revise" | "artifact_lock" | "artifact_amend" | "artifact_sign"
  | "artifact_share" | "artifact_bind" | "contract_rebind" | "window_write";
type ReadName = "artifact_list" | "artifact_read" | "artifact_history" | "artifact_diff" | "contract_check" | "window";

export interface ContractRegistration {
  rights: Record<ReadName | WriteName, string>;
  policy: Record<WriteName, { lane: string; actions: readonly ActionId[] }>;
}

export type ContractPermission = "admission" | "effect" | "disclosure";
export type WindowMember = Pick<Extract<WindowRow, { section: "members" }>, "who" | "as">;
export type WindowRight = "read" | "create" | "revise" | "amend" | "lock" | "members" | "say" | "pin" | "release"
  | "move" | "retire" | "reopen" | "carry" | "project";

export interface WindowTarget extends Pick<SharedWindowView, "name" | "life" | "weighty"> {
  /** Stable across moves. Different physical windows, branches and attempts must never alias. */
  id: Id;
  artifact?: Id;
  membership: Revision;
  access: Revision;
  /** Only explicit inspection may skip admission for a managed seat. */
  opening?: "inspect" | "seat";
  /** Legacy is an affirmative file-only classification. */
  state: "active" | "legacy" | "unknown" | "retired";
}

export interface WindowDirectoryEntry {
  target: WindowTarget;
  aliases: string[];
  members: WindowMember[];
  children: string[];
  rights: WindowRight[];
  definition?: { ref: Ref; schema: Definition };
}

export interface WindowFacts extends Pick<AuthorityLease, "scope" | "store" | "current"> {
  readonly entries: readonly WindowDirectoryEntry[];
  /** Recheck the release frontier, destination and ownership before mutation. */
  writable(target: WindowTarget, right: WindowRight): boolean;
  field(target: WindowTarget, row: WindowRow | Ref): boolean;
  visible(ref: Ref): boolean;
  witness?(target: WindowTarget, proof: Attestation): { role: Ref; membership: Revision; sources: Ref[][] } | undefined;
  pin?(target: WindowTarget, ref: Ref, fence: Id, held: boolean): boolean;
}

export type WindowEdit = { old: string; new: string; all: boolean } | { text: string };
export type WindowAction = { name: string; by: AgentRef | { owner: true } } & (
  | { kind: "make"; made: Pick<WindowTarget, "life" | "weighty"> & {
      members?: WindowMember[]; parts?: { name: string; text: string }[];
    } }
  | { kind: "write"; part: string; change: WindowEdit; reason?: string }
  | { kind: "lock"; part?: string }
  | { kind: "members"; change: { add?: WindowMember[]; remove?: string[] } }
  | { kind: "say"; text: string }
  | { kind: "into"; part: string; text: string; life: WindowTarget["life"] }
  | { kind: "move"; to: string }
  | { kind: "retire" | "reopen" }
);

type Mutation = "create" | "revise" | "amend" | "lock";
export interface WindowPlan {
  id: Id;
  actionId: ActionId;
  index: number;
  expected: Revision | null;
  sources: Ref[];
  reason?: Ref;
  action: WindowAction;
  artifact?: { [K in Mutation]: { kind: K; input: Parameters<ArtifactsApi[K]>[1] } }[Mutation];
}

export interface ReplyRequest {
  by: AgentRef;
  run: Id;
  call?: Id;
  admission?: ToolAdmission;
  action: "make" | "write" | "edit" | "release";
  digest: string;
  expected: Ref | null;
  order: number;
}

/** The protected writer's comparison for one release. The host must
 * independently authorize the request and verify its digest on each check. */
export interface ReplyReleaseCandidate {
  readonly form: ReleaseForm;
  readonly final: boolean;
  readonly names: readonly string[];
  /** SHA-256 of the exact UTF-8 bytes offered to the sink, including any joiner. */
  readonly sha256: string;
  readonly lead: number;
  readonly writer?: number;
  readonly file?: Readonly<{ path: string; hash: string }>;
}

/** One writer's placed input under an independently admitted write_reply.
 * The second entry compares the completed stretch before accepting its part. */
export interface ReplyDelegation {
  readonly parent: ToolAdmission;
  readonly part: string;
  readonly beats?: readonly string[];
  readonly session: string;
  readonly conversation: number;
  readonly incarnation: string;
  readonly item: string;
  readonly entry: number;
  readonly completed?: { readonly stretch: string; readonly answer: number; readonly sha256: string };
}

export interface ReplyPermit {
  op: Id;
  sources: Ref[];
  /** The authenticated roster. Only the local writer supplies positions. */
  release?: {
    bindingRev: Revision;
    sessions: Omit<ReleaseCut["sessions"][number], "entry" | "inbox">[];
    lead: Id;
    writer?: Id;
    windows: string[];
  };
}

export interface CarryRequest {
  from: Parameters<WindowsApi["carry"]>[0];
  to: Parameters<WindowsApi["carry"]>[1];
  options: CarryWindowsOptions;
}
export type ImportWindow = Parameters<ArtifactsApi["create"]>[1];

/** Hold the same identity, directory, membership epochs and dependencies
 * through every check. Resolve arguments and permissions from the actual
 * enrollment and dispatch, including approvals and post-hook changes. */
export interface ContractGrant extends WindowFacts, Pick<AuthorityLease, "use" | "root" | "limits" | "origin" |
  "actor" | "agent" | "run" | "basis" | "checkpoint"> {
  role?: string;
  permits(admission: ToolAdmission, phase: ContractPermission): boolean;
  window?(op: Id, index: number): { plan: WindowPlan; outputDigest?: string } | undefined;
  reply?(request: ReplyRequest, candidate?: ReplyReleaseCandidate): ReplyPermit | undefined;
  importWindow?(source: Ref, request: CarryRequest): ImportWindow | undefined;
}

/** Only enter an independently authorized operation. Keep authority.acquire
 * and current aligned until the callback settles, then restore the caller. */
export interface ContractFacet {
  readonly registration: ContractRegistration;
  current(): ContractGrant | undefined;
  /** Optional at installation. Return the actual current grant only after a
   * fresh synchronous check equivalent to current(), that grant's current(),
   * pinned.current() and, if supplied, bound.current(). Verify the exact
   * issued objects and their respective operations, including nested uses. */
  observePinned?(pinned: ContractGrant, bound?: AuthorityLease): ContractGrant | undefined;
  enter<T>(use: AuthorityUse, run: () => Promise<T>): Promise<T>;
  /** An admitted choice may install a reviewed selection through ContractsApi.
   * The harness checks the resulting current binding independently. */
  choose?(admission: ToolAdmission, workflow: Ref): Promise<void>;
  writer?<T>(caller: Pick<ReplyRequest, "by" | "run" | "call">, run: () => Promise<T>, placement?: ReplyDelegation): Promise<T>;
  carry?<T>(side: "source" | "destination", request: CarryRequest, run: () => Promise<T>): Promise<T>;
}
