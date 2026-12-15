// What this repository's patch gives Pi Durable 1.10.0's environment and tools (`patches/@earendil-works%2Fpi-durable@1.10.0.patch`,
// 4.103): `withFileMutationQueue` exported from `@earendil-works/pi-durable/tools`, so that a host's own writes of a file take
// the same turns as Pi's `write` and `edit` do; a mode for a file `writeFile` makes and for each directory `createDir`
// makes, so that a secret is never on the disk readable by others (a file or a directory that exists keeps its own mode,
// and with no mode both are as before); a file's identity on its disk in `FileInfo` (`dev`, `ino`), so that a host
// tells one folder from another by what it is and not by how its path is spelled; and `setMode`, so that a directory that
// already exists (a secrets folder made by another hand) is made only its owner's. Tested on `NodeExecutionEnv` as Pi
// tests its environment, each case in a fresh folder, so that a move of the pin that loses a hunk fails here. The
// permission cases run on POSIX only; the case of two spellings runs only where the test's disk folds case, and a disk
// that folds case on Linux (a folder with `chattr +F`, ciopfs) is not one this case can make, so it holds the identity on
// the system's own `stat` and on two names of one file.
import { describe, expect, test } from "bun:test";
import { chmod, link, lstat, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { getOrThrow } from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { withFileMutationQueue } from "@earendil-works/pi-durable/tools";

const posix = process.platform !== "win32";

async function inFolder(run: (env: NodeExecutionEnv, dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "pi-env-modes-"));
  try {
    await run(new NodeExecutionEnv({ cwd: dir }), dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const modeOf = async (path: string): Promise<number> => (await stat(path)).mode & 0o777;

describe("the per-file queue, exported", () => {
  test("two read-modify-writes of one file, under two spellings of its path, take turns and both land", () =>
    inFolder(async (env) => {
      getOrThrow(await env.writeFile("tally.txt", "", context));
      let inside = 0;
      let most = 0;
      const add = (path: string, line: string) =>
        withFileMutationQueue(
          env,
          path,
          async () => {
            most = Math.max(most, ++inside);
            const before = getOrThrow(await env.readTextFile(path, context));
            getOrThrow(await env.writeFile(path, `${before}${line}\n`, context));
            inside--;
          },
          context,
        );
      await Promise.all([add("tally.txt", "one"), add("./sub/../tally.txt", "two")]);
      expect(most).toBe(1);
      expect(getOrThrow(await env.readTextFile("tally.txt", context)).split("\n").filter(Boolean).sort()).toEqual(["one", "two"]);
    }));
});

describe.if(posix)("a mode for what is made", () => {
  test("writeFile makes a file with the mode given, and leaves a file that exists as it was", () =>
    inFolder(async (env, dir) => {
      const old = process.umask(0o022);
      try {
        getOrThrow(await env.writeFile("secret.json", "{}", context, { mode: 0o600 }));
        expect(await modeOf(join(dir, "secret.json"))).toBe(0o600);
        getOrThrow(await env.writeFile("open.txt", "a", context));
        expect(await modeOf(join(dir, "open.txt"))).toBe(0o644);
        getOrThrow(await env.writeFile("open.txt", "b", context, { mode: 0o600 }));
        expect(await modeOf(join(dir, "open.txt"))).toBe(0o644);
      } finally {
        process.umask(old);
      }
    }));

  test("createDir makes each directory it makes with the mode given, and leaves one that exists as it was", () =>
    inFolder(async (env, dir) => {
      const old = process.umask(0o022);
      try {
        getOrThrow(await env.createDir("keys/inner", { recursive: true, mode: 0o700 }, context));
        expect(await modeOf(join(dir, "keys"))).toBe(0o700);
        expect(await modeOf(join(dir, "keys", "inner"))).toBe(0o700);
        getOrThrow(await env.createDir("plain", undefined, context));
        expect(await modeOf(join(dir, "plain"))).toBe(0o755);
        getOrThrow(await env.createDir("plain", { recursive: true, mode: 0o700 }, context));
        expect(await modeOf(join(dir, "plain"))).toBe(0o755);
      } finally {
        process.umask(old);
      }
    }));

  test("setMode sets the mode of a directory or a file that exists, as given whatever the umask, and fails as not found where nothing is", () =>
    inFolder(async (env, dir) => {
      const old = process.umask(0o077);
      try {
        await mkdir(join(dir, "keys"), { mode: 0o755 });
        await writeFile(join(dir, "keys", "secret.json"), "{}", { mode: 0o644 });
        await chmod(join(dir, "keys"), 0o755);
        await chmod(join(dir, "keys", "secret.json"), 0o644);
        getOrThrow(await env.setMode("keys", 0o700, context));
        getOrThrow(await env.setMode("keys/secret.json", 0o600, context));
        expect([await modeOf(join(dir, "keys")), await modeOf(join(dir, "keys", "secret.json"))]).toEqual([0o700, 0o600]);
        getOrThrow(await env.setMode("keys", 0o755, context));
        expect(await modeOf(join(dir, "keys"))).toBe(0o755);
        const gone = await env.setMode("none", 0o700, context);
        expect(gone.ok ? undefined : gone.error.code).toBe("not_found");
      } finally {
        process.umask(old);
      }
    }));
});

/** Whether the disk the test runs on folds case: a folder made under one spelling is found under another. */
const FOLDS_CASE = await (async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-env-case-"));
  try {
    await mkdir(join(dir, "Case"));
    return await stat(join(dir, "case")).then(() => true, () => false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
})();

describe("a file's identity on its disk", () => {
  test("fileInfo and listDir give the device and number the system gives, equal for two names of one file and apart for two files", () =>
    inFolder(async (env, dir) => {
      await writeFile(join(dir, "one.md"), "one");
      await writeFile(join(dir, "two.md"), "two");
      await link(join(dir, "one.md"), join(dir, "same.md"));
      const system = await lstat(join(dir, "one.md"));
      const one = getOrThrow(await env.fileInfo("one.md", context));
      expect({ dev: one.dev, ino: one.ino }).toEqual({ dev: system.dev, ino: system.ino });
      const same = getOrThrow(await env.fileInfo("same.md", context));
      const two = getOrThrow(await env.fileInfo("two.md", context));
      expect([same.dev, same.ino]).toEqual([one.dev, one.ino]);
      expect(two.ino).not.toBe(one.ino);
      const listed = getOrThrow(await env.listDir(".", context)).find((entry) => entry.name === "two.md");
      expect([listed?.dev, listed?.ino]).toEqual([two.dev, two.ino]);
    }));

  const spellings = "two spellings of one folder give one identity, on a disk that folds case";
  test.skipIf(!FOLDS_CASE)(FOLDS_CASE ? spellings : `${spellings} (skipped: this disk tells case apart)`, () =>
    inFolder(async (env, dir) => {
      await mkdir(join(dir, "chats"));
      const named = getOrThrow(await env.fileInfo("chats", context));
      const shouted = getOrThrow(await env.fileInfo("CHATS", context));
      const system = await lstat(join(dir, "chats"));
      expect([named.dev, named.ino]).toEqual([system.dev, system.ino]);
      expect([shouted.dev, shouted.ino]).toEqual([named.dev, named.ino]);
    }));
});
