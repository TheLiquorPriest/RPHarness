// What a harness always has (Appendix A, C-4): `jobs` and `sessions` are members of every harness,
// whatever host it is made over, so a host offers the Jobs and Sessions pages without asking whether
// they exist. The typecheck holds the same: `Harness.jobs` and `Harness.sessions` are no longer
// optional. Everything here is invented.
import { afterEach, expect, test } from "bun:test";
import type { Harness } from "rp-harness";
import type {
  ActivitySnapshot, ApprovalTarget, Command, ContractHeader, LiveApi, OwnerScope, Ref, RunScope,
  Selector, StockTraceEvent, Target, TrustedScope, WaitRecord, WorkApi,
} from "rp-harness/contract";
import { type Stage, stage, USER } from "../harness/support";

// Contract checks run at compile time, including the negative cases. No live authority
// or executor is constructed by the fixture.
type Assert<T extends true> = T;
type Reject<T extends false> = T;
type OrdinaryCalls = keyof WorkApi | keyof NonNullable<Harness["contracts"]>;
type InternalOnly = Assert<Extract<OrdinaryCalls, "publishPartial" | "ask" | "settle" | "prepare" | "finish"> extends never ? true : false>;
type NoImplicitOwner = Reject<TrustedScope extends OwnerScope ? true : false>;
type NoLegacyGrant = Reject<RunScope extends TrustedScope ? true : false>;
type NoScopeInCommand = Assert<Extract<keyof Command, "grant" | "principal" | "host" | "intent"> extends never ? true : false>;
type NoAuthorityByPresence = Reject<TrustedScope extends Parameters<NonNullable<LiveApi["command"]>>[0] ? true : false>;
type NoRunSweep = Reject<Omit<Target, "run"> extends Target ? true : false>;
type OnePiece = Reject<{ kind: "one"; pieces: [] } extends Selector ? true : false>;
type NoCallOnlyApproval = Reject<{ callId: string } extends ApprovalTarget ? true : false>;
type NoFalseIdle = Reject<{ state: "idle"; uncheckpointed: 1; pendingWrites: 0; unresolved: 0 } extends ActivitySnapshot ? true : false>;
type NoWriterWaitOnAgent = Assert<Extract<WaitRecord, { agent: object; reason: { on: "carry" | "held" } }> extends never ? true : false>;
type AsyncRetry = Assert<ReturnType<NonNullable<LiveApi["retry"]>> extends Promise<"now" | "again" | null> ? true : false>;

test("versioned definitions and an exact player call survive a JSON round trip", () => {
  const header: ContractHeader = {
    version: 1,
    definitions: { review: { version: 2, storage: "document", fields: { items: "text[]", sources: "ref[]" } } },
    uses: [{ id: "check", definition: "review@2", role: "editor", scope: "scene", signer: "keeper",
      require: "approved", fresh: "pinned", before: ["reply.release"] }],
  };
  const source: Ref = { space: "library", kind: "document", id: "folio", rev: "v2", digest: "d2" };
  const answer: StockTraceEvent = { kind: "player_answered", call: "call-1", text: "" };
  const data = { header, source, answer };
  expect(JSON.parse(JSON.stringify(data))).toEqual(data);
});

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

test("createHarness over the folder host gives jobs and sessions, each with every member of its API", async () => {
  const s = (open = await stage({ answers: [] }));
  // Typed as the contract has them: a harness without either would not compile here.
  const harness: Harness = s.harness;
  const jobs = harness.jobs;
  const sessions = harness.sessions;

  for (const member of ["list", "get", "switches", "start", "cancel", "setSwitches", "hold", "letGo", "again", "answer"] as const) expect(typeof jobs[member]).toBe("function");
  for (const member of ["open", "close", "fork", "compact", "get", "list"] as const) expect(typeof sessions[member]).toBe("function");
  expect(await jobs.list({ user: USER })).toEqual({ jobs: [] });
});
