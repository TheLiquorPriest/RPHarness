// PLAN §§2.2,5. Mechanical size-limit verifier for RPH 2.1.1 across Bun 1.4.5+ and Node 22.23+:
// 1. Total bytes across patches/*.patch must be strictly < 25,600 bytes (25 KB).
// 2. Every source file under src/ must have <= 800 lines.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";

const PATCH_BYTES_CAP = 25_600;
const SRC_FILE_LOC_CAP = 800;
const CODE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs"]);

function walkFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function countLines(filePath: string): number {
  const text = readFileSync(filePath, "utf8");
  if (text.length === 0) return 0;
  const lines = text.split(/\r?\n/);
  return lines[lines.length - 1] === "" ? lines.length - 1 : lines.length;
}

const root = resolve(process.cwd());
const failures: string[] = [];

const patchesDir = join(root, "patches");
const patchFiles = existsSync(patchesDir)
  ? readdirSync(patchesDir).filter(name => name.endsWith(".patch")).sort()
  : [];

let totalPatchBytes = 0;
for (const name of patchFiles) totalPatchBytes += statSync(join(patchesDir, name)).size;
if (totalPatchBytes >= PATCH_BYTES_CAP) {
  failures.push(`patches/*.patch total size is ${totalPatchBytes} bytes (hard ceiling is < ${PATCH_BYTES_CAP} bytes)`);
}

const checkedFiles: Array<{ rel: string; lines: number }> = [];
for (const filePath of walkFiles(join(root, "src"))) {
  if (!CODE_EXTENSIONS.has(extname(filePath))) continue;
  const rel = relative(root, filePath).replaceAll("\\", "/");
  const lines = countLines(filePath);
  checkedFiles.push({ rel, lines });
  if (lines > SRC_FILE_LOC_CAP) {
    failures.push(`${rel} has ${lines} lines (hard ceiling is <= ${SRC_FILE_LOC_CAP} LOC)`);
  }
}

const maxLoc = checkedFiles.reduce((max, item) => Math.max(max, item.lines), 0);
if (failures.length > 0) {
  console.error("check-limits FAILED:");
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

console.log(
  `check-limits OK: patches=${totalPatchBytes}/${PATCH_BYTES_CAP} B (${patchFiles.length} files), ` +
  `all src/=${checkedFiles.length} files (max ${maxLoc}/${SRC_FILE_LOC_CAP} LOC)`,
);
