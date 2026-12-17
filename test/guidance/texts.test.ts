// PLAN §§3,7. Every word sent to a model in RPH 2.1.1 loads from guidance/.
// Verifies every registered tool description, every prompt and named section,
// and scans src/ to ensure zero inline hardcoded tool descriptions exist.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { test } from "node:test";
import { createGuidanceResolver, resolveShippedGuidanceDir } from "../../src/guidance/index.ts";
import { createRphToolsExtensions, guidanceText } from "../../src/tools/index.ts";

const SHIPPED = resolveShippedGuidanceDir();
const SRC_ROOT = resolve(import.meta.dirname, "../../src");

function walkTs(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkTs(full, out);
    else if (entry.isFile() && (extname(full) === ".ts" || extname(full) === ".tsx")) out.push(full);
  }
  return out;
}

test("every shipped RPH 2.1.1 tool loads its description from guidance/.tools/<name>.md", () => {
  const text = guidanceText(SHIPPED);
  const extensions = createRphToolsExtensions({
    harness: () => { throw new Error("unused"); },
    windowOp: async () => true,
    room: {
      actorId: async () => "lead",
      say: async () => ({ id: 1, roomId: "play/default", actorId: "lead", text: "", at: 0 }),
      listen: async () => ({ id: 1, roomId: "play/default", actorId: "lead", text: "", at: 0 }),
    },
    files: { roots: { shipped: SHIPPED } },
    codemode: {},
    workflow: { yaml: "requiredArtifacts:\n  - id: draft\n    kind: note\n    mustLock: true\n" },
  });
  const tools = extensions.flatMap(ext => ext.tools ?? []);
  assert.ok(tools.length >= 16, `expected >= 16 registered tools, got ${tools.length}`);
  for (const tool of tools) {
    const fromFile = text.tool(tool.name);
    assert.ok(fromFile.trim().length > 10, `guidance/.tools/${tool.name}.md must be non-empty`);
    assert.equal(tool.description, fromFile, `tool ${tool.name} must use guidance/.tools/${tool.name}.md`);
    assert.notEqual(tool.description.trim(), tool.name, `tool ${tool.name} fell back to bare name`);
  }
});

test("every model-facing prompt and section key loads from guidance/.prompts/", async () => {
  const syncText = guidanceText(SHIPPED);
  const resolver = createGuidanceResolver({ shipped: SHIPPED });

  const compaction = await resolver.prompt("compaction", { instructions: "Preserve harbor clues." });
  assert.ok(compaction && compaction.length > 20, "compaction.md must resolve");
  assert.doesNotMatch(compaction, /The conversation history before this point/);

  const mapSlice = await resolver.prompt("prompt-map", { id: "scene", summary: "harbor" }, "map_slice");
  assert.ok(mapSlice && mapSlice.length > 0, "prompt-map.md map_slice must resolve");

  const missingNotice = await resolver.prompt("tool-notices", { path: "notes/missing.md" }, "missing");
  const doorNotice = await resolver.prompt("tool-notices", { name: "notes/lore.md", tokens: 500, door: 200 }, "door_attached");
  assert.ok(missingNotice && missingNotice.includes("notes/missing.md"));
  assert.ok(doorNotice && doorNotice.includes("notes/lore.md"));

  const inbox = await resolver.prompt("inbox", {
    words: { items: [{ from: "scout", into: "play/quay", at: "now", text: "Pier clear." }] },
  });
  assert.ok(inbox && inbox.includes("Pier clear."));

  const workflow = syncText.prompt("workflow-obligations", { missing: "outline" });
  assert.ok(workflow.includes("outline"));

  for (const key of ["approval_denied", "digest_mismatch"]) {
    const line = syncText.prompt("tool-gates", {}, key);
    assert.ok(line.length > 10, `tool-gates.md missing ${key}`);
  }

  for (const key of [
    "script_error",
    "script_value_too_deep",
    "timed_out",
    "aborted",
    "sandbox_failed",
    "calls_before",
    "no_calls",
    "script_store_hint",
    "script_store_value_too_large",
    "script_store_full",
    "header",
    "truncated",
    "search_expects_query",
    "search_bad_limit",
    "tool_failed",
  ]) {
    const line = syncText.prompt("codemode-answers", {
      error: "boom", most: 100, calls: 2, key: "k", chars: 200, hint: "h",
      ok: true, seconds: 1, tool: "x", limit: 10, shown: 5, total: 10,
    }, key);
    assert.ok(line.trim().length > 0, `codemode-answers.md missing key ${key}`);
  }
});

test("no defineTool call under src/ hardcodes an inline English description", () => {
  const violations: string[] = [];
  for (const file of walkTs(SRC_ROOT)) {
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(/defineTool\s*\(\s*\{[\s\S]{0,240}?description\s*:\s*["'`][^"'`]+["'`]/g)) {
      violations.push(`${file}: ${match[0].slice(0, 80)}`);
    }
  }
  assert.deepEqual(violations, [], `Hardcoded tool descriptions found:\n${violations.join("\n")}`);
});
