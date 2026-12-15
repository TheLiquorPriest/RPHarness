// The members of the harness's API that only the owner's own presses may call (C-5, C-19, C-24):
// every one that acts on a run, a job or a session on his word: pause or say something to a run,
// start or answer a job, compact a session, close one himself and take that back, make an agent's
// opening block afresh (Apply now), sign in to one of his MCP servers. His presses are a host's route, or the folder host's command
// line, or the agent he talks with, on his word in a talk (`talk`: his Assistant, through the
// host's tools for it); no other agent's tool, rule, hook or job reaches one, and no code starts a
// job or acts for him (§13.5: "Nothing starts a job but an agent's `job_start` or you. Code does not").
// The list is exported from the helpers module, and both repositories' tests read it: RPH's own checks that no
// source of it but the folder host's command line calls a member of it, and that each is a member
// of the harness; RPE's checks the same of its sources. It is typed against the contract, so a
// member renamed there fails the typecheck here, and a member of the list that is gone fails the
// tests. Each member joins the list in the package that makes it.
//
// An entry is `<harness member>.<name>`, or, where only one form of a call is the owner's,
// `<harness member>.<name> <field>:<value>`: a call of that member whose last argument gives that
// field that value (`sessions.close by:user`, his own close, S-3; the host's own close and a turn's
// stay the host's turn lane's to call).
import type { ApprovalsApi, DefinitionsApi, ExternalApi, JobsApi, LiveApi, ModelsApi, RulesApi, SessionsApi, TalksApi } from "./contract";

// New live operations need explicit classification. Only these observations and existing
// host lifecycle methods can be omitted from the list of owner presses.
type LivePress = Exclude<keyof LiveApi, "running" | "subscribe" | "waiting" | "waitRecords" | "receipt"
  | "pauseTurn" | "letGoTurn" | "stopTurn" | "pauseJob" | "letGoJob">;
const LIVE = {
  pause: true, letGo: true, say: true, tell: true, pauseSession: true, letGoSession: true, stopSession: true,
  pauseLane: true, letGoLane: true, stopLane: true, answer: true, retry: true, runOn: true, command: true,
} satisfies Record<LivePress, true>;

/** The owner-only members, by the member of the harness they are on. */
const MEMBERS = {
  live: Object.keys(LIVE) as LivePress[],
  approvals: ["answer", "decide"],
  definitions: ["apply"],
  jobs: ["start", "cancel", "setSwitches", "hold", "letGo", "again", "carryOn", "resume", "answer", "tagCheck"],
  sessions: ["compact", "reopen", "uncompact", "forgetStanding", "letGo", "handoff"],
  talks: ["stop", "closeThread"],
  models: ["save", "setToolSecret"],
  rules: ["switch"],
  external: ["signIn"],
} as const satisfies { talks: readonly (keyof TalksApi)[]; approvals: readonly (keyof ApprovalsApi)[]; live: readonly (keyof LiveApi)[]; definitions: readonly (keyof DefinitionsApi)[]; jobs: readonly (keyof JobsApi)[]; sessions: readonly (keyof SessionsApi)[]; models: readonly (keyof ModelsApi)[]; rules: readonly (keyof RulesApi)[]; external: readonly (keyof ExternalApi)[] };

/** The calls that are the owner's in one form only: the member, and the field and value of its last argument that make a call of it his. */
const FORMS = [{ api: "sessions", name: "close", field: "by", value: "user" }] as const satisfies readonly { api: "sessions"; name: keyof SessionsApi; field: keyof NonNullable<Parameters<SessionsApi["close"]>[1]>; value: NonNullable<Parameters<SessionsApi["close"]>[1]>["by"] }[];

/** Each owner-only member as `<harness member>.<name>` (`jobs.start`), or with the form of its call that is his (`sessions.close by:user`): the one list both repositories' call-site tests read. */
export const OWNER_ONLY: readonly string[] = Object.freeze([...Object.entries(MEMBERS).flatMap(([api, names]) => names.map((name) => `${api}.${name}`)), ...FORMS.map((form) => `${form.api}.${form.name} ${form.field}:${form.value}`)]);
