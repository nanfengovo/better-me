import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { privateDirectory } from "../identity/private-json.js";
import { RemoteSourceError } from "./errors.js";
import type { ControlledRemoteTransport, RemoteDnsAddress } from "./remote-transport.js";

const execFileAsync = promisify(execFile);

/**
 * Ephemeral single-target loopback HTTP/CONNECT proxy that pins git's TCP connection
 * strictly to the pre-validated IP address from ControlledRemoteTransport.validateAndResolve().
 * Prevents DNS-rebinding TOCTOU between URL validation and the git subprocess.
 */
async function startPinnedGitProxy(target: {
  url: URL;
  address: RemoteDnsAddress;
}): Promise<{ proxyUrl: string; close: () => Promise<void> }> {
  const expectedHost = target.url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const expectedPort = target.url.port ? Number(target.url.port) : (target.url.protocol === "https:" ? 443 : 80);
  const authSecret = randomBytes(18).toString("hex");
  const expectedProxyAuth = `Basic ${Buffer.from(`bm:${authSecret}`).toString("base64")}`;

  const server = http.createServer((req, res) => {
    if (req.headers["proxy-authorization"] !== expectedProxyAuth) {
      res.writeHead(407, { "Proxy-Authenticate": 'Basic realm="betterme-git"' });
      res.end();
      return;
    }
    let reqUrl: URL;
    try {
      reqUrl = new URL(req.url ?? "");
    } catch {
      res.writeHead(400);
      res.end();
      return;
    }
    const reqHost = reqUrl.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    const reqPort = reqUrl.port ? Number(reqUrl.port) : (reqUrl.protocol === "https:" ? 443 : 80);
    if (reqUrl.protocol !== "http:" || target.url.protocol !== "http:" || reqHost !== expectedHost || reqPort !== expectedPort) {
      res.writeHead(403);
      res.end("forbidden_target");
      return;
    }
    const headers: http.OutgoingHttpHeaders = { ...req.headers };
    delete headers["proxy-authorization"];
    delete headers["proxy-connection"];
    const upstream = http.request({
      host: target.address.address,
      family: target.address.family,
      port: expectedPort,
      method: req.method,
      path: `${reqUrl.pathname}${reqUrl.search}`,
      headers,
    }, upRes => {
      res.writeHead(upRes.statusCode ?? 502, upRes.headers);
      upRes.pipe(res);
    });
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(upstream);
  });

  server.on("connect", (req, clientSocket, head) => {
    if (req.headers["proxy-authorization"] !== expectedProxyAuth) {
      clientSocket.write("HTTP/1.1 407 Proxy Authentication Required\r\n\r\n");
      clientSocket.destroy();
      return;
    }
    const authority = (req.url ?? "").trim();
    const match = /^(\[[^\]]+\]|[^:]+):(\d+)$/.exec(authority);
    const reqHost = match?.[1]?.replace(/^\[|\]$/g, "").toLowerCase();
    const reqPort = match?.[2] ? Number(match[2]) : NaN;
    if (!reqHost || reqHost !== expectedHost || reqPort !== expectedPort) {
      clientSocket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      clientSocket.destroy();
      return;
    }
    const upstream = net.connect({ host: target.address.address, port: expectedPort, family: target.address.family }, () => {
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.on("error", () => {
      clientSocket.destroy();
    });
    clientSocket.on("error", () => {
      upstream.destroy();
    });
  });

  const port = await new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      const addr = server.address();
      if (!addr || typeof addr === "string") reject(new Error("pinned_proxy_bind_failed"));
      else resolve(addr.port);
    });
  });

  return {
    proxyUrl: `http://bm:${authSecret}@127.0.0.1:${port}`,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

const MAX_REPO_BYTES = 100 * 1024 * 1024; // 100 MiB per ephemeral clone
const GIT_TIMEOUT_MS = 60_000;

export type PinnedCheckoutOptions = {
  grantId: string;
  remoteUrl: string;
  branch?: string;
  pinnedCommitSha: string;
  token?: string;
  username?: string;
  trustedInstanceId?: string;
  signal?: AbortSignal;
};

async function directorySizeBytes(root: string, limit: number): Promise<number> {
  let total = 0;
  const stack = [root];
  while (stack.length) {
    const current = stack.pop()!;
    const entries = await fs.readdir(current, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        const stat = await fs.lstat(full).catch(() => undefined);
        total += stat?.size ?? 0;
        if (total > limit) return total;
      }
    }
  }
  return total;
}

