import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import dns from "node:dns/promises";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type {
  HarvestedEngineeringSignal,
  HarvestedEngineeringSignalCategory,
  HarvestedGitActivity,
  HarvestedProjectEvidence,
  HarvestedTestEvidence,
} from "@better-me/agent-contracts";
import { ControlledRemoteTransport, type RawRemoteSender, type RemoteDnsResolver } from "../sources/remote-transport.js";

const execFileAsync = promisify(execFile);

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
  ".vs",
  ".idea",
  "node_modules",
  "bin",
  "obj",
  "dist",
  "build",
  "target",
  "coverage",
  "out",
  ".next",
  ".nuxt",
  ".turbo",
  ".venv",
  "venv",
  "__pycache__",
  "vendor",
  "TestResults",
  "Library",
  "Applications",
]);

const SECRET_FILE_OR_PATH_RE =
  /secret|credential|passwd|password|apikey|api[_-]?key|private[_-]?key|id_rsa|id_ed25519|keychain|keystore|(?:^|[\\/])\.env(?:\.|$)|\.(?:pem|key|pfx|p12|kdbx|jks|cer|crt)$/i;

const BUILD_CONFIG_FILE_RE =
  /(?:^|[\\/])(?:vite|vitest|playwright|tailwind|postcss|eslint|prettier|babel|webpack|rollup|tsup|next|nuxt|astro|jest|svelte)\.config\.[cm]?[jt]s$/i;

const GENERATED_OR_DECLARATION_FILE_RE =
  /(?:\.d\.ts|\.min\.js|\.bundle\.js|\.g\.cs|\.g\.i\.cs|\.designer\.cs|\.generated\.cs)$/i;

const SOURCE_LANGUAGE_BY_EXT: Record<string, string> = {
  ".cs": "C#",
  ".ts": "TypeScript",
  ".tsx": "TSX",
  ".js": "JavaScript",
  ".mjs": "JavaScript",
  ".cjs": "JavaScript",
  ".jsx": "JSX",
  ".vue": "Vue",
  ".py": "Python",
  ".rs": "Rust",
  ".go": "Go",
  ".java": "Java",
  ".kt": "Kotlin",
  ".cpp": "C/C++",
  ".cc": "C/C++",
  ".c": "C/C++",
  ".hpp": "C/C++",
  ".xaml": "XAML",
  ".axaml": "Avalonia XAML",
  ".sql": "SQL",
};

