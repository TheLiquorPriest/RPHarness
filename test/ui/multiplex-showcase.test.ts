// CONTRACT-SPEC §9.3. Mount the public kit in Chrome over an invented PostgreSQL
// session. Exercise the same Chord reads, host slots and mutations as a user.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { build } from "esbuild";
import { connectRphDaemon } from "rp-harness/client";
import { createRphDaemon } from "../../src/daemon/index.ts";
import { cacheStatus, coordination, type View } from "../../src/ui/components/multiplex.ts";
import { until } from "../core/session.ts";

async function browser(t: TestContext, profile: string) {
  const binary = process.env.CHROME_BIN ?? (process.platform === "darwin"
    ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "google-chrome");
  const chrome = spawn(binary, ["--headless=new", "--no-first-run", "--disable-background-networking",
    "--remote-debugging-port=0", "--user-data-dir=" + profile, "--window-size=1280,800", "about:blank"], { stdio: "ignore" });
  let ws: WebSocket;
  t.after(async () => {
    if (chrome.exitCode === null && chrome.signalCode === null && chrome.pid) {
      const exit = new Promise(resolve => chrome.once("exit", resolve));
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ id: -1, method: "Browser.close" }));
      else chrome.kill();
      await exit;
    }
    ws?.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
  });
  await new Promise((resolve, reject) => chrome.once("spawn", resolve).once("error", reject));
  let port = "";
  await until(async () => {
    port = (await readFile(join(profile, "DevToolsActivePort"), "utf8").catch(() => "")).split("\n")[0];
    return !!port;
  });
  const pages = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
  ws = new WebSocket(pages.find((p: { type: string }) => p.type === "page").webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let id = 0;
  const command = (method: string, params: object) => new Promise<string>((resolve, reject) => {
    ws.onmessage = event => {
      const reply = JSON.parse(event.data);
      if (reply.id !== id) return;
      if (reply.error || reply.result.exceptionDetails) reject(Error(JSON.stringify(reply)));
      else resolve(reply.result.result?.value ?? "");
    };
    ws.send(JSON.stringify({ id: ++id, method, params }));
  });
  return { command, run: (expression: string) => command("Runtime.evaluate", { expression, returnByValue: true }) };
}

