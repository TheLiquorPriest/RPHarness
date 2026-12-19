// CONTRACT-SPEC §7.2. Invented cluster and login. Only the disposable PG17
// installation below ever gets a new library, control file, or database.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import {
  defaultPgCacheDir, ensurePostgresConnection, installPgVectorCompanion, pgVectorDirectorySha256,
  PGVECTOR_PLATFORMS, PORTABLE_PGVECTOR_VERSION, probePgVector, type PostgresHandle,
} from "../../src/daemon/postgres/index.ts";
import { resolvePortablePostgres } from "../../src/daemon/postgres/binaries.ts";
import { enabledPgVector } from "../../src/daemon/postgres/pgvector.ts";
import { pgVectorCompanionSpec } from "../../src/daemon/postgres/pgvector-bundle.ts";

const exec = promisify(execFile);
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

test("the installed version and the halfvec catalog row are both required", () => {
  assert.equal(PORTABLE_PGVECTOR_VERSION, "0.8.0");
  for (const version of ["0.6.0", "0.7.9", "0.8.0-rc.1", "invalid"]) {
    assert.deepEqual(enabledPgVector(version, true), { available: true, enabled: true, version, halfvecSupported: false });
  }
  for (const version of ["0.8.0", "0.10.1", "1.0.0"]) {
    assert.equal(enabledPgVector(version, true).halfvecSupported, true);
    assert.equal(enabledPgVector(version, false).halfvecSupported, false);
  }
});

test("PG17 platform mirrors require pins and an unreachable companion leaves the tree intact", async () => {
  const root = await mkdtemp(join(tmpdir(), "pgvector-mirror-"));
  const names = ["RPH_PGVECTOR_ARCHIVE", "RPH_PGVECTOR_DIR", "RPH_PGVECTOR_BASE_URL", "RPH_PGVECTOR_SHA256"];
  const env = new Map(names.map(name => [name, process.env[name]]));
  try {
    delete process.env.RPH_PGVECTOR_ARCHIVE;
    delete process.env.RPH_PGVECTOR_DIR;
    process.env.RPH_PGVECTOR_BASE_URL = "http://127.0.0.1:1/";
    delete process.env.RPH_PGVECTOR_SHA256;
    const unpinned = await installPgVectorCompanion(root);
    assert.ok(!unpinned.installed && /SHA-256/.test(unpinned.reason));
    const expectedSha256 = "a".repeat(64);
    process.env.RPH_PGVECTOR_SHA256 = expectedSha256;
    const platforms = ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"] as const;
    assert.deepEqual(Object.keys(PGVECTOR_PLATFORMS).sort(), platforms);
    for (const platform of platforms) {
      assert.deepEqual(pgVectorCompanionSpec({ platform }), {
        url: "http://127.0.0.1:1/pgvector-0.8.0-pg17-" + platform + ".tar.gz", expectedSha256,
      });
    }
    const offline = await installPgVectorCompanion(root);
    assert.ok(!offline.installed && offline.reason);
    process.env.RPH_PGVECTOR_BASE_URL = "";
    assert.deepEqual(await installPgVectorCompanion(root), { installed: false, reason: "companion_not_configured" });
    assert.deepEqual(await readdir(root), []);
  } finally {
    for (const [name, value] of env) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(root, { recursive: true, force: true });
  }
});

