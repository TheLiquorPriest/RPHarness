// The keepers of the values parts were rendered with hold each write until it has landed (C17):
// `settled()` waits for a write that is only due as for one under way, and for a value kept while
// it waits. A harness waits for it as it closes, so it writes nothing to its host's store
// afterwards. The store here is in memory and holds every write behind a gate the test opens, so
// nothing depends on how long a write takes. Each value is written after the note of who wrote it
// (`parts/written/<chat>`: the session and its turn, by the value's key), which a forget of that
// session reads to take the values it wrote; settled() waits for both. Everything is invented.
import { expect, test } from "bun:test";
import type { JsonValue, Log, StorePort } from "../../src/contract/index";
import { PartFields } from "../../src/files/index";
import { type Gate, gate } from "../../src/testing/rig";
import { scope } from "./support";

const log: Log = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };

/** A store of plain values whose writes wait for `held`: `asked` opens when the first reaches it, `order` takes each as it lands. */
function heldStore(held: Gate, asked: Gate, order: string[]): StorePort & { values: Map<string, JsonValue> } {
  const values = new Map<string, JsonValue>();
  const landed = (key: string): void => void order.push(key.startsWith("parts/written/") ? "noted" : `written ${key.split("/").slice(-2).join("/")}`);
  return {
    values,
    get: async (_scope, key) => values.get(key),
    set: async (_scope, key, value) => {
      asked.open();
      await held.opened;
      values.set(key, value);
      landed(key);
    },
    update: async (_scope, key, change) => {
      asked.open();
      await held.opened;
      const next = change(values.get(key));
      if (next === undefined) values.delete(key);
      else values.set(key, next);
      landed(key);
      return next;
    },
    delete: async (_scope, key) => void values.delete(key),
    list: async (_scope, prefix) => [...values.keys()].filter((key) => key.startsWith(prefix)),
    jobs: new Proxy({} as StorePort["jobs"], {
      get: () => {
        throw new Error("No job record is asked for here.");
      },
    }),
  };
}

/** What the store holds of the parts' values, by the part each value is of. */
function kept(store: { values: Map<string, JsonValue> }): Record<string, JsonValue> {
  return Object.fromEntries([...store.values].filter(([key]) => !key.startsWith("parts/written/")).map(([key, value]) => [key.split("/").slice(-2).join("/"), value]));
}

/** Who the store notes wrote each part's values, by the part. */
function noted(store: { values: Map<string, JsonValue> }): Record<string, JsonValue> {
  const notes = [...store.values].filter(([key]) => key.startsWith("parts/written/")).flatMap(([, value]) => Object.entries(value as Record<string, JsonValue>));
  return Object.fromEntries(notes.map(([key, value]) => [key.split("/").slice(-2).join("/"), value]));
}

test("settled() waits for a write that is only due: the values are in the store when it resolves", async () => {
  const held = gate();
  held.open();
  const store = heldStore(held, gate(), []);
  const fields = new PartFields();
  const keep = fields.keeper(store, scope, log);

  keep("prompts", "briefing", { place: "Fixture: the lamp room" });
  // Nothing is written within the step that rendered.
  expect(kept(store)).toEqual({});

  await fields.settled();
  expect(kept(store)).toEqual({ "prompts/briefing": { place: "Fixture: the lamp room" } });
  expect(noted(store)).toEqual({ "prompts/briefing": [scope.session, `${scope.session}@${scope.turn}`] });
});

test("settled() does not resolve while a write is held at the store", async () => {
  const held = gate();
  const asked = gate();
  const order: string[] = [];
  const store = heldStore(held, asked, order);
  const fields = new PartFields();
  const keep = fields.keeper(store, scope, log);

  keep("prompts", "briefing", { place: "Fixture: the lamp room" });
  const settled = fields.settled().then(() => void order.push("settled"));
  await asked.opened;
  expect(order).toEqual([]);

  held.open();
  await settled;
  expect(order).toEqual(["noted", "written prompts/briefing", "settled"]);
});

test("a value kept while settled() waits is waited for too, and a part of lines keeps each line's values", async () => {
  const held = gate();
  const asked = gate();
  const order: string[] = [];
  const store = heldStore(held, asked, order);
  const fields = new PartFields();
  const keep = fields.keeper(store, scope, log);

  keep("prompts", "briefing", { place: "Fixture: the lamp room" });
  const settled = fields.settled().then(() => void order.push("settled"));
  await asked.opened;
  // The first write is at the store; two more renders come in behind it.
  keep("prompts", "notices", { count: 2 }, "fixture-line");
  keep("prompts", "notices", { name: "Fixture Wren" }, "other-line");

  held.open();
  await settled;
  expect(order).toEqual(["noted", "written prompts/briefing", "noted", "written prompts/notices", "settled"]);
  expect(kept(store)).toEqual({
    "prompts/briefing": { place: "Fixture: the lamp room" },
    "prompts/notices": { "fixture-line": { count: 2 }, "other-line": { name: "Fixture Wren" } },
  });
});

test("two harnesses' keepers are held apart: one's settled() does not wait for the other's write", async () => {
  const held = gate();
  const asked = gate();
  const slow = heldStore(held, asked, []);
  const one = new PartFields();
  const other = new PartFields();

  one.keeper(slow, scope, log)("prompts", "briefing", { place: "Fixture: the lamp room" });
  await other.settled();
  await asked.opened;
  expect(kept(slow)).toEqual({});

  held.open();
  await one.settled();
  expect(kept(slow)).toEqual({ "prompts/briefing": { place: "Fixture: the lamp room" } });
});
