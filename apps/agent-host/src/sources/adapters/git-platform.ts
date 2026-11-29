import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type {
  RemoteGrantRequest,
  SourceInspectRepoItem,
  SourceInspectRequest,
  SourceInspectResult,
  SourceProvider,
  UnderstandingEvidence,
  UnderstandingGrant,
} from "@better-me/agent-contracts";
import { normalizeOriginPort, RemoteSourceError } from "../errors.js";
import {
  decodeAndScreenUtf8,
  isAllowedRemoteTextPath,
  isDeniedPathSegment,
  normalizeVirtualPath,
  searchTextLines,
  type AdapterContext,
  type RemoteCheckLatestResult,
  type RemoteReadPayload,
  type RemoteSearchResult,
  type RemoteSourceAdapter,
} from "./types.js";

type ParsedGitTarget = {
  provider: Extract<SourceProvider, "github" | "gitee" | "gitlab" | "git_generic">;
  kind: "git_repo" | "git_profile";
  instanceOrigin: string;
  apiBase: string;
  cloneUrl: string;
  username: string;
  repo?: string;
  repoFullName?: string;
  branchFromUrl?: string;
  subpathFromUrl?: string;
  trustedInstanceId?: string;
  isLocalTestRepo?: boolean;
};

const GITHUB_HOSTS = new Set(["github.com", "www.github.com"]);
const GITEE_HOSTS = new Set(["gitee.com", "www.gitee.com"]);
const GITLAB_PUBLIC_HOSTS = new Set(["gitlab.com", "www.gitlab.com"]);

const RESERVED_PROFILE_SEGMENTS = new Set([
  "orgs", "organizations", "settings", "explore", "topics", "marketplace",
  "notifications", "pulls", "issues", "search", "login", "signup", "features",
  "pricing", "enterprise", "about", "security",
]);

function stripGitSuffix(name: string): string {
  return name.endsWith(".git") ? name.slice(0, -4) : name;
}

async function parseGitUrl(
  rawUrl: string,
  instanceId: string | undefined,
  ctx: AdapterContext,
): Promise<ParsedGitTarget | undefined> {
  const trimmed = rawUrl.trim();
  // Local test bare repo escape hatch (strictly controlled by EphemeralCloneManager option)
  if (trimmed.startsWith("file://")) {
    const repoName = stripGitSuffix(path.posix.basename(trimmed.replace(/\/+$/, ""))) || "test-repo";
    return {
      provider: "git_generic",
      kind: "git_repo",
      instanceOrigin: "file://local-test",
      apiBase: "",
      cloneUrl: trimmed,
      username: "local-test",
      repo: repoName,
      repoFullName: `local-test/${repoName}`,
      isLocalTestRepo: true,
    };
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return undefined;
  }
  const norm = normalizeOriginPort(trimmed);
  const host = norm.hostname;
  const parts = url.pathname.split("/").filter(Boolean);

  // Check explicit intranet instance first (zero privilege inheritance without matching registry!)
  const matchedIntranet = instanceId
    ? await ctx.intranetRegistry.matchUrl(trimmed, instanceId)
    : await ctx.intranetRegistry.matchUrl(trimmed);

  let provider: ParsedGitTarget["provider"] | undefined;
  let apiBase = "";
  let trustedInstanceId: string | undefined;

  if (GITHUB_HOSTS.has(host)) {
    provider = "github";
    apiBase = "https://api.github.com";
  } else if (GITEE_HOSTS.has(host)) {
    provider = "gitee";
    apiBase = "https://gitee.com/api/v5";
  } else if (GITLAB_PUBLIC_HOSTS.has(host)) {
    provider = "gitlab";
    apiBase = "https://gitlab.com/api/v4";
  } else if (matchedIntranet && ["gitlab", "gitee", "git_generic"].includes(matchedIntranet.provider)) {
    provider = matchedIntranet.provider as ParsedGitTarget["provider"];
    trustedInstanceId = matchedIntranet.id;
    apiBase = provider === "gitlab"
      ? `${matchedIntranet.origin}/api/v4`
      : provider === "gitee"
      ? `${matchedIntranet.origin}/api/v5`
      : "";
  } else if (url.pathname.endsWith(".git")) {
    provider = "git_generic";
  } else {
    return undefined;
  }

  if (parts.length === 0) return undefined;
  const first = decodeURIComponent(parts[0]!);
  if (RESERVED_PROFILE_SEGMENTS.has(first.toLowerCase())) return undefined;

  if (parts.length === 1 && provider !== "git_generic") {
    return {
      provider,
      kind: "git_profile",
      instanceOrigin: norm.origin,
      apiBase,
      cloneUrl: `${norm.origin}/${first}`,
      username: first,
      trustedInstanceId,
    };
  }

  if (parts.length >= 2) {
    const repo = stripGitSuffix(decodeURIComponent(parts[1]!));
    let branchFromUrl: string | undefined;
    let subpathFromUrl: string | undefined;
    if (parts[2] === "tree" || parts[2] === "blob") {
      if (parts[3]) branchFromUrl = decodeURIComponent(parts[3]!);
      if (parts.length > 4) subpathFromUrl = parts.slice(4).map(decodeURIComponent).join("/");
    } else if (parts[2] === "-" && (parts[3] === "tree" || parts[3] === "blob")) {
      if (parts[4]) branchFromUrl = decodeURIComponent(parts[4]!);
      if (parts.length > 5) subpathFromUrl = parts.slice(5).map(decodeURIComponent).join("/");
    }
    const repoFullName = `${first}/${repo}`;
    return {
      provider,
      kind: "git_repo",
      instanceOrigin: norm.origin,
      apiBase,
      cloneUrl: `${norm.origin}/${repoFullName}.git`,
      username: first,
      repo,
      repoFullName,
      branchFromUrl,
      subpathFromUrl,
      trustedInstanceId,
    };
  }

  return undefined;
}

async function resolveAuthHeaders(
  target: ParsedGitTarget,
  credentialRefId: string | undefined,
  ctx: AdapterContext,
): Promise<{ headers: Record<string, string>; token?: string; accountLogin?: string }> {
  const baseHeaders: Record<string, string> = { accept: "application/json" };
  if (target.provider === "github") {
    baseHeaders["accept"] = "application/vnd.github+json";
    baseHeaders["x-github-api-version"] = "2022-11-28";
  }
  if (!credentialRefId) return { headers: baseHeaders };

  const resolved = await ctx.credentialVault.resolveForRequest({
    credentialRefId,
    targetOrigin: target.instanceOrigin,
  });

  if (target.provider === "github") {
    baseHeaders["authorization"] = `Bearer ${resolved.token}`;
  } else if (target.provider === "gitlab") {
    baseHeaders["private-token"] = resolved.token;
  } else if (target.provider === "gitee") {
    baseHeaders["authorization"] = `token ${resolved.token}`;
  } else {
    baseHeaders["authorization"] = `Bearer ${resolved.token}`;
  }
  return { headers: baseHeaders, token: resolved.token, accountLogin: resolved.summary.platformAccountLogin };
}

