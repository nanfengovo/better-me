import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);
const GIT_OBJECT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

export interface GitCheckpoint {
  repository: string;
  commit: string;
}

export interface GitWorktreeOrigin {
  taskId: string;
  revision: number;
  attempt: number;
  sourceHash?: string;
}

export interface GitCheckpointWorktree extends GitCheckpoint {
  id: string;
  directory: string;
  createdAt: string;
  note: string;
  origin?: GitWorktreeOrigin;
}

async function git(cwd: string, args: string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(?:GIT_|DYLD_|LD_|BASH_ENV$|ENV$)/i.test(key)));
  const { stdout } = await execute(process.platform === "darwin" ? "/usr/bin/git" : "git", [
    "--no-optional-locks",
    "-c", "core.hooksPath=/dev/null",
    "-c", "core.fsmonitor=false",
    "-c", "submodule.recurse=false",
    ...args,
  ], {
    cwd,
    env: { ...env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "" },
    timeout: 60_000,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
  });
  return stdout.trim();
}

export async function resolveGitCheckpoint(directory: string, candidate: string): Promise<GitCheckpoint> {
  if (candidate !== "HEAD" && !GIT_OBJECT.test(candidate)) throw new Error("请输入完整的提交 ID，或使用当前 HEAD。");
  const selected = await realpath(directory);
  const repository = await realpath(await git(selected, ["rev-parse", "--show-toplevel"]));
  if (selected !== repository) throw new Error("请选择 Git 仓库根目录。");
  const commit = await git(repository, ["rev-parse", "--verify", "--end-of-options", candidate + "^{commit}"]);
  if (!GIT_OBJECT.test(commit)) throw new Error("找不到可恢复的 Git 提交。");
  return { repository, commit };
}

async function assertNoCheckoutFilters(repository: string) {
  let keys;
  try {
    keys = await git(repository, ["config", "--includes", "--name-only", "--get-regexp", "^filter\\."]);
  } catch (error) {
    if ((error as { code?: number }).code === 1) return;
    throw error;
  }
  if (keys) throw new Error("此仓库配置了自定义检出过滤器，无法通过工作台自动检出。");
}

export async function createGitCheckpointWorktree(root: string, checkpoint: GitCheckpoint, note: string, origin?: GitWorktreeOrigin): Promise<GitCheckpointWorktree> {
  const chosen = await resolveGitCheckpoint(checkpoint.repository, checkpoint.commit);
  if (chosen.commit !== checkpoint.commit) throw new Error("Git 提交已变化，请重新选择。");
  await assertNoCheckoutFilters(chosen.repository);
  await mkdir(root, { recursive: true, mode: 0o700 });
  const id = randomUUID();
  const directory = path.join(root, id);
  const result = { ...chosen, directory, id, note, createdAt: new Date().toISOString(), ...(origin && { origin }) };
  await git(chosen.repository, ["worktree", "add", "--detach", "--", directory, chosen.commit]);
  try {
    if (await git(directory, ["rev-parse", "--verify", "HEAD"]) !== chosen.commit) throw new Error("工作副本的提交不匹配。");
    await writeFile(path.join(root, id + ".json"), JSON.stringify(result), { flag: "wx", mode: 0o600 });
  } catch (error) {
    await git(chosen.repository, ["worktree", "remove", "--", directory]).catch(() => undefined);
    throw error;
  }
  return result;
}