/**
 * Ephemeral commit-pinned shallow clone manager.
 * - Zero disk footprint: temporary checkout is ALWAYS removed in `finally` immediately
 *   after the search/read finishes (plus startup sweep & Host shutdown cleanup).
 * - Hardened git execution: disables hooks, symlinks, file:// protocol (unless explicitly
 *   enabled by local test harness), and recursive submodules.
 * - Credentials passed strictly via child-process environment variables read by a
 *   temporary 0o700 executable GIT_ASKPASS helper (or .cmd wrapper on Windows) that
 *   never embeds plaintext tokens on disk and is unlinked immediately after git fetch.
 * - Strictly asserts `git rev-parse HEAD === pinnedCommitSha` before yielding the checkout;
 *   if the pinned commit cannot be obtained, throws `pinned_commit_unavailable` rather than
 *   silently searching a newer branch tip (S2).
 */
export class EphemeralCloneManager {
  private readonly activeByGrant = new Map<string, Set<{ controller: AbortController; workDir: string }>>();

  constructor(private readonly opts: {
    directory: string;
    transport: ControlledRemoteTransport;
    /** Test-only escape hatch for deterministic offline local bare git repositories. */
    allowLocalTestRepos?: boolean;
    maxRepoBytes?: number;
  }) {}

  /** Startup sweep: remove any orphan ephemeral directories left by an earlier crash. */
  async sweepOrphans(): Promise<void> {
    await fs.rm(this.opts.directory, { recursive: true, force: true }).catch(() => {});
  }

  /** Immediately abort any in-flight git checkout for a grant and purge its workspace. */
  async abortGrant(grantId: string): Promise<void> {
    const active = this.activeByGrant.get(grantId);
    if (active) {
      for (const entry of active) {
        entry.controller.abort();
        await fs.rm(entry.workDir, { recursive: true, force: true }).catch(() => {});
      }
      this.activeByGrant.delete(grantId);
    }
    const grantPrefixDir = path.join(this.opts.directory, grantId);
    await fs.rm(grantPrefixDir, { recursive: true, force: true }).catch(() => {});
  }

  async dispose(): Promise<void> {
    for (const grantId of [...this.activeByGrant.keys()]) {
      await this.abortGrant(grantId);
    }
    await this.sweepOrphans();
  }

  /** Report current total disk usage of ephemeral-sources directory (used in AC-1 assertion). */
  async currentDiskUsageBytes(): Promise<number> {
    return directorySizeBytes(this.opts.directory, Number.MAX_SAFE_INTEGER);
  }

  private async runGit(
    cwd: string,
    args: string[],
    env: NodeJS.ProcessEnv,
    signal: AbortSignal,
    proxyUrl?: string,
  ): Promise<string> {
    const hardenedArgs = [
      "-c", "core.hooksPath=/dev/null",
      "-c", "core.symlinks=false",
      "-c", `protocol.file.allow=${this.opts.allowLocalTestRepos ? "always" : "never"}`,
      "-c", "submodule.recurse=false",
      "-c", "credential.helper=",
      "-c", "http.followRedirects=false",
      ...(proxyUrl ? ["-c", `http.proxy=${proxyUrl}`, "-c", `https.proxy=${proxyUrl}`] : []),
      ...args,
    ];
    try {
      const { stdout } = await execFileAsync("git", hardenedArgs, {
        cwd,
        env,
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
        signal,
      });
      return stdout;
    } catch (error) {
      if (signal.aborted) {
        throw new RemoteSourceError("request_aborted", "临时拉取已取消。", 499);
      }
      const message = error instanceof Error ? error.message : "git_command_failed";
      throw new RemoteSourceError("git_ephemeral_failed", message, 502);
    }
  }