function renderProfileMarkdown(
  username: string,
  instanceOrigin: string,
  repos: SourceInspectRepoItem[],
  includeForks: boolean,
): string {
  const nonForks = repos.filter(r => !r.isFork);
  const forks = repos.filter(r => r.isFork);
  const lines: string[] = [
    `# ${username} 的代码仓库目录（${instanceOrigin}/${username}）`,
    "",
    `> 归属过滤：仅包含 \`owner.login === ${username}\` 名下且凭据有权访问的仓库；不含组织仓与外部协作仓。`,
    `> 授权规则：默认优先纳入非 Fork 仓库；Fork 仓库在下方可见并标注上游，${includeForks ? "本次已显式勾选纳入" : "当前未勾选纳入"}。`,
    `> 事实边界：仓库归属 ≠ 个人代码贡献证明；具体个人职责仍需结合提交记录或本人确认。`,
    "",
    `## 非 Fork 仓库（${nonForks.length}）`,
  ];
  if (!nonForks.length) {
    lines.push("- （暂无可见的非 Fork 仓库）");
  } else {
    for (const r of nonForks) {
      lines.push(`- **${r.name}** (\`${r.fullName}\`) · 分支 \`${r.defaultBranch}\` · ${r.isPrivate ? "私有" : "公开"}${r.description ? ` — ${r.description}` : ""}`);
    }
  }
  lines.push("", `## Fork 仓库（${forks.length}，标注上游）`);
  if (!forks.length) {
    lines.push("- （无 Fork 仓库）");
  } else {
    for (const r of forks) {
      lines.push(`- **${r.name}** (\`${r.fullName}\`) · Fork${r.upstreamFullName ? ` from \`${r.upstreamFullName}\`` : ""} · 分支 \`${r.defaultBranch}\` · ${r.isPrivate ? "私有" : "公开"}${includeForks ? " · [已纳入]" : " · [默认未纳入]"}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

async function listProfileRepos(
  target: ParsedGitTarget,
  opts: { credentialRefId?: string; includePrivate?: boolean },
  ctx: AdapterContext,
): Promise<SourceInspectRepoItem[]> {
  const auth = await resolveAuthHeaders(target, opts.credentialRefId, ctx);
  const results: SourceInspectRepoItem[] = [];
  const requestedOwner = target.username.toLowerCase();

  if (target.provider === "github") {
    // When authenticated as the same user and includePrivate is requested, query /user/repos
    // with affiliation=owner and STILL strictly filter owner.login === requestedUsername
    // so organization and collaborator repos NEVER leak in!
    const useAuthenticatedList = Boolean(
      auth.token
      && opts.includePrivate
      && auth.accountLogin?.toLowerCase() === requestedOwner,
    );
    for (let page = 1; page <= 5; page++) {
      const apiUrl = useAuthenticatedList
        ? `${target.apiBase}/user/repos?affiliation=owner&per_page=100&page=${page}&sort=updated`
        : `${target.apiBase}/users/${encodeURIComponent(target.username)}/repos?type=owner&per_page=100&page=${page}&sort=updated`;
      const res = await ctx.transport.request({
        url: apiUrl,
        headers: auth.headers,
        trustedInstanceId: target.trustedInstanceId,
        signal: ctx.signal,
      });
      if (res.status === 401 || res.status === 403) {
        throw new RemoteSourceError("remote_auth_required", "GitHub 接口拒绝访问或凭据权限不足，请检查只读 PAT。", res.status);
      }
      if (res.status === 404) {
        throw new RemoteSourceError("remote_source_not_found", `未找到 GitHub 用户 ${target.username}。`, 404);
      }
      if (res.status >= 400) {
        throw new RemoteSourceError("remote_api_error", `GitHub API 返回状态 ${res.status}。`, 502);
      }
      const batch = res.json<Array<{
        name: string;
        full_name: string;
        owner?: { login?: string; type?: string };
        fork?: boolean;
        private?: boolean;
        default_branch?: string;
        description?: string | null;
        updated_at?: string;
        parent?: { full_name?: string };
      }>>();
      if (!Array.isArray(batch) || batch.length === 0) break;
      for (const item of batch) {
        const ownerLogin = item.owner?.login ?? "";
        // CRITICAL: strictly enforce owner.login === requestedUsername (never org/collaborator repos!)
        if (ownerLogin.toLowerCase() !== requestedOwner) continue;
        if (item.private && !opts.includePrivate) continue;
        results.push({
          fullName: item.full_name,
          name: item.name,
          ownerLogin,
          isFork: Boolean(item.fork),
          ...(item.parent?.full_name ? { upstreamFullName: item.parent.full_name } : {}),
          isPrivate: Boolean(item.private),
          defaultBranch: item.default_branch || "main",
          ...(item.description ? { description: item.description.slice(0, 300) } : {}),
          ...(item.updated_at ? { updatedAt: item.updated_at } : {}),
        });
      }
      if (batch.length < 100) break;
    }
    return results;
  }

  if (target.provider === "gitlab") {
    for (let page = 1; page <= 5; page++) {
      const apiUrl = `${target.apiBase}/users/${encodeURIComponent(target.username)}/projects?per_page=100&page=${page}&order_by=updated_at`;
      const res = await ctx.transport.request({
        url: apiUrl,
        headers: auth.headers,
        trustedInstanceId: target.trustedInstanceId,
        signal: ctx.signal,
      });
      if (res.status === 401 || res.status === 403) {
        throw new RemoteSourceError("remote_auth_required", "GitLab 访问受限或凭据无效。", res.status);
      }
      if (res.status >= 400) {
        throw new RemoteSourceError("remote_api_error", `GitLab API 返回状态 ${res.status}。`, 502);
      }
      const batch = res.json<Array<{
        name: string;
        path?: string;
        path_with_namespace: string;
        namespace?: { path?: string; full_path?: string };
        forked_from_project?: { path_with_namespace?: string };
        visibility?: string;
        default_branch?: string;
        description?: string | null;
        last_activity_at?: string;
      }>>();
      if (!Array.isArray(batch) || batch.length === 0) break;
      for (const item of batch) {
        const ownerLogin = item.namespace?.path ?? item.path_with_namespace.split("/")[0] ?? "";
        if (ownerLogin.toLowerCase() !== requestedOwner) continue;
        const isPrivate = item.visibility !== "public";
        if (isPrivate && !opts.includePrivate) continue;
        results.push({
          fullName: item.path_with_namespace,
          name: item.path || item.name,
          ownerLogin,
          isFork: Boolean(item.forked_from_project),
          ...(item.forked_from_project?.path_with_namespace ? { upstreamFullName: item.forked_from_project.path_with_namespace } : {}),
          isPrivate,
          defaultBranch: item.default_branch || "main",
          ...(item.description ? { description: item.description.slice(0, 300) } : {}),
          ...(item.last_activity_at ? { updatedAt: item.last_activity_at } : {}),
        });
      }
      if (batch.length < 100) break;
    }
    return results;
  }

  if (target.provider === "gitee") {
    for (let page = 1; page <= 5; page++) {
      const apiUrl = `${target.apiBase}/users/${encodeURIComponent(target.username)}/repos?type=personal&per_page=100&page=${page}&sort=updated`;
      const res = await ctx.transport.request({
        url: apiUrl,
        headers: auth.headers,
        trustedInstanceId: target.trustedInstanceId,
        signal: ctx.signal,
      });
      if (res.status >= 400) {
        throw new RemoteSourceError("remote_api_error", `Gitee API 返回状态 ${res.status}。`, res.status === 401 || res.status === 403 ? res.status : 502);
      }
      const batch = res.json<Array<{
        name: string;
        path?: string;
        full_name: string;
        owner?: { login?: string };
        fork?: boolean;
        private?: boolean;
        default_branch?: string;
        description?: string | null;
        updated_at?: string;
        parent?: { full_name?: string };
      }>>();
      if (!Array.isArray(batch) || batch.length === 0) break;
      for (const item of batch) {
        const ownerLogin = item.owner?.login ?? "";
        if (ownerLogin.toLowerCase() !== requestedOwner) continue;
        if (item.private && !opts.includePrivate) continue;
        results.push({
          fullName: item.full_name,
          name: item.path || item.name,
          ownerLogin,
          isFork: Boolean(item.fork),
          ...(item.parent?.full_name ? { upstreamFullName: item.parent.full_name } : {}),
          isPrivate: Boolean(item.private),
          defaultBranch: item.default_branch || "master",
          ...(item.description ? { description: item.description.slice(0, 300) } : {}),
          ...(item.updated_at ? { updatedAt: item.updated_at } : {}),
        });
      }
      if (batch.length < 100) break;
    }
    return results;
  }

  return results;
}

async function inspectSingleRepo(
  target: ParsedGitTarget,
  requestedBranch: string | undefined,
  credentialRefId: string | undefined,
  ctx: AdapterContext,
): Promise<{
  defaultBranch: string;
  selectedBranch: string;
  pinnedCommitSha: string;
  branches: string[];
  isPrivate: boolean;
}> {
  if (target.provider === "git_generic" || target.isLocalTestRepo) {
    const auth = target.isLocalTestRepo
      ? { headers: {}, token: undefined, accountLogin: undefined }
      : await resolveAuthHeaders(target, credentialRefId, ctx);
    const ref = await ctx.ephemeralClones.resolveRemoteRef({
      remoteUrl: target.cloneUrl,
      branch: requestedBranch ?? target.branchFromUrl,
      token: auth.token,
      username: auth.accountLogin,
      trustedInstanceId: target.trustedInstanceId,
      signal: ctx.signal,
    });
    return {
      defaultBranch: ref.branch,
      selectedBranch: ref.branch,
      pinnedCommitSha: ref.commitSha,
      branches: ref.branches,
      isPrivate: Boolean(credentialRefId || target.trustedInstanceId),
    };
  }

  const auth = await resolveAuthHeaders(target, credentialRefId, ctx);
  const fullName = target.repoFullName!;
  const encodedFull = encodeURIComponent(fullName);

  if (target.provider === "github") {
    const repoRes = await ctx.transport.request({
      url: `${target.apiBase}/repos/${fullName}`,
      headers: auth.headers,
      trustedInstanceId: target.trustedInstanceId,
      signal: ctx.signal,
    });
    if (repoRes.status === 401 || repoRes.status === 403) {
      throw new RemoteSourceError("remote_auth_required", "需要提供有权限的 GitHub 只读 PAT 才能读取该仓库。", repoRes.status);
    }
    if (repoRes.status === 404) {
      throw new RemoteSourceError("remote_source_not_found", "未找到该 GitHub 仓库（如为私有仓库，请先选择对应的只读 PAT）。", 404);
    }
    if (repoRes.status >= 400) {
      throw new RemoteSourceError("remote_api_error", `GitHub 仓库接口返回状态 ${repoRes.status}。`, 502);
    }
    const repoInfo = repoRes.json<{ default_branch?: string; private?: boolean }>();
    const defaultBranch = repoInfo.default_branch || "main";
    const selectedBranch = requestedBranch ?? target.branchFromUrl ?? defaultBranch;

    const branchRes = await ctx.transport.request({
      url: `${target.apiBase}/repos/${fullName}/branches/${encodeURIComponent(selectedBranch)}`,
      headers: auth.headers,
      trustedInstanceId: target.trustedInstanceId,
      signal: ctx.signal,
    });
    if (branchRes.status === 404) {
      throw new RemoteSourceError("branch_not_found", `仓库 ${fullName} 中不存在分支 ${selectedBranch}。`, 404);
    }
    if (branchRes.status >= 400) {
      throw new RemoteSourceError("remote_api_error", `获取分支提交失败（状态 ${branchRes.status}）。`, 502);
    }
    const branchData = branchRes.json<{ commit?: { sha?: string } }>();
    const pinnedCommitSha = branchData.commit?.sha;
    if (!pinnedCommitSha) {
      throw new RemoteSourceError("pinned_commit_unavailable", "无法获取目标分支的精确 Commit SHA。", 502);
    }
    let branches = [defaultBranch];
    try {
      const listRes = await ctx.transport.request({
        url: `${target.apiBase}/repos/${fullName}/branches?per_page=100`,
        headers: auth.headers,
        trustedInstanceId: target.trustedInstanceId,
        signal: ctx.signal,
      });
      if (listRes.status === 200) {
        const items = listRes.json<Array<{ name?: string }>>();
        branches = items.map(b => b.name).filter((n): n is string => Boolean(n));
      }
    } catch { /* non-fatal */ }
    if (!branches.includes(selectedBranch)) branches.push(selectedBranch);
    return { defaultBranch, selectedBranch, pinnedCommitSha, branches, isPrivate: Boolean(repoInfo.private) };
  }

  if (target.provider === "gitlab") {
    const repoRes = await ctx.transport.request({
      url: `${target.apiBase}/projects/${encodedFull}`,
      headers: auth.headers,
      trustedInstanceId: target.trustedInstanceId,
      signal: ctx.signal,
    });
    if (repoRes.status === 401 || repoRes.status === 403 || repoRes.status === 404) {
      throw new RemoteSourceError("remote_auth_required", "无法读取 GitLab 项目（请核对地址、内网实例登记与只读 Token）。", repoRes.status);
    }
    if (repoRes.status >= 400) {
      throw new RemoteSourceError("remote_api_error", `GitLab 项目接口返回状态 ${repoRes.status}。`, 502);
    }
    const repoInfo = repoRes.json<{ default_branch?: string; visibility?: string }>();
    const defaultBranch = repoInfo.default_branch || "main";
    const selectedBranch = requestedBranch ?? target.branchFromUrl ?? defaultBranch;

    const branchRes = await ctx.transport.request({
      url: `${target.apiBase}/projects/${encodedFull}/repository/branches/${encodeURIComponent(selectedBranch)}`,
      headers: auth.headers,
      trustedInstanceId: target.trustedInstanceId,
      signal: ctx.signal,
    });
    if (branchRes.status >= 400) {
      throw new RemoteSourceError("branch_not_found", `未找到 GitLab 分支 ${selectedBranch}。`, branchRes.status === 404 ? 404 : 502);
    }
    const branchData = branchRes.json<{ commit?: { id?: string } }>();
    const pinnedCommitSha = branchData.commit?.id;
    if (!pinnedCommitSha) throw new RemoteSourceError("pinned_commit_unavailable", "无法获取 GitLab 分支 Commit SHA。", 502);
    return {
      defaultBranch,
      selectedBranch,
      pinnedCommitSha,
      branches: [...new Set([defaultBranch, selectedBranch])],
      isPrivate: repoInfo.visibility !== "public",
    };
  }

  // Gitee
  const repoRes = await ctx.transport.request({
    url: `${target.apiBase}/repos/${fullName}`,
    headers: auth.headers,
    trustedInstanceId: target.trustedInstanceId,
    signal: ctx.signal,
  });
  if (repoRes.status >= 400) {
    throw new RemoteSourceError("remote_auth_required", `Gitee 仓库访问失败（状态 ${repoRes.status}）。`, repoRes.status);
  }
  const repoInfo = repoRes.json<{ default_branch?: string; private?: boolean }>();
  const defaultBranch = repoInfo.default_branch || "master";
  const selectedBranch = requestedBranch ?? target.branchFromUrl ?? defaultBranch;
  const branchRes = await ctx.transport.request({
    url: `${target.apiBase}/repos/${fullName}/branches/${encodeURIComponent(selectedBranch)}`,
    headers: auth.headers,
    trustedInstanceId: target.trustedInstanceId,
    signal: ctx.signal,
  });
  if (branchRes.status >= 400) {
    throw new RemoteSourceError("branch_not_found", `未找到 Gitee 分支 ${selectedBranch}。`, branchRes.status === 404 ? 404 : 502);
  }
  const branchData = branchRes.json<{ commit?: { sha?: string } }>();
  const pinnedCommitSha = branchData.commit?.sha;
  if (!pinnedCommitSha) throw new RemoteSourceError("pinned_commit_unavailable", "无法获取 Gitee 分支 Commit SHA。", 502);
  return {
    defaultBranch,
    selectedBranch,
    pinnedCommitSha,
    branches: [...new Set([defaultBranch, selectedBranch])],
    isPrivate: Boolean(repoInfo.private),
  };
}

async function listRepoDirectoryFromCloud(
  target: ParsedGitTarget,
  commitSha: string,
  relDir: string,
  credentialRefId: string | undefined,
  ctx: AdapterContext,
): Promise<{ entries: { path: string; kind: "file" | "directory" }[]; truncated: boolean }> {
  const auth = await resolveAuthHeaders(target, credentialRefId, ctx);
  const fullName = target.repoFullName!;
  const encodedFull = encodeURIComponent(fullName);

  if (target.provider === "github") {
    // Try recursive tree at root first; if `truncated: true`, fall back seamlessly
    // to on-demand single-level directory API (`GET /contents/{dir}?ref={commitSha}`)!
    if (!relDir) {
      const treeRes = await ctx.transport.request({
        url: `${target.apiBase}/repos/${fullName}/git/trees/${encodeURIComponent(commitSha)}?recursive=1`,
        headers: auth.headers,
        trustedInstanceId: target.trustedInstanceId,
        signal: ctx.signal,
      });
      if (treeRes.status === 200) {
        const treeData = treeRes.json<{ truncated?: boolean; tree?: Array<{ path?: string; type?: string }> }>();
        if (!treeData.truncated && Array.isArray(treeData.tree)) {
          const topEntries = new Map<string, "file" | "directory">();
          for (const item of treeData.tree) {
            if (!item.path) continue;
            const segments = item.path.split("/");
            if (segments.some(isDeniedPathSegment)) continue;
            const top = segments[0]!;
            if (segments.length > 1 || item.type === "tree") {
              topEntries.set(top, "directory");
            } else if (item.type === "blob" && isAllowedRemoteTextPath(top)) {
              if (!topEntries.has(top)) topEntries.set(top, "file");
            }
          }
          const entries = [...topEntries.entries()]
            .map(([entryPath, kind]) => ({ path: entryPath, kind }))
            .sort((a, b) => a.path.localeCompare(b.path));
          return { entries: entries.slice(0, 150), truncated: entries.length > 150 };
        }
        // `truncated: true` on large repo -> fall through to single-level /contents API!
      }
    }

    const encodedDir = relDir ? relDir.split("/").map(encodeURIComponent).join("/") : "";
    const contentsUrl = `${target.apiBase}/repos/${fullName}/contents/${encodedDir}?ref=${encodeURIComponent(commitSha)}`;
    const res = await ctx.transport.request({
      url: contentsUrl,
      headers: auth.headers,
      trustedInstanceId: target.trustedInstanceId,
      signal: ctx.signal,
    });
    if (res.status >= 400) {
      throw new RemoteSourceError("remote_list_failed", `列目录失败（状态 ${res.status}）。`, res.status === 404 ? 404 : 502);
    }
    const items = res.json<Array<{ name?: string; path?: string; type?: string }> | { name?: string; path?: string; type?: string }>();
    const list = Array.isArray(items) ? items : [items];
    const entries: { path: string; kind: "file" | "directory" }[] = [];
    for (const item of list) {
      if (!item.path || !item.name) continue;
      if (item.path.split("/").some(isDeniedPathSegment)) continue;
      if (item.type === "dir") entries.push({ path: item.path, kind: "directory" });
      else if (item.type === "file" && isAllowedRemoteTextPath(item.path)) entries.push({ path: item.path, kind: "file" });
    }
    entries.sort((a, b) => a.path.localeCompare(b.path));
    return { entries: entries.slice(0, 150), truncated: entries.length > 150 };
  }

  if (target.provider === "gitlab") {
    const query = new URLSearchParams({ ref: commitSha, per_page: "100" });
    if (relDir) query.set("path", relDir);
    const res = await ctx.transport.request({
      url: `${target.apiBase}/projects/${encodedFull}/repository/tree?${query.toString()}`,
      headers: auth.headers,
      trustedInstanceId: target.trustedInstanceId,
      signal: ctx.signal,
    });
    if (res.status >= 400) {
      throw new RemoteSourceError("remote_list_failed", `GitLab 列目录失败（状态 ${res.status}）。`, 502);
    }
    const items = res.json<Array<{ path?: string; type?: string }>>();
    const entries: { path: string; kind: "file" | "directory" }[] = [];
    for (const item of items) {
      if (!item.path || item.path.split("/").some(isDeniedPathSegment)) continue;
      if (item.type === "tree") entries.push({ path: item.path, kind: "directory" });
      else if (item.type === "blob" && isAllowedRemoteTextPath(item.path)) entries.push({ path: item.path, kind: "file" });
    }
    entries.sort((a, b) => a.path.localeCompare(b.path));
    return { entries, truncated: items.length >= 100 };
  }

  if (target.provider === "gitee") {
    const encodedDir = relDir ? relDir.split("/").map(encodeURIComponent).join("/") : "";
    const res = await ctx.transport.request({
      url: `${target.apiBase}/repos/${fullName}/contents/${encodedDir}?ref=${encodeURIComponent(commitSha)}`,
      headers: auth.headers,
      trustedInstanceId: target.trustedInstanceId,
      signal: ctx.signal,
    });
    if (res.status >= 400) {
      throw new RemoteSourceError("remote_list_failed", `Gitee 列目录失败（状态 ${res.status}）。`, 502);
    }
    const items = res.json<Array<{ path?: string; type?: string }>>();
    const entries: { path: string; kind: "file" | "directory" }[] = [];
    for (const item of Array.isArray(items) ? items : []) {
      if (!item.path || item.path.split("/").some(isDeniedPathSegment)) continue;
      if (item.type === "dir") entries.push({ path: item.path, kind: "directory" });
      else if (item.type === "file" && isAllowedRemoteTextPath(item.path)) entries.push({ path: item.path, kind: "file" });
    }
    entries.sort((a, b) => a.path.localeCompare(b.path));
    return { entries, truncated: entries.length >= 100 };
  }

  throw new RemoteSourceError("cloud_api_unavailable", "通用 Git 仓库走临时浅克隆列目录。", 501);
}

async function readRepoFileFromCloud(
  target: ParsedGitTarget,
  commitSha: string,
  relPath: string,
  credentialRefId: string | undefined,
  ctx: AdapterContext,
): Promise<Buffer> {
  const auth = await resolveAuthHeaders(target, credentialRefId, ctx);
  const fullName = target.repoFullName!;
  const encodedFull = encodeURIComponent(fullName);

  if (target.provider === "github") {
    const encodedPath = relPath.split("/").map(encodeURIComponent).join("/");
    const res = await ctx.transport.request({
      url: `${target.apiBase}/repos/${fullName}/contents/${encodedPath}?ref=${encodeURIComponent(commitSha)}`,
      headers: auth.headers,
      trustedInstanceId: target.trustedInstanceId,
      maxResponseBytes: 1_500_000,
      signal: ctx.signal,
    });
    if (res.status === 404) throw new RemoteSourceError("path_denied", `文件 ${relPath} 在提交 ${commitSha.slice(0, 10)} 中不存在。`, 404);
    if (res.status >= 400) throw new RemoteSourceError("remote_read_failed", `读取远端文件失败（状态 ${res.status}）。`, 502);
    const data = res.json<{ content?: string; encoding?: string; type?: string; size?: number }>();
    if (data.type && data.type !== "file") throw new RemoteSourceError("file_required", "目标路径不是普通文件。", 422);
    if (data.encoding === "base64" && typeof data.content === "string") {
      return Buffer.from(data.content.replace(/\s+/g, ""), "base64");
    }
    throw new RemoteSourceError("remote_read_failed", "远端文件过大或编码不受支持。", 422);
  }

  if (target.provider === "gitlab") {
    const res = await ctx.transport.request({
      url: `${target.apiBase}/projects/${encodedFull}/repository/files/${encodeURIComponent(relPath)}/raw?ref=${encodeURIComponent(commitSha)}`,
      headers: auth.headers,
      trustedInstanceId: target.trustedInstanceId,
      maxResponseBytes: 1_500_000,
      signal: ctx.signal,
    });
    if (res.status === 404) throw new RemoteSourceError("path_denied", `文件 ${relPath} 不存在。`, 404);
    if (res.status >= 400) throw new RemoteSourceError("remote_read_failed", `GitLab 文件读取失败（状态 ${res.status}）。`, 502);
    return res.bytes;
  }

  if (target.provider === "gitee") {
    const encodedPath = relPath.split("/").map(encodeURIComponent).join("/");
    const res = await ctx.transport.request({
      url: `${target.apiBase}/repos/${fullName}/contents/${encodedPath}?ref=${encodeURIComponent(commitSha)}`,
      headers: auth.headers,
      trustedInstanceId: target.trustedInstanceId,
      maxResponseBytes: 1_500_000,
      signal: ctx.signal,
    });
    if (res.status >= 400) throw new RemoteSourceError("remote_read_failed", `Gitee 文件读取失败（状态 ${res.status}）。`, res.status === 404 ? 404 : 502);
    const data = res.json<{ content?: string; encoding?: string }>();
    if (data.encoding === "base64" && typeof data.content === "string") {
      return Buffer.from(data.content.replace(/\s+/g, ""), "base64");
    }
    throw new RemoteSourceError("remote_read_failed", "Gitee 文件编码不受支持。", 422);
  }

  throw new RemoteSourceError("cloud_api_unavailable", "通用 Git 仓库走临时浅克隆读取。", 501);
}

async function listLocalCheckoutDir(root: string, relDir: string): Promise<{ entries: { path: string; kind: "file" | "directory" }[]; truncated: boolean }> {
  const targetDir = relDir ? path.join(root, ...relDir.split("/")) : root;
  const dirEntries = await fs.readdir(targetDir, { withFileTypes: true }).catch(() => {
    throw new RemoteSourceError("path_denied", "目录不存在。", 404);
  });
  const entries: { path: string; kind: "file" | "directory" }[] = [];
  for (const entry of dirEntries) {
    if (entry.isSymbolicLink() || isDeniedPathSegment(entry.name)) continue;
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) entries.push({ path: rel, kind: "directory" });
    else if (entry.isFile() && isAllowedRemoteTextPath(rel)) entries.push({ path: rel, kind: "file" });
  }
  entries.sort((a, b) => a.path.localeCompare(b.path));
  return { entries: entries.slice(0, 150), truncated: entries.length > 150 };
}

async function searchLocalCheckout(
  grant: UnderstandingGrant,
  checkoutDir: string,
  relDir: string,
  query: string,
  maxEvidenceFiles: number,
  pinnedCommitSha: string,
  branch: string | undefined,
  ctx: AdapterContext,
  pathPrefix = "",
): Promise<RemoteSearchResult> {
  const queue = [relDir];
  const evidence: UnderstandingEvidence[] = [];
  let scanned = 0;
  let files = 0;
  let skipped = 0;
  let matchedFiles = 0;

  while (queue.length && scanned < 2000 && files < 150 && evidence.length < 20 && matchedFiles < maxEvidenceFiles) {
    const current = queue.shift()!;
    const absDir = current ? path.join(checkoutDir, ...current.split("/")) : checkoutDir;
    const entries = await fs.readdir(absDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      ctx.signal?.throwIfAborted();
      if (++scanned >= 2000 || files >= 150 || evidence.length >= 20 || matchedFiles >= maxEvidenceFiles) break;
      if (entry.isSymbolicLink() || isDeniedPathSegment(entry.name)) continue;
      const childRel = current ? `${current}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (childRel.split("/").length <= 12) queue.push(childRel);
        continue;
      }
      if (!entry.isFile() || !isAllowedRemoteTextPath(childRel)) continue;
      files++;
      try {
        const bytes = await fs.readFile(path.join(absDir, entry.name));
        const screened = decodeAndScreenUtf8(bytes);
        const virtualPath = pathPrefix ? `${pathPrefix}/${childRel}` : childRel;
        const matches = searchTextLines(grant, virtualPath, screened.text, screened.hash, query, 20 - evidence.length, {
          pinnedCommitSha,
          branch,
        });
        if (matches.length > 0) {
          // Persist matched file snapshot immediately so Day 2 offline recheck works!
          const saved = await ctx.snapshotStore.putTextFile(grant.id, virtualPath, bytes, {
            branch,
            pinnedCommitSha,
          });
          for (const m of matches) {
            m.offlineVerifiable = saved.offlineVerifiable;
            m.snapshotStatus = saved.snapshotStatus;
            m.verificationBasis = saved.persisted ? "snapshot_offline" : "remote_live";
            evidence.push(m);
          }
          matchedFiles++;
        }
      } catch {
        skipped++;
      }
    }
  }
  return {
    evidence,
    skipped,
    truncated: queue.length > 0 || scanned >= 2000 || files >= 150 || evidence.length >= 20 || matchedFiles >= maxEvidenceFiles,
  };
}

