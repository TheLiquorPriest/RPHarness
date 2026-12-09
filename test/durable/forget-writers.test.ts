// A forget names a file of a folder that stays only by who wrote it, as the harness recorded it
// (task 4.112, `ForgetTaken.files`): never by the shape of a name, and a folder it cannot be sure of
// is given (`unattributed`). The shape: a kept scene s1 whose turn wakes a standing session gm; gm
// has a helper scribe, whose helper clerk answers it and who starts a job of keeper, and a fork of
// itself; s1's own lead has a helper scribe in the same turn. In kept s2's folder lie files whose
// names begin like gm's (a standing session keyed `gm:7` writes `gm-gm-7.…`) and like a clerk's.
// Both ways round: gm forgotten, s1 kept; s1 forgotten, gm kept. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { ForgetView } from "../../src/contract";
import type { RecordedRequest } from "../../src/testing/rig";
import { answersOfCalls, attributedFiles } from "../../src/harness/forgotten";
import { CHARACTER, CHAT, request, type Stage, stage, USER } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close().catch(() => undefined);
  open = undefined;
});

const mark = (who: string, kind: string): string => `QZ${who}-${kind}-mark`;
const scope = (session: string, turn: string) => ({ user: USER, chat: CHAT, session, turn });
const def = (name: string, tools: string, extra = ""): string => `---\nname: ${name}\ndescription: Fixture ${name}.\nmodel: default\ntools: [${tools}]\n${extra}---\nFixture ${name}: you do the work you are given and answer between <reply> and </reply> when you lead.\n`;

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else out.push(path);
  }
  return out;
}

function holding(dir: string, markers: readonly string[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const path of walk(dir)) {
    const bytes = readFileSync(path);
    const found = markers.filter((one) => bytes.includes(one));
    if (found.length > 0) out[relative(dir, path)] = found;
  }
  return out;
}

const results = (asked: RecordedRequest) => asked.messages.filter((message) => message.role === "toolResult").length;

function router(asked: RecordedRequest) {
  const system = JSON.stringify(asked.messages[0]);
  const all = JSON.stringify(asked.messages);
  const k = results(asked);
  if (system.includes("Fixture chief")) {
    if (all.includes("QZtwo-")) return { pieces: [{ text: `<reply>${mark("two", "reply")}</reply>` }] };
    return [
      { pieces: [{ call: "task", args: { agent: "scribe", pieces: [{ brief: mark("one", "brief") }] } }] },
      { pieces: [{ call: "say", args: { to: "@gm", text: mark("one", "say"), wait: true } }] },
      { pieces: [{ text: `<reply>${mark("one", "reply")}</reply>` }] },
    ][Math.min(k, 2)]!;
  }
  if (system.includes("Fixture GM")) {
    const last = JSON.stringify(asked.messages.filter((message) => message.role === "user").at(-1) ?? null);
    if (last.includes(mark("gm", "forkbrief"))) return { pieces: [{ text: mark("gm", "fork") }] };
    return [
      { pieces: [{ call: "task", args: { agent: "scribe", pieces: [{ brief: mark("gm", "hbrief") }] } }] },
      { pieces: [{ call: "task", args: { pieces: [{ brief: mark("gm", "forkbrief"), fork: true }] } }] },
      { pieces: [{ text: mark("gm", "answer") }] },
    ][Math.min(k, 2)]!;
  }
  if (system.includes("Fixture scribe")) {
    if (all.includes(mark("one", "brief"))) return { pieces: [{ text: mark("one", "helper") }] };
    return [
      { pieces: [{ call: "task", args: { agent: "clerk", pieces: [{ brief: mark("gm", "hhbrief") }] } }] },
      { pieces: [{ call: "job_start", args: { agent: "keeper", brief: mark("gm", "hjob") } }] },
      { pieces: [{ text: mark("gm", "helper") }] },
    ][Math.min(k, 2)]!;
  }
  if (system.includes("Fixture clerk")) return { pieces: [{ text: mark("gm", "clerk") }] };
  if (system.includes("Fixture keeper")) return { pieces: [{ text: mark("gm", "jobanswer") }] };
  return { pieces: [{ text: "Fixture other." }] };
}

