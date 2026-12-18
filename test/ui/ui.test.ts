// PLAN §4. Invented long history and browser-only bundle checks for both runtimes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import type { ComponentChildren } from "preact";
import type { EntryRecord, RphUiSlots, TranscriptItem } from "rp-harness/client";
import { classifyEntry, computeVisibleRange, findEntry, HeightCache, isPinned, itemKey } from "../../src/ui/components/virtualizer.ts";
import {
  extractLiveThinking,
  extractThinking,
  formatConnectionLabel,
  formatTimestamp,
  humanSessionTitle,
  isRawTitle,
  resolveActorDisplayName,
  resolveAssistantMeta,
  shouldShowContinue,
  summarizeToolStep,
} from "../../src/ui/components/entry-helpers.ts";
import { renderStandaloneHtml } from "../../src/ui/standalone/html.ts";
import { RPH_UI_CSS } from "../../src/ui/styles/theme.ts";

test("the measured slice stays bounded and anchored across 2,600 entries and a prepend", () => {
  const history = Array.from({ length: 2600 }, (_, index) => ({
    kind: "entry", entry: { id: (index + 1) * 3, conversationId: 1, kind: "pi.user" },
  })) as TranscriptItem[];
  const cache = new HeightCache(80);
  const before = computeVisibleRange(history.length, 120000, 956, cache);
  assert.equal(before.start, 1496);
  assert.equal(cache.measure(1497, 210), 130);
  assert.equal(cache.measure(1497, 210), 0);
  assert.equal(cache.offset(1500), 120130);
  cache.prepend(50);
  assert.equal(cache.offset(1550), 124130);
  assert.equal(cache.indexAt(124150, 2650), 1550);
  for (const top of [0, 305, 9000, 140000, cache.offset(2650) - 956]) {
    const { start, end, before, after } = computeVisibleRange(2650, top, 956, cache);
    assert.ok(end - start <= 45);
    assert.ok(before <= top && cache.offset(end) >= top + 956);
    assert.equal(before + cache.offset(end) - cache.offset(start) + after, cache.offset(2650));
  }
  assert.equal(computeVisibleRange(2600, 1500, 900, new HeightCache(12)).end -
    computeVisibleRange(2600, 1500, 900, new HeightCache(12)).start, 45);
  history.unshift({ kind: "earlier" });
  const gap = { kind: "gap", after: 6, upTo: 9 } as TranscriptItem;
  history.splice(3, 0, gap);
  assert.equal(itemKey(history[0]), "earlier");
  assert.equal(itemKey(gap), "gap-6");
  assert.equal(itemKey(history[findEntry(history, 9)]), 9);
  assert.equal(findEntry(history, 6), 2);
  assert.equal(classifyEntry({ kind: "rph.room.speech" } as EntryRecord), "speech");
  assert.equal(classifyEntry({ kind: "pi.tool-result" } as EntryRecord), "tool");
});

test("scrolling above a live draft unpins and Jump to latest restores following", () => {
  assert.equal(isPinned(0, 120, 800), true);
  assert.equal(isPinned(1190, 2000, 800), true);
  assert.equal(isPinned(800, 2100, 800), false);
  assert.equal(isPinned(1300, 2100, 800), true);
});

test("the standalone shell escapes metadata, scopes themes and accepts typed host slots", () => {
  const html = renderStandaloneHtml();
  assert.ok(html.includes('<style data-rph-ui>' + RPH_UI_CSS));
  assert.ok(html.includes('<script type="module" src="/assets/rph-app.js">'));
  assert.ok(html.includes('id="rph-root" data-theme="dark"'));
  const custom = renderStandaloneHtml({ title: "</title><script>", theme: "light", scriptSrc: 'a"b.js' });
  assert.ok(custom.includes("&lt;/title&gt;&lt;script&gt;") && custom.includes('src="a&quot;b.js"'));
  for (const part of ["#111318", "#faf9f6", "safe-area-inset-bottom", "72ch", ".drawer", ".desktop"])
    assert.ok(RPH_UI_CSS.includes(part));
  const slots: RphUiSlots<ComponentChildren> = {
    renderHeaderBadges: s => s.id, renderApprovalPreview: approval => approval.digest,
    renderRoomStage: room => room.id, renderToolCard: (entry, _s, paired) => paired?.size ? null : entry.kind,
    renderSidebarHeader: () => "Scope",
  };
  assert.equal(Object.keys(slots).length, 5);
});