/**
 * Unified Git Platform Adapter supporting GitHub, Gitee, GitLab (cloud & registered
 * enterprise intranet instances), and generic Git repositories.
 * - Single repo: branch selection + exact `pinnedCommitSha` + large-repo `truncated: true`
 *   fallback + commit-pinned ephemeral shallow clone search (AC-1, AC-6).
 * - Personal homepage: strict `owner.login === requestedUsername` filter + non-Fork priority
 *   with visible Fork upstream attribution + default-branch search caveat (AC-8).
 */
export class GitPlatformAdapter implements RemoteSourceAdapter {
  readonly id = "git-platform";

  async canHandle(url: string, ctx: AdapterContext): Promise<boolean> {
    return Boolean(await parseGitUrl(url, undefined, ctx));
  }

  async inspect(input: SourceInspectRequest, ctx: AdapterContext): Promise<SourceInspectResult> {
    const target = await parseGitUrl(input.url, input.instanceId, ctx);
    if (!target) {
      throw new RemoteSourceError("unsupported_source_url", "该链接不是受支持的代码托管平台地址。", 400);
    }

    if (target.kind === "git_profile") {
      const repos = await listProfileRepos(target, {
        credentialRefId: input.credentialRefId,
        includePrivate: input.includePrivate,
      }, ctx);
      const nonForkCount = repos.filter(r => !r.isFork).length;
      const forkCount = repos.filter(r => r.isFork).length;
      const privateCount = repos.filter(r => r.isPrivate).length;
      const visibility = target.trustedInstanceId
        ? "intranet"
        : (input.includePrivate || privateCount > 0 ? "private" : "public");
      return {
        url: `${target.instanceOrigin}/${target.username}`,
        label: `${target.username}（${target.provider} 主页）`,
        sourceKind: "git_profile",
        provider: target.provider,
        readMode: "hybrid",
        visibility,
        instanceOrigin: target.instanceOrigin,
        ...(target.trustedInstanceId ? { instanceId: target.trustedInstanceId } : {}),
        username: target.username,
        nonForkRepoCount: nonForkCount,
        forkRepoCount: forkCount,
        privateRepoCount: privateCount,
        repos,
        continuousSyncNotice: "含以后新增的符合本次所选条件（公开/私有/非 Fork）的仓库；组织仓与外部协作仓需单独添加。",
        defaultEgressPolicy: { mode: "local_only" },
        warnings: [
          "主页授权默认优先读取非 Fork 仓库；Fork 仓库在目录中可见并标明上游，可显式勾选纳入。",
          "主页全局搜索仅覆盖默认分支；返回 0 命中绝不作为「无相关经验」的依据。",
        ],
      };
    }

    const info = await inspectSingleRepo(target, input.branch, input.credentialRefId, ctx);
    const visibility = target.trustedInstanceId
      ? "intranet"
      : (info.isPrivate ? "private" : "public");
    return {
      url: target.isLocalTestRepo ? target.cloneUrl : `${target.instanceOrigin}/${target.repoFullName}`,
      label: `${target.repoFullName} (${info.selectedBranch})`,
      sourceKind: "git_repo",
      provider: target.provider,
      readMode: target.provider === "git_generic" ? "ephemeral_clone" : "hybrid",
      visibility,
      instanceOrigin: target.instanceOrigin,
      ...(target.trustedInstanceId ? { instanceId: target.trustedInstanceId } : {}),
      defaultBranch: info.defaultBranch,
      branches: info.branches,
      pinnedCommitSha: info.pinnedCommitSha,
      username: target.username,
      repoFullName: target.repoFullName,
      defaultEgressPolicy: { mode: "local_only" },
      warnings: info.selectedBranch !== info.defaultBranch
        ? [`已指定非默认分支 ${info.selectedBranch} 并锁定提交 ${info.pinnedCommitSha.slice(0, 10)}；搜索将通过锁定提交的临时浅克隆完成并在结束后清零。`]
        : [],
    };
  }