const GM = ["hbrief", "forkbrief", "fork", "hhbrief", "clerk", "hjob", "jobanswer", "helper", "answer"].map((kind) => mark("gm", kind));
const ONE = ["prompt", "brief", "helper", "say", "reply"].map((kind) => mark("one", kind));
const TWO = ["prompt", "reply"].map((kind) => mark("two", kind));
const PLANTED = ["transcript", "query", "clerk"].map((kind) => mark("seven", kind));

async function played(): Promise<Stage> {
  const s = (open = await stage({
    durable: true,
    answers: Array.from({ length: 60 }, () => router),
    files: {
      ".agents/chief.md": def("chief", "task, say", "given:\n  - prompt:*\n"),
      ".agents/gm.md": "---\nname: gm\ndescription: Fixture GM.\nmodel: default\nstanding: true\ntools: [task]\n---\nFixture GM: rule on what you are asked.\n",
      ".agents/scribe.md": def("scribe", "task, job_start"),
      ".agents/clerk.md": def("clerk", ""),
      ".agents/keeper.md": def("keeper", ""),
    },
  }));
  expect((await s.turn(request("t1", { lead: "chief", scope: scope("s1", "t1"), prompt: [{ role: "user", content: mark("one", "prompt") }] }))).outcome.status).toBe("released");
  await s.trace.seen(() => {
    const states = new Map<string, string>();
    for (const record of s.trace.records) if (record.event.kind === "job") states.set(record.event.job.id, record.event.job.state);
    return states.size >= 1 && [...states.values()].every((state) => ["done", "failed", "cancelled"].includes(state));
  });
  expect((await s.turn(request("k1", { lead: "chief", scope: scope("s2", "k1"), prompt: [{ role: "user", content: mark("two", "prompt") }] }))).outcome.status).toBe("released");
  // Files of a kept session whose names begin like the standing session's agent's and like a helper's.
  const k1 = join(s.dir, "files", "chats", CHARACTER, CHAT, "sessions", "s2", "turns", "k1");
  mkdirSync(join(k1, "transcripts"), { recursive: true });
  mkdirSync(join(k1, "queries"), { recursive: true });
  writeFileSync(join(k1, "transcripts", "gm-gm-7.jsonl"), mark("seven", "transcript"));
  writeFileSync(join(k1, "queries", "gm-gm-7.call_1_1.task.md"), mark("seven", "query"));
  writeFileSync(join(k1, "transcripts", "clerk-clerk-1.jsonl"), mark("seven", "clerk"));
  return s;
}

/** No file the answer names is a kept session's own: one that holds words of what stays (`own`) and none of what is taken (`gone`), as the planted files and the kept agents' transcripts do. */
function namesNoneKept(s: Stage, view: ForgetView, gone: readonly string[], own: readonly string[]): void {
  if (!("files" in view)) throw new Error(`Not forgotten: ${JSON.stringify(view)}`);
  const root = join(s.dir, "files", "chats", CHARACTER, CHAT);
  for (const file of view.files) {
    const bytes = readFileSync(join(root, file));
    expect([file, own.some((one) => bytes.includes(one)) && !gone.some((one) => bytes.includes(one))]).toEqual([file, false]);
  }
}

