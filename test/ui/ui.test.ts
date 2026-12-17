// PLAN §4. Invented long history and browser-only bundle checks for both runtimes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import type { ComponentChildren } from "preact";
import type { EntryRecord, RphUiSlots, TranscriptItem } from "rp-harness/client";
import { classifyEntry, computeVisibleRange, findEntry, HeightCache, isPinned, itemKey } from "../../src/ui/components/virtualizer.ts";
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
    renderRoomStage: room => room.id, renderToolCard: entry => entry.kind,
  };
  assert.equal(Object.keys(slots).length, 4);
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