  async resolveGrant(input: RemoteGrantRequest, ctx: AdapterContext): Promise<UnderstandingGrant> {
    const target = await parseGitUrl(input.url, input.instanceId, ctx);
    if (!target) {
      throw new RemoteSourceError("unsupported_source_url", "无法解析该代码仓库或个人主页链接。", 400);
    }

    if (target.kind === "git_profile") {
      const visibility = input.visibility
        ?? (target.trustedInstanceId ? "intranet" : (input.includePrivate ? "private" : "public"));
      const egressPolicy = visibility === "private" || visibility === "intranet"
        ? (input.contentEgressPolicy ?? { mode: "local_only" })
        : input.contentEgressPolicy;
      return {
        id: `remote_grant_${randomUUID()}`,
        path: `${target.instanceOrigin}/${target.username}`,
        label: input.label ?? `${target.username}（${target.provider} 主页）`,
        createdAt: new Date().toISOString(),
        sourceKind: "git_profile",
        provider: target.provider,
        readMode: "hybrid",
        visibility,
        scope: {
          url: `${target.instanceOrigin}/${target.username}`,
          instanceOrigin: target.instanceOrigin,
          ...(target.trustedInstanceId ? { instanceId: target.trustedInstanceId } : {}),
          username: target.username,
          includeForks: input.includeForks ?? false,
          includePrivate: input.includePrivate ?? (visibility !== "public"),
          ...(input.credentialRefId ? { credentialRefId: input.credentialRefId } : {}),
          ...(input.selectedRepos?.length ? { selectedRepos: input.selectedRepos } : {}),
          continuousSync: true,
        },
        ...(egressPolicy ? { contentEgressPolicy: egressPolicy } : {}),
        ...(input.libraryItemId ? { libraryItemId: input.libraryItemId } : {}),
      };
    }

    let selectedBranch = input.branch ?? target.branchFromUrl;
    let pinnedCommitSha = input.pinnedCommitSha;
    let detectedPrivate = false;
    if (!pinnedCommitSha) {
      const info = await inspectSingleRepo(target, selectedBranch, input.credentialRefId, ctx);
      selectedBranch = info.selectedBranch;
      pinnedCommitSha = info.pinnedCommitSha;
      detectedPrivate = info.isPrivate;
    }

    const visibility = input.visibility
      ?? (target.trustedInstanceId ? "intranet" : (detectedPrivate || input.credentialRefId ? "private" : "public"));
    const egressPolicy = visibility === "private" || visibility === "intranet"
      ? (input.contentEgressPolicy ?? { mode: "local_only" })
      : input.contentEgressPolicy;
    const canonicalUrl = target.isLocalTestRepo ? target.cloneUrl : `${target.instanceOrigin}/${target.repoFullName}`;

    return {
      id: `remote_grant_${randomUUID()}`,
      path: canonicalUrl,
      label: input.label ?? `${target.repoFullName}${selectedBranch ? ` (${selectedBranch})` : ""}`,
      createdAt: new Date().toISOString(),
      sourceKind: "git_repo",
      provider: target.provider,
      readMode: target.provider === "git_generic" ? "ephemeral_clone" : "hybrid",
      visibility,
      scope: {
        url: canonicalUrl,
        ...(selectedBranch ? { branch: selectedBranch } : {}),
        pinnedCommitSha,
        instanceOrigin: target.instanceOrigin,
        ...(target.trustedInstanceId ? { instanceId: target.trustedInstanceId } : {}),
        username: target.username,
        repoFullName: target.repoFullName,
        ...(input.credentialRefId ? { credentialRefId: input.credentialRefId } : {}),
        ...(target.subpathFromUrl ? { subpath: target.subpathFromUrl } : {}),
      },
      ...(egressPolicy ? { contentEgressPolicy: egressPolicy } : {}),
      ...(input.libraryItemId ? { libraryItemId: input.libraryItemId } : {}),
    };
  }