const PACKAGE_STACK_RULES: Array<{ re: RegExp; label: string }> = [
  { re: /^avalonia/i, label: "Avalonia UI" },
  { re: /^communitytoolkit\.mvvm/i, label: "CommunityToolkit.Mvvm" },
  { re: /^microsoft\.entityframeworkcore\.sqlite/i, label: "EF Core SQLite" },
  { re: /^microsoft\.entityframeworkcore/i, label: "EF Core" },
  { re: /^dapper$/i, label: "Dapper" },
  { re: /^volo\.abp/i, label: "ABP vNext" },
  { re: /^openiddict/i, label: "OpenIddict (OAuth 2.0)" },
  { re: /^microsoft\.aspnetcore\.signalr|^@microsoft\/signalr/i, label: "SignalR" },
  { re: /^system\.servicemodel/i, label: "WCF" },
  { re: /^s7netplus|^hslcommunication|^nmodbus|^opcfoundation/i, label: "PLC / Industrial Bus" },
  { re: /^closedxml|^epplus|^npoi|^xlsx$/i, label: "Excel Batch IO" },
  { re: /^polly/i, label: "Polly Resilience" },
  { re: /^orleans|^microsoft\.orleans/i, label: "Microsoft Orleans" },
  { re: /^xunit/i, label: "xUnit" },
  { re: /^nunit/i, label: "NUnit" },
  { re: /^mstest/i, label: "MSTest" },
  { re: /^react$/i, label: "React" },
  { re: /^vue$/i, label: "Vue 3" },
  { re: /^pixi\.js$|^@pixi\//i, label: "PixiJS" },
  { re: /^three$/i, label: "Three.js" },
  { re: /^typescript$/i, label: "TypeScript" },
  { re: /^electron$/i, label: "Electron" },
  { re: /^@modelcontextprotocol\/sdk/i, label: "MCP" },
  { re: /^@langchain\/|^langchain|^openai$|^@google\/genai/i, label: "LLM / Agent SDK" },
  { re: /^@sqlite\.org\/sqlite-wasm|^wa-sqlite|^sql\.js$/i, label: "SQLite WASM" },
  { re: /^better-sqlite3$/i, label: "SQLite" },
  { re: /^vitest$/i, label: "Vitest" },
  { re: /^@playwright\/test|^playwright$/i, label: "Playwright" },
  { re: /^redis$|^ioredis$|^stackexchange\.redis/i, label: "Redis" },
];

interface Mechanism {
  category: HarvestedEngineeringSignalCategory;
  label: string;
  summary: string;
  domainTag: string;
}

interface MechanismRule extends Mechanism {
  pathPattern: RegExp;
  contentPattern: RegExp;
  minMatches: number;
}

/**
 * Deterministic, non-generative engineering mechanism detectors.
 * Source contents are tested in-memory only; raw code snippets and string literals are NEVER emitted.
 */
const MECHANISM_RULES: readonly MechanismRule[] = [
  {
    category: "idempotency_conflict",
    label: "幂等防重与批量冲突预检",
    summary: "检测到重复工单/请求幂等识别、参数冲突拒绝或同批次编号预校验机制",
    domainTag: "backend-reliability",
    pathPattern: /dispatch|order|task|mes|command|idempoten|ingest|webhook|callback/i,
    contentPattern: /\b(?:idempoten\w*|duplicate\w*|conflict\w*|alreadyExists|isDuplicate|repeatRequest|batchValidat\w*)\b|幂等|重复(?:工单|请求|建单|编号)|参数冲突/gi,
    minMatches: 2,
  },
  {
    category: "retry_recovery",
    label: "分步异常恢复、跳过守卫与乱序回调聚合",
    summary: "检测到外部调用失败分次重试、可恢复步骤判定、关键步骤禁止跳过或同批乱序完成聚合逻辑",
    domainTag: "stateful-recovery",
    pathPattern: /retry|recover|step|workflow|orchestrat|task|batch|callback|handler|state/i,
    contentPattern: /\b(?:retryCount|maxRetries|canSkip|allowSkip|forbidSkip|recoverable\w*|skipReason|allCompleted|outOfOrder|compensat\w*)\b|失败步骤|可恢复|禁止跳过|跳过原因|分次重试|全部完成/gi,
    minMatches: 2,
  },
  {
    category: "scheduling_pathfinding",
    label: "多车任务分配、路径规划与交通死锁避让",
    summary: "检测到 A* / SIPP 路径搜索、Kuhn-Munkres/匈牙利任务匹配、路段互斥占用或死锁检测避让算法",
    domainTag: "robotics-scheduling",
    pathPattern: /astar|sipp|path|route|routing|schedul|assign|munkres|hungarian|traffic|deadlock|mutex|conflict|agv|amr|fleet|vehicle/i,
    contentPattern: /\b(?:AStar\w*|Sipp\w*|KuhnMunkres\w*|Hungarian\w*|Deadlock\w*|ConflictZone\w*|SegmentLock\w*|Mutex\w*|Reservation\w*|Replan\w*|HeartbeatTimeout\w*)\b|路径规划|死锁|互斥区|窄道|会车|避让/gi,
    minMatches: 2,
  },
  {
    category: "industrial_protocol",
    label: "工业多系统与设备控制协议协同",
    summary: "检测到 RCS / WCS / MES / WMS / PLC / 立库 / 传递窗 / WCF 等跨系统任务下发与状态回传链路",
    domainTag: "industrial-control",
    pathPattern: /rcs|wcs|mes|wms|plc|erack|asrs|airlock|adapter|driver|device|wcf|modbus|opc/i,
    contentPattern: /\b(?:ServiceContract|OperationContract|PlcClient|PlcTag|MesClient|WmsClient|DeviceAdapter|Erack\w*|Airlock\w*|Asrs\w*|Modbus\w*)\b|料架|立库|传递窗|机台|派车|点位/gi,
    minMatches: 2,
  },
  {
    category: "ai_diagnostic_fallback",
    label: "AI 辅助诊断、来源证据核验与规则回退",
    summary: "检测到跨源日志时间线/Text-to-SQL/Agent 证据绑定机制，并具备大模型不可用时的确定性规则回退",
    domainTag: "applied-ai",
    pathPattern: /diagnos|timeline|agent|llm|ai|sql|rag|grounding|evidence|verify|fallback/i,
    contentPattern: /\b(?:ruleFallback|fallbackToRule|sourceVerified|textToSql|sqlValidator|eventTimeline|crossLog\w*|evidenceId\w*|toolCall\w*)\b|规则(?:引擎|诊断|回退)|证据(?:校验|核验|关联)|事件时间线/gi,
    minMatches: 2,
  },
  {
    category: "field_tooling_simulation",
    label: "现场批量配置预检、文件保留策略与接口仿真",
    summary: "检测到 Excel 批量导入预校验/错误行定位、文件名时间戳过期清理预览或多系统接口联调仿真器",
    domainTag: "engineering-tooling",
    pathPattern: /import|export|excel|simulat|mock|clean|retention|storage|preview|tag|mapping/i,
    contentPattern: /\b(?:duplicateTag\w*|rowError\w*|dryRun|retentionDays|parseDate\w*|simulator\w*|mockDevice\w*|preValidate\w*)\b|重复标签|错误行|写入前预览|保留策略|接口仿真|清理预览/gi,
    minMatches: 2,
  },
  {
    category: "local_first_persistence",
    label: "本地优先跨平台持久化与版本快照",
    summary: "检测到 OPFS / SQLite WASM / 本地嵌入式数据库、多版本状态分离或历史快照回滚架构",
    domainTag: "local-first-app",
    pathPattern: /sqlite|opfs|storage|db|repository|persist|snapshot|migration|fact/i,
    contentPattern: /\b(?:navigator\.storage\.getDirectory|opfs\w*|sqlite3\w*|DbContext|IndexedDB|rollback\w*|snapshot\w*)\b|本地优先|版本回滚/gi,
    minMatches: 2,
  },
  {
    category: "observability_audit",
    label: "实时态势可视化推送与操作审计追踪",
    summary: "检测到 SignalR/WebSocket 实时状态流、PixiJS/Canvas/3D 态势可视化或授权操作审计记录",
    domainTag: "realtime-observability",
    pathPattern: /hub|signalr|socket|canvas|pixi|scene|viewport|audit|trace|monitor/i,
    contentPattern: /\b(?:Hub<|Clients\.All|HubConnectionBuilder|PIXI\.|Application\(|AuditLog\w*|OperationAudit\w*|TraceId)\b|操作审计|实时推送|数字孪生/gi,
    minMatches: 2,
  },
];

const BATCH_DEDUP: Mechanism = {
  category: "idempotency_conflict", domainTag: "backend-reliability",
  label: "批内去重", summary: "逐条处理时检查已见键，跳过重复项并记录新键。请核对键的组成和去重范围。",
};
const BATCH_VALIDATION: Mechanism = {
  category: "field_tooling_simulation", domainTag: "backend-reliability",
  label: "导入校验与错误行定位", summary: "发现逐行校验及记录错误行号的分支。请核对校验条件、行号偏移和失败后的处理。",
};

/** Only inspect executable-looking tokens. Comments, messages and example
 * strings frequently describe features which were never implemented. */
function implementationTokens(content: string): string {
  return content.replace(/"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\x60(?:\\[\s\S]|[^\x60\\])*\x60|\/\*[\s\S]*?(?:\*\/|(?![\s\S]))|\/\/[^\n\r]*|<!--[\s\S]*?-->|^[ \t]*(?:#(?!\[test\])|--).*$/gm, " ");
}

/** Conservative JS/TS loop patterns, bounded to one block. A Set by itself
 * is not evidence of duplicate suppression, let alone durable idempotency. */
function batchMechanisms(code: string): Mechanism[] {
  const found = new Set<Mechanism>();
  for (const loop of code.matchAll(/\bfor\s*\(\s*(?:const|let|var)\s+[\w$,\s[\]]{1,100}\s+of\s+[\w$.]{1,120}(?:\(\))?\s*\)\s*\{/g)) {
    if (!/(?:row|record|batch|line)s?\b/i.test(loop[0])) continue;
    const start = loop.index + loop[0].length;
    let end = start, depth = 1;
    for (; end < Math.min(start + 3000, code.length); end++) {
      if (code[end] === "{") depth++;
      if (code[end] === "}" && --depth === 0) break;
    }
    if (depth !== 0) continue;
    const block = code.slice(start, end);
    // Ignore simple object arguments (e.g. an error detail) inside duplicate guards.
    const flow = block.replace(/\(\s*\{[^{}]{0,160}\}\s*\)/g, "()");
    const guard = /\bif\s*\(\s*(\w+)\.has\(\s*([\w.]+)\s*\)\s*\)\s*(?:\{[^{}]{0,320})?\bcontinue\b\s*;?\s*\}?\s*\1\.add\(\s*\2\s*\)/.exec(flow);
    // A collection cleared or rebound inside this loop cannot reliably remember previous rows.
    if (guard && !new RegExp("\\b" + guard[1] + "\\s*(?:=(?!=)|\\.clear\\s*\\(|:[^;{}]{1,80}=)").test(flow)) {
      found.add(BATCH_DEDUP);
    }
    const rejections = /\bif\s*\(([^{};]{1,300})\)\s*\{\s*([\w.]+)\.push\(\s*\{([^{}]{1,240})\}\s*\)\s*;?\s*continue\b/g;
    for (const [, condition = "", target = "", detail = ""] of block.matchAll(rejections)) {
      if (!/error|issue|reject|invalid|failure|violation|problem|badRow/i.test(target)) continue;
      if (!/is(?:SafeInteger|Integer|Finite|NaN|Valid)|[<>]|[!=]==?/i.test(condition)) continue;
      if (/\b(?:line|row|rowNumber|lineNumber|rowIndex)\s*:\s*\w+/i.test(detail)) found.add(BATCH_VALIDATION);
    }
  }
  return [...found];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function redactSensitiveTerms(raw: string, redactTerms: readonly string[] = []): string {
  const text = raw
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted-email]")
    .replace(/(?:\+?\d{1,3}[\s-]?)?(?:1[3-9]\d{9}|\d{3}[\s.-]\d{4}[\s.-]\d{4})/g, "[redacted-phone]");
  // Prefer longer overlapping terms and never run another rule on the replacement.
  const terms = redactTerms.map(term => term.trim()).filter(Boolean).sort((a, b) => b.length - a.length);
  return terms.length ? text.replace(new RegExp(terms.map(escapeRegExp).join("|"), "gi"), "[客户已脱敏]") : text;
}

const CREDENTIAL_MARKER =
  /(?:api[ _-]?key|token|password|passwd|secret|authorization|密码|密钥|令牌)["'`*\s]*[:：=]|\bBearer\s+\S+|:\/\/[^/\s]+:[^/\s]+@|BEGIN [A-Z ]*PRIVATE KEY|\b(?:sk-|gh[pousr]_|github_pat_|glpat-)[\w-]{12,}/i;

function sanitizeSummaryText(raw: string, redactTerms: readonly string[] = []): string {
  // Omit the entire paragraph if it contains a credential. Markdown removal can
  // split field names, while masking just one word can expose multiline values.
  if (CREDENTIAL_MARKER.test(raw)) return "";
  const text = redactSensitiveTerms(
    redactSensitiveTerms(raw, redactTerms)
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/https?:\/\/[^\s)]+/gi, " ")
      .replace(/[#>*_`~]/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
    redactTerms,
  );
  return text.slice(0, 260);
}

function sanitizeEvidenceRelativePath(relPath: string, redactTerms: readonly string[]): string {
  return redactSensitiveTerms(relPath.split(path.sep).join("/"), redactTerms).slice(0, 180);
}

function extractFirstReadmeParagraph(markdown: string, redactTerms: readonly string[]): string | undefined {
  const lines = markdown.split(/\r?\n/);
  const paragraphLines: string[] = [];
  let fence: string | undefined;
  for (const line of lines) {
    const trimmed = line.trim();
    // Exclude fenced blocks before blank lines or the length cap can split them.
    // An unclosed fence consumes the rest of the file, including any blank lines.
    if (fence) {
      const closing = line.match(/^ {0,3}(\x60{3,}|~{3,})[ \t]*$/)?.[1];
      if (closing?.startsWith(fence)) fence = undefined;
      continue;
    }
    const marker = trimmed.match(/^(?:>\s*)*(?:(?:[-+*]|\d+[.)])\s+)?(\x60{3,}|~{3,})/)?.[1];
    if (marker) {
      if (paragraphLines.length) break;
      fence = marker;
      continue;
    }
    if (/^(?: {4}|\t)/.test(line)) continue;
    if (CREDENTIAL_MARKER.test(trimmed)) return undefined;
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

function sanitizePublicRepoUrl(rawUrl: string | undefined, redactTerms: readonly string[]): string | undefined {
  if (typeof rawUrl !== "string" || !rawUrl) return undefined;
  const cleaned = rawUrl.trim().replace(/^git\+/, "");
  const sshMatch = cleaned.match(/^git@(github\.com|gitlab\.com):([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/i);
  const candidate = sshMatch ? `https://${sshMatch[1]}/${sshMatch[2]}` : cleaned;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "https:") return undefined;
    if (parsed.username || parsed.password || parsed.port) return undefined;
    const host = parsed.hostname.toLowerCase();
    if (host !== "github.com" && host !== "gitlab.com" && host !== "gitee.com") return undefined;
    // Only expose repository coordinates. A remote can include access tokens,
    // private referrals and fragments or encode a redacted customer in its path.
    const slug = decodeURIComponent(parsed.pathname).replace(/\/$/, "").replace(/\.git$/i, "");
    const segments = slug.slice(1).split("/");
    if (segments.length < 2 || (host !== "gitlab.com" && segments.length !== 2)) return undefined;
    if (segments.some(segment => !/^[\p{L}\p{N}_.-]+$/u.test(segment) || /^\.+$/.test(segment))) return undefined;
    const url = parsed.origin + slug;
    if (CREDENTIAL_MARKER.test(url) || redactSensitiveTerms(url, redactTerms) !== url) return undefined;
    return new URL(url).href;
  } catch {
    return undefined;
  }
}

async function readSafeSmallText(filePath: string, maxBytes = 48_000): Promise<string | undefined> {
  if (SECRET_FILE_OR_PATH_RE.test(path.basename(filePath))) return undefined;
  try {
    const stat = await fs.lstat(filePath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes) return undefined;
    const content = await fs.readFile(filePath, "utf8");
    if (content.includes("\u0000")) return undefined;
    return content;
  } catch {
    return undefined;
  }
}

function isTestFilePath(relPosix: string): boolean {
  return (
    /(?:^|\/)(?:tests?|__tests__|specs?)(?:\/|$)/i.test(relPosix) ||
    /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(relPosix) ||
    /(?:Tests?|Specs?)\.cs$/i.test(relPosix) ||
    /(?:^|\/)test_[^/]+\.py$/i.test(relPosix) ||
    /_test\.(?:go|py|rs)$/i.test(relPosix)
  );
}

interface WalkedSourceInventory {
  sourceFileCount: number;
  languageBreakdown: Record<string, number>;
  csprojPaths: string[];
  candidateSourceFiles: Array<{ absPath: string; relPosix: string; priority: number }>;
  candidateTestFiles: Array<{ absPath: string; relPosix: string }>;
}

const HIGH_SIGNAL_PATH_RE =
  /service|manager|engine|dispatch|schedul|route|routing|path|astar|sipp|traffic|deadlock|retry|recover|diagnos|timeline|adapter|plc|mes|wms|rcs|erack|import|excel|simulat|clean|retention|storage|opfs|sqlite|agent|evidence|audit|hub/i;

async function collectRepoSourceInventory(folderPath: string): Promise<WalkedSourceInventory> {
  const languageBreakdown: Record<string, number> = {};
  const csprojPaths: string[] = [];
  const candidateSourceFiles: Array<{ absPath: string; relPosix: string; priority: number }> = [];
  const candidateTestFiles: Array<{ absPath: string; relPosix: string }> = [];
  let sourceFileCount = 0;
  let visitedEntries = 0;

  async function walk(currentDir: string, depth: number): Promise<void> {
    if (depth > 6 || visitedEntries >= 1800 || sourceFileCount >= 700) return;
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (visitedEntries >= 1800 || sourceFileCount >= 700) break;
      visitedEntries += 1;
      if (entry.isSymbolicLink()) continue;
      const name = entry.name;
      if (name.startsWith(".") || BLOCKED_DIR_SEGMENTS.has(name)) continue;

      const absPath = path.join(currentDir, name);
      const relPosix = path.relative(folderPath, absPath).split(path.sep).join("/");
      if (SECRET_FILE_OR_PATH_RE.test(name) || SECRET_FILE_OR_PATH_RE.test(relPosix)) continue;

      if (entry.isDirectory()) {
        if (/^(?:wwwroot\/lib|public\/assets|migrations|locales|i18n)$/i.test(relPosix)) continue;
        await walk(absPath, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;

      const lower = name.toLowerCase();
      if (lower.endsWith(".csproj") && csprojPaths.length < 16) {
        csprojPaths.push(absPath);
        continue;
      }
      if (GENERATED_OR_DECLARATION_FILE_RE.test(lower) || BUILD_CONFIG_FILE_RE.test(relPosix)) {
        continue;
      }

      const ext = path.extname(lower);
      const lang = SOURCE_LANGUAGE_BY_EXT[ext];
      if (!lang) continue;

      sourceFileCount += 1;
      languageBreakdown[lang] = (languageBreakdown[lang] ?? 0) + 1;

      if (isTestFilePath(relPosix)) {
        if (candidateTestFiles.length < 48) {
          candidateTestFiles.push({ absPath, relPosix });
        }
      } else {
        const priority =
          (HIGH_SIGNAL_PATH_RE.test(relPosix) ? 10 : 0) +
          (/(?:^|\/)(?:src|apps|packages|core|domain|services?|engine)(?:\/|$)/i.test(relPosix) ? 4 : 0) -
          depth;
        candidateSourceFiles.push({ absPath, relPosix, priority });
      }
    }
  }

  await walk(folderPath, 0);
  candidateSourceFiles.sort((a, b) => b.priority - a.priority || a.relPosix.localeCompare(b.relPosix));

  return {
    sourceFileCount,
    languageBreakdown,
    csprojPaths,
    candidateSourceFiles: candidateSourceFiles.slice(0, 64),
    candidateTestFiles,
  };
}

async function runGitReadOnly(folderPath: string, args: readonly string[]): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync("git", ["-C", folderPath, ...args], {
      timeout: 1200,
      maxBuffer: 64 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
    });
    return stdout.trim();
  } catch {
    return undefined;
  }
}

async function inspectGitActivity(folderPath: string): Promise<HarvestedGitActivity | undefined> {
  try {
    if ((await fs.lstat(path.join(folderPath, ".git"))).isSymbolicLink()) return undefined;
  } catch {
    return undefined;
  }

  const [lastDateRaw, countRaw, statusRaw, rootShaRaw] = await Promise.all([
    runGitReadOnly(folderPath, ["log", "-1", "--format=%cs"]),
    runGitReadOnly(folderPath, ["rev-list", "--count", "HEAD"]),
    runGitReadOnly(folderPath, ["status", "--porcelain", "-uno"]),
    runGitReadOnly(folderPath, ["rev-list", "--max-parents=0", "HEAD"]),
  ]);

  const lastCommitDate = lastDateRaw && /^\d{4}-\d{2}-\d{2}$/.test(lastDateRaw) ? lastDateRaw : undefined;
  const parsedCount = countRaw ? Number.parseInt(countRaw, 10) : Number.NaN;
  const commitCount = Number.isFinite(parsedCount) && parsedCount >= 0 ? parsedCount : undefined;
  const hasUncommittedChanges = statusRaw !== undefined ? statusRaw.length > 0 : undefined;

  let firstCommitDate: string | undefined;
  const firstRootSha = rootShaRaw?.split(/\r?\n/)[0]?.trim();
  if (firstRootSha && /^[a-f0-9]{7,40}$/i.test(firstRootSha)) {
    const firstRaw = await runGitReadOnly(folderPath, ["show", "-s", "--format=%cs", firstRootSha]);
    if (firstRaw && /^\d{4}-\d{2}-\d{2}$/.test(firstRaw)) {
      firstCommitDate = firstRaw;
    }
  }

  if (!lastCommitDate && commitCount === undefined && hasUncommittedChanges === undefined) {
    return undefined;
  }

  return {
    ...(firstCommitDate ? { firstCommitDate } : {}),
    ...(lastCommitDate ? { lastCommitDate } : {}),
    ...(commitCount !== undefined ? { commitCount } : {}),
    ...(hasUncommittedChanges !== undefined ? { hasUncommittedChanges } : {}),
  };
}

async function analyzeTestsAndMechanisms(
  inventory: WalkedSourceInventory,
  detectedStack: Set<string>,
  redactTerms: readonly string[],
): Promise<{
  sourceVerified: boolean;
  testEvidence?: HarvestedTestEvidence;
  engineeringSignals: HarvestedEngineeringSignal[];
  domainTags: string[];
}> {
  const frameworks = new Set<string>();
  const benchmarkSignals = new Set<string>();
  let testCaseCount = 0;

  for (const label of ["xUnit", "NUnit", "MSTest", "Vitest", "Playwright"]) {
    if (detectedStack.has(label)) frameworks.add(label);
  }

  for (const testFile of inventory.candidateTestFiles.slice(0, 36)) {
    const content = await readSafeSmallText(testFile.absPath, 48_000);
    if (!content) continue;
    const code = implementationTokens(content);
    if (!code.trim()) continue;
    if (/\bxunit\b|\[(?:Fact|Theory)\b/.test(content)) frameworks.add("xUnit");
    if (/\bNUnit\.Framework\b|\[TestCase\b/.test(content)) frameworks.add("NUnit");
    if (/\bMicrosoft\.VisualStudio\.TestTools\.UnitTesting\b|\[TestMethod\b/.test(content)) frameworks.add("MSTest");
    if (/\bfrom\s+["']vitest["']/.test(content)) frameworks.add("Vitest");
    if (/\bfrom\s+["']node:test["']/.test(content)) frameworks.add("Node:test");
    if (/\bfrom\s+["']@playwright\/test["']/.test(content)) frameworks.add("Playwright");
    if (/\bimport\s+pytest\b/.test(content)) frameworks.add("Pytest");

    const csharpCases = code.match(/\[(?:Fact|Theory|Test|TestMethod)\b/g)?.length ?? 0;
    const jsCases = code.match(/(?<![\w$.])(?:test|it)\s*\(/g)?.length ?? 0;
    const pyCases = code.match(/\bdef\s+test_[A-Za-z0-9_]+/g)?.length ?? 0;
    const goRustCases = (code.match(/\bfunc\s+Test[A-Z]/g)?.length ?? 0) + (code.match(/#\[test\]/g)?.length ?? 0);
    testCaseCount += csharpCases + jsCases + pyCases + goRustCases;

    if (/\bp95\b|\bp99\b|<\s*\d+\s*ms\b|elapsed\w*\s*[<≤]/i.test(content)) {
      benchmarkSignals.add("含步进/响应延迟阈值断言（如 P95 毫秒级测试断言，属仿真或单测环境指标，面试须区分生产实测）");
    }
    if (/\b(?:2[0-9]|[3-9]\d)\s*(?:vehicles|agvs?|amrs?|bots|台|车)\b/i.test(content) || /fleet.*benchmark|multi[-_]?vehicle/i.test(content)) {
      benchmarkSignals.add("含多车辆并发调度步进仿真压测用例");
    }
    if (/deadlock|narrow|corridor|yield|offline|block(?:ed)?Road|窄道|会车|封路|离线/i.test(content)) {
      benchmarkSignals.add("含窄道会车避让、车辆离线资源释放或动态封路重规划测试验证");
    }
  }

  const signalBuckets = new Map<
    HarvestedEngineeringSignalCategory,
    { rule: Mechanism; files: string[]; score: number }
  >();

  let sourceVerified = false;

  for (const file of inventory.candidateSourceFiles.slice(0, 52)) {
    const raw = await readSafeSmallText(file.absPath, 48_000);
    const content = raw && implementationTokens(raw);
    if (!content || !/[\p{L}\d_$]/u.test(content)) continue;
    // Verify readable implementation structure only. Tests and manifests still
    // provide discovery leads, but cannot establish a project or its authorship.
    sourceVerified = true;

    if (/\bnavigator\.storage\.getDirectory\b|\bopfs\b/i.test(content)) {
      detectedStack.add("OPFS");
    }
    if (/\bsqlite3InitModule\b|\bsqlite-wasm\b/i.test(content)) {
      detectedStack.add("SQLite WASM");
    }

    const safeRel = sanitizeEvidenceRelativePath(file.relPosix, redactTerms);
    const addSignal = (rule: Mechanism, score: number) => {
      const existing = signalBuckets.get(rule.category);
      // Keep the more specific structural signal and only the files behind it.
      if (existing && existing.rule !== rule && "contentPattern" in rule) return;
      const bucket = existing?.rule === rule ? existing : { rule, files: [] as string[], score: 0 };
      bucket.score += score;
      if (bucket.files.length < 4 && !bucket.files.includes(safeRel)) bucket.files.push(safeRel);
      signalBuckets.set(rule.category, bucket);
    };
    if (/\.[cm]?[jt]sx?$/i.test(file.relPosix)) {
      for (const signal of batchMechanisms(content)) addSignal(signal, 3);
    }
    for (const rule of MECHANISM_RULES) {
      const pathHit = rule.pathPattern.test(file.relPosix) ? 1 : 0;
      rule.contentPattern.lastIndex = 0;
      const contentHits = content.match(rule.contentPattern)?.length ?? 0;
      if (contentHits + pathHit < rule.minMatches || contentHits === 0) continue;

      addSignal(rule, contentHits + pathHit * 2);
    }
  }

  const orderedSignals = [...signalBuckets.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, 8);

  const engineeringSignals: HarvestedEngineeringSignal[] = orderedSignals.map(({ rule, files }) => ({
    category: rule.category,
    label: rule.label,
    summary: rule.summary,
    evidenceFiles: files,
  }));

  const domainTags = [...new Set(orderedSignals.map(({ rule }) => rule.domainTag))].slice(0, 8);

  const testEvidence: HarvestedTestEvidence | undefined =
    inventory.candidateTestFiles.length > 0 || testCaseCount > 0
      ? {
          testFileCount: inventory.candidateTestFiles.length,
          testCaseCount,
          frameworks: [...frameworks].slice(0, 8),
          benchmarkSignals: [...benchmarkSignals].slice(0, 6),
        }
      : undefined;

  return { sourceVerified, testEvidence, engineeringSignals, domainTags };
}

function computeEngineeringDepthScore(params: {
  sourceFileCount: number;
  signalsCount: number;
  testCaseCount: number;
  commitCount?: number;
}): number {
  const filePoints = Math.min(25, Math.round(Math.log2(params.sourceFileCount + 1) * 4));
  const signalPoints = Math.min(40, params.signalsCount * 8);
  const testPoints = Math.min(20, Math.round(Math.log2(params.testCaseCount + 1) * 4));
  const gitPoints = params.commitCount ? Math.min(15, Math.round(Math.log2(params.commitCount + 1) * 2.5)) : 0;
  return Math.min(100, filePoints + signalPoints + testPoints + gitPoints);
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

  const fileNames = entries.filter((e) => e.isFile() && !e.isSymbolicLink()).map((e) => e.name);
  const csprojFiles = fileNames.filter((name) => name.toLowerCase().endsWith(".csproj"));
  const slnFiles = fileNames.filter((name) => {
    const lower = name.toLowerCase();
    return lower.endsWith(".sln") || lower.endsWith(".slnx");
  });
  const hasPkgJson = fileNames.includes("package.json");
  const hasPyProject = fileNames.includes("pyproject.toml") || fileNames.includes("requirements.txt");
  const hasCargo = fileNames.includes("Cargo.toml");
  const hasGoMod = fileNames.includes("go.mod");

  const hasRepoRootHint =
    entries.some((e) => e.name === ".git") ||
    fileNames.some((n) =>
      /^(?:readme(?:\.[a-z-]+)?\.md|directory\.build\.props|directory\.packages\.props|global\.json|\.gitignore)$/i.test(n),
    );
  const folderBaseLower = path.basename(folderPath).toLowerCase();

  const childCsprojs: string[] = [];
  if (csprojFiles.length === 0 && slnFiles.length === 0) {
    const allowedCodeSubdirRe = /^(?:src|source|sources|app|apps|api|server|backend|client|core|domain|host|services)$/i;
    for (const sub of entries.filter((e) => e.isDirectory() && !e.isSymbolicLink() && !BLOCKED_DIR_SEGMENTS.has(e.name)).slice(0, 16)) {
      const subLower = sub.name.toLowerCase();
      if (!hasRepoRootHint && !allowedCodeSubdirRe.test(sub.name) && !subLower.startsWith(folderBaseLower)) {
        continue;
      }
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

  if (!hasPkgJson && csprojFiles.length === 0 && childCsprojs.length === 0 && slnFiles.length === 0 && !hasPyProject && !hasCargo && !hasGoMod) {
    return undefined;
  }

  const inventory = await collectRepoSourceInventory(folderPath);
  const allCsprojPaths = [
    ...new Set([
      ...csprojFiles.map((f) => path.join(folderPath, f)),
      ...childCsprojs,
      ...inventory.csprojPaths,
    ]),
  ].slice(0, 12);

  const stack = new Set<string>();
  let projectName = path.basename(folderPath);
  let publicRepoUrl: string | undefined;
  let pkgDeclaresTypeScript = false;

  if (allCsprojPaths.length > 0 || slnFiles.length > 0) {
    stack.add("C# / .NET");
    for (const csprojPath of allCsprojPaths) {
      const xml = await readSafeSmallText(csprojPath, 64_000);
      if (!xml) continue;
      const tfm = xml.match(/<TargetFramework[s]?>([^<]+)<\/TargetFramework[s]?>/i)?.[1];
      if (tfm) {
        if (/net10\.0/i.test(tfm)) stack.add(".NET 10");
        else if (/net9\.0/i.test(tfm)) stack.add(".NET 9");
        else if (/net8\.0/i.test(tfm)) stack.add("ASP.NET Core / .NET 8");
        else if (/net4[678]/i.test(tfm)) stack.add(".NET Framework");
      }
      if (/<UseWPF>\s*true\s*<\/UseWPF>/i.test(xml)) stack.add("WPF");
      if (/<UseWindowsForms>\s*true\s*<\/UseWindowsForms>/i.test(xml)) stack.add("WinForms");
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
        publicRepoUrl = sanitizePublicRepoUrl(repoRaw, redactTerms);
        const deps = [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})];
        for (const dep of deps) {
          if (/^typescript$/i.test(dep)) {
            pkgDeclaresTypeScript = true;
            continue;
          }
          for (const rule of PACKAGE_STACK_RULES) {
            if (rule.re.test(dep)) stack.add(rule.label);
          }
        }
      } catch {
        // Ignore malformed package.json
      }
    }
  }

  const tsCount = (inventory.languageBreakdown["TypeScript"] ?? 0) + (inventory.languageBreakdown["TSX"] ?? 0);
  const jsCount = (inventory.languageBreakdown["JavaScript"] ?? 0) + (inventory.languageBreakdown["JSX"] ?? 0);
  if (tsCount > 0 && (tsCount >= jsCount * 0.2 || jsCount === 0)) {
    stack.add("TypeScript");
  } else if (pkgDeclaresTypeScript && tsCount === 0 && jsCount === 0) {
    stack.add("TypeScript");
  }
  if (jsCount > 0 && (jsCount >= tsCount || tsCount <= 2)) {
    stack.add("JavaScript");
  }
  if ((inventory.languageBreakdown["Vue"] ?? 0) > 0) stack.add("Vue 3");
  if (hasPyProject || (inventory.languageBreakdown["Python"] ?? 0) > 0) stack.add("Python");
  if (hasCargo || (inventory.languageBreakdown["Rust"] ?? 0) > 0) stack.add("Rust");
  if (hasGoMod || (inventory.languageBreakdown["Go"] ?? 0) > 0) stack.add("Go");

  if (!publicRepoUrl && entries.some(entry => entry.name === ".git" && entry.isDirectory())) {
    const gitConfig = await readSafeSmallText(path.join(folderPath, ".git", "config"), 16_000);
    const originUrl = gitConfig?.match(/\[remote\s+"origin"\][\s\S]*?url\s*=\s*([^\r\n]+)/i)?.[1];
    publicRepoUrl = sanitizePublicRepoUrl(originUrl, redactTerms);
  }

  const [gitActivity, analysis] = await Promise.all([
    inspectGitActivity(folderPath),
    analyzeTestsAndMechanisms(inventory, stack, redactTerms),
  ]);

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

  const depthScore = computeEngineeringDepthScore({
    sourceFileCount: inventory.sourceFileCount,
    signalsCount: analysis.engineeringSignals.length,
    testCaseCount: analysis.testEvidence?.testCaseCount ?? 0,
    commitCount: gitActivity?.commitCount,
  });

  const rel = path.relative(rootRealPath, folderPath) || ".";
  return {
    // Use the canonical project directory across scan roots. Legacy truncated
    // path IDs are ambiguous and must never silently grant a new selection.
    id: `repo-v2-${createHash("sha256").update(folderPath).digest("hex")}`,
    name: sanitizeSummaryText(projectName, redactTerms).slice(0, 160) || "Local Project",
    relativePath: sanitizeEvidenceRelativePath(rel, redactTerms) || ".",
    detectedStack: [...stack].slice(0, 18),
    ...(readmeSummary ? { readmeSummary } : {}),
    ...(publicRepoUrl ? { publicRepoUrl } : {}),
    sourceVerified: analysis.sourceVerified,
    sourceFileCount: inventory.sourceFileCount,
    ...(Object.keys(inventory.languageBreakdown).length > 0 ? { languageBreakdown: inventory.languageBreakdown } : {}),
    ...(gitActivity ? { gitActivity } : {}),
    ...(analysis.testEvidence ? { testEvidence: analysis.testEvidence } : {}),
    ...(analysis.engineeringSignals.length > 0 ? { engineeringSignals: analysis.engineeringSignals } : {}),
    ...(analysis.domainTags.length > 0 ? { domainTags: analysis.domainTags } : {}),
    depthScore,
  };
}

/**
 * Strictly read-only, secret-redacted local engineering dossier harvester.
 * Never reads secret/credential/.env files, never copies raw code/literals, and never escapes allowed home root.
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
  const discovered: HarvestedProjectEvidence[] = [];
  const seenRealPaths = new Set<string>();

  const rootProject = await inspectProjectFolder(targetReal, targetReal, redactTerms);
  if (rootProject) {
    seenRealPaths.add(targetReal);
    discovered.push(rootProject);
  }

  async function hasIndependentRepoMarker(dirPath: string): Promise<boolean> {
    try {
      const names = await fs.readdir(dirPath);
      return names.some((n) => n === ".git" || n.toLowerCase().endsWith(".sln") || n.toLowerCase().endsWith(".slnx"));
    } catch {
      return false;
    }
  }

  async function discoverNestedRepos(dirReal: string, depth: number, requireIndependentMarker: boolean): Promise<void> {
    if (depth > 3 || discovered.length >= 32) return;
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fs.readdir(dirReal, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.slice(0, 40)) {
      if (discovered.length >= 32) break;
      if (!entry.isDirectory() || entry.name.startsWith(".") || BLOCKED_DIR_SEGMENTS.has(entry.name)) continue;
      if (requireIndependentMarker && (entry.name === "apps" || entry.name === "packages" || entry.name === "libs")) continue;
      const childReal = await fs.realpath(path.join(dirReal, entry.name)).catch(() => undefined);
      if (!childReal || seenRealPaths.has(childReal)) continue;
      if (path.relative(targetReal, childReal).startsWith("..") || isInsideAnyRoot(childReal, resolvedForbiddenRoots)) continue;

      if (!requireIndependentMarker || (await hasIndependentRepoMarker(childReal))) {
        const found = await inspectProjectFolder(childReal, targetReal, redactTerms);
        if (found) {
          seenRealPaths.add(childReal);
          discovered.push(found);
          continue;
        }
      }
      await discoverNestedRepos(childReal, depth + 1, requireIndependentMarker);
    }
  }

  await discoverNestedRepos(targetReal, 1, Boolean(rootProject));

  const projects = discovered
    .sort((a, b) => {
      if (a.relativePath === ".") return -1;
      if (b.relativePath === ".") return 1;
      return (b.depthScore ?? 0) - (a.depthScore ?? 0) || (b.sourceFileCount ?? 0) - (a.sourceFileCount ?? 0);
    })
    .slice(0, 24);

  return {
    rootPath: `~/${redactSensitiveTerms(relToHome, redactTerms)}`,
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