test("verified companion archives and directories install atomically in both portable layouts", async () => {
  const root = await mkdtemp(join(tmpdir(), "pgvector-files-"));
  try {
    const directory = join(root, "package");
    const lib = join(directory, "lib/postgresql");
    const share = join(directory, "share/postgresql/extension");
    const target = join(root, "pg");
    const archive = join(root, "companion.tar.gz");
    await mkdir(lib, { recursive: true });
    await mkdir(share, { recursive: true });
    await mkdir(target);
    // Invented binary bytes for file integrity tests only. The cluster test loads native code.
    const bytes = Buffer.from([0, 1, 128, 255]);
    await writeFile(join(lib, "vector.so"), bytes);
    await writeFile(join(share, "vector.control"), "default_version = '0.8.0'\n");
    await writeFile(join(share, "vector--0.8.0.sql"), "CREATE TYPE vector AS (x float);");
    await writeFile(join(share, "vector--0.7.4--0.8.0.sql"), "ALTER TYPE vector ADD ATTRIBUTE y float;");
    await exec("tar", ["-czf", archive, "-C", directory, "lib", "share"]);
    const expectedSha256 = sha256(await readFile(archive));
    const install = () => installPgVectorCompanion(target, { platform: "linux-x64", companionSpec: { archive, expectedSha256 } });
    assert.deepEqual(await install(), { installed: true, version: "0.8.0" });
    assert.deepEqual(await readFile(join(target, "lib/vector.so")), bytes);
    for (const file of await readdir(share)) {
      assert.deepEqual(await readFile(join(target, "share/extension", file)), await readFile(join(share, file)));
    }
    const original = await pgVectorDirectorySha256(target, "linux-x64");
    assert.equal(original, await pgVectorDirectorySha256(directory, "linux-x64"));
    // A second process can start from the verified files with the mirror offline.
    const cached = await installPgVectorCompanion(target, {
      platform: "linux-x64", companionSpec: { url: "http://127.0.0.1:1/", expectedSha256 },
    });
    assert.deepEqual(cached, { installed: true, version: "0.8.0" });
    await writeFile(archive, "tampered");
    const rejected = await install();
    assert.ok(!rejected.installed && /SHA-256 mismatch/.test(rejected.reason));
    assert.equal(await pgVectorDirectorySha256(target, "linux-x64"), original);
    assert.deepEqual((await readdir(target)).sort(), [".pgvector.sha256", "lib", "share"]);

    const nested = join(root, "nested");
    const library = join(nested, "lib/postgresql/vector.so");
    const control = join(nested, "share/postgresql/extension/vector.control");
    await mkdir(dirname(library), { recursive: true });
    await writeFile(library, "previous");
    await mkdir(control, { recursive: true }); // Fail after replacing the library and scripts.
    const fromDir = () => installPgVectorCompanion(nested, {
      platform: "linux-x64", companionSpec: { directory, expectedSha256: original },
    });
    assert.equal((await fromDir()).installed, false);
    assert.equal(await readFile(library, "utf8"), "previous");
    assert.deepEqual(await readdir(dirname(control)), ["vector.control"]);
    await rm(control, { recursive: true });
    assert.deepEqual(await fromDir(), { installed: true, version: "0.8.0" });
    assert.equal(await pgVectorDirectorySha256(nested, "linux-x64"), original);
    await writeFile(join(lib, "vector.so"), "changed");
    const changed = await fromDir();
    assert.ok(!changed.installed && /SHA-256 mismatch/.test(changed.reason));
    assert.deepEqual(await readFile(library), bytes);
    await writeFile(join(share, "vector.control"), "default_version = '0.6.0'\n");
    const old = await installPgVectorCompanion(nested, {
      platform: "linux-x64", companionSpec: { directory, expectedSha256: await pgVectorDirectorySha256(directory, "linux-x64") },
    });
    assert.ok(!old.installed && /0\.8\.0/.test(old.reason));
    assert.deepEqual(await readFile(library), bytes);
  } finally { await rm(root, { recursive: true, force: true }); }
});

async function closeCluster(pg: PostgresHandle, dataDir: string) {
  let pid: number;
  try {
    pid = Number((await readFile(join(dataDir, "pg/data/postmaster.pid"), "utf8")).split("\n")[0]);
    assert.ok(pid > 1);
  } finally { await pg.close(); }
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
}