test("a mounted studio projects rooms and artifacts, switches rehearsals and renders all seven slots", { timeout: 20_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), "studio-"));
  const uiBundlePath = join(dir, "app.js");
  await build({ stdin: { resolveDir: process.cwd(), contents: `
    import { mountStandaloneApp } from "rp-harness/ui";
    mountStandaloneApp(document.querySelector("#rph-root"), { wsUrl: location.origin, slots: {
      renderSidebarHeader: () => "Writing desk", renderHeaderBadges: () => "Team view",
      renderComposerAccessory: () => "Draft tools", renderInspectorPanel: () => "Review panel",
      renderApprovalPreview: approval => approval.preview.label,
      renderToolCard: (entry, session, results) => results?.size ? "Paired step" : null,
      renderRoomStage: room => room.archetype === "public" ? "Shared stage" : null,
    }});
  ` }, bundle: true, format: "esm", outfile: uiBundlePath, platform: "browser", jsx: "automatic", jsxImportSource: "preact" });
  const changes: string[] = [];
  const daemon = await createRphDaemon({
    dataDir: dir, uiBundlePath, faux: [{ calls: [{ name: "save_note", args: { text: "Keep the bell" } }] }, "Note saved.", "Draft ready."],
    hostTools: {
      definitions: async () => [{ name: "save_note", description: "Save a note", requiresApproval: true,
        inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
        approvalPreview: { label: "Keep this note?" } }],
      invoke: async call => {
        changes.push(String(call.args.text));
        return { text: changes.join("\n") };
      },
    },
  });
  const catalog = await connectRphDaemon({ url: daemon.url });
  t.after(async () => {
    await catalog.close();
    await daemon.close();
    await rm(dir, { recursive: true, force: true });
  });
  const { id } = await catalog.createSession({ title: "Edition" });
  const session = await catalog.openSession(id);
  await session.ensureActor({ id: "lead", name: "Editorial Lead" });
  await session.registerSeat({ id: "reader", name: "Alex Chen", kind: "human" });
  await session.registerSeat({ id: "external", name: "External Reviewer", kind: "external" });
  for (const archetype of ["public", "private", "backstage", "ruling"] as const) {
    const members = ["lead", "reader"];
    if (archetype === "public" || archetype === "ruling") members.push("external");
    await session.createChannel({ id: archetype, archetype, members });
    const room = await session.openRoom(archetype);
    await room.postMessage({ actorId: "reader", text: "Draft for " + archetype, delivery: "passive" });
    await room.close();
  }
  assert.ok((await session.mutateArtifact({ id: "letter", action: "create", kind: "Secret letter",
    membrane: { allowSeats: ["lead", "reader"] } })).ok);
  assert.ok((await session.mutateArtifact({ id: "letter", action: "upsertPart", authorSeatId: "lead",
    partId: "first", content: "First note" })).ok);
  assert.ok((await session.mutateArtifact({ id: "letter", action: "releaseThrough", partId: "first" })).ok);
  await session.reportSeatFault({ seatId: "external", code: "transport_lost", message: "mux.wait:26", retryable: true, at: Date.now() });
  await session.close();
  await daemon.stopSession(id);
  const { run, command } = await browser(t, await mkdtemp(join(tmpdir(), "studio-browser-")));
  const text = () => run("document.body?.innerText ?? ''");
  async function wait(label: string) {
    try { await until(async () => (await text()).includes(label)); }
    catch (error) { assert.fail("Missing " + label + " in " + await text() + " (" + error + ")"); }
  }
  const click = (label: string) => run(`[...document.querySelectorAll('button')].find(b => b.innerText.trim() === ${JSON.stringify(label)} || b.getAttribute('aria-label') === ${JSON.stringify(label)}).click()`);
  const navigate = (mode: string, session = id) => command("Page.navigate", { url: `${daemon.url}/?mode=${mode}&session=${session}` });
  async function checkBranch(state: string, label: string) {
    assert.equal(await run("document.querySelector('.branch-label').innerText"), label);
    assert.equal(await run("document.querySelector('.branch-label').ariaLabel"), "Branch: " + state + " — open details");
    await until(async () => await run("document.querySelector('.lineage span')?.innerText") === label);
  }
  await navigate("studio");
  await wait("Draft for backstage");
  await checkBranch("Live", "Live branch");
  assert.equal(await run(`(() => {
    const meta = document.querySelector('.artifacts small');
    meta.style.width = '110px';
    const wrapped = meta.lastElementChild.offsetTop > meta.firstElementChild.offsetTop;
    meta.style.width = '';
    return wrapped && !meta.textContent.includes('·') && [...meta.children].map(n => n.innerText).join('|');
  })()`), "In progress|Revision 3|1 part|0 signed off|1 released");
  for (const label of ["Writing desk", "Team view", "Review panel", "AI Agent", "Human", "External (ACP)",
    "Public", "Private Whisper", "Backstage", "Artifact / Ruling", "Draft for private", "Secret letter", "Retry"]) {
    assert.ok((await text()).includes(label), label);
  }
  assert.equal(await run("String(document.querySelectorAll('[data-rph=rooms]').length)"), "1");
  assert.doesNotMatch(await text(), /mux\.wait:|talk-|rph\.session\(|ACTORS: lead/);
  await click("View as: External Reviewer");
  await wait("Viewing as: External Reviewer");
  assert.match(await text(), /Draft for public/);
  assert.doesNotMatch(await run("document.body.textContent"), /Draft for private|Draft for backstage|Secret letter|Private Whisper|Backstage/);
  await run("document.querySelector('.channels [data-channel=public]').click()");
  await wait("1 recent message");
  assert.match(await text(), /Draft for public/);
  assert.doesNotMatch(await text(), /Shared stage|Draft for ruling|Secret letter/);
  await click("View as: Alex Chen");
  await wait("Draft for private");
  await click("View as: Editorial Lead");
  await wait("Viewing as: Editorial Lead");
  await run("document.querySelector('.channels [data-channel=public]').click()");
  await wait("Shared stage");
  assert.equal((await (await fetch(daemon.url + "/api/v2/health")).json()).activeWorkers, 0);
  await click("Retry");
  await until(async () => catalog.getSnapshot().workers[id]?.status === "running");
  await until(async () => !(await text()).includes("Retry"));
  assert.equal((await catalog.readMultiplexView({ id, viewerSeatId: "lead" }))?.seats.find(s => s.id === "external")?.status, "idle");
  await click("Fork rehearsal");
  await wait("Promote artifacts");
  await wait("Secret letter");
  await checkBranch("Rehearsal", "Rehearsal fork");
  const rehearsal = await run("new URL(location.href).searchParams.get('session')");
  const editing = await catalog.openSession(rehearsal);
  try {
    assert.ok((await editing.mutateArtifact({ action: "upsertPart", id: "letter", partId: "first",
      authorSeatId: "lead", content: "Accepted revision" })).ok);
  } finally { await editing.close(); }
  const letter = async () => (await catalog.readMultiplexView({ id, viewerSeatId: "lead" }))?.artifacts[0]?.parts[0].content;
  assert.equal(await letter(), "First note");
  await click("Promote artifacts");
  await until(async () => await run("new URL(location.href).searchParams.get('session')") === id);
  await wait("Fork rehearsal");
  assert.equal(await letter(), "Accepted revision");
  await click("Fork rehearsal");
  await wait("Discard rehearsal");
  await wait("Secret letter");
  const child = await run("new URL(location.href).searchParams.get('session')");
  await click("Discard rehearsal");
  await wait("Confirm discard");
  await click("Confirm discard");
  await until(async () => await run("new URL(location.href).searchParams.get('session')") === id);
  await wait("Fork rehearsal");
  assert.equal((await catalog.readConversation({ id: child }))?.multiplexSummary?.disposition, "discarded");
  await navigate("studio", child);
  await wait("Discarded fork");
  await checkBranch("Discarded", "Discarded fork");

  async function checkDrawer(title: string) {
    await until(async () => await run("document.querySelector('.mobile .chrome [aria-label=Sessions]')?.ariaLabel") === "Sessions");
    await click("Sessions");
    await until(async () => await run("document.querySelector('dialog[open] header strong')?.innerText") === title);
    assert.equal(await run("document.querySelector('dialog[open]').ariaLabel"), title);
    await click("Close " + title);
  }
  await command("Emulation.setDeviceMetricsOverride", { width: 440, height: 956, deviceScaleFactor: 1, mobile: true });
  await checkDrawer("Studio");
  await navigate("assistant");
  await wait("Draft tools");
  await checkDrawer("Sessions");
  assert.doesNotMatch(await text(), /View as:|Participants|Fork rehearsal|Private Whisper|Backstage Notes|Artifact \/ Ruling/);
  assert.equal(await run("String(document.querySelectorAll('[data-rph=rooms],[data-rph=effort-picker]').length)"), "0");
  async function enter(shift = false) {
    const key = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: shift ? 8 : 0 };
    await command("Input.dispatchKeyEvent", { ...key, type: "keyDown", text: "\r" });
    await command("Input.dispatchKeyEvent", { ...key, type: "keyUp" });
  }
  await command("Emulation.setTouchEmulationEnabled", { enabled: true });
  await run("const box=document.querySelector('textarea'); box.focus()");
  await command("Input.insertText", { text: "Save the note." });
  await enter();
  assert.equal(await run("box.value"), "Save the note.\n");
  await command("Input.insertText", { text: "Keep the bell." });
  await run("document.querySelector('[data-rph=send]').click()");
  await wait("Keep this note?");
  assert.deepEqual(changes, []);
  await click("Approve");
  await wait("Paired step");
  assert.deepEqual(changes, ["Keep the bell"]);
  await wait("Note saved.");
  await command("Emulation.setTouchEmulationEnabled", { enabled: false });
  await command("Emulation.clearDeviceMetricsOverride", {});
  await run("box.focus()");
  await command("Input.insertText", { text: "Start the draft." });
  await enter(true);
  assert.equal(await run("box.value"), "Start the draft.\n");
  await enter();
  await wait("Draft ready.");
});

