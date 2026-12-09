// The whole of the user's place after a forget (task 4.112, `SessionsApi.forget`), read as bytes:
// the chat's database and its log, every key and value of the host's store, the folder host's own
// records, and every file of the tree, after the folder host has done what it is told. No word of
// what was forgotten is left in any of them; every word of what stays is still somewhere. A new
// place the harness writes a session's words to, and no forget takes, fails it. Three shapes:
// A: s1 forgotten, s2 and s10 kept, their turns interleaved; s1 with thinking, a host tool, a
//    helper, a job its lead started that starts a job of its own, a job the user started for it, a
//    talk, a compaction.
// B: s1 forked at t1 (s3) and at t2 (s4), each fork played on, then s1 forgotten.
// C: a standing session (st-gm) woken by s1's turn, thinking, writing into s1's window, a payload
//    in its inbox; st-gm forgotten, s1 kept.
// Shapes D to I each try one more place: a window, a helper's answers, a picture, a turn another
// session's lines name.
// Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { Scope } from "../../src/contract";
import type { RecordedRequest } from "../../src/testing/rig";
import { CHARACTER, CHAT, request, said, type Stage, stage, USER, WatchedSink } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close().catch(() => undefined);
  open = undefined;
});

const NAMES: Record<string, string> = { s1: "one", s2: "two", s10: "ten", s3: "three", s4: "four", gm: "gm" };
const mark = (who: string, kind: string): string => `QZ${who}-${kind}-mark`;
const scope = (session: string, turn: string) => ({ user: USER, chat: CHAT, session, turn });
const def = (name: string, tools: string, extra = ""): string => `---\nname: ${name}\ndescription: Fixture ${name}.\nmodel: default\ntools: [${tools}]\n${extra}given:\n  - prompt:*\n---\nFixture ${name}: you do the work you are given and answer between <reply> and </reply> when you lead.\n`;

/** Every file under `dir`, as a host holds it: none of the folder host's files being written (`.<uuid>.tmp`, renamed over its file once written whole), which are not yet anything the host holds and may be gone by the time they would be read. */
function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (/^\.[0-9a-f-]{36}\.tmp$/.test(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else out.push(path);
  }
  return out;
}

/** Each file of the whole place holding any of `markers`, with the markers it holds. */
function holding(dir: string, markers: readonly string[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const path of walk(dir)) {
    const bytes = readFileSync(path);
    const found = markers.filter((one) => bytes.includes(one));
    if (found.length > 0) out[relative(dir, path)] = found;
  }
  return out;
}

async function jobsDone(s: Stage, at: number): Promise<void> {
  await s.trace.seen(() => {
    const states = new Map<string, string>();
    for (const record of s.trace.records) if (record.event.kind === "job") states.set(record.event.job.id, record.event.job.state);
    return states.size >= at && [...states.values()].every((state) => ["done", "failed", "cancelled"].includes(state));
  });
}

/** Forgets, closes, and reads the whole place: nothing of `gone` anywhere, each of `kept` somewhere; and, planned first, each folder the forget names is there and holds files, and each file it names is there. */
async function forgottenWhole(s: Stage, at: Scope, gone: readonly string[], kept: readonly string[]): Promise<void> {
  expect(Object.keys(holding(s.dir, gone)).length).toBeGreaterThan(0);
  const plan = await s.harness.sessions.forget(at, { plan: true });
  if (!("folders" in plan)) throw new Error(`No plan: ${JSON.stringify(plan)}`);
  const chat = join(s.dir, "files", "chats", CHARACTER, CHAT);
  expect(plan.folders.filter((folder) => walk(join(chat, folder)).length === 0)).toEqual([]);
  expect(plan.files.filter((file) => !existsSync(join(chat, file)))).toEqual([]);
  expect(await s.harness.sessions.forget(at)).toMatchObject({ session: at.session, done: true });
  await s.harness.close();
  expect(holding(s.dir, gone)).toEqual({});
  const left = new Set(Object.values(holding(s.dir, kept)).flat());
  expect(kept.filter((one) => !left.has(one))).toEqual([]);
}

