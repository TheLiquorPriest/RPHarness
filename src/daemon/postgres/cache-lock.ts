// CONTRACT-SPEC §7.2. Serialize publication across processes sharing the portable
// PostgreSQL cache. Pi Durable does not manage binary installations.
import { open, stat, unlink } from "node:fs/promises";

export async function withFileLock<T>(lockPath: string, fn: () => Promise<T>, waitMs = 180_000): Promise<T> {
  const deadline = Date.now() + waitMs;
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  while (!handle) {
    try {
      handle = await open(lockPath, "wx", 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const info = await stat(lockPath).catch(() => undefined);
      if (info && Date.now() - info.mtimeMs > 300_000) {
        await unlink(lockPath).catch(() => {});
        continue;
      }
      if (Date.now() > deadline) throw new Error(`Timed out waiting for PostgreSQL cache lock: ${lockPath}`);
      await new Promise(r => setTimeout(r, 150));
    }
  }
  try {
    await handle.writeFile(`${process.pid}\n`);
    return await fn();
  } finally {
    await handle.close().catch(() => {});
    await unlink(lockPath).catch(() => {});
  }
}