  private async resolveRepoTargetFromGrant(grant: UnderstandingGrant, ctx: AdapterContext): Promise<ParsedGitTarget> {
    const url = grant.scope?.url ?? grant.path;
    const target = await parseGitUrl(url, grant.scope?.instanceId, ctx);
    if (!target) throw new RemoteSourceError("grant_invalid", "无法解析该远程 Git 授权配置。", 400);
    return target;
  }

  /** Enforces `grant.scope.subpath` prefix containment across list, readFile, and search. */
  private resolveScopedSubpath(grant: UnderstandingGrant, relPath: string, operation: "list" | "read" | "search"): string {
    const cleanRel = normalizeVirtualPath(relPath);
    const rawSubpath = grant.scope?.subpath;
    if (!rawSubpath) return cleanRel;
    const subpath = normalizeVirtualPath(rawSubpath);
    if (!subpath) return cleanRel;
    if (!cleanRel) {
      if (operation === "read") {
        throw new RemoteSourceError("path_denied", `文件路径超出授权子目录范围（${subpath}）。`, 403);
      }
      return subpath;
    }
    if (cleanRel !== subpath && !cleanRel.startsWith(`${subpath}/`)) {
      throw new RemoteSourceError("path_denied", `路径 ${cleanRel} 超出授权子目录范围（${subpath}）。`, 403);
    }
    return cleanRel;
  }

