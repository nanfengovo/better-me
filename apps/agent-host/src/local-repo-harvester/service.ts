import dns from "node:dns/promises";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { HarvestedProjectEvidence } from "@better-me/agent-contracts";
import { ControlledRemoteTransport, type RawRemoteSender, type RemoteDnsResolver } from "../sources/remote-transport.js";

export class LocalRepoHarvesterError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status = 400,
  ) {
    super(message);
    this.name = "LocalRepoHarvesterError";
  }
}

const BLOCKED_DIR_SEGMENTS = new Set([
  ".ssh",
  ".gnupg",
  ".aws",
  ".kube",
  ".docker",
  ".npm",
  ".gemini",
  ".git",
  "node_modules",
  "bin",
  "obj",
  "dist",
  "build",
  "target",
  ".venv",
  "venv",
  "Library",
  "Applications",
]);

const PACKAGE_STACK_RULES: Array<{ re: RegExp; label: string }> = [
  { re: /^avalonia/i, label: "Avalonia UI" },
  { re: /^communitytoolkit\.mvvm/i, label: "CommunityToolkit.Mvvm" },
  { re: /^microsoft\.entityframeworkcore\.sqlite/i, label: "EF Core SQLite" },
  { re: /^microsoft\.entityframeworkcore/i, label: "EF Core" },
  { re: /^dapper$/i, label: "Dapper" },
  { re: /^volo\.abp/i, label: "ABP vNext" },
  { re: /^openiddict/i, label: "OpenIddict (OAuth 2.0)" },
  { re: /^microsoft\.aspnetcore\.signalr|^@microsoft\/signalr/i, label: "SignalR" },
  { re: /^react$/i, label: "React" },
  { re: /^vue$/i, label: "Vue 3" },
  { re: /^typescript$/i, label: "TypeScript" },
  { re: /^electron$/i, label: "Electron" },
  { re: /^@modelcontextprotocol\/sdk/i, label: "MCP" },
  { re: /^@langchain\/|^langchain/i, label: "LangChain / Agent" },
  { re: /^better-sqlite3$|^sql\.js$/i, label: "SQLite" },
  { re: /^redis$|^ioredis$|^stackexchange\.redis/i, label: "Redis" },
];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function sanitizeSummaryText(raw: string, redactTerms: readonly string[] = []): string {
  let text = raw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted-email]")
    .replace(/(?:\+?\d{1,3}[\s-]?)?(?:1[3-9]\d{9}|\d{3}[\s.-]\d{4}[\s.-]\d{4})/g, "[redacted-phone]")
    .replace(/https?:\/\/[^\s)]+/gi, " ")
    .replace(/[#>*_`~]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  for (const term of redactTerms) {
    const clean = term.trim();
    if (clean.length >= 2) {
      text = text.replace(new RegExp(escapeRegExp(clean), "gi"), "[客户已脱敏]");
    }
  }
  return text.slice(0, 260);
}

function extractFirstReadmeParagraph(markdown: string, redactTerms: readonly string[]): string | undefined {
  const lines = markdown.split(/\r?\n/);
  const paragraphLines: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (paragraphLines.length > 0) break;
      continue;
    }
    if (trimmed.startsWith("#") || trimmed.startsWith("![") || trimmed.startsWith("[![") || trimmed.startsWith("|") || trimmed.startsWith("---")) {
      continue;
    }
    paragraphLines.push(trimmed);
    if (paragraphLines.join(" ").length >= 260) break;
  }
  const summary = sanitizeSummaryText(paragraphLines.join(" "), redactTerms);
  return summary.length >= 8 ? summary : undefined;
}