  async resolveRemoteRef(params: {
    remoteUrl: string;
    branch?: string;
    token?: string;
    username?: string;
    trustedInstanceId?: string;
    signal?: AbortSignal;
  }): Promise<{ branch: string; commitSha: string; branches: string[] }> {
    const isLocalFile = params.remoteUrl.startsWith("file://");
    let resolvedTarget: { url: URL; address: RemoteDnsAddress } | undefined;
    if (isLocalFile) {
      if (!this.opts.allowLocalTestRepos) {
        throw new RemoteSourceError("unsupported_url_protocol", "禁止拉取本地 file:// 仓库协议。", 403);
      }
    } else {
      const validated = await this.opts.transport.validateAndResolve(params.remoteUrl, params.trustedInstanceId);
      resolvedTarget = { url: validated.url, address: validated.address };
    }

    await privateDirectory(this.opts.directory);
    const scratchDir = path.join(this.opts.directory, `probe_${randomUUID().slice(0, 12)}`);
    await fs.mkdir(scratchDir, { recursive: true, mode: 0o700 });
    const controller = new AbortController();
    const signal = params.signal ? AbortSignal.any([params.signal, controller.signal]) : controller.signal;
    let askpassCleanup: (() => Promise<void>) | undefined;
    let pinnedProxy: Awaited<ReturnType<typeof startPinnedGitProxy>> | undefined;

    try {
      const env = await this.buildGitEnv(scratchDir, params.token, params.username);
      askpassCleanup = env.cleanup;
      if (resolvedTarget) {
        pinnedProxy = await startPinnedGitProxy(resolvedTarget);
      }
      const out = await this.runGit(
        scratchDir,
        ["ls-remote", "--symref", params.remoteUrl, "HEAD", "refs/heads/*"],
        env.env,
        signal,
        pinnedProxy?.proxyUrl,
      );
      let defaultBranch = "main";
      let headSha: string | undefined;
      const branchMap = new Map<string, string>();
      for (const rawLine of out.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        const symref = /^ref:\s+refs\/heads\/([^\s]+)\s+HEAD$/.exec(line);
        if (symref) {
          defaultBranch = symref[1]!;
          continue;
        }
        const parts = line.split(/\s+/);
        if (parts.length < 2) continue;
        const [sha, ref] = parts;
        if (!sha || !/^[a-f0-9]{40}$/i.test(sha)) continue;
        if (ref === "HEAD") headSha = sha;
        else if (ref?.startsWith("refs/heads/")) {
          branchMap.set(ref.slice("refs/heads/".length), sha);
        }
      }
      const selectedBranch = params.branch ?? defaultBranch;
      const commitSha = branchMap.get(selectedBranch) ?? (selectedBranch === defaultBranch ? headSha : undefined);
      if (!commitSha) {
        throw new RemoteSourceError("branch_not_found", `未在远端仓库找到分支 ${selectedBranch}。`, 404);
      }
      return { branch: selectedBranch, commitSha, branches: [...branchMap.keys()].sort() };
    } finally {
      await pinnedProxy?.close().catch(() => {});
      await askpassCleanup?.().catch(() => {});
      await fs.rm(scratchDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  private async buildGitEnv(
    workDir: string,
    token?: string,
    username?: string,
  ): Promise<{ env: NodeJS.ProcessEnv; cleanup?: () => Promise<void> }> {
    const env: NodeJS.ProcessEnv = {
      PATH: process.env["PATH"] ?? "/usr/bin:/bin:/usr/local/bin",
      HOME: workDir,
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
    };
    if (!token) return { env };

    const isWindows = process.platform === "win32";
    const filesToUnlink: string[] = [];
    let askpassPath: string;
    if (isWindows) {
      // Avoid cmd.exe `%VAR%` interpolation which executes shell metacharacters (&, |, >, ^) inside tokens.
      const askpassJsPath = path.join(workDir, ".betterme-askpass.cjs");
      askpassPath = path.join(workDir, ".betterme-askpass.cmd");
      const jsBody = [
        "const prompt = String(process.argv[2] || '').toLowerCase();",
        "const val = prompt.includes('username') ? (process.env.BETTERME_GIT_USERNAME || '') : (process.env.BETTERME_GIT_TOKEN || '');",
        "process.stdout.write(val + '\\n');",
        "",
      ].join("\n");
      const cmdBody = `@echo off\r\n"${process.execPath}" "${askpassJsPath}" %*\r\n`;
      await fs.writeFile(askpassJsPath, jsBody, { mode: 0o600 });
      await fs.writeFile(askpassPath, cmdBody, { mode: 0o700 });
      filesToUnlink.push(askpassPath, askpassJsPath);
    } else {
      askpassPath = path.join(workDir, ".betterme-askpass.sh");
      const script = [
        "#!/bin/sh",
        'case "$1" in',
        '  *[Uu]sername*) printf "%s\\n" "$BETTERME_GIT_USERNAME" ;;',
        '  *) printf "%s\\n" "$BETTERME_GIT_TOKEN" ;;',
        "esac",
        "",
      ].join("\n");
      await fs.writeFile(askpassPath, script, { mode: 0o700 });
      await fs.chmod(askpassPath, 0o700);
      filesToUnlink.push(askpassPath);
    }
    env["GIT_ASKPASS"] = askpassPath;
    env["BETTERME_GIT_USERNAME"] = username || "oauth2";
    env["BETTERME_GIT_TOKEN"] = token;
    return {
      env,
      cleanup: async () => {
        for (const file of filesToUnlink) {
          await fs.unlink(file).catch(() => {});
        }
      },
    };
  }

  /**
   * Checks out an ephemeral working tree strictly pinned to `pinnedCommitSha`,
   * invokes `fn(checkoutDir)`, and unconditionally deletes the temporary checkout
   * in `finally` so zero residual bytes remain on disk.
   */
  async withPinnedCheckout<T>(
    options: PinnedCheckoutOptions,
    fn: (checkoutDir: string) => Promise<T>,
  ): Promise<T> {
    if (!/^[a-f0-9]{7,64}$/i.test(options.pinnedCommitSha)) {
      throw new RemoteSourceError("invalid_pinned_commit", "锁定提交 SHA 格式无效。", 400);
    }
    const isLocalFile = options.remoteUrl.startsWith("file://");
    let resolvedTarget: { url: URL; address: RemoteDnsAddress } | undefined;
    if (isLocalFile) {
      if (!this.opts.allowLocalTestRepos) {
        throw new RemoteSourceError("unsupported_url_protocol", "禁止拉取本地 file:// 仓库协议。", 403);
      }
    } else {
      const validated = await this.opts.transport.validateAndResolve(options.remoteUrl, options.trustedInstanceId);
      resolvedTarget = { url: validated.url, address: validated.address };
    }

    const grantRoot = path.join(this.opts.directory, options.grantId);
    const workDir = path.join(grantRoot, `run_${randomUUID().slice(0, 12)}`);
    const repoDir = path.join(workDir, "repo");
    await privateDirectory(this.opts.directory);
    await fs.mkdir(repoDir, { recursive: true, mode: 0o700 });

    const localController = new AbortController();
    const signal = options.signal
      ? AbortSignal.any([options.signal, localController.signal])
      : localController.signal;
    const tracker = { controller: localController, workDir };
    const set = this.activeByGrant.get(options.grantId) ?? new Set();
    set.add(tracker);
    this.activeByGrant.set(options.grantId, set);

    let askpassCleanup: (() => Promise<void>) | undefined;
    let pinnedProxy: Awaited<ReturnType<typeof startPinnedGitProxy>> | undefined;
    try {
      const gitEnv = await this.buildGitEnv(workDir, options.token, options.username);
      askpassCleanup = gitEnv.cleanup;
      if (resolvedTarget) {
        pinnedProxy = await startPinnedGitProxy(resolvedTarget);
      }

      await this.runGit(repoDir, ["init", "--quiet"], gitEnv.env, signal);
      await this.runGit(repoDir, ["remote", "add", "origin", options.remoteUrl], gitEnv.env, signal);

      // Step 1: Prefer direct pinnedCommitSha fetch so branch tip movement (S2) never leaks in.
      let fetched = false;
      try {
        await this.runGit(repoDir, ["fetch", "--depth=1", "--no-tags", "origin", options.pinnedCommitSha], gitEnv.env, signal, pinnedProxy?.proxyUrl);
        await this.runGit(repoDir, ["checkout", "--detach", "--quiet", "FETCH_HEAD"], gitEnv.env, signal);
        fetched = true;
      } catch (err) {
        if (signal.aborted) throw err;
        // Step 2: Server may disallow unadvertised SHA fetch; fall back to bounded branch fetch
        // and locate the exact pinnedCommitSha within a bounded history window.
        if (options.branch) {
          try {
            await this.runGit(
              repoDir,
              ["fetch", "--depth=20", "--no-tags", "origin", `refs/heads/${options.branch}`],
              gitEnv.env,
              signal,
              pinnedProxy?.proxyUrl,
            );
            await this.runGit(repoDir, ["cat-file", "-e", `${options.pinnedCommitSha}^{commit}`], gitEnv.env, signal);
            await this.runGit(repoDir, ["checkout", "--detach", "--quiet", options.pinnedCommitSha], gitEnv.env, signal);
            fetched = true;
          } catch (fallbackErr) {
            if (signal.aborted) throw fallbackErr;
            fetched = false;
          }
        }
      }

      if (!fetched) {
        throw new RemoteSourceError(
          "pinned_commit_unavailable",
          `该锁定版本的检索未完成：无法从远端获取锁定提交 ${options.pinnedCommitSha.slice(0, 12)}，未对新提交执行检索。`,
          409,
        );
      }

      // Mandatory HEAD === pinnedCommitSha assertion (AC-6)!
      const actualHead = (await this.runGit(repoDir, ["rev-parse", "HEAD"], gitEnv.env, signal)).trim().toLowerCase();
      const expected = options.pinnedCommitSha.toLowerCase();
      if (!(actualHead === expected || (expected.length < 40 && actualHead.startsWith(expected)))) {
        throw new RemoteSourceError(
          "pinned_commit_unavailable",
          `该锁定版本的检索未完成：拉取到的提交 ${actualHead.slice(0, 12)} 与锁定提交 ${expected.slice(0, 12)} 不一致。`,
          409,
        );
      }

      // Close pinned proxy and scrub askpass immediately after git fetch completes before executing search.
      if (pinnedProxy) {
        await pinnedProxy.close().catch(() => {});
        pinnedProxy = undefined;
      }
      if (askpassCleanup) {
        await askpassCleanup().catch(() => {});
        askpassCleanup = undefined;
      }

      const maxBytes = this.opts.maxRepoBytes ?? MAX_REPO_BYTES;
      const usedBytes = await directorySizeBytes(repoDir, maxBytes + 1);
      if (usedBytes > maxBytes) {
        throw new RemoteSourceError("ephemeral_repo_too_large", "仓库体积超出临时拉取安全上限（100 MiB）。", 413);
      }

      return await fn(repoDir);
    } finally {
      await pinnedProxy?.close().catch(() => {});
      await askpassCleanup?.().catch(() => {});
      await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
      // Remove empty grant directory and parent directory if empty so ephemeral-sources is strictly 0 B!
      await fs.rmdir(grantRoot).catch(() => {});
      await fs.rmdir(this.opts.directory).catch(() => {});
      set.delete(tracker);
      if (set.size === 0) this.activeByGrant.delete(options.grantId);
    }
  }
}