test("the cache and coordination summaries use reported states without exposing internal keys", () => {
  const zones = [0, 1, 2, 3] as const;
  const summary = cacheStatus({ items: [], zones: zones.map(zone => ({ zone, name: ["Static", "Session", "Working", "Current"][zone],
    cached: zone < 2, prefixHash: "private" })) });
  assert.deepEqual(summary, ["Static · Cache locked", "Session · Cache locked", "Working · Not cached", "Current · Not cached"]);
  assert.deepEqual(cacheStatus({ items: [] }), []);
  const view: View = { seats: [
    { id: "lead", name: "lead", kind: "pi_agent", capabilities: [], status: "parked" },
    { id: "a", name: "Alex", kind: "human", capabilities: [], status: "idle" },
  ], visibleChannels: [], messages: [], artifacts: [], coordinationSummary: ["mux.wait:31", "ACTORS: lead", "rph.session(abc)", "talk-abc"],
  activeBarriers: [{ channelId: "room", waitingSeatId: "lead", targetSeatIds: ["a"], mode: { kind: "all" },
    satisfiedBy: [], status: "waiting", faults: {} }] };
  assert.deepEqual(coordination(view), ["AI Agent is waiting on Alex"]);
  view.activeBarriers[0].faults.a = { seatId: "a", code: "auth_expired", at: 1, retryable: true, message: "mux.wait:31" };
  assert.deepEqual(coordination(view), ["Alex · Sign-in expired"]);
});