function sanitizePublicRepoUrl(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) return undefined;
  const cleaned = rawUrl.trim().replace(/^git\+/, "").replace(/\.git$/i, "");
  const sshMatch = cleaned.match(/^git@(github\.com|gitlab\.com):([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/i);
  const candidate = sshMatch ? `https://${sshMatch[1]}/${sshMatch[2]}` : cleaned;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "https:") return undefined;
    if (parsed.username || parsed.password) return undefined;
    const host = parsed.hostname.toLowerCase();
    if (host !== "github.com" && host !== "gitlab.com" && host !== "gitee.com") return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

async function readSafeSmallText(filePath: string, maxBytes = 24_000): Promise<string | undefined> {
  try {
    const stat = await fs.lstat(filePath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes) return undefined;
    return await fs.readFile(filePath, "utf8");
  } catch {
    return undefined;
  }
}

async function inspectProjectFolder(
  folderPath: string,
  rootRealPath: string,
  redactTerms: readonly string[],
): Promise<HarvestedProjectEvidence | undefined> {
  let entries: import("node:fs").Dirent[];
  try {
    entries = await fs.readdir(folderPath, { withFileTypes: true });
  } catch {
    return undefined;
  }

  const fileNames = entries.filter((e) => e.isFile()).map((e) => e.name);
  const csprojFiles = fileNames.filter((name) => name.toLowerCase().endsWith(".csproj"));
  const slnFiles = fileNames.filter((name) => name.toLowerCase().endsWith(".sln"));
  const hasPkgJson = fileNames.includes("package.json");
  const hasPyProject = fileNames.includes("pyproject.toml") || fileNames.includes("requirements.txt");
  const hasCargo = fileNames.includes("Cargo.toml");

  const childCsprojs: string[] = [];
  if (csprojFiles.length === 0) {
    for (const sub of entries.filter((e) => e.isDirectory() && !BLOCKED_DIR_SEGMENTS.has(e.name)).slice(0, 12)) {
      try {
        const subFiles = await fs.readdir(path.join(folderPath, sub.name));
        for (const sf of subFiles) {
          if (sf.toLowerCase().endsWith(".csproj")) {
            childCsprojs.push(path.join(folderPath, sub.name, sf));
          }
        }
      } catch {
        // Ignore unreadable subfolder
      }
    }
  }

  const allCsprojPaths = [
    ...csprojFiles.map((f) => path.join(folderPath, f)),
    ...childCsprojs,
  ].slice(0, 6);

  if (!hasPkgJson && allCsprojPaths.length === 0 && slnFiles.length === 0 && !hasPyProject && !hasCargo) {
    return undefined;
  }

  const stack = new Set<string>();
  let projectName = path.basename(folderPath);
  let publicRepoUrl: string | undefined;

  if (allCsprojPaths.length > 0 || slnFiles.length === 0 && false) {
    // Handled below
  }
  if (allCsprojPaths.length > 0 || slnFiles.length > 0) {
    stack.add("C# / .NET");
    for (const csprojPath of allCsprojPaths) {
      const xml = await readSafeSmallText(csprojPath, 64_000);
      if (!xml) continue;
      const tfm = xml.match(/<TargetFramework[s]?>([^<]+)<\/TargetFramework[s]?>/i)?.[1];
      if (tfm && /net8\.0/i.test(tfm)) stack.add("ASP.NET Core / .NET 8");
      if (/<UseWPF>\s*true\s*<\/UseWPF>/i.test(xml)) stack.add("WPF");
      for (const match of xml.matchAll(/<PackageReference\s+Include="([^"]+)"/gi)) {
        const pkg = match[1]!;
        for (const rule of PACKAGE_STACK_RULES) {
          if (rule.re.test(pkg)) stack.add(rule.label);
        }
      }
    }
  }

  if (hasPkgJson) {
    const rawPkg = await readSafeSmallText(path.join(folderPath, "package.json"), 64_000);
    if (rawPkg) {
      try {
        const pkg = JSON.parse(rawPkg) as {
          name?: unknown;
          repository?: string | { url?: string };
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        };
        if (typeof pkg.name === "string" && pkg.name.trim() && !pkg.name.startsWith("@")) {
          projectName = pkg.name.trim();
        }
        const repoRaw = typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url;
        publicRepoUrl = sanitizePublicRepoUrl(repoRaw);
        const deps = [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})];
        for (const dep of deps) {
          for (const rule of PACKAGE_STACK_RULES) {
            if (rule.re.test(dep)) stack.add(rule.label);
          }
        }
      } catch {
        // Ignore malformed package.json
      }
    }
  }

  if (hasPyProject) stack.add("Python");
  if (hasCargo) stack.add("Rust");

  if (!publicRepoUrl) {
    const gitConfig = await readSafeSmallText(path.join(folderPath, ".git", "config"), 16_000);
    const originUrl = gitConfig?.match(/\[remote\s+"origin"\][\s\S]*?url\s*=\s*([^\r\n]+)/i)?.[1];
    publicRepoUrl = sanitizePublicRepoUrl(originUrl);
  }

  const readmeCandidates = ["README.zh-CN.md", "README.md", "readme.md"];
  let readmeSummary: string | undefined;
  for (const name of readmeCandidates) {
    if (!fileNames.includes(name)) continue;
    const rawReadme = await readSafeSmallText(path.join(folderPath, name), 32_000);
    if (rawReadme) {
      readmeSummary = extractFirstReadmeParagraph(rawReadme, redactTerms);
      if (readmeSummary) break;
    }
  }

  const rel = path.relative(rootRealPath, folderPath) || ".";
  return {
    id: `repo-${Buffer.from(rel === "." ? projectName : rel).toString("base64url").slice(0, 24)}`,
    name: sanitizeSummaryText(projectName, redactTerms) || "Local Project",
    relativePath: rel,
    detectedStack: [...stack].slice(0, 12),
    ...(readmeSummary ? { readmeSummary } : {}),
    ...(publicRepoUrl ? { publicRepoUrl } : {}),
  };
}