  async list(grant: UnderstandingGrant, relPath: string, ctx: AdapterContext): Promise<{
    entries: { path: string; kind: "file" | "directory" }[];
    truncated: boolean;
  }> {
    const cleanRel = this.resolveScopedSubpath(grant, relPath, "list");
    const target = await this.resolveRepoTargetFromGrant(grant, ctx);

    if (grant.sourceKind === "git_profile") {
      const repos = await listProfileRepos(target, {
        credentialRefId: grant.scope?.credentialRefId,
        includePrivate: grant.scope?.includePrivate,
      }, ctx);
      const includeForks = grant.scope?.includeForks === true;
      const selected = grant.scope?.selectedRepos?.length ? new Set(grant.scope.selectedRepos) : undefined;
      const eligible = repos.filter(r =>
        (includeForks || !r.isFork) && (!selected || selected.has(r.name) || selected.has(r.fullName)),
      );
      if (!cleanRel) {
        const entries: { path: string; kind: "file" | "directory" }[] = [
          { path: "_profile.md", kind: "file" },
          ...eligible.map(r => ({ path: r.name, kind: "directory" as const })),
        ];
        return { entries, truncated: false };
      }
      const [repoName, ...rest] = cleanRel.split("/");
      const matched = eligible.find(r => r.name === repoName);
      if (!matched) {
        throw new RemoteSourceError("path_denied", `仓库 ${repoName} 不在本次主页授权范围内（请检查是否属于 Fork 或协作仓）。`, 403);
      }
      const subTarget: ParsedGitTarget = {
        ...target,
        kind: "git_repo",
        repo: matched.name,
        repoFullName: matched.fullName,
        cloneUrl: `${target.instanceOrigin}/${matched.fullName}.git`,
      };
      const repoInfo = await inspectSingleRepo(subTarget, matched.defaultBranch, grant.scope?.credentialRefId, ctx);
      const inner = await listRepoDirectoryFromCloud(subTarget, repoInfo.pinnedCommitSha, rest.join("/"), grant.scope?.credentialRefId, ctx);
      return {
        entries: inner.entries.map(e => ({ ...e, path: `${matched.name}/${e.path}` })),
        truncated: inner.truncated,
      };
    }

    const commitSha = grant.scope?.pinnedCommitSha;
    if (!commitSha) throw new RemoteSourceError("pinned_commit_unavailable", "该仓库授权缺少锁定提交 SHA。", 409);

    if (target.provider === "git_generic" || target.isLocalTestRepo) {
      const auth = target.isLocalTestRepo
        ? { token: undefined, accountLogin: undefined }
        : await resolveAuthHeaders(target, grant.scope?.credentialRefId, ctx);
      return ctx.ephemeralClones.withPinnedCheckout({
        grantId: grant.id,
        remoteUrl: target.cloneUrl,
        branch: grant.scope?.branch,
        pinnedCommitSha: commitSha,
        token: auth.token,
        username: auth.accountLogin,
        trustedInstanceId: target.trustedInstanceId,
        signal: ctx.signal,
      }, dir => listLocalCheckoutDir(dir, cleanRel));
    }

    return listRepoDirectoryFromCloud(target, commitSha, cleanRel, grant.scope?.credentialRefId, ctx);
  }

