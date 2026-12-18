import { constants } from "node:fs";
import { chmod, lstat, mkdir, open, readdir, realpath, rename, rm, rmdir, unlink } from "node:fs/promises";
import { randomBytes, randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { EntityIdSchema } from "@better-me/opportunities";
import { CareerWebSearchConfigSchema, type CareerWebSearchConfig } from "@better-me/source-adapters";
import { createJobApplication } from "./application.js";
import { createJobHttpServer, type JobHttpOptions } from "./http.js";
import { openJobRepository, type JobRepository } from "./repository.js";
import { OfficeGeocoderConfigSchema, type OfficeGeocoderConfig } from "./office-address-provider.js";
import { configuredApplicationOptions } from "./configured-application.js";
import { startJobApplicationRuntime } from "./application-runtime.js";
import { isValidProxySetting } from "./proxy.js";

export class LocalJobServiceError extends Error {
  constructor(public readonly code: "invalid-config" | "data-directory-unavailable" | "data-directory-busy" | "invalid-lock" | "lock-ownership-changed" | "invalid-token" | "startup-failed" | "shutdown-failed", message: string) {
    super(message);
    this.name = "LocalJobServiceError";
  }
}
export type JobServiceDnsMode = "system" | "auto" | "google-doh";
export type JobServiceConfig = {
  dataDirectory: string;
  host?: "127.0.0.1" | "::1";
  port?: number;
  allowedOrigins: readonly string[];
  /** Missing on local installations. An empty array explicitly revokes all hosted boards. */
  hostedSourceIds?: readonly string[];
  dns?: JobServiceDnsMode;
  proxy?: string;
  careerSearch?: CareerWebSearchConfig;
  employerSignals?: "bing-rss";
  officeGeocoder?: OfficeGeocoderConfig;
};
type OptionalProviders = "hostedSourceIds" | "careerSearch" | "officeGeocoder" | "proxy" | "employerSignals";
export type ValidatedJobServiceConfig = Required<Omit<JobServiceConfig, OptionalProviders>> & Pick<JobServiceConfig, OptionalProviders>;
export function validateJobServiceConfig(config: JobServiceConfig): ValidatedJobServiceConfig {
  if (typeof config.dataDirectory !== "string" || !isAbsolute(config.dataDirectory) || config.dataDirectory.includes("\0")) throw new LocalJobServiceError("invalid-config", "Choose an explicit absolute data directory.");
  const host = config.host ?? "127.0.0.1";
  const port = config.port ?? 5178;
  const dns = config.dns ?? "system";
  if (config.proxy !== undefined && !isValidProxySetting(config.proxy)) throw new LocalJobServiceError("invalid-config", "Invalid proxy configuration. Choose auto, direct, or an HTTP(S) proxy URL.");
  if (config.hostedSourceIds !== undefined && (!Array.isArray(config.hostedSourceIds) || config.hostedSourceIds.length > 100
    || !config.hostedSourceIds.every(id => EntityIdSchema.safeParse(id).success))) {
    throw new LocalJobServiceError("invalid-config", "Invalid hosted job board allowlist.");
  }
  const careerSearch = config.careerSearch === undefined ? undefined : CareerWebSearchConfigSchema.safeParse(config.careerSearch);
  if (config.employerSignals !== undefined && config.employerSignals !== "bing-rss") throw new LocalJobServiceError("invalid-config", "Unsupported interactive employer search provider.");
  if (careerSearch && !careerSearch.success) throw new LocalJobServiceError("invalid-config", "Invalid career search configuration. Choose a supported provider and its permitted endpoint options.");
  const officeGeocoder = config.officeGeocoder === undefined ? undefined : OfficeGeocoderConfigSchema.safeParse(config.officeGeocoder);
  if (officeGeocoder && !officeGeocoder.success) throw new LocalJobServiceError("invalid-config", "Office geocoding supports nominatim or amap only.");
  if (!["127.0.0.1", "::1"].includes(host) || !Number.isInteger(port) || port < 0 || port > 65535 || !["system", "auto", "google-doh"].includes(dns)) throw new LocalJobServiceError("invalid-config", "Invalid loopback listener or DNS configuration.");
  if (!Array.isArray(config.allowedOrigins) || config.allowedOrigins.length === 0) throw new LocalJobServiceError("invalid-config", "Configure at least one exact UI origin.");
  for (const origin of config.allowedOrigins) {
    try {
      const parsed = new URL(origin);
      if (!["http:", "https:"].includes(parsed.protocol) || parsed.origin !== origin || parsed.username || parsed.password || parsed.hostname.includes("*")) throw new Error();
    } catch { throw new LocalJobServiceError("invalid-config", "UI origins must be exact HTTP(S) origins without a path or wildcard."); }
  }
  return { dataDirectory: resolve(config.dataDirectory), host, port, allowedOrigins: [...new Set(config.allowedOrigins)], dns,
    ...(config.hostedSourceIds ? { hostedSourceIds: [...new Set(config.hostedSourceIds)] } : {}),
    ...(config.employerSignals ? { employerSignals: config.employerSignals } : {}),
    ...(config.proxy !== undefined ? { proxy: config.proxy } : {}), ...(careerSearch?.success ? { careerSearch: careerSearch.data } : {}), ...(officeGeocoder?.success ? { officeGeocoder: officeGeocoder.data } : {}) };
}

const LOCK_NAME = ".job-service.lock";
const TOKEN_NAME = "service.token";
type LockOwner = { schemaVersion: 1; pid: number; owner: string; hostname: string; createdAt: string };
function filesystemCode(error: unknown): string | undefined { return error && typeof error === "object" && "code" in error ? String(error.code) : undefined; }
function busy(): LocalJobServiceError { return new LocalJobServiceError("data-directory-busy", "This data directory has an active or unverified service owner. No process was stopped."); }
function isProcessAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return filesystemCode(error) !== "ESRCH"; }
}
async function readOwner(lockPath: string): Promise<LockOwner> {
  try {
    const directory = await lstat(lockPath);
    if (!directory.isDirectory() || directory.isSymbolicLink()) throw new Error();
    const metadata = await lstat(join(lockPath, "owner.json"));
    if (!metadata.isFile() || metadata.isSymbolicLink()) throw new Error();
    const handle = await open(join(lockPath, "owner.json"), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > 2048) throw new Error();
      const value: unknown = JSON.parse(await handle.readFile("utf8"));
      if (!value || typeof value !== "object") throw new Error();
      const owner = value as Record<string, unknown>;
      if (owner.schemaVersion !== 1 || typeof owner.pid !== "number" || !Number.isSafeInteger(owner.pid) || owner.pid < 1 || typeof owner.owner !== "string" || !/^[a-f0-9-]{36}$/.test(owner.owner) || typeof owner.hostname !== "string" || !owner.hostname || typeof owner.createdAt !== "string" || !Number.isFinite(Date.parse(owner.createdAt))) throw new Error();
      return owner as LockOwner;
    } finally { await handle.close(); }
  } catch { throw new LocalJobServiceError("invalid-lock", "The existing service lock cannot be verified. Preserve it for inspection."); }
}
function sameOwner(left: LockOwner, right: LockOwner): boolean {
  return left.owner === right.owner && left.pid === right.pid && left.hostname === right.hostname && left.createdAt === right.createdAt;
}
async function writeOwner(lockPath: string, owner: LockOwner): Promise<void> {
  const handle = await open(join(lockPath, "owner.json"), "wx", 0o600);
  try { await handle.writeFile(`${JSON.stringify(owner)}\n`, "utf8"); await handle.sync(); }
  finally { await handle.close(); }
}
async function pruneStaleLocks(lockDirectory: string): Promise<void> {
  try {
    const entries = await readdir(lockDirectory, { withFileTypes: true });
    const staleDirs: { path: string; mtimeMs: number }[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^\.job-service-stale-/.test(entry.name)) continue;
      const fullPath = join(lockDirectory, entry.name);
      const info = await lstat(fullPath).catch(() => undefined);
      if (!info || !info.isDirectory() || info.isSymbolicLink()) continue;
      staleDirs.push({ path: fullPath, mtimeMs: info.mtimeMs });
    }
    if (staleDirs.length <= 3) return;
    staleDirs.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const entry of staleDirs.slice(3)) {
      await rm(entry.path, { recursive: true, force: true }).catch(() => undefined);
    }
  } catch {
    // Best-effort pruning must never block lock acquisition.
  }
}