const KINDS_A = ["prompt-t1", "prompt-t2", "prompt-t3", "thinking", "args", "result", "brief", "helper", "agentjob", "jobanswer", "jobjobbrief", "jobjobanswer", "userjob", "userjobanswer", "talkmsg", "talkanswer", "summary", "reply-t1", "reply-t2", "reply-t3"];

function routerA(asked: RecordedRequest) {
  const system = JSON.stringify(asked.messages[0]);
  const all = JSON.stringify(asked.messages);
  const who = (["ten", "two", "one"] as const).find((n) => all.includes(`QZ${n}-`)) ?? "one";
  const m = (kind: string) => mark(who, kind);
  const role = system.includes("Fixture chief") ? "chief" : system.includes("Fixture keeper") ? "keeper" : system.includes("Fixture scribe") ? "scribe" : "other";
  if (role === "other") return { pieces: [{ text: m("summary") }] };
  if (role === "scribe") return { pieces: [{ text: all.includes(m("jobjobbrief")) ? m("jobjobanswer") : m("helper") }] };
  if (role === "keeper") {
    if (all.includes(m("talkmsg"))) return { pieces: [{ text: m("talkanswer") }] };
    if (all.includes(m("userjob"))) return { pieces: [{ text: m("userjobanswer") }] };
    if (all.includes(m("agentjob")) && !all.includes(m("jobjobbrief"))) return { pieces: [{ call: "job_start", args: { agent: "scribe", brief: m("jobjobbrief") } }] };
    return { pieces: [{ text: m("jobanswer") }] };
  }
  const last = JSON.stringify(asked.messages.filter((message) => message.role === "user").at(-1));
  const turn = ["t3", "t2", "t1"].find((one) => last.includes(m(`prompt-${one}`))) ?? "t1";
  if (who === "one" && turn === "t1") {
    if (!all.includes(m("args"))) return { pieces: [{ thinking: m("thinking") }, { call: "zqone_tool", args: { note: m("args") } }] };
    if (!all.includes(m("brief"))) return { pieces: [{ call: "task", args: { agent: "scribe", pieces: [{ brief: m("brief") }] } }] };
    if (!all.includes(m("agentjob"))) return { pieces: [{ call: "job_start", args: { agent: "keeper", brief: m("agentjob") } }] };
  }
  return { pieces: [{ text: `<reply>${m(`reply-${turn}`)}</reply>` }] };
}

test("A: s1 forgotten among s2 and s10, with a helper, jobs, a job's job, the user's job, a talk and a compaction: nothing of s1 anywhere in the user's place", async () => {
  const s = (open = await stage({
    durable: true,
    answers: Array.from({ length: 300 }, () => routerA),
    files: { ".agents/chief.md": def("chief", "zqone_tool, task, todo, job_start"), ".agents/keeper.md": def("keeper", "job_start"), ".agents/scribe.md": def("scribe", "") },
    tools: { zqone_tool: { tier: "read", description: "Fixture: notes a thing.", parameters: { type: "object", properties: { note: { type: "string" } } }, run: async () => said(mark("one", "result")) } },
  }));
  let jobs = 0;
  for (const turn of ["t1", "t2", "t3"]) {
    for (const session of ["s1", "s2", "s10"]) {
      const parent = turn === "t1" ? {} : { parent: `t${Number(turn[1]) - 1}`, carry: "continuing" as const };
      expect((await s.turn(request(turn, { lead: "chief", scope: scope(session, turn), ...parent, prompt: [{ role: "user", content: mark(NAMES[session]!, `prompt-${turn}`) }] }))).outcome.status).toBe("released");
      if (session === "s1" && turn === "t1") jobs += 2;
    }
    if (turn === "t2") {
      await s.harness.jobs.start(scope("s1", "t2"), { agent: "keeper", brief: mark("one", "userjob") });
      jobs += 1;
      await jobsDone(s, jobs);
      for (const session of ["s1", "s2"]) await s.harness.talk!({ user: USER, chat: CHAT, session }, "keeper", mark(NAMES[session]!, "talkmsg"), new WatchedSink());
      await s.harness.sessions.compact({ user: USER, chat: CHAT, session: "s1" });
    }
  }
  await jobsDone(s, jobs);
  const kept = [...["prompt-t1", "prompt-t2", "prompt-t3", "reply-t1", "reply-t2", "reply-t3"].flatMap((kind) => [mark("two", kind), mark("ten", kind)]), mark("two", "talkmsg")];
  await forgottenWhole(s, scope("s1", "t1"), KINDS_A.filter((kind) => kind !== "summary").map((kind) => mark("one", kind)), kept);
}, 240_000);

