// What a harness always has (Appendix A, C-4): `jobs` and `sessions` are members of every harness,
// whatever host it is made over, so a host offers the Jobs and Sessions pages without asking whether
// they exist. The typecheck holds the same: `Harness.jobs` and `Harness.sessions` are no longer
// optional. Everything here is invented.
import { afterEach, expect, test } from "bun:test";
import type { Harness } from "rp-harness";
import { runKitPart } from "rp-harness/testing/kit";
import type {
  AcceptedPart, ActivitySnapshot, ApprovalTarget, CancelCommand, Command, ContractHeader, ContractFences,
  ContractsPort, EvidenceApi, InitialSelector, JobQuestionTarget, LiveApi, LiveCommand, OwnerCandidate,
  OwnerScope, Page, Ref, RunScope, Selection, Selector, StockTraceEvent, StockTraceRecord, StreamPiece,
  Target, TraceLifecycle, TrustedScope, WaitRecord, WorkApi, WorkOrigin, WorkPage,
} from "rp-harness/contract";
import { type Stage, stage, USER } from "../harness/support";

// Contract checks run at compile time, including the negative cases. No live authority
// or executor is constructed by the fixture.
type Assert<T extends true> = T;
type Reject<T extends false> = T;
type OrdinaryCalls = keyof WorkApi | keyof NonNullable<Harness["contracts"]>;
type InternalOnly = Assert<Extract<OrdinaryCalls, "publishPartial" | "ask" | "settle" | "prepare" | "finish" | "decision" | "connect"> extends never ? true : false>;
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

type NoPartialIntent = Reject<Omit<OwnerCandidate, "variant"> extends OwnerCandidate ? true : false>;
type NoUnboundIntent = Reject<Omit<OwnerCandidate, "scope"> extends OwnerCandidate ? true : false>;
type JobPress = Extract<LiveCommand, { kind: "answerJob" }>;
type NoReplacementAsk = Reject<Omit<JobQuestionTarget, "questionRev"> extends JobPress["target"] ? true : false>;
type NoReplacementTalk = Reject<{ kind: "stopTalk"; session: string; run: string } extends LiveCommand ? true : false>;
type NoAliasHandoff = Reject<{ kind: "handoff"; target: { key: string }; note: string; keep: [] } extends LiveCommand ? true : false>;
type NoSubmissionSweep = Reject<Command & { target: "submission"; piece: string } extends CancelCommand ? true : false>;
type NoMadeUpIds = Reject<{ kind: "named"; pieces: ["p"] } extends InitialSelector ? true : false>;
type NoUnprovedEmpty = Reject<Omit<Extract<Selection, { state: "empty" }>, "proof"> extends Selection ? true : false>;
type PrivatePeer = Assert<Parameters<ContractsPort["connect"]>[0] extends ContractFences ? true : false>;
type NoUncommittedPart = Assert<AcceptedPart["decision"]["receipt"]["state"] extends "committed" ? true : false>;
type NoLifecycleBody = Reject<"outcome" extends keyof Extract<TraceLifecycle, { kind: "run_ended" }> ? true : false>;
type WorkCursor = NonNullable<Parameters<WorkApi["read"]>[3]> | Parameters<WorkApi["events"]>[3]
  | NonNullable<Parameters<WorkApi["check"]>[3]> | NonNullable<Parameters<EvidenceApi["refresh"]>[2]>;
type ResumePage = Assert<"cursor" | "scan" | "bytes" | "signal" extends keyof WorkCursor ? true : false>;
type NoLostCursor = Reject<Omit<Extract<Page<Ref>, { more: true }>, "next"> extends Page<Ref> ? true : false>;
type StreamKey = Pick<StreamPiece, "scope" | "path" | "generation" | "run" | "agent" | "call" | "attempt" | "fromSeq" | "toSeq" | "at">;
type NoEmptyStream = Reject<StreamKey extends StreamPiece ? true : false>;
type NoLostOffset = Reject<StreamKey & { text: string } extends StreamPiece ? true : false>;
type NoStrayOffset = Reject<StreamKey & { text: string; textAt: number; thinkingAt: number } extends StreamPiece ? true : false>;
type NoReplacementStream = Reject<Omit<StreamKey, "generation"> & { text: string; textAt: number } extends StreamPiece ? true : false>;

test("initial slots, exact cancellation and a filtered continuation survive transport", () => {
  const root: WorkOrigin = { root: { space: "library", kind: "request", id: "start", rev: "v1", digest: "d1" } };
  const join: InitialSelector = { kind: "named", slots: [2, 4] };
  const cancel: CancelCommand = { op: "stop", expectedRev: "v3", assignment: "a", target: "submission",
    piece: "p", attempt: "a2", submission: "s2", generation: "g2" };
  const page: WorkPage = { sourceStore: "s", generation: "g2", asOf: "v3", epoch: "e",
    scope: { space: "library", branch: "b", epoch: "e" }, oldest: "2", high: "95", watermark: "95",
    through: "11", items: [], gaps: [], more: true, next: "next-cut" };
  const data = { root, join, cancel, page };
  expect(JSON.parse(JSON.stringify(data))).toEqual(data);
});

// Exercise the paired path in the same kit case the legacy folder host runs.
runKitPart("scoped trace", "trace", async (seed) => {
  const records: StockTraceRecord[] = [];
  const pieces: StreamPiece[] = [];
  return {
    trace: {
      event() { throw new Error("duplicate legacy event"); },
      delta() { throw new Error("duplicate legacy delta"); },
      record(record) { records.push(record); },
      stream(piece) { pieces.push(piece); },
      async flush() {
        expect(records.every((row) => row.scope.user === seed.scope.user && row.generation === "kit-generation")).toBe(true);
        const kinds = records.map((row) => row.event.kind);
        for (const kind of ["player_answered", "tried_again", "runs_on", "run_started"] as const) expect(kinds).toContain(kind);
        const result = records.find((row) => row.event.kind === "tool_ended");
        expect(result?.event).toMatchObject({ invocation: "kit-invocation", resultRef: { rev: "v1" } });
        expect(pieces.map((p) => [p.scope.session, p.generation, p.textAt, p.thinkingAt])).toEqual([
          [seed.scope.session, "kit-generation", 0, undefined],
          [seed.scope.session, "kit-generation", 2, 0],
          [seed.scope.session, "kit-restart", undefined, 0],
        ]);
      },
    },
    async close() {
      expect(records.length).toBeGreaterThan(0);
      expect(pieces).toHaveLength(3);
    },
  };
});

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
