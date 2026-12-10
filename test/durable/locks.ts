// Whether another process can take a session's database once a harness let it go: the seats hold each
// one alone (`locking_mode = EXCLUSIVE`), so a database a harness still holds cannot be locked by
// another process, whatever this one can do. For the tests of a close; not a test the gate runs.

/** The session databases under `dir` that another process cannot open and lock at once, each by its path under `dir`. */
export function lockedToAnother(dir: string): string[] {
  const files = [...new Bun.Glob("**/rph.sqlite").scanSync({ cwd: dir, absolute: true })];
  if (files.length === 0) return [];
  const check = `import { DatabaseSync } from "node:sqlite"; const out = []; for (const file of process.argv.slice(1)) { try { const db = new DatabaseSync(file); try { db.exec("PRAGMA busy_timeout = 0"); db.exec("BEGIN EXCLUSIVE"); db.exec("ROLLBACK"); } finally { db.close(); } } catch { out.push(file); } } console.log(JSON.stringify(out));`;
  const run = Bun.spawnSync([process.execPath, "-e", check, ...files], { env: process.env });
  return (JSON.parse(run.stdout.toString().trim() || "[]") as string[]).map((file) => file.slice(dir.length + 1));
}