test("W4 UI helpers format provenance, thinking, paired tool steps, human titles, and conditional Continue", () => {
  const fixedTs = Date.UTC(2026, 6, 4, 15, 30, 0);
  const formatted = formatTimestamp(fixedTs);
  assert.match(formatted, /^\d{2}\/\d{2}\/\d{4}, \d{1,2}:\d{2} [AP]M$/);

  assert.equal(isRawTitle("st-actor-123"), true);
  assert.equal(isRawTitle("talk-11111111-2222-3333-4444-555555555555"), true);
  assert.equal(isRawTitle("Harbor Watch Investigation"), false);

  assert.match(
    humanSessionTitle({
      id: "11111111-2222-3333-4444-555555555555",
      kind: "assistant",
      title: "talk-11111111-2222-3333-4444-555555555555",
      scope: {},
      archived: false,
      createdAt: fixedTs,
      updatedAt: fixedTs,
    }),
    /^Assistant Thread · \d{2}\/\d{2}\/\d{4}$/,
  );

  const entry = {
    id: 42,
    conversationId: 1,
    kind: "pi.assistant",
    model: [{
      role: "assistant",
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      timestamp: fixedTs,
      stopReason: "stop",
      content: [
        { type: "thinking", thinking: "Weighing the harbor witnesses." },
        { type: "text", text: "The bell rang twice at dusk." },
      ],
    }],
  } as unknown as EntryRecord;

  assert.equal(extractThinking(entry), "Weighing the harbor witnesses.");
  assert.equal(
    extractLiveThinking({
      generation: { message: { content: [{ type: "thinking", thinking: "Checking tide tables." }] } },
    } as never),
    "Checking tide tables.",
  );

  // Legacy entry without recorded per-entry effort must NOT fabricate Effort from mutable pi.agent.thinkingLevel,
  // and provenance.actorName === "lead" must never render as "lead".
  const legacyMeta = resolveAssistantMeta({
    entry,
    provenance: { actorName: "lead", provider: "anthropic", model: "claude-sonnet-4-5" },
    agent: { thinkingLevel: "xhigh", model: { provider: "anthropic", modelId: "claude-sonnet-4-5" } } as never,
    actors: [{ id: "lead", name: "lead", conversationId: 1, standing: false }],
    conversationId: 1,
    models: [{ provider: "anthropic", modelId: "claude-sonnet-4-5", connectionName: "Primary Claude" }],
  });
  assert.equal(legacyMeta.speaker, "Assistant");
  assert.ok(legacyMeta.metaLine.includes("Primary Claude"));
  assert.ok(legacyMeta.metaLine.includes("claude-sonnet-4-5"));
  assert.ok(!legacyMeta.metaLine.includes("Effort:"), "Must not fabricate effort from mutable pi.agent.thinkingLevel");
  assert.ok(!legacyMeta.metaLine.includes("seat"));

  // Immutable per-entry provenance (rph.provenance doc) preserves historical effort even after agent.thinkingLevel changes!
  const recordedMeta = resolveAssistantMeta({
    entry,
    viewDocs: {
      "rph.provenance": {
        byEntryId: {
          "42": {
            actorName: "Archivist Sol",
            provider: "anthropic",
            connectionName: "Primary Claude",
            model: "claude-sonnet-4-5",
            effort: "high",
            timestamp: fixedTs,
          },
        },
      },
    },
    agent: { thinkingLevel: "low", model: { provider: "anthropic", modelId: "claude-sonnet-4-5" } } as never,
    actors: [{ id: "actor-sol", name: "Archivist Sol", conversationId: 1, standing: false }],
    conversationId: 1,
  });
  assert.equal(recordedMeta.speaker, "Archivist Sol");
  assert.ok(recordedMeta.metaLine.includes("Effort: High"), recordedMeta.metaLine);

  // Actor ID -> Display Name resolution (never raw slugs or "lead").
  assert.equal(
    resolveActorDisplayName("actor-sol", [{ id: "actor-sol", name: "Archivist Sol", conversationId: 1, standing: false }]),
    "Archivist Sol",
  );
  assert.equal(
    resolveActorDisplayName("lead", [{ id: "lead", name: "lead", conversationId: 1, standing: false }]),
    "Assistant",
  );

  assert.equal(
    formatConnectionLabel(
      [{ provider: "openai", modelId: "gpt-5", connectionName: "Main OpenAI" }],
      "openai",
      "gpt-5",
    ),
    "Main OpenAI · gpt-5",
  );

  const paired = summarizeToolStep({
    name: "chronicle_lookup",
    arguments: { query: "harbor bell" },
    resultEntry: {
      id: 43,
      conversationId: 1,
      kind: "pi.tool-result",
      model: [{
        role: "toolResult",
        toolCallId: "call_1",
        toolName: "chronicle_lookup",
        isError: false,
        content: [{ type: "text", text: "Entry 12: Bell sounded at dusk." }],
      }],
    } as unknown as EntryRecord,
    isLiveRunning: false,
  });
  assert.equal(paired.title, "Looked up chronicle: harbor bell");
  assert.equal(paired.status, "Completed");
  assert.equal(paired.isError, false);

  // Unpaired tool call on idle thread renders "Interrupted", on live running thread renders "Running…".
  const interrupted = summarizeToolStep({ name: "read_file", arguments: { path: "notes.md" }, isLiveRunning: false });
  assert.equal(interrupted.status, "Interrupted");
  assert.equal(interrupted.isInterrupted, true);
  const runningStep = summarizeToolStep({ name: "read_file", arguments: { path: "notes.md" }, isLiveRunning: true });
  assert.equal(runningStep.status, "Running…");
  assert.equal(runningStep.isInterrupted, false);

  assert.equal(shouldShowContinue({} as never, [entry]), false);
  assert.equal(shouldShowContinue({ runFailure: { reason: "aborted" } } as never, [entry]), true);
  assert.equal(
    shouldShowContinue({} as never, [{
      ...entry,
      model: [{ ...(entry.model![0] as object), stopReason: "aborted" }],
    } as unknown as EntryRecord]),
    true,
  );
});

test("the SDK and standalone app bundle for browsers without builtins or ambient dependencies", async () => {
  for (const entry of ["src/client/index.ts", "src/ui/standalone/entry.tsx"]) {
    const result = await build({ entryPoints: [entry], bundle: true, platform: "browser", format: "esm",
      write: false, jsx: "automatic", jsxImportSource: "preact", metafile: true });
    assert.deepEqual(result.errors, []);
    assert.deepEqual(Object.values(result.metafile.outputs).flatMap(o => o.imports), []);
    assert.doesNotMatch(result.outputFiles[0].text, /(?:from\s*|(?:import|require)\s*\(\s*)["']node:/);
    if (entry.includes("/client/")) assert.ok(Object.keys(result.metafile.inputs).every(path => !path.includes("preact/")));
  }
});
