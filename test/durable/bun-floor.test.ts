// The Bun the harness needs to keep a database: the floor is one constant that `package.json`'s
// `engines` says the same of, the comparison reads a version rightly (as numbers, a suffix without
// mistaking it), and a harness made with a place for databases on a Bun below the floor is refused
// at once and plainly, where one with no place for them (a seat in memory) is not.
import { expect, test } from "bun:test";
import manifest from "../../package.json";
import { BUN_FLOOR, bunBelowFloor, BunTooOld, requireBunFloor } from "../../src/durable/sqlite";
import { type Stage, stage } from "../harness/support";

test("package.json's engines names the Bun the source holds as its floor", () => {
  expect(manifest.engines.bun).toBe(`>=${BUN_FLOOR}`);
});

test.each([
  ["1.4.3", true],
  ["1.4.0", true],
  ["1.3.14", true],
  ["0.9.99", true],
  ["1.4.4", false],
  ["1.4.10", false],
  ["1.10.0", false],
  ["1.5.0", false],
  ["2.0.0", false],
  // A build's suffix after `+` is not read; one after `-` (a canary) puts a version before its own release, and after the one before it.
  ["1.4.4+a1b2c3d", false],
  ["1.4.3+a1b2c3d", true],
  ["1.4.4-canary.20260101.1", true],
  ["1.4.5-canary.20260101.1+a1b2c3d", false],
  ["1.4.3-canary.20260101.1", true],
  // Not a version: below.
  ["", true],
  ["latest", true],
  ["1.4", true],
])("Bun %p: below the floor is %p", (version, below) => {
  expect(bunBelowFloor(version)).toBe(below);
});

test("a Bun below the floor is told what the harness needs, what it runs on, and that updating Bun mends it", () => {
  expect(() => requireBunFloor(BUN_FLOOR)).not.toThrow();
  let told: unknown;
  try {
    requireBunFloor("1.4.3");
  } catch (error) {
    told = error;
  }
  expect(told).toBeInstanceOf(BunTooOld);
  const { code, message } = told as BunTooOld;
  expect(code).toBe("bun_too_old");
  expect(message).toContain(`Bun ${BUN_FLOOR} or later`);
  expect(message).toContain("running on Bun 1.4.3");
  expect(message).toContain("Updating Bun");
});

/** Runs `then` as if on Bun `version`, which the process names as `process.versions.bun`. */
async function runningOn<T>(version: string, then: () => Promise<T>): Promise<T> {
  const real = process.versions.bun;
  Object.defineProperty(process.versions, "bun", { value: version, configurable: true, writable: true });
  try {
    return await then();
  } finally {
    Object.defineProperty(process.versions, "bun", { value: real, configurable: true, writable: true });
  }
}

test("a harness made with a place for databases on a Bun below the floor is refused with that error, and one with none is made", async () => {
  let refused: unknown;
  const made: Stage[] = [];
  await runningOn("1.4.3", async () => {
    try {
      made.push(await stage({ durable: true, answers: [] }));
    } catch (error) {
      refused = error;
    }
  });
  for (const one of made) await one.close();
  expect(refused).toBeInstanceOf(BunTooOld);
  expect((refused as BunTooOld).have).toBe("1.4.3");

  const inMemory = await runningOn("1.4.3", () => stage({ durable: false, answers: [] }));
  try {
    expect(inMemory.harness).toBeDefined();
  } finally {
    await inMemory.close();
  }
});
