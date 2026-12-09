// What a host's ports do on the disk through Pi's environment (`src/hosts/disk.ts`): a whole file replaced so that
// nothing of the user's is lost when a step of it fails, the failure told with the environment's own cause; a path
// looked at with no link followed. Every name is invented.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ExecutionEnv, FileError, hostDisk, machineEnv } from "../../src/hosts/disk";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "rph-disk-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** This machine's environment, with one of its calls failing as a full disk fails it. */
function failing(call: "writeFile" | "flushFile" | "renameFile"): ExecutionEnv {
  const env = machineEnv({ cwd: dir });
  const full = new FileError("unknown", "ENOSPC: no space left on device, write", undefined, Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" }));
  return new Proxy(env, {
    get(target, key, receiver) {
      if (key !== call) return Reflect.get(target, key, receiver);
      return async (...args: unknown[]) => {
        // The temporary file is made before the failure, as a write that runs out of room mid-way leaves it.
        if (call === "writeFile") await writeFile(args[0] as string, "half");
        return { ok: false, error: full };
      };
    },
  });
}

describe("a whole file replaced", () => {
  for (const call of ["writeFile", "flushFile", "renameFile"] as const) {
    test(`a ${call} that fails leaves the file before whole and nothing beside it, and is told with its own cause`, async () => {
      const path = join(dir, "notes.md");
      await writeFile(path, "The keeper's ledger.\n");
      const error = await hostDisk(failing(call), { flushFolders: true })
        .replace(path, "A new ledger.\n")
        .then(() => undefined, (e: unknown) => e);
      expect(error).toBeInstanceOf(FileError);
      expect(error instanceof FileError ? error.cause : undefined).toMatchObject({ code: "ENOSPC" });
      expect(await readFile(path, "utf8")).toBe("The keeper's ledger.\n");
      expect(await readdir(dir)).toEqual(["notes.md"]);
    });
  }

  test("a file is made with the mode given, and a folder too", async () => {
    const disk = hostDisk(machineEnv({ cwd: dir }), { flushFolders: true });
    await disk.folder(join(dir, "keys"), 0o700);
    await disk.replace(join(dir, "keys", "secret.json"), "{}", 0o600);
    expect((await stat(join(dir, "keys"))).mode & 0o777).toBe(0o700);
    expect((await stat(join(dir, "keys", "secret.json"))).mode & 0o777).toBe(0o600);
    expect(await readdir(join(dir, "keys"))).toEqual(["secret.json"]);
  });
});

describe("a path looked at", () => {
  test("a link at any part is a link, a file is found with its size, and what is not there is nothing", async () => {
    await mkdir(join(dir, "tree", "real"), { recursive: true });
    await writeFile(join(dir, "tree", "real", "a.md"), "abc");
    await symlink(join(dir, "tree", "real"), join(dir, "tree", "linked"));
    await symlink(join(dir, "tree", "real", "a.md"), join(dir, "tree", "real", "b.md"));
    const disk = hostDisk(machineEnv({ cwd: dir }), { flushFolders: true });
    expect(await disk.look(dir, ["tree", "linked", "a.md"])).toEqual({ is: "link" });
    expect(await disk.look(dir, ["tree", "real", "b.md"])).toEqual({ is: "link" });
    expect(await disk.look(dir, ["tree", "real", "a.md"])).toMatchObject({ is: "file", info: { size: 3, kind: "file" } });
    expect(await disk.look(dir, ["tree", "real"])).toEqual({ is: "folder" });
    expect(await disk.look(dir, ["tree", "real", "a.md", "below"])).toEqual({ is: "none" });
    expect(await disk.look(dir, ["tree", "gone", "a.md"])).toEqual({ is: "none" });
  });
});

describe("changes asked in order", () => {
  test("two changes of one file asked back to back, under two spellings of its path or after a door found it, run in the order asked", async () => {
    const disk = hostDisk(machineEnv({ cwd: dir }), { flushFolders: false });
    await mkdir(join(dir, "notes"));
    const ran: string[] = [];
    for (let i = 0; i < 40; i++) {
      const file = join(dir, "notes", `n${i}.md`);
      // A door that finds its file first, taking its own time, holds its place from when it was asked.
      const found = (path: string) => readdir(join(dir, "notes")).then(() => path);
      await Promise.all([
        disk.one(file, async () => void ran.push(`${i} first`)),
        disk.one(join(dir, "notes", "..", "notes", `n${i}.md`), async () => void ran.push(`${i} second`)),
        disk.inOrder(async (place) => place.one(await found(file), async () => void ran.push(`${i} third`))),
        disk.one(file, async () => void ran.push(`${i} fourth`)),
      ]);
    }
    expect(ran).toEqual(Array.from({ length: 40 }, (_, i) => [`${i} first`, `${i} second`, `${i} third`, `${i} fourth`]).flat());
  });

  test("a door that ends without its turn lets the changes asked after it go on", async () => {
    const disk = hostDisk(machineEnv({ cwd: dir }), { flushFolders: false });
    const file = join(dir, "a.md");
    const refused = disk.inOrder(async () => {
      throw new Error("Fixture: refused before its turn.");
    });
    const taken = disk.inOrder(async (place) => {
      await place.turns([file, join(dir, "b.md")]);
      return "two turns taken, none run";
    });
    await expect(refused).rejects.toThrow("Fixture: refused before its turn.");
    expect(await taken).toBe("two turns taken, none run");
    expect(await disk.one(file, async () => "after")).toBe("after");
  });
});

describe("the modes of what is made", () => {
  test("a file written whole is made readable by all and writable by its owner alone, whatever the process's mask lets through", async () => {
    const disk = hostDisk(machineEnv({ cwd: dir }), { flushFolders: false });
    const mask = process.umask(0);
    try {
      await disk.replace(join(dir, "note.md"), "a note\n");
      await writeFile(join(dir, "over.md"), "before\n", { mode: 0o666 });
      await disk.replace(join(dir, "over.md"), "after\n");
      await disk.replace(join(dir, "secret.json"), "{}\n", 0o600);
    } finally {
      process.umask(mask);
    }
    const modes = await Promise.all(["note.md", "over.md", "secret.json"].map(async (name) => ((await stat(join(dir, name))).mode & 0o777).toString(8)));
    expect(modes).toEqual(["644", "644", "600"]);
  });
});
