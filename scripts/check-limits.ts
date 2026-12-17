/**
 * Mechanical size-limit verifier for RPH 2.1.1 (PLAN.md §2.2, §5, Build 2.1.1.1 §3).
 *
 * Enforces two hard architectural caps across both Bun 1.4.5+ and Node 22.23+:
 *   1. Total bytes across all `patches/*.patch` files must be strictly `< 25,600` bytes (25 KB).
 *   2. Every source file in `2.1.1` `src/` zones (and all `src/` files once legacy `src/durable/`
 *      is removed in W8, or when `--all` is passed) must have `<= 800` lines.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";

const PATCH_BYTES_CAP = 25_600;
const SRC_FILE_LOC_CAP = 800;

const V2_ZONES = new Set([
  "cli",
  "client",
  "context",
  "contracts",
  "core",
  "daemon",
  "guidance",
  "models",
  "protocols",
  "ui",
]);

const V2_TOOL_SUBDIRS = new Set([
  "tools/codemode",
  "tools/delegate",
  "tools/files",
  "tools/images",
  "tools/room",
  "tools/window",
]);

const CODE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs"]);

function walkFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, out);
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function countLines(filePath: string): number {
  const text = readFileSync(filePath, "utf8");
  if (text.length === 0) return 0;
  const lines = text.split(/\r?\n/);
  return lines[lines.length - 1] === "" ? lines.length - 1 : lines.length;
}

const args = new Set(process.argv.slice(2));
const root = resolve(process.cwd());
const checkAllSrc = args.has("--all") || !existsSync(join(root, "src/durable"));
const failures: string[] = [];

// 1. Verify patches/*.patch total size < 25,600 bytes.
const patchesDir = join(root, "patches");
const patchFiles = existsSync(patchesDir)
  ? readdirSync(patchesDir)
      .filter((name) => name.endsWith(".patch"))
      .sort()
  : [];

let totalPatchBytes = 0;
for (const name of patchFiles) {
  const bytes = statSync(join(patchesDir, name)).size;
  totalPatchBytes += bytes;
}

if (totalPatchBytes >= PATCH_BYTES_CAP) {
  failures.push(
    `patches/*.patch total size is ${totalPatchBytes} bytes (hard ceiling is < ${PATCH_BYTES_CAP} bytes)`,
  );
}

// 2. Verify every 2.1.1 src/ module (or all src/ once legacy 1.2.2 is deleted) is <= 800 LOC.
const srcRoot = join(root, "src");
const checkedFiles: Array<{ rel: string; lines: number }> = [];

for (const filePath of walkFiles(srcRoot)) {
  if (!CODE_EXTENSIONS.has(extname(filePath))) continue;
  const rel = relative(root, filePath).replaceAll("\\", "/");
  const parts = rel.split("/");
  const zone = parts[1] ?? "";
  const sub = parts.length >= 4 ? `${parts[1]}/${parts[2]}` : "";
  if (!checkAllSrc && !V2_ZONES.has(zone) && !V2_TOOL_SUBDIRS.has(sub)) continue;
  const lines = countLines(filePath);
  checkedFiles.push({ rel, lines });
  if (lines > SRC_FILE_LOC_CAP) {
    failures.push(`${rel} has ${lines} lines (hard ceiling is <= ${SRC_FILE_LOC_CAP} LOC)`);
  }
}

const maxLoc = checkedFiles.reduce((max, item) => Math.max(max, item.lines), 0);
const scopeLabel = checkAllSrc ? "all src/" : "2.1.1 src/ zones";

if (failures.length > 0) {
  console.error("check-limits FAILED:");
  for (const failure of failures) {
    console.error(`  - ${failure}`);
  }
  process.exit(1);
}

console.log(
  `check-limits OK: patches=${totalPatchBytes}/${PATCH_BYTES_CAP} B (${patchFiles.length} files), ${scopeLabel}=${checkedFiles.length} files (max ${maxLoc}/${SRC_FILE_LOC_CAP} LOC)`,
);