function routerB(asked: RecordedRequest) {
  const last = JSON.stringify(asked.messages.filter((message) => message.role === "user").at(-1));
  const hit = /QZ(\w+)-prompt-(\w+)-mark/.exec(last);
  return { pieces: [{ text: `<reply>${hit ? mark(hit[1]!, `reply-${hit[2]}`) : "Fixture."}</reply>` }] };
}

test("B: s1 forked at two turns, each fork played on, then forgotten: nothing of the turns only s1 played anywhere, what the forks stand on kept", async () => {
  const s = (open = await stage({ durable: true, answers: Array.from({ length: 60 }, () => routerB), files: { ".agents/chief.md": def("chief", "todo") } }));
  const play = async (session: string, turn: string, parent?: string) => expect((await s.turn(request(turn, { lead: "chief", scope: scope(session, turn), ...(parent !== undefined ? { parent, carry: "continuing" as const } : {}), prompt: [{ role: "user", content: mark(NAMES[session]!, `prompt-${turn}`) }] }))).outcome.status).toBe("released");
  await play("s1", "t1");
  await play("s1", "t2", "t1");
  await s.harness.sessions.fork(scope("s1", "t1"), { user: USER, chat: CHAT, session: "s3" });
  await play("s3", "b1", "t1");
  await play("s1", "t3", "t2");
  await s.harness.sessions.fork(scope("s1", "t2"), { user: USER, chat: CHAT, session: "s4" });
  await play("s4", "b2", "t2");
  await play("s1", "t4", "t3");
  await play("s3", "b3", "b1");
  const gone = ["prompt-t3", "reply-t3", "prompt-t4", "reply-t4"].map((kind) => mark("one", kind));
  const kept = [mark("one", "reply-t1"), mark("one", "reply-t2"), mark("three", "reply-b1"), mark("three", "reply-b3"), mark("four", "reply-b2")];
  await forgottenWhole(s, scope("s1", "t1"), gone, kept);
}, 120_000);

const MAKE = { make: { name: "table", life: "scene", members: [{ who: "@gm", as: "writer" }], parts: [{ name: "notes", text: "Nothing ruled yet." }] } };

