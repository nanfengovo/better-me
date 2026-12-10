import fs from "node:fs/promises";
import path from "node:path";
import type { RunIsolation } from "@better-me/agent-contracts";

export type SandboxMode = "auto" | "required" | "disabled";
export type SandboxProvider = "macos-sandbox-exec" | "linux-bubblewrap" | "none";

export interface SandboxPlan {
  command: string;
  args: string[];
  isolation: RunIsolation;
  provider: SandboxProvider;
  detail: string;
  profilePath?: string;
}

export interface SandboxPlanInput {
  command: string;
  args: string[];
  cwd: string;
  runDirectory: string;
  allowedReadPaths: string[];
  allowNetwork?: boolean;
  mode?: SandboxMode;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
}

async function executable(command: string, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  if (path.isAbsolute(command)) {
    try {
      await fs.access(command);
      return command;
    } catch {
      return undefined;
    }
  }
  for (const directory of (env["PATH"] ?? "").split(path.delimiter).filter(Boolean)) {
    const candidate = path.join(directory, command);
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // Continue through PATH entries.
    }
  }
  return undefined;
}

function profilePathLiteral(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, "\\\"");
}

async function macosPlan(input: SandboxPlanInput, sandboxExecutable: string): Promise<SandboxPlan> {
  const runDirectory = await fs.realpath(input.runDirectory).catch(() => path.resolve(input.runDirectory));
  const commandPath = await fs.realpath(input.command).catch(() => path.resolve(input.command));
  const offline = input.allowNetwork === false;
  const system = offline
    ? ["/System/Library", "/System/Cryptexes/OS/System", "/System/Volumes/Preboot/Cryptexes/OS/System",
       "/System/Cryptexes/OS/usr/lib", "/System/Volumes/Preboot/Cryptexes/OS/usr/lib", "/usr/lib", "/usr/share", "/usr/bin", "/usr/libexec", "/bin", "/sbin"]
    : ["/System", "/Library", "/usr", "/bin", "/sbin", "/dev", "/private/tmp", path.dirname(commandPath)];
  const readable = [...new Set([runDirectory, ...input.allowedReadPaths, ...system])];
  // dyld reads the root entry during startup; this literal grants no descendant access.
  const literals = ["/", commandPath, "/dev/null", "/dev/random", "/dev/urandom"];
  const ancestors = new Set(["/", "/var", "/tmp"]);
  for (const entry of [...readable, ...literals]) {
    for (let parent = path.dirname(entry); !ancestors.has(parent); parent = path.dirname(parent)) ancestors.add(parent);
  }
  const profile = [
    "(version 1)",
    "(deny default)",
    "(allow process*)",
    "(allow sysctl-read)",
    "(allow process-info* (target self))",
    "(allow signal (target self))",
    ...[...ancestors].map(item => `(allow file-read-metadata (literal "${profilePathLiteral(item)}"))`),
    ...readable.map(item => `(allow file-read* (subpath "${profilePathLiteral(item)}"))`),
    ...literals.map(item => `(allow file-read* (literal "${profilePathLiteral(item)}"))`),
    `(allow file-write* (subpath "${profilePathLiteral(runDirectory)}"))`,
    ...(offline ? ['(allow file-write* (literal "/dev/null"))'] : [
      '(allow file-write* (subpath "/dev"))', '(allow file-write* (subpath "/private/tmp"))',
    ]),
    offline ? "(deny network*)" : "(allow network-outbound)",
  ].join("\n");
  const profilePath = path.join(input.runDirectory, "input", "sandbox.sb");
  await fs.writeFile(profilePath, `${profile}\n`, { mode: 0o600 });
  return {
    command: sandboxExecutable,
    args: ["-f", profilePath, commandPath, ...input.args],
    isolation: "os-sandbox",
    provider: "macos-sandbox-exec",
    detail: "macOS sandbox-exec: writes limited to the run directory; reads limited to declared paths and runtime system paths",
    profilePath,
  };
}

const MINIMAL_LINUX_RO_MOUNTS = [
  "/usr",
  "/bin",
  "/sbin",
  "/lib",
  "/lib64",
  "/etc/ssl",
  "/etc/ca-certificates",
  "/etc/resolv.conf",
  "/etc/hosts",
  "/etc/passwd",
] as const;

async function linuxPlan(input: SandboxPlanInput, bubblewrapExecutable: string): Promise<SandboxPlan> {
  const systemRoArgs = MINIMAL_LINUX_RO_MOUNTS.flatMap((item) => ["--ro-bind-try", item, item]);
  const bindArgs = input.allowedReadPaths.flatMap((item) => ["--ro-bind", item, item]);
  const netArgs = input.allowNetwork === true ? [] : ["--unshare-net"];
  return {
    command: bubblewrapExecutable,
    args: [
      "--die-with-parent",
      "--new-session",
      ...netArgs,
      ...systemRoArgs,
      "--bind", input.runDirectory, input.runDirectory,
      ...bindArgs,
      "--proc", "/proc",
      "--dev", "/dev",
      "--tmpfs", "/tmp",
      "--chdir", input.cwd,
      "--",
      input.command,
      ...input.args,
    ],
    isolation: "os-sandbox",
    provider: "linux-bubblewrap",
    detail: "bubblewrap: minimal system paths read-only; run directory is the only writable project mount",
  };
}

/**
 * Build a shell-free launch plan. `auto` deliberately falls back to process
 * isolation unless BETTER_ME_ENABLE_OS_SANDBOX=1 or an explicit network
 * denial requires an OS boundary.
 */
export async function createSandboxPlan(input: SandboxPlanInput): Promise<SandboxPlan> {
  const mode = input.mode ?? "auto";
  const requiresIsolation = input.allowNetwork === false || mode === "required";
  if (mode === "disabled" && requiresIsolation) throw new Error("os_sandbox_required_for_network_denial");
  if (mode === "disabled") {
    return { command: input.command, args: [...input.args], isolation: "none", provider: "none", detail: "OS sandbox disabled by request" };
  }

  const env = input.env ?? process.env;
  const optIn = env["BETTER_ME_ENABLE_OS_SANDBOX"] === "1" || requiresIsolation;
  if (!optIn) {
    return { command: input.command, args: [...input.args], isolation: "process", provider: "none", detail: "shell-free process isolation only; OS sandbox is opt-in" };
  }

  const platform = input.platform ?? process.platform;
  if (platform === "darwin") {
    const sandboxExecutable = await executable("sandbox-exec", env);
    if (sandboxExecutable) return macosPlan(input, sandboxExecutable);
  } else if (platform === "linux") {
    const bubblewrapExecutable = await executable("bwrap", env) ?? await executable("bubblewrap", env);
    if (bubblewrapExecutable) return linuxPlan(input, bubblewrapExecutable);
  }

  if (requiresIsolation) throw new Error(`os_sandbox_unavailable:${platform}`);
  return { command: input.command, args: [...input.args], isolation: "process", provider: "none", detail: `OS sandbox unavailable on ${platform}; using shell-free process isolation` };
}
