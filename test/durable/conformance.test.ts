// Pi Durable's own conformance cases for a storage (`registerStorageConformance`), held on the two
// storages a seat opens: pi durable's SQLite storage over Pi's SQLite adapter, on a connection the harness prepares
// (`src/durable/sqlite.ts`), the one a host's `durable` port places, and pi durable's memory storage,
// the one a seat opens where the host gives none. Each case gets a storage of its own, the SQLite
// one in a database of its own, removed after.
import { describe, expect, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStorage, type Storage } from "@earendil-works/pi-durable";
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { registerStorageConformance } from "@earendil-works/pi-durable/testing";
import { openSeatDatabase } from "../../src/durable/sqlite";

const runner = { describe, expect, it };

registerStorageConformance(runner, "pi durable's SQLite storage on Pi's SQLite adapter, prepared as a seat opens it", async (use: (storage: Storage) => Promise<void>) => {
  const dir = await mkdtemp(join(tmpdir(), "rph-conformance-"));
  const db = openSeatDatabase(join(dir, "rph.sqlite"), { synchronous: "normal" });
  try {
    await use(await SqliteStorage.open(db));
  } finally {
    await db.close().catch(() => undefined);
    await rm(dir, { recursive: true, force: true });
  }
});

registerStorageConformance(runner, "pi durable's memory storage", async (use: (storage: Storage) => Promise<void>) => {
  await use(new MemoryStorage());
});