  async readFile(grant: UnderstandingGrant, relPath: string, ctx: AdapterContext): Promise<RemoteReadPayload> {
    const cleanRel = this.resolveScopedSubpath(grant, relPath, "read");
    if (!cleanRel || !isAllowedRemoteTextPath(cleanRel)) {
      throw new RemoteSourceError("file_type_denied", "仅允许读取受支持的文本源码或文档文件。", 422);
    }
    const target = await this.resolveRepoTargetFromGrant(grant, ctx);

    if (grant.sourceKind === "git_profile") {
      const repos = await listProfileRepos(target, {
        credentialRefId: grant.scope?.credentialRefId,
        includePrivate: grant.scope?.includePrivate,
      }, ctx);
      const includeForks = grant.scope?.includeForks === true;
      if (cleanRel === "_profile.md") {
        const md = renderProfileMarkdown(target.username, target.instanceOrigin, repos, includeForks);
        return { bytes: Buffer.from(md, "utf8"), verificationBasis: "remote_live" };
      }
      const selected = grant.scope?.selectedRepos?.length ? new Set(grant.scope.selectedRepos) : undefined;
      const [repoName, ...rest] = cleanRel.split("/");
      const innerPath = rest.join("/");
      if (!innerPath) throw new RemoteSourceError("file_required", "请指定仓库内的具体文件路径。", 422);
      const matched = repos.find(r =>
        r.name === repoName
        && (includeForks || !r.isFork)
        && (!selected || selected.has(r.name) || selected.has(r.fullName)),
      );
      if (!matched) {
        throw new RemoteSourceError("path_denied", `仓库 ${repoName} 不在本次主页授权范围内。`, 403);
      }
      const subTarget: ParsedGitTarget = {
        ...target,
        kind: "git_repo",
        repo: matched.name,
        repoFullName: matched.fullName,
        cloneUrl: `${target.instanceOrigin}/${matched.fullName}.git`,
      };
      const repoInfo = await inspectSingleRepo(subTarget, matched.defaultBranch, grant.scope?.credentialRefId, ctx);
      const bytes = await readRepoFileFromCloud(subTarget, repoInfo.pinnedCommitSha, innerPath, grant.scope?.credentialRefId, ctx);
      return {
        bytes,
        branch: repoInfo.selectedBranch,
        pinnedCommitSha: repoInfo.pinnedCommitSha,
        verificationBasis: "remote_live",
      };
    }

    const commitSha = grant.scope?.pinnedCommitSha;
    if (!commitSha) throw new RemoteSourceError("pinned_commit_unavailable", "该仓库授权缺少锁定提交 SHA。", 409);

    if (target.provider === "git_generic" || target.isLocalTestRepo) {
      const auth = target.isLocalTestRepo
        ? { token: undefined, accountLogin: undefined }
        : await resolveAuthHeaders(target, grant.scope?.credentialRefId, ctx);
      const bytes = await ctx.ephemeralClones.withPinnedCheckout({
        grantId: grant.id,
        remoteUrl: target.cloneUrl,
        branch: grant.scope?.branch,
        pinnedCommitSha: commitSha,
        token: auth.token,
        username: auth.accountLogin,
        trustedInstanceId: target.trustedInstanceId,
        signal: ctx.signal,
      }, async dir => {
        const full = path.join(dir, ...cleanRel.split("/"));
        const stat = await fs.lstat(full).catch(() => undefined);
        if (!stat || !stat.isFile() || stat.isSymbolicLink()) {
          throw new RemoteSourceError("path_denied", `文件 ${cleanRel} 不存在或为符号链接。`, 404);
        }
        return fs.readFile(full);
      });
      return {
        bytes,
        branch: grant.scope?.branch,
        pinnedCommitSha: commitSha,
        verificationBasis: "remote_live",
      };
    }

    const bytes = await readRepoFileFromCloud(target, commitSha, cleanRel, grant.scope?.credentialRefId, ctx);
    return {
      bytes,
      branch: grant.scope?.branch,
      pinnedCommitSha: commitSha,
      verificationBasis: "remote_live",
    };
  }