export type DataDirectoryLock = { dataDirectory: string; lockPath: string; release: () => Promise<void> };

/** Atomic directory ownership. A stale owner is quarantined only after a single reclaimer verifies its dead PID again. */
export async function acquireDataDirectoryLock(dataDirectory: string, options: { processAlive?: (pid: number) => boolean; machineName?: string; lockDirectory?: string } = {}): Promise<DataDirectoryLock> {
  if (!isAbsolute(dataDirectory)) throw new LocalJobServiceError("invalid-config", "Choose an explicit absolute data directory.");
  let directory: string;
  try {
    await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
    const stat = await lstat(dataDirectory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error();
    if (process.platform !== "win32" && (stat.mode & 0o077) !== 0) throw new Error();
    directory = await realpath(dataDirectory);
  } catch { throw new LocalJobServiceError("data-directory-unavailable", "Choose an available private data directory without a symbolic link; POSIX permissions must exclude other users."); }
  // An embedded runtime may hold an independent kernel-backed volume lease.
  // Its PID namespace lock then belongs on tmpfs, not in persistent storage.
  let lockDirectory = directory;
  if (options.lockDirectory) {
    if (!isAbsolute(options.lockDirectory)) throw new LocalJobServiceError("invalid-config", "Choose an absolute private lock directory.");
    await mkdir(options.lockDirectory, { recursive: true, mode: 0o700 });
    const info = await lstat(options.lockDirectory);
    if (!info.isDirectory() || info.isSymbolicLink() || (process.platform !== "win32" && (info.mode & 0o077) !== 0)) throw new LocalJobServiceError("data-directory-unavailable", "The runtime lock directory must be private and not a symlink.");
    lockDirectory = await realpath(options.lockDirectory);
  }
  const lockPath = join(lockDirectory, LOCK_NAME);
  const probe = options.processAlive ?? isProcessAlive;
  const machine = options.machineName ?? hostname();
  const owner: LockOwner = { schemaVersion: 1, pid: process.pid, owner: randomUUID(), hostname: machine, createdAt: new Date().toISOString() };
  try { await mkdir(lockPath, { mode: 0o700 }); }
  catch (error) {
    if (filesystemCode(error) !== "EEXIST") throw new LocalJobServiceError("data-directory-unavailable", "The service lock could not be created.");
    const previous = await readOwner(lockPath);
    if (previous.hostname !== machine || probe(previous.pid)) throw busy();
    const claim = join(lockPath, ".reclaim");
    try { await mkdir(claim, { mode: 0o700 }); }
    catch { throw busy(); }
    try {
      const current = await readOwner(lockPath);
      if (!sameOwner(current, previous) || current.hostname !== machine || probe(current.pid)) throw busy();
      // Keep the old owner metadata instead of recursively deleting an uncertain directory.
      await rename(lockPath, join(lockDirectory, `.job-service-stale-${previous.owner}-${randomUUID()}`));
      try { await mkdir(lockPath, { mode: 0o700 }); }
      catch { throw busy(); }
    } catch (error) {
      // A competing owner may now hold lockPath. Never remove its files or its reclaim guard.
      const current = await readOwner(lockPath).catch(() => undefined);
      if (current && sameOwner(current, previous)) await rmdir(claim).catch(() => undefined);
      throw error;
    }
  }
  try { await writeOwner(lockPath, owner); }
  catch {
    // A partial owner file remains conservative evidence; do not guess whether it is safe to erase.
    throw new LocalJobServiceError("invalid-lock", "Service ownership metadata could not be written completely.");
  }
  await pruneStaleLocks(lockDirectory);
  let released = false;
  return { dataDirectory: directory, lockPath, release: async () => {
    if (released) return;
    const current = await readOwner(lockPath);
    if (!sameOwner(current, owner)) throw new LocalJobServiceError("lock-ownership-changed", "Service lock ownership changed; the lock was preserved.");
    const files = await readdir(lockPath);
    if (files.length !== 1 || files[0] !== "owner.json") throw new LocalJobServiceError("lock-ownership-changed", "Unexpected lock files were preserved for inspection.");
    await unlink(join(lockPath, "owner.json"));
    await rmdir(lockPath);
    released = true;
  } };
}

/** Reuses a private local credential. No caller receives it in a public service handle or log. */
export async function loadOrCreateServiceToken(dataDirectory: string): Promise<{ token: string; tokenPath: string }> {
  const tokenPath = join(dataDirectory, TOKEN_NAME);
  try {
    const handle = await open(tokenPath, "wx", 0o600);
    try { await handle.writeFile(`${randomBytes(32).toString("base64url")}\n`, "utf8"); await handle.sync(); }
    finally { await handle.close(); }
  } catch (error) {
    if (filesystemCode(error) !== "EEXIST") throw new LocalJobServiceError("invalid-token", "The local service token could not be created.");
  }
  try {
    const stat = await lstat(tokenPath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 256) throw new Error();
    const handle = await open(tokenPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    let token: string;
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.size > 256) throw new Error();
      const raw = await handle.readFile("utf8");
      if (!/^[A-Za-z0-9_-]{43,128}\n?$/.test(raw)) throw new Error();
      token = raw.trimEnd();
    } finally { await handle.close(); }
    if (process.platform !== "win32") await chmod(tokenPath, 0o600);
    return { token, tokenPath };
  } catch { throw new LocalJobServiceError("invalid-token", "The existing local service token is invalid; it was preserved."); }
}

