// PLAN 2.1.1.10 (W1). Zero-DBA local PostgreSQL cluster & external DATABASE_URL manager.
// Uses 0o700 Unix sockets when sun_path fits, falling back cleanly to 127.0.0.1 ephemeral
// loopback for deep test paths without ever writing outside the configured dataDir.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import postgres, { type Sql } from "postgres";
import { resolvePostgresBinaries, type PostgresProgress } from "./binaries.ts";
import { probePgVector, type PgVectorProbeResult } from "./pgvector.ts";
import { pgVectorCompanionSpec, type PgVectorCompanionSpec } from "./pgvector-bundle.ts";

const execFileAsync = promisify(execFile);

export type PostgresConnectionOptions = {
  dataDir?: string;
  databaseUrl?: string;
  pgBinDir?: string;
  pgCacheDir?: string;
  companionSpec?: PgVectorCompanionSpec;
  databaseName?: string;
  maxConnections?: number;
  onProgress?: (progress: PostgresProgress) => void;
};

export type PostgresStorageStatus = {
  mode: "local" | "external";
  status: "starting" | "healthy" | "degraded" | "closed";
  pgVersion?: string;
  transport: "unix-socket" | "tcp";
  socketDir?: string;
  port?: number;
  database: string;
  binSource?: "env" | "system" | "portable";
  phase?: PostgresProgress["phase"];
  message?: string;
};

export type PostgresHandle = {
  readonly mode: "local" | "external";
  readonly connectionUrl: string;
  readonly database: string;
  readonly sql: Sql;
  readonly pgvector: PgVectorProbeResult;
  readonly pgVersion?: string;
  readonly socketDir?: string;
  readonly port?: number;
  status(): PostgresStorageStatus;
  close(): Promise<void>;
};

export function createPostgresPool(connectionUrl: string, options: { max?: number } = {}): Sql {
  const url = new URL(connectionUrl);
  const hostParam = url.searchParams.get("host");
  const isUnixSocket = Boolean(hostParam && hostParam.startsWith("/"));
  const port = url.port ? Number(url.port) : 5432;
  const database = url.pathname.replace(/^\//, "") || "postgres";
  const username = decodeURIComponent(url.username || "rph");
  const password = decodeURIComponent(url.password || "");
  if (isUnixSocket) {
    return postgres({
      host: hostParam!,
      port,
      database,
      username,
      ...(password ? { password } : {}),
      max: options.max ?? 12,
      idle_timeout: 20,
      connect_timeout: 15,
      onnotice: false,
    });
  }
  return postgres(connectionUrl, {
    max: options.max ?? 12,
    idle_timeout: 20,
    connect_timeout: 15,
    onnotice: false,
  });
}

async function pickFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      server.close(err => (err ? reject(err) : resolvePort(port)));
    });
  });
}

async function waitForPostgresReady(
  connectionUrl: string,
  child: ChildProcess,
  stderrTail: () => string,
  timeoutMs = 20_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Local PostgreSQL exited early (code=${child.exitCode} signal=${child.signalCode}): ${stderrTail()}`);
    }
    const probe = createPostgresPool(connectionUrl, { max: 1 });
    try {
      await probe`SELECT 1`;
      return;
    } catch (error) {
      lastError = error;
    } finally {
      await probe.end({ timeout: 1 }).catch(() => {});
    }
    await new Promise(r => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for local PostgreSQL readiness: ${String(lastError)} ${stderrTail()}`);
}

async function stopChildGracefully(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>(resolveExit => {
    child.once("exit", () => resolveExit());
  });
  // PostgreSQL treats SIGINT as Fast Shutdown (clean checkpoint + immediate client disconnect).
  try { child.kill("SIGINT"); } catch { /* already gone */ }
  let fastTimer: ReturnType<typeof setTimeout> | undefined;
  const fastTimeout = new Promise<"timeout">(r => {
    fastTimer = setTimeout(() => r("timeout"), 5000);
    fastTimer.unref?.();
  });
  const first = await Promise.race([exited, fastTimeout]);
  if (fastTimer) clearTimeout(fastTimer);
  if (first === "timeout") {
    try { child.kill("SIGQUIT"); } catch { /* ignore */ }
    let hardTimer: ReturnType<typeof setTimeout> | undefined;
    const hardTimeout = new Promise<"timeout">(r => {
      hardTimer = setTimeout(() => r("timeout"), 2000);
      hardTimer.unref?.();
    });
    const second = await Promise.race([exited, hardTimeout]);
    if (hardTimer) clearTimeout(hardTimer);
    if (second === "timeout") {
      try { child.kill("SIGKILL"); } catch { /* ignore */ }
      await exited.catch(() => {});
    }
  }
  child.stderr?.destroy();
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function isMatchingPostgresProcess(pid: number, pgData: string): Promise<boolean> {
  if (!isProcessAlive(pid)) return false;
  if (process.platform === "win32") return false;
  try {
    const { stdout } = await execFileAsync("ps", ["-p", String(pid), "-o", "command="], { timeout: 2000 });
    const cmd = stdout.trim();
    if (!cmd) return false;
    const isPostgresBin = /(?:^|\/)(?:postgres|postmaster)(?:\s|$)/.test(cmd);
    return isPostgresBin && cmd.includes(pgData);
  } catch {
    return false;
  }
}

async function cleanStalePostmasterPid(pgData: string): Promise<void> {
  const pidFile = join(pgData, "postmaster.pid");
  if (!existsSync(pidFile)) return;
  const text = await readFile(pidFile, "utf8").catch(() => "");
  const pid = Number(text.split(/\r?\n/)[0]?.trim());
  if (await isMatchingPostgresProcess(pid, pgData)) {
    // An orphaned postgres cluster still owns this exact pgData directory; fast-stop it cleanly first.
    try { process.kill(pid, "SIGINT"); } catch { /* ignore */ }
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline && isProcessAlive(pid)) {
      await new Promise(r => setTimeout(r, 80));
    }
    if (await isMatchingPostgresProcess(pid, pgData)) {
      try { process.kill(pid, "SIGKILL"); } catch { /* ignore */ }
    }
  }
  await rm(pidFile, { force: true }).catch(() => {});
}