/**
 * Strictly read-only, metadata-only local project harvester.
 * Never reads source code files (.cs, .ts, .py, .env) or escapes the user's home directory.
 */
async function resolveForbiddenRoots(extraRoots: readonly string[] = []): Promise<string[]> {
  const defaults = [
    path.join(os.homedir(), ".ssh"),
    path.join(os.homedir(), ".aws"),
    path.join(os.homedir(), ".gnupg"),
  ];
  const combined = [...new Set([...defaults, ...extraRoots].filter(Boolean))];
  return Promise.all(combined.map((root) => fs.realpath(root).catch(() => path.resolve(root))));
}

function isInsideAnyRoot(targetReal: string, roots: readonly string[]): boolean {
  for (const root of roots) {
    const rel = path.relative(root, targetReal);
    if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) {
      return true;
    }
  }
  return false;
}

export async function scanLocalProjectDirectory(params: {
  directoryPath: string;
  redactTerms?: readonly string[];
  allowedRootOverride?: string;
  forbiddenRoots?: readonly string[];
  requireExplicitAllowedRoot?: boolean;
}): Promise<{ rootPath: string; projects: HarvestedProjectEvidence[] }> {
  const rawInput = params.directoryPath.trim();
  if (!rawInput) {
    throw new LocalRepoHarvesterError("请输入要扫描的本机项目目录路径。", "empty_directory_path", 400);
  }
  if (params.requireExplicitAllowedRoot && !params.allowedRootOverride) {
    throw new LocalRepoHarvesterError("多租户模式下未配置允许扫描的本机根目录，已拒绝默认回退到宿主机主目录。", "allowed_root_required", 403);
  }
  const homeReal = await fs.realpath(params.allowedRootOverride ?? os.homedir());
  const expanded = rawInput.startsWith("~/") ? path.join(homeReal, rawInput.slice(2)) : rawInput;
  let targetReal: string;
  try {
    targetReal = await fs.realpath(expanded);
  } catch {
    throw new LocalRepoHarvesterError("目录不存在或无法访问，请检查路径拼写。", "directory_not_found", 404);
  }

  const relToHome = path.relative(homeReal, targetReal);
  if (relToHome.startsWith("..") || path.isAbsolute(relToHome)) {
    throw new LocalRepoHarvesterError("出于安全限制，仅允许只读扫描当前用户主目录下的项目文件夹。", "outside_home_directory", 403);
  }
  const segments = relToHome.split(path.sep).filter(Boolean);
  const resolvedForbiddenRoots = await resolveForbiddenRoots(params.forbiddenRoots);
  if (segments.some((seg) => BLOCKED_DIR_SEGMENTS.has(seg) || seg.startsWith(".env")) || isInsideAnyRoot(targetReal, resolvedForbiddenRoots)) {
    throw new LocalRepoHarvesterError("该目录包含系统或凭据敏感路径，已拒绝扫描。", "sensitive_directory_blocked", 403);
  }

  const stat = await fs.stat(targetReal);
  if (!stat.isDirectory()) {
    throw new LocalRepoHarvesterError("所选路径不是文件夹。", "not_a_directory", 400);
  }

  const redactTerms = params.redactTerms ?? [];
  const projects: HarvestedProjectEvidence[] = [];

  const rootProject = await inspectProjectFolder(targetReal, targetReal, redactTerms);
  if (rootProject) {
    projects.push(rootProject);
  }

  const children = await fs.readdir(targetReal, { withFileTypes: true });
  for (const child of children) {
    if (projects.length >= 12) break;
    if (!child.isDirectory() || child.name.startsWith(".") || BLOCKED_DIR_SEGMENTS.has(child.name)) continue;
    const childPath = path.join(targetReal, child.name);
    let childReal: string;
    try {
      childReal = await fs.realpath(childPath);
    } catch {
      continue;
    }
    if (path.relative(targetReal, childReal).startsWith("..") || isInsideAnyRoot(childReal, resolvedForbiddenRoots)) continue;
    const found = await inspectProjectFolder(childReal, targetReal, redactTerms);
    if (found) {
      projects.push(found);
      continue;
    }
    try {
      const grandChildren = await fs.readdir(childReal, { withFileTypes: true });
      for (const grand of grandChildren.slice(0, 15)) {
        if (projects.length >= 12) break;
        if (!grand.isDirectory() || grand.name.startsWith(".") || BLOCKED_DIR_SEGMENTS.has(grand.name)) continue;
        const grandReal = await fs.realpath(path.join(childReal, grand.name)).catch(() => undefined);
        if (!grandReal || path.relative(targetReal, grandReal).startsWith("..") || isInsideAnyRoot(grandReal, resolvedForbiddenRoots)) continue;
        const grandFound = await inspectProjectFolder(grandReal, targetReal, redactTerms);
        if (grandFound) {
          projects.push(grandFound);
        }
      }
    } catch {
      // Ignore unreadable child
    }
  }

  return {
    rootPath: `~/${relToHome}`,
    projects,
  };
}