test("C: a standing session woken by s1's turn, thinking in it and writing into s1's window, forgotten: nothing of its own anywhere, s1 whole", async () => {
  const s = (open = await stage({
    durable: true,
    files: { ".agents/chief.md": def("chief", "say, window"), ".agents/gm.md": "---\nname: gm\ndescription: Fixture GM.\nmodel: default\nstanding: true\ntools: [window_write]\n---\nFixture GM: rule on what you are asked.\n" },
    answers: [
      { pieces: [{ call: "window", args: MAKE, id: "w-1" }] },
      { pieces: [{ call: "say", args: { to: "@gm", text: mark("one", "say"), wait: true }, id: "s-1" }] },
      { pieces: [{ thinking: mark("gm", "think") }, { call: "window_write", args: { window: "table", part: "notes", text: mark("gm", "ruling") }, id: "ww-1" }] },
      { pieces: [{ thinking: mark("gm", "think2") }, { text: mark("gm", "answer") }] },
      { pieces: [{ text: `<reply>${mark("one", "reply-t1")}</reply>` }] },
    ],
  }));
  expect((await s.turn(request("t1", { lead: "chief", scope: scope("s1", "t1"), prompt: [{ role: "user", content: mark("one", "prompt-t1") }] }))).outcome.status).toBe("released");
  expect(await s.harness.live.tell(USER, CHAT, "@gm", mark("gm", "payload"), { wake: false })).toBe("inbox");
  // Its ruling written into s1's window, and its answer to s1's lead, are s1's now; its own thinking and its inbox are its own.
  await forgottenWhole(s, scope("st-gm", "t1"), ["think", "think2", "payload"].map((kind) => mark("gm", kind)), [mark("gm", "ruling"), mark("gm", "answer"), mark("one", "say"), mark("one", "reply-t1")]);
}, 120_000);

test("a forgotten session's window is read by no read of the contract, in the same process and after a restart", async () => {
  const s = (open = await stage({
    durable: true,
    files: { ".agents/chief.md": def("chief", "window") },
    answers: [
      { pieces: [{ call: "window", args: { make: { name: "table", life: "scene", members: [], parts: [{ name: "notes", text: mark("one", "window") }] } }, id: "w-1" }] },
      { pieces: [{ text: `<reply>${mark("one", "reply-t1")}</reply>` }] },
    ],
  }));
  expect((await s.turn(request("t1", { lead: "chief", scope: scope("s1", "t1"), prompt: [{ role: "user", content: mark("one", "prompt-t1") }] }))).outcome.status).toBe("released");
  const read = async () => JSON.stringify((await s.harness.windows.read(scope("s1", "t1"), "table")) ?? null);
  expect(await read()).toContain(mark("one", "window"));
  expect(await s.harness.sessions.forget(scope("s1", "t1"))).toMatchObject({ done: true });
  expect(await read()).not.toContain(mark("one", "window"));
  await s.restart(true);
  expect(await read()).not.toContain(mark("one", "window"));
}, 60_000);

test("E: a standing session woken by s1's turn, whose helper's long answer is kept whole in s1's turn folder, forgotten: the helper is its starter's, and nothing of either is left anywhere, s1 whole", async () => {
  const long = Array.from({ length: 40 }, (_, i) => `${mark("gm", "delegated")} line ${i}.`).join("\n");
  const s = (open = await stage({
    durable: true,
    files: {
      ".agents/chief.md": def("chief", "say"),
      ".agents/gm.md": "---\nname: gm\ndescription: Fixture GM.\nmodel: default\nstanding: true\ntools: [delegate]\n---\nFixture GM: rule on what you are asked.\n",
      ".agents/scribe.md": def("scribe", ""),
      "config.yml": "tools:\n  answerReceiptTokens: 20\n",
    },
    answers: [
      { pieces: [{ call: "say", args: { to: "@gm", text: mark("one", "say"), wait: true }, id: "s-1" }] },
      { pieces: [{ call: "delegate", args: { agent: "scribe", brief: mark("gm", "brief") }, id: "gd-1" }] },
      { pieces: [{ text: long }] },
      { pieces: [{ text: mark("gm", "answer") }] },
      { pieces: [{ text: `<reply>${mark("one", "reply-t1")}</reply>` }] },
    ],
  }));
  expect((await s.turn(request("t1", { lead: "chief", scope: scope("s1", "t1"), prompt: [{ role: "user", content: mark("one", "prompt-t1") }] }))).outcome.status).toBe("released");
  const plan = await s.harness.sessions.forget(scope("st-gm", "t1"), { plan: true });
  expect(plan).toMatchObject({ files: expect.arrayContaining([expect.stringMatching(/cache\/answers\/gd-1\.md$/)]) });
  // The helper did the standing session's work: its brief, its answer and every file and record of both go with it; what the standing session answered s1's lead is s1's.
  await forgottenWhole(s, scope("st-gm", "t1"), [mark("gm", "delegated"), mark("gm", "brief")], [mark("gm", "answer"), mark("one", "say"), mark("one", "reply-t1")]);
}, 120_000);