export async function ensurePostgresConnection(options: PostgresConnectionOptions = {}): Promise<PostgresHandle> {
  const database = options.databaseName ?? "rph";
  const externalUrl = options.databaseUrl ?? process.env.RPH_DATABASE_URL ?? process.env.DATABASE_URL;
  let currentPhase: PostgresProgress["phase"] = "resolving";
  let currentMessage = "Connecting to PostgreSQL…";
  const report = (progress: PostgresProgress) => {
    currentPhase = progress.phase;
    currentMessage = progress.message;
    options.onProgress?.(progress);
  };

  if (externalUrl) {
    report({ phase: "starting", message: "Connecting to PostgreSQL server…" });
    const sql = createPostgresPool(externalUrl, { max: options.maxConnections ?? 16 });
    let closed = false;
    try {
      const [row] = await sql<{ server_version: string }[]>`SHOW server_version`;
      const pgVersion = row?.server_version;
      const pgvector = await probePgVector(sql);
      report({ phase: "ready", message: "External PostgreSQL connected." });
      const parsed = new URL(externalUrl);
      const socketDir = parsed.searchParams.get("host")?.startsWith("/") ? parsed.searchParams.get("host")! : undefined;
      return {
        mode: "external",
        connectionUrl: externalUrl,
        database: parsed.pathname.replace(/^\//, "") || database,
        sql,
        pgvector,
        pgVersion,
        socketDir,
        port: parsed.port ? Number(parsed.port) : 5432,
        status: () => ({
          mode: "external",
          status: closed ? "closed" : "healthy",
          pgVersion,
          transport: socketDir ? "unix-socket" : "tcp",
          ...(socketDir ? { socketDir } : {}),
          port: parsed.port ? Number(parsed.port) : 5432,
          database: parsed.pathname.replace(/^\//, "") || database,
          phase: currentPhase,
          message: currentMessage,
        }),
        async close() {
          if (closed) return;
          closed = true;
          await sql.end({ timeout: 5 });
        },
      };
    } catch (error) {
      report({ phase: "error", message: error instanceof Error ? error.message : String(error) });
      await sql.end({ timeout: 2 }).catch(() => {});
      throw error;
    }
  }

  if (!options.dataDir) {
    throw new Error("ensurePostgresConnection requires dataDir when DATABASE_URL is not set");
  }

  const pgRoot = resolve(options.dataDir, "pg");
  const pgData = join(pgRoot, "data");
  const versionFile = join(pgData, "PG_VERSION");
  const bins = await resolvePostgresBinaries({
    clusterMajor: existsSync(versionFile) ? Number(await readFile(versionFile, "utf8")) : undefined,
    pgBinDir: options.pgBinDir,
    cacheDir: options.pgCacheDir,
    companionSpec: options.companionSpec,
    onProgress: report,
  });

  const pgRun = join(pgRoot, "run");
  await mkdir(pgRoot, { recursive: true, mode: 0o700 });
  await mkdir(pgRun, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") {
    await chmod(pgRoot, 0o700).catch(() => {});
    await chmod(pgRun, 0o700).catch(() => {});
  }

  if (!existsSync(join(pgData, "PG_VERSION"))) {
    report({ phase: "initializing", message: "Initializing local PostgreSQL database…" });
    await rm(pgData, { recursive: true, force: true });
    await mkdir(pgData, { recursive: true, mode: 0o700 });
    if (process.platform !== "win32") await chmod(pgData, 0o700).catch(() => {});
    await execFileAsync(
      bins.initdb,
      ["-D", pgData, "--encoding=UTF8", "--locale=C", "--auth=trust", "--username=rph", "--no-instructions"],
      {
        timeout: 60_000,
        env: { ...process.env, LC_ALL: "C", LANG: "C" },
      },
    );
  } else {
    await cleanStalePostmasterPid(pgData);
  }

  // Unix domain socket sun_path is capped at 104 bytes on macOS / 108 on Linux.
  const socketProbePath = join(pgRun, ".s.PGSQL.5432");
  const useUnixSocket = process.platform !== "win32" && Buffer.byteLength(socketProbePath, "utf8") <= 96;
  const port = useUnixSocket ? 5432 : await pickFreePort();

  report({ phase: "starting", message: "Starting local PostgreSQL…" });
  const pgArgs = [
    "-D", pgData,
    "-p", String(port),
    "-c", "shared_buffers=32MB",
    "-c", "max_connections=100",
    "-c", "fsync=on",
    "-c", "synchronous_commit=on",
    "-c", "log_min_messages=warning",
  ];
  if (useUnixSocket) {
    pgArgs.push("-h", "", "-k", pgRun);
  } else {
    pgArgs.push("-h", "127.0.0.1", "-k", "");
  }

  const stderrLines: string[] = [];
  const child = spawn(bins.postgres, pgArgs, {
    stdio: ["ignore", "ignore", "pipe"],
    env: { ...process.env, LC_ALL: "C", LANG: "C" },
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderrLines.push(chunk.toString("utf8"));
    if (stderrLines.length > 20) stderrLines.shift();
  });

  const adminUrl = useUnixSocket
    ? `postgres://rph@localhost:${port}/postgres?host=${encodeURIComponent(pgRun)}`
    : `postgres://rph@127.0.0.1:${port}/postgres`;
  const connectionUrl = useUnixSocket
    ? `postgres://rph@localhost:${port}/${encodeURIComponent(database)}?host=${encodeURIComponent(pgRun)}`
    : `postgres://rph@127.0.0.1:${port}/${encodeURIComponent(database)}`;

  let sql: Sql | undefined;
  let closed = false;
  try {
    await waitForPostgresReady(adminUrl, child, () => stderrLines.join("").trim());
    const admin = createPostgresPool(adminUrl, { max: 1 });
    try {
      const existing = await admin<{ datname: string }[]>`SELECT datname FROM pg_database WHERE datname = ${database}`;
      if (existing.length === 0) {
        const safeDb = database.replaceAll('"', '""');
        await admin.unsafe(`CREATE DATABASE "${safeDb}" OWNER "rph"`);
      }
    } finally {
      await admin.end({ timeout: 2 }).catch(() => {});
    }

    sql = createPostgresPool(connectionUrl, { max: options.maxConnections ?? 16 });
    const [row] = await sql<{ server_version: string }[]>`SHOW server_version`;
    const pgVersion = row?.server_version ?? bins.version;
    const managed = bins.source !== "env";
    const pgvector = await probePgVector(sql, managed);
    if (bins.source === "portable" && pgVectorCompanionSpec(options) && !pgvector.halfvecSupported)
      throw new Error(`Portable pgvector probe failed: ${pgvector.reason ?? pgvector.version ?? "unsupported"}`);
    await writeFile(
      join(pgRoot, "connection.json"),
      JSON.stringify({ mode: "local", connectionUrl, transport: useUnixSocket ? "unix-socket" : "tcp", port, pgVersion }),
      { mode: 0o600 },
    );
    report({ phase: "ready", message: pgvector.halfvecSupported ? "Local PostgreSQL is healthy." :
      `Local PostgreSQL connected without halfvec: ${pgvector.reason ?? pgvector.version ?? "unsupported"}` });

    const close = async () => {
      if (closed) return;
      closed = true;
      try {
        await sql?.end({ timeout: 5 });
      } finally {
        await stopChildGracefully(child);
        await rm(join(pgRoot, "connection.json"), { force: true }).catch(() => {});
      }
    };

    return {
      mode: "local",
      connectionUrl,
      database,
      sql,
      pgvector,
      pgVersion,
      ...(useUnixSocket ? { socketDir: pgRun } : {}),
      port,
      status: () => ({
        mode: "local",
        status: closed ? "closed" : child.exitCode === null && child.signalCode === null ? "healthy" : "degraded",
        pgVersion,
        transport: useUnixSocket ? "unix-socket" : "tcp",
        ...(useUnixSocket ? { socketDir: pgRun } : {}),
        port,
        database,
        binSource: bins.source,
        phase: currentPhase,
        message: currentMessage,
      }),
      close,
    };
  } catch (error) {
    report({ phase: "error", message: error instanceof Error ? error.message : String(error) });
    await sql?.end({ timeout: 2 }).catch(() => {});
    await stopChildGracefully(child);
    throw error;
  }
}
