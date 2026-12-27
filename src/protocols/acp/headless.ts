// CONTRACT §11.5. The official CLI owns OAuth. Pi has no login or quota
// API for this profile. Never retain or forward a child diagnostic.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { stripVTControlCharacters } from "node:util";
import { reapGroup } from "../mcp-client/process-group.ts";
import { object } from "../rpc.ts";
import { buildAcpIsolatedEnv, ensureAcpIsolatedDirs, type AcpIsolatedDirs } from "./isolation.ts";

export interface AcpHeadlessOptions {
  connectionId: string;
  rootDir: string;
  binaryPath?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}
export interface AcpHeadlessLogin {
  loginId: string;
  authorizationUrl: string;
  authUrl: string;
  isolatedProfilePath: string;
  expiresAt: number;
}
export interface AcpAuthStatus {
  signedIn: boolean;
  accountLabel?: string;
  isolatedProfilePath: string;
}
export interface AcpQuotaWindow {
  label: string;
  remainingPercent?: number;
  resetsAt?: string;
  summary: string;
}
export interface AcpQuotaUsage { windows: AcpQuotaWindow[] }

function command(options: AcpHeadlessOptions, dirs: AcpIsolatedDirs, args: string[], timeoutMs: number,
  progress?: (text: string) => void) {
  if (process.platform === "win32") throw new Error("acp_posix_required");
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2 ** 31 - 1)
    throw new Error("acp_invalid_timeout");
  options.signal?.throwIfAborted();
  const child = spawn(options.binaryPath ?? "agy", args, {
    cwd: dirs.baseDir, env: buildAcpIsolatedEnv(dirs), stdio: "pipe", detached: true,
  });
  const exit = Promise.withResolvers<number | null>();
  let failure: string | undefined;
  let stopping: Promise<void> | undefined;
  let stdout = "", stderr = "";
  function stop(reason: string) {
    failure ??= reason;
    child.stdin.destroy();
    if (child.pid) stopping ??= reapGroup(child.pid).catch(() => {
      failure = "acp_reap_failed";
      child.kill("SIGKILL");
    });
  }
  const abort = () => stop("acp_command_cancelled");
  const ioError = () => stop("acp_command_failed");
  const timer = setTimeout(() => stop("acp_command_timeout"), timeoutMs);
  timer.unref();
  options.signal?.addEventListener("abort", abort, { once: true });
  child.once("error", () => { failure = "acp_command_failed"; exit.resolve(null); });
  child.once("close", code => exit.resolve(code));
  child.stdin.on("error", ioError);
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("error", ioError);
    stream.setEncoding("utf8").on("data", (chunk: string) => {
      if (failure) return;
      if (stdout.length + stderr.length + chunk.length > 1024 * 1024) return stop("acp_command_overflow");
      if (stream === child.stdout) stdout += chunk;
      else stderr += chunk;
      progress?.(stripVTControlCharacters(stream === child.stdout ? stdout : stderr));
    });
  }
  if (!progress) child.stdin.end();
  const done = exit.promise.then(async code => {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", abort);
    await stopping;
    if (failure || code === null) throw new Error(failure ?? "acp_command_failed");
    return { code, stdout: progress ? "" : stripVTControlCharacters(stdout),
      stderr: progress ? "" : stripVTControlCharacters(stderr) };
  });
  return { done, stop, submit(code: string) { child.stdin.end(code + "\n"); } };
}

type PendingLogin = { options: AcpHeadlessOptions; process: ReturnType<typeof command>; expiresAt: number };
const pending = new Map<string, PendingLogin>();

