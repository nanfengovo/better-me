import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(__dirname, "..");

export function installGitHooks(options = {}) {
  const repoRoot = path.resolve(options.repoRoot ?? DEFAULT_REPO_ROOT);
  const hooksDirRel = ".githooks";
  const preCommitPath = path.join(repoRoot, hooksDirRel, "pre-commit");

  if (!fs.existsSync(preCommitPath)) {
    throw new Error(`Missing pre-commit hook file at ${preCommitPath}`);
  }

  if (process.platform !== "win32") {
    const stat = fs.statSync(preCommitPath);
    if ((stat.mode & 0o111) === 0) {
      fs.chmodSync(preCommitPath, 0o755);
    }
    const updatedStat = fs.statSync(preCommitPath);
    if ((updatedStat.mode & 0o111) === 0) {
      throw new Error(`Hook file ${preCommitPath} is not executable`);
    }
  }

  // Idempotently set core.hooksPath = .githooks (works in both standard clones and linked git worktrees)
  execFileSync("git", ["config", "core.hooksPath", hooksDirRel], {
    cwd: repoRoot,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const configured = execFileSync("git", ["config", "--get", "core.hooksPath"], {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

  if (configured !== hooksDirRel) {
    throw new Error(`Expected git core.hooksPath="${hooksDirRel}", got "${configured}"`);
  }

  const gitDir = execFileSync("git", ["rev-parse", "--git-dir"], {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

  return {
    ok: true,
    repoRoot,
    gitDir,
    hooksPath: configured,
    preCommitPath,
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  try {
    const res = installGitHooks();
    console.log(`[hooks:install] Configured git core.hooksPath=${res.hooksPath} (gitDir=${res.gitDir})`);
  } catch (err) {
    console.error("[hooks:install] Failed:", err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
