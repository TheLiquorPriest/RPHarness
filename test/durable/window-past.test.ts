// RPH 4.51 — A session's own past by name, sizes told, the net, and attachment door on words said.
// End-to-end behavioural tests on Pi Durable (`Seat`, SQLite):
// 1. Named past (`piece:<turn>`, `scene:<scene>`, `thinking:<piece>`, `under_way`), durable
//    `let_go` (with note) & `bring_back` whole across restart, `work:<callId1>..<callId2>` and
//    `work:1..2`, and zero extra edits (cache preservation) when nothing is let go.
// 2. `sizes.thinkingCrosses: false`: thinking omitted at piece boundary, listed as `thinking:<piece>`
//    with full size, restored whole on `bring_back`.
// 3. `sizes.tellAtSceneEnd: true`: `SessionsApi.sceneClosed` and `SessionsApi.close` lay
//    `scene_closed` once at the session's next piece and never again for that scene.
// 4. Fact `window.over` (with `window.tokens`, `window.tell`, `window.largest`) in `RulesApi.facts`
//    and firing a host `after-message` rule only once past `sizes.tellTokens`.
// 5. The net (`sizes.compactAtWorkTokens` mid-work and `sizes.compactAtCloseTokens` at close):
//    `net_before` save call -> `compaction.md` summary -> `net_done` framing -> `piece:<turn>`
//    recoverable whole via `window { bring_back }`.
// 6. Attachment door (`results.doorTokens`) on words said to a session: piece's first input,
//    urgent steered words to a session at work, and waiting words in a lead's first request.
// Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Message } from "@earendil-works/pi-ai";
import type { Environment, Scope, ToolResult } from "../../src/contract";
import { WINDOW } from "../../src/durable/edits";
import { placeOf } from "../../src/durable/seats";
import { Seat } from "../../src/durable/seat";
import { entriesOf } from "../../src/durable/view";
import type { Answer } from "../loop/support";
import { CHAT, request, type Stage, stage, stageAt, textOf, USER } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const CHIEF = [
  "---",
  "name: chief",
  "description: Fixture lead.",
  "model: default",
  "tools: [say, listen, delegate, window, file_read]",
  "---",
  "Fixture chief: coordinate the scene and release your reply.",
].join("\n");

const call = (name: string, id: string, args: Record<string, unknown> = {}) => ({ call: name, args: args as never, id });

function cast(env: Environment): Environment {
  return {
    ...env,
    names: {
      agent: env.names!.agent,
      async played(_scope, plays) {
        return plays === "c-7" || plays.toLowerCase() === "tamsin reed" ? { id: "c-7", name: "Tamsin Reed" } : undefined;
      },
    },
  };
}

function toolResultText(s: Stage, callId: string): string {
  const ended = s.trace.of("tool_ended").find((record) => record.event.callId === callId);
  return ((ended?.event.result as ToolResult | undefined)?.content ?? []).map((part) => (part.type === "text" ? part.text : "")).join("");
}

function allMessagesText(messages: readonly Message[]): string {
  return messages.map((m) => textOf(m)).join("\n");
}

function hasThinkingBlock(messages: readonly Message[], needle: string): boolean {
  return messages.some((m) => m.role === "assistant" && m.content.some((part) => part.type === "thinking" && part.thinking.includes(needle)));
}

/** Builds a folder-based standing agent definition under `.agents/<name>/`. */
function folderAgent(
  name: string,
  opts: {
    standing?: boolean;
    tools: readonly string[];
    body: string;
    sizes?: {
      thinkingCrosses?: boolean;
      tellTokens?: number;
      tellAtSceneEnd?: boolean;
      compactAtCloseTokens?: number;
      compactAtWorkTokens?: number;
    };
  },
): Record<string, string> {
  const agentYml = [
    `name: ${name}`,
    `description: Fixture ${name}.`,
    `standing: ${opts.standing !== false ? "true" : "false"}`,
  ].join("\n");
  const toolsYml = ["tools:", ...opts.tools.map((t) => `  ${t}: held`)].join("\n");
  const sizeLines = opts.sizes
    ? [
        "sizes:",
        ...(opts.sizes.thinkingCrosses !== undefined ? [`  thinkingCrosses: ${opts.sizes.thinkingCrosses}`] : []),
        ...(opts.sizes.tellTokens !== undefined ? [`  tellTokens: ${opts.sizes.tellTokens}`] : []),
        ...(opts.sizes.tellAtSceneEnd !== undefined ? [`  tellAtSceneEnd: ${opts.sizes.tellAtSceneEnd}`] : []),
        ...(opts.sizes.compactAtCloseTokens !== undefined ? [`  compactAtCloseTokens: ${opts.sizes.compactAtCloseTokens}`] : []),
        ...(opts.sizes.compactAtWorkTokens !== undefined ? [`  compactAtWorkTokens: ${opts.sizes.compactAtWorkTokens}`] : []),
      ]
    : [];
  const contextYml = ["prompt:", "  system-prompt: on", ...sizeLines].join("\n");
  return {
    [`.agents/${name}/agent.yml`]: `${agentYml}\n`,
    [`.agents/${name}/tools.yml`]: `${toolsYml}\n`,
    [`.agents/${name}/context.yml`]: `${contextYml}\n`,
    [`.agents/${name}/system-prompt.md`]: `${opts.body}\n`,
  };
}

