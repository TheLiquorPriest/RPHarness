// PLAN 2.1.1.10 (W1 / RPH#51). Certifies PostgresStorage against all 32 cases of
// @earendil-works/pi-durable's official Storage conformance suite on Bun and Node,
// plus multi-tenant session_id isolation and concurrent per-session MVCC commits.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { ROOT_CONVERSATION_ID, type EntryId } from "@earendil-works/pi-durable";
import { createStorageConformance, type StorageConformanceAssertions } from "@earendil-works/pi-durable/testing";
import { ensurePostgresConnection, type PostgresHandle } from "../../src/daemon/postgres/index.ts";
import { openPostgresStorage } from "../../src/storage/postgres/index.ts";

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function assertPartialDeepEqual(actual: unknown, expected: unknown, path = "$"): void {
  if (Array.isArray(expected)) {
    assert.ok(Array.isArray(actual), `${path}: expected array`);
    assert.equal(actual.length, expected.length, `${path}: length mismatch`);
    for (let i = 0; i < expected.length; i++) {
      assertPartialDeepEqual(actual[i], expected[i], `${path}[${i}]`);
    }
    return;
  }
  if (isPlainObject(expected)) {
    assert.ok(isPlainObject(actual), `${path}: expected object`);
    for (const key of Object.keys(expected)) {
      assert.ok(Object.prototype.hasOwnProperty.call(actual, key), `${path}.${key}: missing key`);
      assertPartialDeepEqual(actual[key], expected[key], `${path}.${key}`);
    }
    return;
  }
  assert.deepStrictEqual(actual, expected, `${path}: value mismatch`);
}

const assertions: StorageConformanceAssertions = {
  ok: (value, message) => { if (message !== undefined) assert.ok(value, message); else assert.ok(value); },
  strictEqual: (actual, expected) => assert.strictEqual(actual, expected),
  deepEqual: (actual, expected) => assert.deepStrictEqual(actual, expected),
  partialDeepEqual: (actual, expected) => assertPartialDeepEqual(actual, expected),
  greaterThan: (actual, expected) => assert.ok(actual > expected, `Expected ${actual} > ${expected}`),
  rejects: async (operation, messageIncludes) => {
    let threw = false;
    try {
      await operation;
    } catch (error) {
      threw = true;
      const msg = error instanceof Error ? error.message : String(error);
      assert.ok(
        msg.includes(messageIncludes),
        `Expected error message ${JSON.stringify(msg)} to include ${JSON.stringify(messageIncludes)}`,
      );
    }
    assert.ok(threw, `Expected operation to reject with ${JSON.stringify(messageIncludes)}`);
  },
};

describe("PostgresStorage Pi Durable conformance (32 cases) & multi-tenant isolation", () => {
  let dataDir = "";
  let pg!: PostgresHandle;

  before(async () => {
    dataDir = await mkdtemp(join(tmpdir(), "rph-pg-conf-"));
    pg = await ensurePostgresConnection({ dataDir });
  });

  after(async () => {
    await pg?.close();
    if (dataDir) await rm(dataDir, { recursive: true, force: true });
  });

  const cases = createStorageConformance({
    assertions,
    withStorage: async use => {
      const storage = await openPostgresStorage(pg.sql, `conf-${randomUUID()}`);
      try {
        await use(storage);
      } finally {
        await storage.close(ctx).catch(() => {});
      }
    },
  });

  for (const c of cases) {
    it(c.name, async () => {
      await c.run();
    });
  }

  it("isolates concurrent multi-tenant sessions with independent ID spaces and MVCC commits", async () => {
    const s1 = await openPostgresStorage(pg.sql, `tenant-a-${randomUUID()}`);
    const s2 = await openPostgresStorage(pg.sql, `tenant-b-${randomUUID()}`);
    try {
      await Promise.all([
        s1.commit([[{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } }]], () => {}, ctx),
        s2.commit([[{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } }]], () => {}, ctx),
      ]);
      const writes1 = Array.from({ length: 20 }, async (_, i) => {
        const id = await s1.mintId<EntryId>();
        const res = await s1.commit(
          [[{ type: "entry", value: { id, conversationId: ROOT_CONVERSATION_ID, kind: "a", data: { i } } }]],
          () => {},
          ctx,
        );
        assert.equal(res.kind, "stored");
      });
      const writes2 = Array.from({ length: 20 }, async (_, i) => {
        const id = await s2.mintId<EntryId>();
        const res = await s2.commit(
          [[{ type: "entry", value: { id, conversationId: ROOT_CONVERSATION_ID, kind: "b", data: { i } } }]],
          () => {},
          ctx,
        );
        assert.equal(res.kind, "stored");
      });
      await Promise.all([...writes1, ...writes2]);

      const page1 = await s1.scanEntries({ conversationId: ROOT_CONVERSATION_ID, order: "ascending" }, 50, undefined, ctx);
      const page2 = await s2.scanEntries({ conversationId: ROOT_CONVERSATION_ID, order: "ascending" }, 50, undefined, ctx);
      assert.equal(page1.items.length, 20);
      assert.equal(page2.items.length, 20);
      assert.ok(page1.items.every(e => e.kind === "a"));
      assert.ok(page2.items.every(e => e.kind === "b"));
    } finally {
      await Promise.all([s1.close(ctx), s2.close(ctx)]);
    }
  });
});