export function isPrivateOrReservedIp(address: string): boolean {
  const version = net.isIP(address);
  if (version === 4) {
    const parts = address.split(".").map(Number);
    const [a = 0, b = 0] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (version === 6) {
    const normalized = address.toLowerCase();
    if (normalized === "::" || normalized === "::1") return true;
    if (normalized.startsWith("fe80:") || normalized.startsWith("fc") || normalized.startsWith("fd")) return true;
    if (normalized.startsWith("::ffff:")) {
      return isPrivateOrReservedIp(normalized.slice(7));
    }
    return false;
  }
  return true;
}

export interface PublicLinkCheckResult {
  url: string;
  ok: boolean;
  status?: number;
  reason?: string;
}

/**
 * SSRF-safe public resume URL reachability checker (catches 404 private GitHub repos before PDF export).
 */
export async function checkPublicResumeLinks(
  urls: readonly string[],
  options: {
    resolveDns?: (hostname: string) => Promise<Array<{ address: string }>>;
    fetchFn?: typeof fetch;
  } = {},
): Promise<PublicLinkCheckResult[]> {
  const uniqueUrls = [...new Set(urls.map((u) => u.trim()).filter(Boolean))].slice(0, 10);
  const resolveDns: RemoteDnsResolver = options.resolveDns
    ? async (hostname: string) =>
        (await options.resolveDns!(hostname)).map((entry) => ({
          address: entry.address,
          family: (net.isIP(entry.address) === 6 ? 6 : 4) as 4 | 6,
        }))
    : async (hostname: string) => {
        const records = await dns.lookup(hostname, { all: true, verbatim: true });
        return records.map((r) => ({ address: r.address, family: (r.family === 6 ? 6 : 4) as 4 | 6 }));
      };
  const customSend: RawRemoteSender | undefined = options.fetchFn
    ? async ({ url, method, headers, signal }) => {
        const res = await options.fetchFn!(url.toString(), { method, redirect: "manual", headers, signal });
        const outHeaders: Record<string, string> = {};
        res.headers.forEach((v, k) => {
          outHeaders[k.toLowerCase()] = v;
        });
        const bytes = Buffer.from(await res.arrayBuffer());
        return { status: res.status, headers: outHeaders, bytes };
      }
    : undefined;
  const transport = new ControlledRemoteTransport({
    resolveDns,
    ...(customSend ? { send: customSend } : {}),
    maxResponseBytes: 64 * 1024,
    timeoutMs: 4_500,
  });

  const results: PublicLinkCheckResult[] = [];
  for (const rawUrl of uniqueUrls) {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      results.push({ url: rawUrl, ok: false, reason: "URL 格式无效" });
      continue;
    }
    if (parsed.protocol !== "https:") {
      results.push({ url: rawUrl, ok: false, reason: "仅支持预检公开 HTTPS 链接" });
      continue;
    }
    if (parsed.username || parsed.password) {
      results.push({ url: rawUrl, ok: false, reason: "链接包含凭据信息，禁止放入简历" });
      continue;
    }
    const hostname = parsed.hostname.toLowerCase();
    if (hostname === "localhost" || hostname.endsWith(".local") || hostname.endsWith(".internal") || net.isIP(hostname) !== 0) {
      results.push({ url: rawUrl, ok: false, reason: "内网或本机地址已跳过外部可达性探测" });
      continue;
    }

    try {
      let response = await transport.request({
        url: parsed.toString(),
        method: "HEAD",
        followRedirects: false,
        headers: { "User-Agent": "BetterMe-LinkPrecheck/1.0" },
        signal: AbortSignal.timeout(4_500),
      });
      if (response.status === 405 || response.status === 501) {
        response = await transport.request({
          url: parsed.toString(),
          method: "GET",
          followRedirects: false,
          headers: { Range: "bytes=0-0", "User-Agent": "BetterMe-LinkPrecheck/1.0" },
          signal: AbortSignal.timeout(4_500),
        });
      }
      const status = response.status;
      if (status >= 200 && status < 400) {
        results.push({ url: rawUrl, ok: true, status });
      } else if (status === 404) {
        results.push({ url: rawUrl, ok: false, status, reason: "返回 404（可能是尚未解除私有的 GitHub 仓库或死链）" });
      } else {
        results.push({ url: rawUrl, ok: false, status, reason: `HTTP ${status}` });
      }
    } catch (error) {
      const code = (error as { code?: string })?.code;
      if (code === "ssrf_blocked_private_ip" || code === "ssrf_blocked_host") {
        results.push({ url: rawUrl, ok: false, reason: "目标域名解析至保留/私有网段，已安全拦截" });
      } else {
        const msg = error instanceof Error && error.name === "TimeoutError" ? "请求超时（网络受限或站点响应慢）" : "网络探测未连通";
        results.push({ url: rawUrl, ok: false, reason: msg });
      }
    }
  }
  return results;
}