type Application = Pick<JobHttpOptions, "registry" | "health"> & { shutdown(): Promise<void> };
type HttpListener = Pick<ReturnType<typeof createJobHttpServer>, "listen" | "close">;
export type JobServiceDependencies = {
  /** Only for embedders already holding an exclusive persistent-volume lease. */
  lockDirectory?: string;
  signal?: AbortSignal;
  /** Trusted host setup, while the startup connection still owns the exclusive lock. */
  initializeRepository?: (repository: JobRepository) => Promise<void>;
  openRepository?: (path: string) => JobRepository;
  createApplication?: (options: Parameters<typeof createJobApplication>[0]) => Application;
  createHttpServer?: (options: JobHttpOptions) => HttpListener;
};
export type LocalJobServiceHandle = {
  url: string; port: number; dataDirectory: string; databasePath: string; tokenPath: string;
  allowedOrigins: readonly string[]; dns: JobServiceDnsMode; recoveredRuns: number;
  close: () => Promise<void>;
};
export async function startLocalJobService(input: JobServiceConfig, dependencies: JobServiceDependencies = {}): Promise<LocalJobServiceHandle> {
  const config = validateJobServiceConfig(input);
  const checkAborted = () => {
    if (dependencies.signal?.aborted) {
      throw new LocalJobServiceError("startup-failed", "The local job service startup was aborted.");
    }
  };
  checkAborted();
  const lock = await acquireDataDirectoryLock(config.dataDirectory, { lockDirectory: dependencies.lockDirectory });
  let repository: JobRepository | undefined;
  let application: Application | undefined;
  let http: HttpListener | undefined;
  let listening = false;
  let httpStopped = false;
  let applicationStopped = false;
  let repositoryClosed = false;
  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    if (closing) return closing;
    closing = (async () => {
      const results = await Promise.allSettled([
        listening && !httpStopped ? Promise.resolve().then(() => http!.close()).then(() => { httpStopped = true; }) : Promise.resolve(),
        application && !applicationStopped ? Promise.resolve().then(() => application!.shutdown()).then(() => { applicationStopped = true; }) : Promise.resolve(),
      ]);
      if (results.some((result) => result.status === "rejected")) throw new LocalJobServiceError("shutdown-failed", "The service did not finish draining. Its database and ownership lock were preserved.");
      if (repository && !repositoryClosed) { repository.close(); repositoryClosed = true; }
      await lock.release();
    })().catch((error: unknown) => { closing = undefined; throw error; });
    return closing;
  };
  try {
    checkAborted();
    const { token, tokenPath } = await loadOrCreateServiceToken(lock.dataDirectory);
    checkAborted();
    const databasePath = join(lock.dataDirectory, "jobs.sqlite");
    repository = dependencies.openRepository?.(databasePath) ?? openJobRepository(databasePath, { hostedSourceIds: config.hostedSourceIds });
    // Recovery cannot classify a still-running owner's work as interrupted: the lock is already exclusive.
    const recovered = await repository.recoverInterruptedRuns();
    checkAborted();
    if (dependencies.initializeRepository) {
      await dependencies.initializeRepository(repository);
      checkAborted();
    }
    if (dependencies.openRepository || dependencies.createApplication) {
      // Preserve the explicit in-process seam for embedders and focused tests.
      application = (dependencies.createApplication ?? createJobApplication)(configuredApplicationOptions(config, repository));
    } else {
      // Initialization/recovery occurs once, after acquiring the owner lock.
      // During serving, only the isolated writer owns a writable connection.
      repository.close(); repositoryClosed = true;
      application = await startJobApplicationRuntime({ databasePath, config });
    }
    checkAborted();
    http = (dependencies.createHttpServer ?? createJobHttpServer)({
      registry: application.registry, ...(application.health ? { health: application.health } : {}),
      token, allowedOrigins: config.allowedOrigins, host: config.host, port: config.port,
    });
    const address = await http.listen();
    listening = true;
    checkAborted();
    return { ...address, dataDirectory: lock.dataDirectory, databasePath, tokenPath, allowedOrigins: config.allowedOrigins, dns: config.dns, recoveredRuns: recovered.recovered, close };
  } catch (error) {
    await close();
    if (error instanceof LocalJobServiceError) throw error;
    throw new LocalJobServiceError("startup-failed", filesystemCode(error) === "EADDRINUSE" ? "The configured service address is already in use. No listener was stopped." : "The local job service could not start. Existing data and credentials were preserved.");
  }
}