test("1. named past (piece, scene, thinking, under_way), durable let_go & bring_back across restart, work:<id> and work:<n>, and zero edits when nothing let go", async () => {
  const files: Record<string, string> = {
    ".agents/chief.md": CHIEF,
    ...folderAgent("character", {
      tools: ["window", "file_read"],
      body: "Fixture character: you play {{plays}}.",
      sizes: { thinkingCrosses: true },
    }),
    ...folderAgent("calm", {
      tools: ["window"],
      body: "Fixture calm observer: never lets anything go.",
      sizes: { thinkingCrosses: true },
    }),
    "persistent-workspace/log.md": "Harbour log entry: the lantern burned bright through the fog.\n",
  };

  // Phase 1: run t1 (scene-harbor), t2 (scene-harbor), t3 (scene-cliff): list past, let_go piece:t1 with note.
  const answers1: Answer[] = [
    // t1: chief says to Tamsin Reed + calm observer
    { pieces: [call("say", "s-1", { to: "@character:Tamsin Reed", text: "Turn one at the harbor pier.", wait: true })] },
    // Tamsin t1: thinks, calls file_read, then answers
    { pieces: [{ thinking: "Tamsin thinks carefully about the harbor fog." }, call("file_read", "fr-1", { path: "persistent-workspace/log.md" })] },
    { pieces: [{ text: "I saw the lantern at the harbor pier." }] },
    { pieces: [call("say", "s-1b", { to: "@calm", text: "Calm check one.", wait: true })] },
    { pieces: [{ text: "Calm answer one." }] },
    { pieces: [{ text: "<reply>Turn one done.</reply>" }] },

    // t2: chief says to Tamsin Reed + calm observer (still scene-harbor)
    { pieces: [call("say", "s-2", { to: "@character:Tamsin Reed", text: "Turn two still at the harbor.", wait: true })] },
    { pieces: [{ text: "The tide rises along the stones." }] },
    { pieces: [call("say", "s-2b", { to: "@calm", text: "Calm check two.", wait: true })] },
    { pieces: [{ text: "Calm answer two." }] },
    { pieces: [{ text: "<reply>Turn two done.</reply>" }] },

    // t3 (scene-cliff): Tamsin lists window, lets go piece:t1 with note, then answers
    { pieces: [call("say", "s-3", { to: "@character:Tamsin Reed", text: "Turn three up on the cliff.", wait: true })] },
    { pieces: [call("window", "w-list", {})] },
    { pieces: [call("window", "w-let-piece", { let_go: [{ name: "piece:t1", note: "Kept the harbor lantern note." }] })] },
    { pieces: [{ text: "Piece one put down cleanly." }] },
    { pieces: [{ text: "<reply>Turn three done.</reply>" }] },
  ];

  const s1 = (open = await stage({ durable: true, files, around: cast, answers: answers1 }));
  await s1.turn(request("t1", { lead: "chief", scene: "scene-harbor" }));
  await s1.turn(request("t2", { lead: "chief", scene: "scene-harbor" }));
  await s1.turn(request("t3", { lead: "chief", scene: "scene-cliff" }));

  // Check window listing on t3: piece:t1, piece:t2, scene:scene-harbor, thinking:t1, under_way.
  const listed = toolResultText(s1, "w-list");
  expect(listed).toContain("piece:t1: your work in turn t1, scene scene-harbor:");
  expect(listed).toContain("piece:t2: your work in turn t2, scene scene-harbor:");
  expect(listed).toContain("scene:scene-harbor: everything you lived in the scene scene-harbor, 2 pieces of your work,");
  expect(listed).toContain("thinking:t1: your own thinking in piece:t1,");
  expect(listed).toContain("The work under way:");

  // Check that after letting piece:t1 go, the next request replaced piece:t1 with its note_line.
  const tamsinReqs = s1.model.requests.filter((r) => allMessagesText(r.messages).includes("you play Tamsin Reed"));
  const afterLetGo = tamsinReqs.at(-1)!;
  const afterLetGoText = allMessagesText(afterLetGo.messages);
  expect(afterLetGoText).toContain("Your note: Kept the harbor lantern note.");
  expect(afterLetGoText).not.toContain("I saw the lantern at the harbor pier.");
  expect(afterLetGoText).toContain("The tide rises along the stones.");

  // Check cache preservation: calm session never let anything go -> t2's prefix matches t1 byte-for-byte,
  // and no rph.window edit ever touches an earlier piece's entries!
  const calmReqs = s1.model.requests.filter((r) => allMessagesText(r.messages).includes("Fixture calm observer"));
  expect(calmReqs).toHaveLength(2);
  expect(calmReqs[1]!.messages.slice(0, calmReqs[0]!.messages.length)).toEqual(calmReqs[0]!.messages);

  const chatDb = await placeOf(s1.host.durable!, { user: USER, chat: CHAT, session: "st-calm" });
  const dir = s1.dir;
  await s1.harness.close();

  const inspectSeat = await Seat.open({ file: chatDb, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
  try {
    const calmConv = await inspectSeat.find("standing:calm", BACKGROUND_CONTEXT);
    expect(calmConv).toBeDefined();
    const calmHandle = await inspectSeat.harness.conversation(calmConv!, BACKGROUND_CONTEXT);
    expect(calmHandle).toBeDefined();
    const calmEntries = await entriesOf(calmHandle!, BACKGROUND_CONTEXT);
    const assistantIds = new Set(calmEntries.filter((e) => e.kind === "pi.assistant").map((e) => e.id));
    const touchedAssistants = calmEntries
      .filter((e) => e.kind === WINDOW)
      .flatMap((e) => e.edits ?? [])
      .filter((edit) => assistantIds.has(edit.target));
    expect(touchedAssistants).toHaveLength(0);
  } finally {
    await inspectSeat.close();
  }

  // Phase 2: reopen harness on the SAME dir (restart!) -> piece:t1 must STILL be let go; bring it back whole,
  // then test scene:scene-harbor let_go + bring_back, plus work:<callId> and work:<number>.
  const answers2: Answer[] = [
    { pieces: [call("say", "s-4", { to: "@character:Tamsin Reed", text: "Turn four after restart.", wait: true })] },
    // Call 1 on t4: bring piece:t1 back whole
    { pieces: [call("window", "w-back-piece", { bring_back: ["piece:t1"] })] },
    // Call 2 on t4: let scene:scene-harbor go with note
    { pieces: [call("window", "w-let-scene", { let_go: [{ name: "scene:scene-harbor", note: "Harbor scene archived." }] })] },
    // Call 3 on t4: bring scene:scene-harbor back whole
    { pieces: [call("window", "w-back-scene", { bring_back: ["scene:scene-harbor"] })] },
    // Call 4 & 5: two file_read calls to test work:<id>..<id> and work:1..2
    { pieces: [call("file_read", "c-alpha", { path: "persistent-workspace/log.md" })] },
    { pieces: [call("file_read", "c-beta", { path: "persistent-workspace/log.md" })] },
    // Let go by earlier-build call IDs (`work:c-alpha..c-beta`)
    { pieces: [call("window", "w-work-id", { let_go: [{ name: "work:c-alpha..c-beta", note: "Two reads by id." }] })] },
    // Bring back `work:c-alpha..c-beta`, then let go by 1-based call numbers (`work:1..2`)
    { pieces: [call("window", "w-work-back", { bring_back: ["work:c-alpha..c-beta"] })] },
    { pieces: [call("window", "w-work-num", { let_go: [{ name: "work:1..2", note: "First two calls by number." }] })] },
    { pieces: [{ text: "All past operations verified." }] },
    { pieces: [{ text: "<reply>Turn four done.</reply>" }] },
  ];

  const s2 = await stageAt(dir, { durable: true, files, around: cast, answers: answers2 });
  try {
    await s2.turn(request("t4", { lead: "chief", parent: "t3", scene: "scene-cliff" }));

    const t4Reqs = s2.model.requests.filter((r) => allMessagesText(r.messages).includes("you play Tamsin Reed"));
    // Request 0 (after restart, before bring_back): piece:t1 STILL let go!
    expect(allMessagesText(t4Reqs[0]!.messages)).toContain("Your note: Kept the harbor lantern note.");
    expect(allMessagesText(t4Reqs[0]!.messages)).not.toContain("I saw the lantern at the harbor pier.");

    // Request 1 (after bring_back piece:t1): piece:t1 restored whole including thinking!
    expect(allMessagesText(t4Reqs[1]!.messages)).toContain("I saw the lantern at the harbor pier.");
    expect(hasThinkingBlock(t4Reqs[1]!.messages, "Tamsin thinks carefully about the harbor fog.")).toBe(true);

    // Request 2 (after let_go scene:scene-harbor): BOTH t1 and t2 replaced by scene note!
    const afterSceneLetGo = allMessagesText(t4Reqs[2]!.messages);
    expect(afterSceneLetGo).toContain("Your note: Harbor scene archived.");
    expect(afterSceneLetGo).not.toContain("I saw the lantern at the harbor pier.");
    expect(afterSceneLetGo).not.toContain("The tide rises along the stones.");

    // Request 3 (after bring_back scene:scene-harbor): BOTH t1 and t2 restored whole!
    const afterSceneBack = allMessagesText(t4Reqs[3]!.messages);
    expect(afterSceneBack).toContain("I saw the lantern at the harbor pier.");
    expect(afterSceneBack).toContain("The tide rises along the stones.");

    // Verify both work:<callId>..<callId> and work:<n>..<m> succeeded cleanly!
    expect(toolResultText(s2, "w-work-id")).toContain("work:c-alpha..c-beta is let go from your next call");
    expect(toolResultText(s2, "w-work-num")).toContain("work:1..2 is let go from your next call");
  } finally {
    await s2.harness.close();
  }
}, 30_000);

test("2. sizes.thinkingCrosses: false omits previous piece thinking at boundary while keeping thinking:<piece> listed and restorable whole", async () => {
  const files: Record<string, string> = {
    ".agents/chief.md": CHIEF,
    ...folderAgent("gm", {
      tools: ["window"],
      body: "Fixture GM with thinkingCrosses off.",
      sizes: { thinkingCrosses: false },
    }),
  };

  const answers: Answer[] = [
    // t1: gm thinks and replies
    { pieces: [call("say", "s-1", { to: "@gm", text: "Rule on the storm.", wait: true })] },
    { pieces: [{ thinking: "Private reasoning: the barometer is falling fast." }, { text: "The storm breaks at midnight." }] },
    { pieces: [{ text: "<reply>Storm ruled.</reply>" }] },

    // t2: gm lists window, brings back thinking:t1, then replies
    { pieces: [call("say", "s-2", { to: "@gm", text: "Follow-up on the storm.", wait: true })] },
    { pieces: [call("window", "w-list", {})] },
    { pieces: [call("window", "w-back", { bring_back: ["thinking:t1"] })] },
    { pieces: [{ text: "Restored my earlier reasoning." }] },
    { pieces: [{ text: "<reply>Follow-up done.</reply>" }] },
  ];

  const s = (open = await stage({ durable: true, files, answers }));
  await s.turn(request("t1", { lead: "chief" }));
  await s.turn(request("t2", { lead: "chief", parent: "t1" }));

  const gmReqs = s.model.requests.filter((r) => allMessagesText(r.messages).includes("Fixture GM with thinkingCrosses off."));
  // gmReqs[0] is t1, gmReqs[1] is t2 call 1 (before bring_back), gmReqs[2] is t2 call 2, gmReqs[3] is t2 call 3 (after bring_back).
  expect(gmReqs.length).toBeGreaterThanOrEqual(4);

  // At t2 boundary: thinking from t1 is NOT in the model request, while visible text IS!
  expect(hasThinkingBlock(gmReqs[1]!.messages, "Private reasoning: the barometer is falling fast.")).toBe(false);
  expect(allMessagesText(gmReqs[1]!.messages)).toContain("The storm breaks at midnight.");

  // window {} lists thinking:t1 with its full token size!
  const listed = toolResultText(s, "w-list");
  expect(listed).toMatch(/thinking:t1: your own thinking in piece:t1, [1-9]\d* tokens/);

  // After bring_back thinking:t1: thinking block is restored whole in gm's next request!
  expect(hasThinkingBlock(gmReqs[3]!.messages, "Private reasoning: the barometer is falling fast.")).toBe(true);
});

test("3. sizes.tellAtSceneEnd: true lays scene_closed once at the next piece after SessionsApi.sceneClosed or SessionsApi.close", async () => {
  const files: Record<string, string> = {
    ".agents/chief.md": CHIEF,
    ...folderAgent("character", {
      tools: ["window"],
      body: "Fixture character: you play {{plays}}.",
      sizes: { tellAtSceneEnd: true },
    }),
  };

  const answers: Answer[] = [
    // t1 in scene-harbor
    { pieces: [call("say", "s-1", { to: "@character:Tamsin Reed", text: "Harbor opening.", wait: true })] },
    { pieces: [{ text: "Harbor answer." }] },
    { pieces: [{ text: "<reply>R1</reply>" }] },
    // t2 in scene-cliff (after scene-harbor closed via sceneClosed)
    { pieces: [call("say", "s-2", { to: "@character:Tamsin Reed", text: "Cliff opening.", wait: true })] },
    { pieces: [{ text: "Cliff answer one." }] },
    { pieces: [{ text: "<reply>R2</reply>" }] },
    // t3 in scene-cliff (scene-harbor already shown -> must NOT lay scene_closed again)
    { pieces: [call("say", "s-3", { to: "@character:Tamsin Reed", text: "Cliff follow-up.", wait: true })] },
    { pieces: [{ text: "Cliff answer two." }] },
    { pieces: [{ text: "<reply>R3</reply>" }] },
    // t4 in s3 (after SessionsApi.close on s2)
    { pieces: [call("say", "s-4", { to: "@character:Tamsin Reed", text: "Tower opening.", wait: true })] },
    { pieces: [{ text: "Tower answer." }] },
    { pieces: [{ text: "<reply>R4</reply>" }] },
  ];

  const s = (open = await stage({ durable: true, files, around: cast, answers }));
  await s.turn(request("t1", { lead: "chief", scene: "scene-harbor" }));

  // Host notifies scene-harbor closed.
  const scope1: Scope = { user: USER, chat: CHAT, session: "s1" };
  await s.harness.sessions!.sceneClosed(scope1, "scene-harbor");

  await s.turn(request("t2", { lead: "chief", scope: { user: USER, chat: CHAT, session: "s2", turn: "t2" }, scene: "scene-cliff" }));
  await s.turn(request("t3", { lead: "chief", scope: { user: USER, chat: CHAT, session: "s2", turn: "t3" }, parent: "t2", scene: "scene-cliff" }));

  // Closing session s2 also triggers sceneClosed for s2's scene (`s2` fallback when no ChatPort.scene).
  await s.harness.sessions!.close({ user: USER, chat: CHAT, session: "s2" });
  // Note: t2/t3 had explicit `scene: "scene-cliff"`, so also test explicit sceneClosed / session-keyed scene.
  await s.harness.sessions!.sceneClosed({ user: USER, chat: CHAT, session: "s2" }, "scene-cliff");
  await s.turn(request("t4", { lead: "chief", scope: { user: USER, chat: CHAT, session: "s3", turn: "t4" }, scene: "scene-tower" }));

  const tamsinReqs = s.model.requests.filter((r) => allMessagesText(r.messages).includes("you play Tamsin Reed"));
  expect(tamsinReqs).toHaveLength(4);
  // t1 input: no scene closed yet.
  expect(allMessagesText(tamsinReqs[0]!.messages)).not.toContain("A scene has closed.");
  // t2 input: scene_closed laid ONCE, listing held items with sizes!
  const t2NewInput = textOf(tamsinReqs[1]!.messages.at(-1)!);
  expect(t2NewInput).toContain("A scene has closed. What you hold, each thing with its size:");
  expect(t2NewInput).toContain("piece:t1");
  expect(t2NewInput).toContain("The scene that is over stays whole until you put it down.");
  // t3 input: scene_closed NOT laid again!
  const t3NewInput = textOf(tamsinReqs[2]!.messages.at(-1)!);
  expect(t3NewInput).not.toContain("A scene has closed.");
  // t4 input: scene_closed laid again for scene-cliff!
  const t4NewInput = textOf(tamsinReqs[3]!.messages.at(-1)!);
  expect(t4NewInput).toContain("A scene has closed. What you hold, each thing with its size:");
});

test("4. fact window.over is 0 below sizes.tellTokens and 1 past sizes.tellTokens with window.tokens, window.tell, and window.largest for a host rule", async () => {
  const bigNote = "Long archival entry about the harbour fortifications and tide schedules. ".repeat(60);
  const windowSizeRule = [
    "---",
    "agents: [gm]",
    "at: after-message",
    "fact: window.over > 0",
    "repeat: once per turn",
    "---",
    "You now hold {{window.tokens}} tokens, past the {{window.tell}} your definition names. The largest things:",
    "{{#window.largest}}",
    "- {{name}}: {{tokens}} tokens",
    "{{/window.largest}}",
  ].join("\n");

  const files: Record<string, string> = {
    ".agents/chief.md": CHIEF,
    ...folderAgent("gm", {
      tools: ["window", "file_read"],
      body: "Fixture GM testing window.over.",
      sizes: { tellTokens: 3250 },
    }),
    ".rules/window-size.md": windowSizeRule,
  };

  const answers: Answer[] = [
    // t1: gm makes a tiny tool call (after-message runs while held tokens <= 3250 -> window.over == 0, rule MUST NOT fire!)
    { pieces: [call("say", "s-1", { to: "@gm", text: "Quick question.", wait: true })] },
    { pieces: [call("file_read", "fr-small", { path: "persistent-workspace/tiny.md" })] },
    { pieces: [{ text: "Short answer." }] },
    { pieces: [{ text: "<reply>R1</reply>" }] },

    // t2: gm reads big archive (~1100 tokens) pushing it well past 3250 -> window.over == 1, rule fires!
    { pieces: [call("say", "s-2", { to: "@gm", text: "Read the archive.", wait: true })] },
    { pieces: [call("file_read", "fr-big", { path: "persistent-workspace/archive.md" })] },
    { pieces: [call("file_read", "fr-small-2", { path: "persistent-workspace/tiny.md" })] },
    { pieces: [{ text: "Archive noted and size reminder acknowledged." }] },
    { pieces: [{ text: "<reply>R2</reply>" }] },
  ];

  const s = (open = await stage({ durable: true, files, answers }));
  await s.host.files.write({ user: USER, chat: CHAT, session: "s1" }, "persistent-workspace/tiny.md", { op: "write", text: "Small note.\n" }, "harness");
  await s.host.files.write({ user: USER, chat: CHAT, session: "s1" }, "persistent-workspace/archive.md", { op: "write", text: bigNote }, "harness");

  // RulesApi.facts must list window.over, window.tell, and window.largest as RPH facts.
  const listedFacts = (await s.harness.rules.facts({ user: USER, chat: CHAT, session: "s1" })).map((f) => `${f.from}:${f.name}`);
  expect(listedFacts).toContain("rph:window.over");
  expect(listedFacts).toContain("rph:window.tell");
  expect(listedFacts).toContain("rph:window.largest");

  await s.turn(request("t1", { lead: "chief" }));
  const firedAfterT1 = s.trace.of("rule_fired").filter((r) => r.event.firing.rule === "window-size");
  expect(firedAfterT1).toHaveLength(0);

  await s.turn(request("t2", { lead: "chief", parent: "t1" }));
  const firedAfterT2 = s.trace.of("rule_fired").filter((r) => r.event.firing.rule === "window-size");
  expect(firedAfterT2).toHaveLength(1);

  // Verify the reminder text rendered window.tokens, window.tell, and window.largest items!
  const gmReqs = s.model.requests.filter((r) => allMessagesText(r.messages).includes("Fixture GM testing window.over."));
  const reminderReq = gmReqs.find((r) => allMessagesText(r.messages).includes("past the 3250 your definition names"));
  expect(reminderReq).toBeDefined();
  const reminderText = allMessagesText(reminderReq!.messages);
  expect(reminderText).toMatch(/You now hold \d+ tokens, past the 3250 your definition names\. The largest things:/);
  expect(reminderText).toMatch(/- (call:fr-big|piece:t1): \d+ tokens/);
});

test("5. the net (compactAtWorkTokens mid-work and compactAtCloseTokens at close): net_before save call, compaction.md summary, net_done, and piece:<turn> restored whole", async () => {
  const verbose1 = "First stretch detailed findings about the north jetty and stone masonry. ".repeat(30);
  const verbose2 = "Second stretch detailed findings about the south breakwater and tide gate. ".repeat(30);

  const files: Record<string, string> = {
    ".agents/chief.md": CHIEF,
    ...folderAgent("gmwork", {
      tools: ["window", "file_write"],
      body: "Fixture GM testing mid-work net compaction.",
      sizes: { compactAtWorkTokens: 3800 },
    }),
    ...folderAgent("gmclose", {
      tools: ["window", "file_write"],
      body: "Fixture GM testing at-close net compaction.",
      sizes: { compactAtCloseTokens: 3400 },
    }),
  };

  // Dynamic answer script keyed by request content so save calls, summary calls, and main calls stay deterministic.
  let workSaveCalled = false;
  let workSummaryCalled = false;
  let workT3Step = 0;
  let closeSaveCalled = false;
  let closeSummaryCalled = false;
  let closeT3Step = 0;
  let chiefStep = 0;

  const netHandler: Answer = (req) => {
      const full = allMessagesText(req.messages);
      const last = textOf(req.messages.at(-1)!);

      // Summary call (`guidance/.prompts/compaction.md`)
      if (full.includes("Write what this session must still have after the detail is gone")) {
        if (full.includes("north jetty")) {
          workSummaryCalled = true;
          return { pieces: [{ text: "Net summary: north jetty masonry inspected and verified." }] };
        }
        closeSummaryCalled = true;
        return { pieces: [{ text: "Net summary at close: breakwater inspection complete." }] };
      }

      // Save call triggered by `net_before`
      if (last.includes("the oldest of your work is about to be summarized:")) {
        if (full.includes("mid-work net compaction")) {
          workSaveCalled = true;
          return {
            pieces: [
              call("file_write", "save-w1", {
                path: "workspace/agents/gmwork/saved.md",
                op: "write",
                text: "Saved before mid-work net compaction.\n",
              }),
            ],
          };
        }
        closeSaveCalled = true;
        return {
          pieces: [
            call("file_write", "save-c1", {
              path: "workspace/agents/gmclose/saved.md",
              op: "write",
              text: "Saved before at-close net compaction.\n",
            }),
          ],
        };
      }

      // Lead chief turns
      if (full.includes("Fixture chief:")) {
        chiefStep += 1;
        if (chiefStep === 1) return { pieces: [call("say", "sw-1", { to: "@gmwork", text: "Work turn one.", wait: true })] };
        if (chiefStep === 2) return { pieces: [{ text: "<reply>W1</reply>" }] };
        if (chiefStep === 3) return { pieces: [call("say", "sw-2", { to: "@gmwork", text: "Work turn two.", wait: true })] };
        if (chiefStep === 4) return { pieces: [{ text: "<reply>W2</reply>" }] };
        if (chiefStep === 5) return { pieces: [call("say", "sw-3", { to: "@gmwork", text: "Work turn three triggering mid-work net.", wait: true })] };
        if (chiefStep === 6) return { pieces: [{ text: "<reply>W3</reply>" }] };
        if (chiefStep === 7) return { pieces: [call("say", "sc-1", { to: "@gmclose", text: "Close turn one.", wait: true })] };
        if (chiefStep === 8) return { pieces: [{ text: "<reply>C1</reply>" }] };
        if (chiefStep === 9) return { pieces: [call("say", "sc-2", { to: "@gmclose", text: "Close turn two.", wait: true })] };
        if (chiefStep === 10) return { pieces: [{ text: "<reply>C2</reply>" }] };
        if (chiefStep === 11) return { pieces: [call("say", "sc-3", { to: "@gmclose", text: "Close turn three after net.", wait: true })] };
        return { pieces: [{ text: "<reply>C3</reply>" }] };
      }

      // gmwork turns
      if (full.includes("mid-work net compaction")) {
        if (last.includes("Work turn one.")) return { pieces: [{ text: verbose1 }] };
        if (last.includes("Work turn two.")) return { pieces: [{ text: verbose2 }] };
        workT3Step += 1;
        if (workT3Step === 1) return { pieces: [call("window", "w-back-net", { bring_back: ["piece:t1"] })] };
        return { pieces: [{ text: "Brought piece:t1 back after mid-work net." }] };
      }

      // gmclose turns
      if (full.includes("at-close net compaction")) {
        if (last.includes("Close turn one.")) return { pieces: [{ text: verbose2 }] };
        if (last.includes("Close turn two.")) return { pieces: [{ text: "Breakwater gate is closed." }] };
        closeT3Step += 1;
        if (closeT3Step === 1) return { pieces: [call("window", "c-back-net", { bring_back: ["piece:t4"] })] };
        return { pieces: [{ text: "Brought piece:t4 back after close net." }] };
      }

      return { pieces: [{ text: "Fallback." }] };
  };
  const s = (open = await stage({
    durable: true,
    files,
    answers: Array.from({ length: 40 }, () => netHandler),
  }));

  // Part A: compactAtWorkTokens (mid-work net on t3)
  await s.turn(request("t1", { lead: "chief" }));
  await s.turn(request("t2", { lead: "chief", parent: "t1" }));
  await s.turn(request("t3", { lead: "chief", parent: "t2" }));

  expect(workSaveCalled).toBe(true);
  expect(workSummaryCalled).toBe(true);
  const workSavedFile = await readFile(join(s.dir, "files", "chats", "wren-hale", CHAT, "workspace", "agents", "gmwork", "saved.md"), "utf8");
  expect(workSavedFile).toContain("Saved before mid-work net compaction.");

  const gmWorkReqs = s.model.requests.filter((r) => allMessagesText(r.messages).includes("mid-work net compaction") && !allMessagesText(r.messages).includes("the oldest of your work is about to be summarized"));
  // On t3 call 1 (post mid-work net): carries net_done and summary!
  const t3Call1Text = allMessagesText(gmWorkReqs.at(-2)!.messages);
  expect(t3Call1Text).toContain("The oldest of your work was summarized: piece:t1");
  expect(t3Call1Text).toContain("Net summary: north jetty masonry inspected and verified.");
  // On t3 call 2 (after window bring_back piece:t1): original piece:t1 text restored whole!
  const t3Call2Text = allMessagesText(gmWorkReqs.at(-1)!.messages);
  expect(t3Call2Text).toContain("First stretch detailed findings about the north jetty");

  // Part B: compactAtCloseTokens (at-close net after t5, visible on t6)
  await s.turn(request("t4", { lead: "chief", parent: "t3" }));
  await s.turn(request("t5", { lead: "chief", parent: "t4" }));

  expect(closeSaveCalled).toBe(true);
  expect(closeSummaryCalled).toBe(true);
  const closeSavedFile = await readFile(join(s.dir, "files", "chats", "wren-hale", CHAT, "workspace", "agents", "gmclose", "saved.md"), "utf8");
  expect(closeSavedFile).toContain("Saved before at-close net compaction.");

  await s.turn(request("t6", { lead: "chief", parent: "t5" }));
  const gmCloseReqs = s.model.requests.filter((r) => allMessagesText(r.messages).includes("at-close net compaction") && !allMessagesText(r.messages).includes("the oldest of your work is about to be summarized"));
  const t6Call1Text = allMessagesText(gmCloseReqs.at(-2)!.messages);
  expect(t6Call1Text).toContain("The oldest of your work was summarized: piece:t4");
  expect(t6Call1Text).toContain("Net summary at close: breakwater inspection complete.");
  const t6Call2Text = allMessagesText(gmCloseReqs.at(-1)!.messages);
  expect(t6Call2Text).toContain("Second stretch detailed findings about the south breakwater");
}, 30_000);

test("6. attachment door on words said to a session: piece first input, urgent steered words at work, and lead waiting words", async () => {
  const bigLedger = Array.from({ length: 40 }, (_, i) => `Line ${i + 1}: ledger record of cargo manifest and harbour tolls for vessel #${100 + i}.`).join("\n");
  const urgentLedger = Array.from({ length: 40 }, (_, i) => `Urgent row ${i + 1}: emergency harbour bulletin and salvage coordinates #${200 + i}.`).join("\n");
  const files: Record<string, string> = {
    "config.yml": "results:\n  doorTokens: 50\n",
    ".agents/chief.md": CHIEF,
    ...folderAgent("gm", {
      tools: ["window", "file_read", "say"],
      body: "Fixture GM receiving doored attachments.",
    }),
    ".agents/gm/permissions.yml": 'speak:\n  "*": "yes"\n',
  };

  let gmStep = 0;
  let chiefStep = 0;
  const gmCall1Started = Promise.withResolvers<void>();
  let stageRef: Stage | undefined;

  const doorHandler: Answer = async (req) => {
    const full = allMessagesText(req.messages);
    if (full.includes("Fixture chief:")) {
      chiefStep += 1;
      if (chiefStep === 1) {
        // Turn 1 call 1: wake @gm with big attachment (`wait: false` so chief can steer an urgent say while gm is at work!).
        return {
          pieces: [
            call("say", "s-big", {
              to: "@gm",
              text: "Review the harbour ledger.",
              attach: ["file:persistent-workspace/big-ledger.md"],
              wait: false,
            }),
          ],
        };
      }
      if (chiefStep === 2) {
        // Wait until gm is inside its first call, then send urgent steered words WITH a large attachment and wait for gm to finish!
        await gmCall1Started.promise;
        return {
          pieces: [
            call("say", "s-urgent", {
              to: "@gm",
              text: "Urgent mid-work salvage bulletin.",
              attach: ["file:persistent-workspace/urgent-bulletin.md"],
              urgent: true,
              wait: true,
            }),
          ],
        };
      }
      if (chiefStep === 3) {
        return { pieces: [{ text: "<reply>Lead turn one done.</reply>" }] };
      }
      // Turn 2: chief receives waiting words with big attachment in its first request!
      return { pieces: [{ text: "<reply>Lead turn two done.</reply>" }] };
    }

    if (full.includes("Fixture GM receiving doored attachments.")) {
      gmStep += 1;
      if (gmStep === 1) {
        // Signal chief to deliver the urgent steered say, wait until s-urgent has queued the urgent steer on @gm's inbox, then call window bring_back!
        gmCall1Started.resolve();
        await stageRef!.trace.seen((r) => r.event.kind === "tool_started" && r.event.callId === "s-urgent");
        for (let i = 0; i < 400; i += 1) {
          const gmView = (await stageRef!.harness.sessions.standing(USER, CHAT)).find((one) => one.key === "gm");
          if ((gmView?.waiting.words ?? 0) >= 1) break;
          await Bun.sleep(10);
        }
        return { pieces: [call("window", "w-bring-att", { bring_back: ["given:file:persistent-workspace/big-ledger.md"] })] };
      }
      if (gmStep === 2) {
        return { pieces: [{ text: "GM read both ledgers." }] };
      }
      if (gmStep === 3) {
        // Woken while chief is idle: say to @chief with large attachment (`wake: false`) so it waits in `lead:chief` for chief's t2 first request!
        return {
          pieces: [
            call("say", "s-to-chief", {
              to: "@chief",
              text: "Waiting report for the chief.",
              attach: ["file:persistent-workspace/big-ledger.md"],
              wake: false,
            }),
          ],
        };
      }
      return { pieces: [{ text: "Report queued for chief." }] };
    }

    return { pieces: [{ text: "<reply>Done.</reply>" }] };
  };

  const s = (open = stageRef = await stage({
    durable: true,
    files,
    answers: Array.from({ length: 20 }, () => doorHandler),
  }));
  await s.host.files.write({ user: USER, chat: CHAT, session: "s1" }, "persistent-workspace/big-ledger.md", { op: "write", text: bigLedger }, "harness");
  await s.host.files.write({ user: USER, chat: CHAT, session: "s1" }, "persistent-workspace/urgent-bulletin.md", { op: "write", text: urgentLedger }, "harness");

  // Turn 1: Subcase A (piece first input) + Subcase B (urgent steered words to session at work)
  await s.turn(request("t1", { lead: "chief" }));

  const gmReqs = s.model.requests.filter((r) => allMessagesText(r.messages).includes("Fixture GM receiving doored attachments."));
  expect(gmReqs.length).toBeGreaterThanOrEqual(2);

  // Subcase A: Call 1 received door_attached instead of the raw 40-line body!
  const gmCall1Text = allMessagesText(gmReqs[0]!.messages);
  expect(gmCall1Text).toContain("more than is laid before you whole (50 tokens).");
  expect(gmCall1Text).toContain('window {"bring_back": ["given:file:persistent-workspace/big-ledger.md"]} brings it whole.');
  expect(gmCall1Text).toContain("file_read reads a part of it at ");
  expect(gmCall1Text).not.toContain("vessel #139");

  // Verify cache/given/ file on disk holds the whole text!
  const pathMatch = /file_read reads a part of it at ([^\s\]]+)\.\s*\]/.exec(gmCall1Text);
  expect(pathMatch?.[1]).toBeDefined();
  const keptOnDisk = await readFile(join(s.dir, "files", "chats", "wren-hale", CHAT, pathMatch![1]!), "utf8");
  expect(keptOnDisk).toContain("vessel #139");

  // Subcase B: Call 2 restored first attachment whole AND received urgent steered words with door_attached!
  const gmCall2Text = allMessagesText(gmReqs[1]!.messages);
  expect(gmCall2Text).toContain("vessel #139");
  expect(gmCall2Text).toContain("Urgent mid-work salvage bulletin.");
  expect(gmCall2Text).toContain('window {"bring_back": ["given:file:persistent-workspace/urgent-bulletin.md"]} brings it whole.');
  expect(gmCall2Text).not.toContain("coordinates #239");

  // Subcase C: Lead's first request of a turn with waiting words carrying a large attachment!
  const told = await s.harness.live.tell(USER, CHAT, "@gm", "Leave a waiting report for chief.", { wake: true, session: "s1" });
  expect(told).toBe("woken");
  for (let i = 0; i < 400; i += 1) {
    const gmView = (await s.harness.sessions.standing(USER, CHAT)).find((one) => one.key === "gm");
    if (gmStep >= 4 && gmView?.state === "idle") break;
    await Bun.sleep(10);
  }

  const beforeT2 = s.model.requests.length;
  await s.turn(request("t2", { lead: "chief", parent: "t1", prompt: [{ role: "user", content: "Turn two for lead." }] }));
  const leadT2Req = s.model.requests[beforeT2]!;
  const leadT2Text = allMessagesText(leadT2Req.messages);
  expect(leadT2Text).toContain("Waiting report for the chief.");
  expect(leadT2Text).toContain("more than is laid before you whole (50 tokens).");
  expect(leadT2Text).not.toContain("vessel #139");
}, 30_000);
