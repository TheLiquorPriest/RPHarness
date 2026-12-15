// What only the owner's own presses may do (C-5, C-19, C-24; §13.5 "Nothing starts a job but an
// agent's `job_start` or you. Code does not"): pause, let go and say something to a run; start and
// cancel a job, switch jobs off or hold them all, hold one that waits, start one again, answer a job
// that asks; compact a session on his word; make the opening blocks afresh (Apply now). The helpers module lists those members once, and both
// repositories' tests read the list: here, that every name on it is a member of the harness, and
// that no source of RPH but the folder host's command line and the kit's play parts calls one. Everything here is invented.
import { afterEach, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import type { Harness } from "rp-harness/contract";
import { OWNER_ONLY } from "rp-harness/helpers";
import { type Stage, stage } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const SRC = join(import.meta.dir, "..", "..", "src");
/** The one place a press may come from inside RPH: the folder host's command line. */
const COMMAND_LINE = /^src\/hosts\/folder\/(command|cli)/;
/** The kit's play parts stand in for the owner, as the command line does: they play his own words to a session, which the contract asks a host to carry. */
const KIT_PLAY: Record<string, true> = { "src/testing/kit/standing.ts": true, "src/testing/kit/say.ts": true, "src/testing/kit/windows.ts": true, "src/testing/kit/approvals.ts": true, "src/testing/kit/waits.ts": true };
/** The names a harness member is held under in RPH's own source: the live view's hub too. */
const HELD_AS: Record<string, string[]> = { live: ["live", "hub"], jobs: ["jobs"], sessions: ["sessions"], definitions: ["definitions"] };

/** A source without its comments, which may name a member without calling it. */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
}

// Only the explicitly staged, optional capabilities may be absent on the old harness.
// A required member cannot enter this list, and all these calls are scanned even if absent.
type OptionalCalls<A extends "live" | "sessions" | "approvals" | "talks"> = {
  [K in keyof NonNullable<Harness[A]>]-?: undefined extends NonNullable<Harness[A]>[K] ? `${A}.${K & string}` : never
}[keyof NonNullable<Harness[A]>];
const STAGED = [
  "live.command", "live.pauseLane", "live.letGoLane", "live.stopLane", "live.answer", "live.retry", "live.runOn",
  "sessions.forgetStanding", "approvals.decide", "talks.closeThread",
] as const satisfies readonly (OptionalCalls<"live"> | OptionalCalls<"sessions"> | OptionalCalls<"approvals"> | OptionalCalls<"talks">)[];

/** The owner-only members a source calls, as the list names them; a member listed with a form only in that form (`sessions.close by:user`). */
function calls(source: string): string[] {
  const text = code(source);
  return OWNER_ONLY.filter((entry) => {
    const [member = "", form] = entry.split(" ");
    const [api = "", name = ""] = member.split(".");
    const receivers = HELD_AS[api] ?? [api];
    const [field, value] = form?.split(":") ?? [];
    const args = field === undefined ? "" : `[^;]*\\b${field}\\s*:\\s*["'\`]${value}["'\`]`;
    return new RegExp(`\\b(?:${receivers.join("|")})[!?]*\\.${name}[!?]*(?:\\.)?\\s*\\(${args}`).test(text);
  });
}

async function sources(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await sources(path)));
    else if (entry.name.endsWith(".ts")) found.push(path);
  }
  return found;
}

test("the scan sees a call of a member on the list, and passes over a comment, a declaration and another object's member of the same name", () => {
  for (const entry of STAGED) {
    expect(OWNER_ONLY).toContain(entry);
    expect(calls(`await harness.${entry}?.(input);`)).toEqual([entry]);
  }
  expect(calls("await harness.jobs!.start(scope, start);")).toEqual(["jobs.start"]);
  expect(calls("core.hub.pause(user, run); this.live?.say(user, run, words);")).toEqual(["live.pause", "live.say"]);
  expect(calls("// harness.jobs.cancel(user, id)\n/* sessions.compact(scope) */\nstart(scope: Scope): void;\nrunner.start(input);\nholds.add(run, 'paused');")).toEqual([]);
});

test("no RPH source but the folder host's command line and the kit's play parts calls a member of the owner-only list, and every name on the list is a member of the harness's API", async () => {
  const s = (open = await stage({ answers: [], durable: true }));
  const harness = s.harness as unknown as Record<string, Record<string, unknown>>;
  expect(OWNER_ONLY.length).toBeGreaterThan(0);
  // "Apply now" is the owner's press too: no source of RPH calls it (the harness's `index.ts` only defines it).
  for (const key of ["definitions.apply", "sessions.letGo", "sessions.handoff", "talks.stop", "jobs.answer", "jobs.cancel"]) {
    expect(OWNER_ONLY).toContain(key);
    expect(calls(`harness.${key}?.(scope)`)).toEqual([key]);
  }
  for (const entry of OWNER_ONLY) {
    const [api = "", name = ""] = (entry.split(" ")[0] ?? "").split(".");
    if (STAGED.some((key) => key === entry) && !(name in harness[api])) continue;
    expect({ entry, member: typeof harness[api]?.[name] }).toEqual({ entry, member: "function" });
  }

  const callers: Record<string, string[]> = {};
  for (const path of await sources(SRC)) {
    const where = relative(join(SRC, ".."), path);
    if (COMMAND_LINE.test(where) || KIT_PLAY[where] === true) continue;
    const found = calls(await readFile(path, "utf8"));
    // The folder host delivers only the decision read from the owner's answers file.
    if (where === "src/hosts/folder/approvals.ts") expect(found).toEqual(["approvals.answer"]);
    else if (found.length > 0) callers[where] = found;
  }
  expect(callers).toEqual({});
});
