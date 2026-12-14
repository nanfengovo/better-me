import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { createGitCheckpointWorktree, resolveGitCheckpoint } from "../src/main/git-worktree.js";

const execute = promisify(execFile);

test("a Git checkpoint creates isolated working copies at the exact committed version", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-git-worktrees-"));
  const repo = path.join(directory, "source");
  const worktrees = path.join(directory, "copies");
  const git = (cwd: string, args: string[]) => execute("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd });
  try {
    await mkdir(repo);
    await git(repo, ["init", "--quiet"]);
    const file = path.join(repo, "example.txt");
    async function commit(value: string) {
      await writeFile(file, value);
      await git(repo, ["add", "example.txt"]);
      await git(repo, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--quiet", "--no-gpg-sign", "-m", value]);
    }
    await commit("original");
    const base = await resolveGitCheckpoint(repo, "HEAD");
    await commit("newest");
    await writeFile(file, "uncommitted");

    const origin = { taskId: "synthetic-coding-task", revision: 5, attempt: 2, sourceHash: "e".repeat(64) };
    const first = await createGitCheckpointWorktree(worktrees, base, "try a different strategy", origin);
    const second = await createGitCheckpointWorktree(worktrees, base, "review the initial version");
    await writeFile(path.join(first.directory, "example.txt"), "isolated change");
    assert.notEqual(first.directory, second.directory);
    assert.equal(await readFile(path.join(second.directory, "example.txt"), "utf8"), "original");
    assert.equal(await readFile(file, "utf8"), "uncommitted");
    assert.equal(await resolveGitCheckpoint(second.directory, "HEAD").then(row => row.commit), base.commit);
    assert.deepEqual(JSON.parse(await readFile(path.join(worktrees, first.id + ".json"), "utf8")), first);
    assert.deepEqual(first.origin, origin);
    await git(repo, ["config", "filter.custom.smudge", "false"]);
    await assert.rejects(createGitCheckpointWorktree(worktrees, base, "fixture"), /检出过滤器/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