test("F: s1 forgotten under whose turn a standing session's helper ran: the standing session and its helper stay, their work read from the chat's database, and their transcripts, saved reads and answers in s1's folder are left as they were", async () => {
  const long = Array.from({ length: 40 }, (_, i) => `${mark("gm", "delegated")} line ${i}.`).join("\n");
  const s = (open = await stage({
    durable: true,
    files: {
      ".agents/chief.md": def("chief", "say"),
      ".agents/gm.md": "---\nname: gm\ndescription: Fixture GM.\nmodel: default\nstanding: true\ntools: [delegate]\n---\nFixture GM: rule on what you are asked.\n",
      // Given no prompt: what the helper keeps of its own holds nothing of s1's.
      ".agents/scribe.md": "---\nname: scribe\ndescription: Fixture scribe.\nmodel: default\ntools: []\n---\nFixture scribe: you do the work you are given.\n",
      "config.yml": "tools:\n  answerReceiptTokens: 20\n",
    },
    answers: [
      { pieces: [{ call: "say", args: { to: "@gm", text: mark("one", "say"), wait: true }, id: "s-1" }] },
      { pieces: [{ call: "delegate", args: { agent: "scribe", brief: mark("gm", "brief") }, id: "gd-1" }] },
      { pieces: [{ text: long }] },
      { pieces: [{ text: mark("gm", "answer") }] },
      { pieces: [{ text: `<reply>${mark("one", "reply-t1")}</reply>` }] },
    ],
  }));
  expect((await s.turn(request("t1", { lead: "chief", scope: scope("s1", "t1"), prompt: [{ role: "user", content: mark("one", "prompt-t1") }] }))).outcome.status).toBe("released");
  const helper = (await s.harness.sessions.list(USER, CHAT)).sessions.find((view) => view.agent === "scribe");
  expect(helper).toBeDefined();
  // The standing session's and its helper's own files in s1's turn folder: their transcripts and kept requests, the standing session's saved read, and the helper's answer kept whole.
  const turn = join(s.dir, "files", "chats", CHARACTER, CHAT, "sessions", "s1", "turns", "t1");
  const theirs = walk(turn).filter((path) => /\/(transcripts|queries)\/(gm-gm|scribe-scribe-[0-9]+)\.|\/cache\/answers\/gd-1\.md$/.test(path));
  expect(theirs.some((path) => path.includes("/transcripts/gm-gm."))).toBe(true);
  expect(theirs.some((path) => path.includes("/queries/gm-gm."))).toBe(true);
  expect(theirs.some((path) => path.endsWith("/cache/answers/gd-1.md"))).toBe(true);
  const before = Object.fromEntries(theirs.map((path) => [path, readFileSync(path).toString("base64")]));
  await forgottenWhole(s, scope("s1", "t1"), [mark("one", "prompt-t1"), mark("one", "reply-t1")], [mark("gm", "brief"), mark("gm", "delegated")]);
  expect(Object.fromEntries(theirs.filter((path) => existsSync(path)).map((path) => [path, readFileSync(path).toString("base64")]))).toEqual(before);
  await s.restart(true);
  // The standing session and its helper stay; the helper's work is read from the chat's database.
  expect((await s.harness.sessions.standing(USER, CHAT)).map((view) => view.key)).toContain("gm");
  expect(await s.harness.sessions.get(scope(helper!.id, "t1"))).toMatchObject({ id: helper!.id, turns: 1 });
  const db = readFileSync(join(s.dir, "files", "chats", "wren-hale", CHAT, "rph.sqlite"));
  expect(db.includes(mark("gm", "delegated"))).toBe(true);
}, 120_000);