// Intel macOS has no published Homebrew PG17 bottle for 0.8.7. When a mirror
// isn't configured, build the real upstream extension for this test alone.
async function macFixture(root: string, cached: string) {
  const response = await fetch("https://codeload.github.com/pgvector/pgvector/tar.gz/refs/tags/v0.8.7", {
    signal: AbortSignal.timeout(15_000),
  });
  assert.ok(response.ok);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(sha256(bytes), "cac0b10c360f05b2d521200105ba3697e773d4cd3731f5a915a7e37ebe0bea85");
  const source = join(root, "source.tar.gz");
  await writeFile(source, bytes);
  await exec("tar", ["-xzf", source, "-C", root]);
  const directory = join(root, "pgvector-0.8.7");
  const units = (await readdir(join(directory, "src"))).filter(f => f.endsWith(".c")).map(f => join("src", f));
  await exec("cc", ["-arch", process.arch === "arm64" ? "arm64" : "x86_64", "-bundle", "-undefined", "dynamic_lookup",
    "-I" + join(cached, "include/server"), "-I" + join(cached, "include/internal"), "-fPIC", "-o", "vector.dylib", ...units],
    { cwd: directory });
  await copyFile(join(directory, "sql/vector.sql"), join(directory, "vector--0.8.7.sql"));
  return { directory, expectedSha256: await pgVectorDirectorySha256(directory) };
}

test("portable PostgreSQL 17.12 boots without vector, survives denied DDL and uses a real halfvec after installation",
  { timeout: 90_000 }, async () => {
    const root = await mkdtemp(join(tmpdir(), "pgvector-pg-"));
    try {
      const cached = dirname((await resolvePortablePostgres(defaultPgCacheDir())).binDir);
      const pgRoot = join(root, "portable");
      for (const dir of ["bin", "lib", "share"]) {
        await cp(join(cached, dir), join(pgRoot, dir), {
          recursive: true,
          filter: file => !/^(?:vector[.-]|bitcode$|pgxs$)/.test(basename(file)),
        });
      }
      const options = { pgBinDir: join(pgRoot, "bin"), dataDir: root, databaseUrl: "" };
      const pg = await ensurePostgresConnection(options);
      let version: string;
      try {
        assert.match(pg.pgVersion!, /^17\.12\b/);
        assert.deepEqual(pg.pgvector, {
          available: false, enabled: false, halfvecSupported: false, reason: "extension_not_installed",
        });
        let companionSpec = pgVectorCompanionSpec();
        if (existsSync(join(cached, "share/extension/vector.control"))) {
          companionSpec = { directory: cached, expectedSha256: await pgVectorDirectorySha256(cached) };
        } else if (!companionSpec && process.platform === "darwin") {
          companionSpec = await macFixture(root, cached);
        }
        const result = await installPgVectorCompanion(pgRoot, { companionSpec });
        assert.ok(result.installed, JSON.stringify(result));
        version = result.version;
        await pg.sql`CREATE ROLE restricted LOGIN NOSUPERUSER`;
        const url = new URL(pg.connectionUrl);
        url.username = "restricted";
        const external = await ensurePostgresConnection({ databaseUrl: url.href, maxConnections: 1 });
        try {
          const denied = { available: true, enabled: false, version, halfvecSupported: false, reason: "42501" };
          assert.deepEqual(external.pgvector, denied);
          assert.equal(external.pgVersion, pg.pgVersion);
          assert.equal(external.status().status, "healthy");
          await external.sql.begin(async tx => {
            await tx`CREATE TEMP TABLE preserved AS SELECT 42 AS value`;
            assert.deepEqual(await probePgVector(tx), denied);
            assert.equal((await tx`SELECT value FROM preserved`)[0].value, 42);
          });
          assert.equal((await external.sql`SELECT value FROM preserved`)[0].value, 42);
        } finally { await external.close(); }
      } finally { await closeCluster(pg, root); }

      const enabled = await ensurePostgresConnection(options);
      try {
        assert.deepEqual(enabled.pgvector, { available: true, enabled: true, version, halfvecSupported: true });
        assert.deepEqual(await probePgVector(enabled.sql), enabled.pgvector);
        assert.equal((await enabled.sql`SELECT vector_dims('[1,2,3]'::halfvec) AS dims`)[0].dims, 3);
        await enabled.sql`ALTER EXTENSION vector DROP TYPE halfvec`;
        assert.equal((await probePgVector(enabled.sql)).halfvecSupported, false);
      } finally { await closeCluster(enabled, root); }
    } finally { await rm(root, { recursive: true, force: true }); }
  });