test("the standing session forgotten, its waking session kept: every file of its agents, helpers, fork and job goes, and no file of a kept session is named, whatever its name", async () => {
  const s = await played();
  const kept = [...ONE, ...TWO, ...PLANTED];
  // What s1 said to gm, and the prompt of the turn that woke it, are in gm's own requests: s1's own words are the rest.
  const own = kept.filter((one) => one !== mark("one", "say") && one !== mark("one", "prompt"));
  const plan = await s.harness.sessions.forget(scope("st-gm", "t1"), { plan: true });
  namesNoneKept(s, plan, GM, own);
  const deed = await s.harness.sessions.forget(scope("st-gm", "t1"));
  expect("files" in deed && "files" in plan ? deed.files : undefined).toEqual("files" in plan ? plan.files : []);
  if (!("jobs" in deed)) throw new Error(`Not forgotten: ${JSON.stringify(deed)}`);
  expect(deed.jobs.length).toBe(1);
  await s.harness.close();
  // What gm answered s1's say is in s1's own conversation and turn folder: it stays with s1.
  expect(holding(s.dir, GM.filter((one) => one !== mark("gm", "answer")))).toEqual({});
  const left = new Set(Object.values(holding(s.dir, kept)).flat());
  expect(kept.filter((one) => !left.has(one))).toEqual([]);
}, 180_000);

test("the waking session forgotten, the standing session kept: its job is the standing session's and stays, with every word of the standing session", async () => {
  const s = await played();
  const kept = [...GM, ...TWO, ...PLANTED];
  // What gm answered s1's lead is also in that lead's saved read of its call, a file of s1's that goes with it; the answer stays in gm's conversation.
  namesNoneKept(s, await s.harness.sessions.forget(scope("s1", "t1"), { plan: true }), ONE, kept.filter((one) => one !== mark("gm", "answer")));
  const deed = await s.harness.sessions.forget(scope("s1", "t1"));
  if (!("jobs" in deed)) throw new Error(`Not forgotten: ${JSON.stringify(deed)}`);
  expect(deed.jobs).toEqual([]);
  expect((await s.harness.jobs.list({ user: USER })).jobs.map((job) => job.brief)).toContain(mark("gm", "hjob"));
  await s.harness.close();
  // What s1 said to the standing session is in that session's conversation, and the turn that woke it is its stretch's: they stay with it.
  expect(holding(s.dir, ONE.filter((one) => one !== mark("one", "say") && one !== mark("one", "prompt")))).toEqual({});
  const left = new Set(Object.values(holding(s.dir, kept)).flat());
  expect(kept.filter((one) => !left.has(one))).toEqual([]);
}, 180_000);

test("a file whose name a kept writer writes under in the same folder, and an answer to a call a kept conversation stands on, are not named: their folders are given as not attributed", async () => {
  const s = (open = await stage({ answers: [] }));
  const root = join(s.dir, "files", "chats", CHARACTER, CHAT);
  const k1 = "sessions/s2/turns/k1/";
  mkdirSync(join(root, k1, "transcripts"), { recursive: true });
  mkdirSync(join(root, k1, "cache", "answers"), { recursive: true });
  writeFileSync(join(root, k1, "transcripts", "gm-gm-7.jsonl"), "Fixture: one of two writers.");
  writeFileSync(join(root, k1, "transcripts", "scribe-scribe-1.jsonl"), "Fixture: the forgotten helper's alone.");
  writeFileSync(join(root, k1, "cache", "answers", "call_9.md"), "Fixture: an answer a kept fork stands on.");
  writeFileSync(join(root, k1, "cache", "answers", "call_8.md"), "Fixture: an answer of the forgotten alone.");
  const folder = (await s.env.files.places({ user: USER, chat: CHAT, session: "s2", turn: "k1" })).turn!;
  const writers = [
    { folder, name: "gm-gm-7", session: "st-gm" },
    { folder, name: "gm-gm-7", session: "st-gm-7" },
    { folder, name: "scribe-scribe-1", session: "id-20" },
  ];
  const taken = new Set(["st-gm", "id-20"]);
  expect(await attributedFiles(s.env.files, USER, CHAT, writers, taken, [], [])).toEqual({ files: [`${folder}transcripts/scribe-scribe-1.jsonl`], unattributed: [folder] });
  expect(await answersOfCalls(s.env.files, USER, CHAT, "s2", ["call_8", "call_9"], new Set(["call_9"]), [])).toEqual({ files: [`${folder}cache/answers/call_8.md`], unattributed: [folder] });
});