export async function startAcpHeadlessLogin(input: AcpHeadlessOptions & { ttlMs?: number }): Promise<AcpHeadlessLogin> {
  const options = { ...input };
  const dirs = await ensureAcpIsolatedDirs(options.rootDir, options.connectionId);
  const loginId = randomUUID();
  const ttlMs = input.ttlMs ?? 10 * 60_000;
  const expiresAt = Date.now() + ttlMs;
  const url = Promise.withResolvers<string>();
  const child = command(options, dirs, ["login", "--no-browser"], ttlMs, text => {
    // Wait for a delimiter. A chunk can end halfway through the URL.
    const match = text.match(/https:\/\/[^\s<>"']+(?=[\s<>"'])/);
    if (!match || !URL.canParse(match[0])) return;
    const candidate = new URL(match[0]);
    if (!candidate.username && !candidate.password &&
        (candidate.searchParams.has("client_id") || candidate.searchParams.has("redirect_uri")))
      url.resolve(match[0]);
  });
  pending.set(loginId, { options, process: child, expiresAt });
  void child.done.then(() => {
    pending.delete(loginId);
    url.reject(new Error("acp_login_ended"));
  }, error => {
    pending.delete(loginId);
    url.reject(error);
  });
  const authorizationUrl = await url.promise;
  return { loginId, authorizationUrl, authUrl: authorizationUrl, isolatedProfilePath: dirs.appDataDir, expiresAt };
}

export async function cancelAcpHeadlessLogin(loginId: string) {
  const flow = pending.get(loginId);
  if (!flow) return;
  pending.delete(loginId);
  flow.process.stop("acp_login_cancelled");
  try { await flow.process.done; }
  catch (error) { if (!(error instanceof Error && error.message === "acp_login_cancelled")) throw error; }
}

export async function completeAcpHeadlessLogin({ loginId, authCode }: { loginId: string; authCode: string }) {
  const flow = pending.get(loginId);
  if (!flow || flow.expiresAt <= Date.now()) throw new Error("acp_login_expired");
  if (!authCode.trim() || /[\r\n\0]/.test(authCode)) throw new Error("acp_invalid_code");
  pending.delete(loginId);
  flow.process.submit(authCode.trim());
  if ((await flow.process.done).code !== 0) throw new Error("acp_login_failed");
  const status = await readAcpAuthStatus(flow.options);
  if (!status.signedIn) throw new Error("acp_login_failed");
  return status;
}

export async function readAcpAuthStatus(options: AcpHeadlessOptions): Promise<AcpAuthStatus> {
  const dirs = await ensureAcpIsolatedDirs(options.rootDir, options.connectionId);
  const { code, stdout, stderr } = await command(options, dirs, ["login", "--status"], options.timeoutMs ?? 30_000).done;
  if (code !== 0 && code !== 1) throw new Error("acp_status_failed");
  const accountLabel = code === 0 && (stdout + "\n" + stderr).match(/[\w.+-]+@[\w.-]+\.[a-z]+/i)?.[0];
  return { signedIn: code === 0, ...(accountLabel && { accountLabel }), isolatedProfilePath: dirs.appDataDir };
}

function quota(data: unknown): AcpQuotaUsage {
  if (!object(data)) throw new Error("acp_usage_invalid");
  const windows: AcpQuotaWindow[] = [];
  const groups = object(data.command) && object(data.command.data) && data.command.data.groups;
  if (Array.isArray(groups)) for (const group of groups) {
    if (!object(group) || !Array.isArray(group.buckets)) continue;
    for (const bucket of group.buckets) {
      if (!object(bucket)) continue;
      const label = [...new Set([bucket.name ?? group.name, bucket.window]
        .filter((item): item is string => typeof item === "string" && !!item))].join(" · ");
      if (!label) continue;
      const { remaining_fraction: fraction, reset_time: reset, description } = bucket;
      const percent = typeof fraction === "number" && fraction >= 0 && fraction <= 1
        ? Math.round(fraction * 10_000) / 100 : undefined;
      windows.push({ label, ...(percent !== undefined && { remainingPercent: percent }),
        ...(typeof reset === "string" && reset && { resetsAt: reset }),
        summary: typeof description === "string" && description ? description :
          [label, percent !== undefined ? percent + "%" : undefined, reset].filter(Boolean).join(" · ") });
    }
  }
  if (!windows.length) for (const line of Array.isArray(data.response) ? data.response : [data.response]) {
    if (typeof line !== "string") continue;
    for (const summary of line.split(/\r?\n/)) {
      const match = /^(.+?)\s*[:|]?\s*(\d+(?:\.\d+)?)%/.exec(summary.trim());
      if (match) windows.push({ label: match[1].trim(), remainingPercent: Number(match[2]), summary });
    }
  }
  if (!windows.length) throw new Error("acp_usage_invalid");
  return { windows };
}

export async function readAcpQuotaUsage(options: AcpHeadlessOptions): Promise<AcpQuotaUsage> {
  const dirs = await ensureAcpIsolatedDirs(options.rootDir, options.connectionId);
  const { code, stdout } = await command(options, dirs, ["usage", "--json"], options.timeoutMs ?? 30_000).done;
  if (code !== 0) throw new Error("acp_usage_failed");
  let data: unknown;
  try { data = JSON.parse(stdout); }
  catch { throw new Error("acp_usage_invalid"); }
  return quota(data);
}