  async search(
    grant: UnderstandingGrant,
    relPath: string,
    query: string,
    opts: { maxEvidenceFiles?: number },
    ctx: AdapterContext,
  ): Promise<RemoteSearchResult> {
    if (!query.trim() || query.length > 200) {
      throw new RemoteSourceError("query_invalid", "请提供 1–200 字符的字面搜索词。", 422);
    }
    const cleanRel = this.resolveScopedSubpath(grant, relPath, "search");
    const maxEvidenceFiles = Math.max(1, Math.min(20, opts.maxEvidenceFiles ?? 12));
    const target = await this.resolveRepoTargetFromGrant(grant, ctx);

    if (grant.sourceKind === "git_profile") {
      // Homepage search: explicitly mark defaultBranchOnly + absenceNotProven so 0 hits
      // can NEVER be used as proof of missing experience!
      const repos = await listProfileRepos(target, {
        credentialRefId: grant.scope?.credentialRefId,
        includePrivate: grant.scope?.includePrivate,
      }, ctx);
      const includeForks = grant.scope?.includeForks === true;
      const selected = grant.scope?.selectedRepos?.length ? new Set(grant.scope.selectedRepos) : undefined;
      const eligible = repos.filter(r =>
        (includeForks || !r.isFork) && (!selected || selected.has(r.name) || selected.has(r.fullName)),
      );
      if (cleanRel) {
        const [repoName, ...rest] = cleanRel.split("/");
        const matched = eligible.find(r => r.name === repoName);
        if (!matched) throw new RemoteSourceError("path_denied", `仓库 ${repoName} 不在本次授权范围内。`, 403);
        const subTarget: ParsedGitTarget = {
          ...target,
          kind: "git_repo",
          repo: matched.name,
          repoFullName: matched.fullName,
          cloneUrl: `${target.instanceOrigin}/${matched.fullName}.git`,
        };
        const info = await inspectSingleRepo(subTarget, matched.defaultBranch, grant.scope?.credentialRefId, ctx);
        const auth = await resolveAuthHeaders(subTarget, grant.scope?.credentialRefId, ctx);
        return ctx.ephemeralClones.withPinnedCheckout({
          grantId: grant.id,
          remoteUrl: subTarget.cloneUrl,
          branch: info.selectedBranch,
          pinnedCommitSha: info.pinnedCommitSha,
          token: auth.token,
          username: auth.accountLogin,
          trustedInstanceId: subTarget.trustedInstanceId,
          signal: ctx.signal,
        }, dir => searchLocalCheckout(grant, dir, rest.join("/"), query, maxEvidenceFiles, info.pinnedCommitSha, info.selectedBranch, ctx, matched.name));
      }

      // Root profile search: match repo catalog metadata + GitHub default-branch code search (if available)
      const md = renderProfileMarkdown(target.username, target.instanceOrigin, repos, includeForks);
      const mdBytes = Buffer.from(md, "utf8");
      const screened = decodeAndScreenUtf8(mdBytes);
      const saved = await ctx.snapshotStore.putTextFile(grant.id, "_profile.md", mdBytes);
      const profileMatches = searchTextLines(grant, "_profile.md", screened.text, screened.hash, query, 10, {
        offlineVerifiable: saved.offlineVerifiable,
        snapshotStatus: saved.snapshotStatus,
        verificationBasis: saved.persisted ? "snapshot_offline" : "remote_live",
      });
      return {
        evidence: profileMatches,
        truncated: false,
        searchCaveat: {
          defaultBranchOnly: true,
          absenceNotProven: true,
          note: "主页级搜索仅覆盖仓库目录与默认分支线索；返回 0 命中绝不代表缺少该项经验，如需核实请进入具体仓库及对应分支检索。",
        },
      };
    }

    // Single repo search: ALWAYS pin strictly to `pinnedCommitSha` via EphemeralCloneManager!
    // Guarantees AC-6: HEAD === pinnedCommitSha before search; if S1 cannot be obtained,
    // throws `pinned_commit_unavailable` rather than silently searching branch tip S2;
    // and cleans up ephemeral checkout to 0 B in `finally`!
    const commitSha = grant.scope?.pinnedCommitSha;
    if (!commitSha) {
      throw new RemoteSourceError("pinned_commit_unavailable", "该仓库未锁定精确提交 SHA，无法执行版本一致检索。", 409);
    }
    const auth = target.isLocalTestRepo
      ? { token: undefined, accountLogin: undefined }
      : await resolveAuthHeaders(target, grant.scope?.credentialRefId, ctx);

    return ctx.ephemeralClones.withPinnedCheckout({
      grantId: grant.id,
      remoteUrl: target.cloneUrl,
      branch: grant.scope?.branch,
      pinnedCommitSha: commitSha,
      token: auth.token,
      username: auth.accountLogin,
      trustedInstanceId: target.trustedInstanceId,
      signal: ctx.signal,
    }, dir => searchLocalCheckout(grant, dir, cleanRel, query, maxEvidenceFiles, commitSha, grant.scope?.branch, ctx));
  }

  async checkRemoteLatest(grant: UnderstandingGrant, ctx: AdapterContext): Promise<RemoteCheckLatestResult> {
    const target = await this.resolveRepoTargetFromGrant(grant, ctx);
    const checkedAt = new Date().toISOString();
    if (grant.sourceKind === "git_profile") {
      const repos = await listProfileRepos(target, {
        credentialRefId: grant.scope?.credentialRefId,
        includePrivate: grant.scope?.includePrivate,
      }, ctx);
      return {
        checkedAt,
        verificationBasis: "remote_live",
        upToDate: true,
        note: `已在线核对远端主页目录，当前可见 ${repos.length} 个归属仓库。`,
      };
    }
    const info = await inspectSingleRepo(target, grant.scope?.branch, grant.scope?.credentialRefId, ctx);
    const pinned = grant.scope?.pinnedCommitSha;
    const upToDate = Boolean(pinned && info.pinnedCommitSha.toLowerCase() === pinned.toLowerCase());
    return {
      checkedAt,
      verificationBasis: "remote_live",
      pinnedCommitSha: pinned,
      remoteHeadSha: info.pinnedCommitSha,
      upToDate,
      note: upToDate
        ? `已检查远端最新版本：分支 ${info.selectedBranch} 仍停留在锁定提交 ${info.pinnedCommitSha.slice(0, 10)}。`
        : `已检查远端最新版本：分支 ${info.selectedBranch} 已推进至 ${info.pinnedCommitSha.slice(0, 10)}（本任务仍锁定在 ${pinned?.slice(0, 10) ?? "未知"}）。`,
    };
  }
}