test("G: a window shared with a session that stays stays whole; a chat-level window only the forgotten session held goes whole", async () => {
  const s = (open = await stage({
    durable: true,
    files: {
      ".agents/chief.md": def("chief", "say, window"),
      ".agents/gm.md": "---\nname: gm\ndescription: Fixture GM.\nmodel: default\nstanding: true\ntools: [window, window_write]\n---\nFixture GM: rule on what you are asked.\n",
    },
    answers: [
      { pieces: [{ call: "window", args: { make: { name: "table", life: "scene", members: [{ who: "@gm", as: "writer" }], parts: [{ name: "notes", text: mark("one", "table") }] } }, id: "w-1" }] },
      { pieces: [{ call: "say", args: { to: "@gm", text: mark("one", "say"), wait: true }, id: "s-1" }] },
      { pieces: [{ call: "window", args: { make: { name: "ledger", life: "chat", members: [], parts: [{ name: "notes", text: mark("gm", "ledger") }] } }, id: "w-2" }] },
      { pieces: [{ text: mark("gm", "answer") }] },
      { pieces: [{ text: `<reply>${mark("one", "reply-t1")}</reply>` }] },
    ],
  }));
  expect((await s.turn(request("t1", { lead: "chief", scope: scope("s1", "t1"), prompt: [{ role: "user", content: mark("one", "prompt-t1") }] }))).outcome.status).toBe("released");
  expect(Object.keys(holding(s.dir, [mark("gm", "ledger")])).length).toBeGreaterThan(0);
  // s1 forgotten, the standing session kept: s1's window, which the standing session is a member of, stays whole; the rest of s1 goes.
  const one = await s.harness.sessions.forget(scope("s1", "t1"));
  if (!("folders" in one)) throw new Error(`Not forgotten: ${JSON.stringify(one)}`);
  expect(one.folders).not.toContain("sessions/s1/");
  expect(Object.keys(holding(s.dir, [mark("one", "table")])).length).toBeGreaterThan(0);
  expect(holding(s.dir, [mark("one", "prompt-t1"), mark("one", "reply-t1")])).toEqual({});
  // The standing session forgotten: the chat-level window only it held goes whole.
  const gm = await s.harness.sessions.forget(scope("st-gm", "t1"));
  if (!("folders" in gm)) throw new Error(`Not forgotten: ${JSON.stringify(gm)}`);
  expect(gm.folders.some((folder) => folder.includes("ledger"))).toBe(true);
  expect(holding(s.dir, [mark("gm", "ledger")])).toEqual({});
}, 120_000);

/** A picture of one pixel, as a read's answer may hold one. */
const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

