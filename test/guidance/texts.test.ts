// CONTRACT §§1.1–1.2, PLAN §§3,7. Check shipped guidance against the Pi
// Durable tool registrations and keep host-specific language out of defaults.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { test } from "node:test";
import { createSessionRoomRouter } from "../../src/daemon/workers/session-helpers.ts";
import { createGuidanceResolver } from "../../src/guidance/index.ts";
import { createRphToolsExtensions, guidanceText } from "../../src/tools/index.ts";

const SHIPPED = resolve(import.meta.dirname, "../../guidance");
const SRC_ROOT = resolve(import.meta.dirname, "../../src");

function* files(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* files(full);
    else if (entry.isFile()) yield full;
  }
}

test("shipped tool descriptions and guides match registered tools in both directions", () => {
  const text = guidanceText(SHIPPED);
  const extensions = createRphToolsExtensions({
    text,
    harness: () => { throw new Error("unused"); },
    room: createSessionRoomRouter(() => { throw new Error("unused"); }),
    files: { roots: { shipped: SHIPPED } },
    codemode: {},
    workflow: { yaml: "requiredArtifacts:\n  - id: draft\n    kind: note\n    mustLock: true\n" },
  });
  const tools = extensions.flatMap(ext => ext.tools ?? []);
  const dir = join(SHIPPED, ".tools");
  const allowed = new Set<string>();
  assert.equal(tools.length, 18);
  for (const tool of tools) {
    allowed.add(join(dir, tool.name + ".md"));
    allowed.add(join(dir, tool.name + ".guide.md"));
    const fromFile = text.tool(tool.name);
    assert.ok(fromFile.trim().length > 10, `guidance/.tools/${tool.name}.md must be non-empty`);
    assert.equal(tool.description, fromFile, `tool ${tool.name} must use guidance/.tools/${tool.name}.md`);
    assert.notEqual(tool.description.trim(), tool.name, `tool ${tool.name} fell back to bare name`);
  }
  const orphans = [...files(dir)].filter(file => file.endsWith(".md") && !allowed.has(file));
  assert.deepEqual(orphans, []);
});

test("all shipped guidance, including headers and examples, is domain neutral", () => {
  const banned = [
    /@gm|@character:|\bMara\b|lore[:/]|chronicle|cast_|campfire|ensemble|understudy/i,
    /roleplay|the\s+player|\bplay\/|ask_author|work_steer|work_wait/i,
    /\bRPE\b|RPEngine|Lumiverse|LumiAH/i,
    /window\s*\{\s*"lock"|"lock"\s*:/i,
  ];
  for (const file of files(SHIPPED)) {
    const source = readFileSync(file, "utf8");
    for (const pattern of banned) {
      const match = pattern.exec(source);
      if (match) assert.fail(file + " contains " + JSON.stringify(match[0]));
    }
  }
});

test("every model-facing prompt and section key loads from guidance/.prompts/", async () => {
  const syncText = guidanceText(SHIPPED);
  const resolver = createGuidanceResolver({ shipped: SHIPPED });

  const compaction = await resolver.prompt("compaction", { instructions: "Preserve review decisions." });
  assert.ok(compaction && compaction.length > 20, "compaction.md must resolve");
  assert.doesNotMatch(compaction, /The conversation history before this point/);

  const mapSlice = await resolver.prompt("prompt-map", { marker: "room/default", kind: "notes", tokens: 20 }, "map_slice");
  assert.ok(mapSlice?.includes("room/default"), "prompt-map.md map_slice must resolve");

  const missingNotice = await resolver.prompt("tool-notices", { path: "notes/missing.md" }, "missing");
  const doorNotice = await resolver.prompt("tool-notices", { name: "notes/brief.md", tokens: 500, door: 200 }, "door_attached");
  assert.ok(missingNotice && missingNotice.includes("notes/missing.md"));
  assert.ok(doorNotice && doorNotice.includes("notes/brief.md"));

  const inbox = await resolver.prompt("inbox", {
    words: { items: [{ from: "reviewer", window: "room/harbor", at: "now", text: "Review complete." }] },
  });
  assert.ok(inbox?.includes("room/harbor") && inbox.includes("Review complete."));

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
    "search_bad_namespace",
    "tool_failed",
    "cannot_resume_version",
    "cannot_resume_sandbox",
    "deadline_passed",
    "diverged",
    "diverged_count",
    "diverged_first_count",
    "diverged_ended_early",
    "diverged_waits",
    "diverged_other",
    "source_empty",
    "source_misplaced",
    "source_without_code",
    "source_not_object",
    "source_bad_json",
    "source_unknown_field",
    "source_bad_tokens",
    "source_bad_timeout",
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
  for (const file of files(SRC_ROOT)) {
    if (extname(file) !== ".ts" && extname(file) !== ".tsx") continue;
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(/defineTool\s*\(\s*\{[\s\S]{0,240}?description\s*:\s*["'`][^"'`]+["'`]/g)) {
      violations.push(`${file}: ${match[0].slice(0, 80)}`);
    }
  }
  assert.deepEqual(violations, [], `Hardcoded tool descriptions found:\n${violations.join("\n")}`);
});