test("H: s1 forgotten, whose saved read holds a picture and whose talk holds a message refused for its size: nothing of either anywhere, s2 whole", async () => {
  const route = (asked: RecordedRequest) => {
    const system = JSON.stringify(asked.messages[0]);
    const all = JSON.stringify(asked.messages);
    const who = all.includes("QZtwo-") ? "two" : "one";
    const m = (kind: string) => mark(who, kind);
    if (system.includes("Fixture keeper")) return { pieces: [{ text: m("talkanswer") }] };
    if (who === "one" && !all.includes(m("result"))) return { pieces: [{ call: "zqone_tool", args: { note: m("args") } }] };
    return { pieces: [{ text: `<reply>${m("reply-t1")}</reply>` }] };
  };
  const s = (open = await stage({
    durable: true,
    answers: Array.from({ length: 20 }, () => route),
    files: { ".agents/chief.md": def("chief", "zqone_tool"), ".agents/keeper.md": def("keeper", "") },
    tools: { zqone_tool: { tier: "read", description: "Fixture: shows a thing.", parameters: { type: "object", properties: { note: { type: "string" } } }, run: async () => ({ content: [{ type: "text", text: mark("one", "result") }, { type: "image", data: PIXEL, mimeType: "image/png" }] }) } },
  }));
  for (const session of ["s1", "s2"]) expect((await s.turn(request("t1", { lead: "chief", scope: scope(session, "t1"), prompt: [{ role: "user", content: mark(NAMES[session]!, "prompt-t1") }] }))).outcome.status).toBe("released");
  const pictures = () => walk(s.dir).filter((path) => /\.picture-[0-9]+\.png$/.test(path));
  expect(pictures().length).toBeGreaterThan(0);
  for (const session of ["s1", "s2"]) await s.harness.talk!({ user: USER, chat: CHAT, session }, "keeper", mark(NAMES[session]!, "talkmsg"), new WatchedSink());
  const refused = new WatchedSink();
  await s.harness.talk!({ user: USER, chat: CHAT, session: "s1" }, "keeper", `${mark("one", "talkrefused")} ${Array.from({ length: 50_000 }, (_, n) => `lamp${n % 10}`).join(" ")}`, refused);
  expect(JSON.stringify(refused.errors)).toMatch(/was not started/);
  const kept = ["prompt-t1", "reply-t1", "talkmsg", "talkanswer"].map((kind) => mark("two", kind));
  await forgottenWhole(s, scope("s1", "t1"), ["prompt-t1", "args", "result", "talkmsg", "talkanswer", "talkrefused", "reply-t1"].map((kind) => mark("one", kind)), kept);
  expect(pictures()).toEqual([]);
}, 120_000);

test("I: s1 forgotten, whose turn woke a standing session that started a job there: the turn's own records go with s1, the standing session's and its job's stay, and nothing of s1 is left anywhere", async () => {
  const route = (asked: RecordedRequest) => {
    const system = JSON.stringify(asked.messages[0]);
    const all = JSON.stringify(asked.messages);
    if (system.includes("Fixture keeper")) return { pieces: [{ text: mark("gm", "jobanswer") }] };
    if (system.includes("Fixture GM")) return all.includes("id-") || all.includes("job") && all.includes(mark("gm", "jobbrief")) ? { pieces: [{ text: mark("gm", "answer") }] } : { pieces: [{ call: "job_start", args: { agent: "keeper", brief: mark("gm", "jobbrief") } }] };
    if (!all.includes(mark("gm", "answer"))) return { pieces: [{ call: "say", args: { to: "@gm", text: mark("one", "say"), wait: true } }] };
    return { pieces: [{ text: `<reply>${mark("one", "reply-t1")}</reply>` }] };
  };
  const s = (open = await stage({
    durable: true,
    answers: Array.from({ length: 20 }, () => route),
    files: {
      ".agents/chief.md": def("chief", "say"),
      ".agents/gm.md": "---\nname: gm\ndescription: Fixture GM.\nmodel: default\nstanding: true\ntools: [job_start]\n---\nFixture GM: rule on what you are asked.\n",
      // Given no prompt: what the job keeps of its own holds nothing of s1's.
      ".agents/keeper.md": "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: []\n---\nFixture keeper: you do the work you are given.\n",
    },
  }));
  expect((await s.turn(request("t1", { lead: "chief", scope: scope("s1", "t1"), prompt: [{ role: "user", content: mark("one", "prompt-t1") }] }))).outcome.status).toBe("released");
  await jobsDone(s, 1);
  // A line of the standing session's names s1's turn.
  const events = walk(s.dir).filter((path) => path.endsWith("events.jsonl")).flatMap((path) => readFileSync(path, "utf8").split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as { scope?: { session?: string; turn?: string } }));
  expect(events.some((line) => line.scope?.session !== "s1" && line.scope?.turn === "t1")).toBe(true);
  await forgottenWhole(s, scope("s1", "t1"), [mark("one", "prompt-t1"), mark("one", "reply-t1")], [mark("gm", "jobbrief"), mark("gm", "jobanswer")]);
}, 120_000);
