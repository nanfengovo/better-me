import { createHash } from "node:crypto";
import path from "node:path";
import type {
  ReadCoverage,
  RemoteGrantRequest,
  SnapshotStatus,
  SourceInspectRequest,
  SourceInspectResult,
  UnderstandingEvidence,
  UnderstandingGrant,
  VerificationBasis,
} from "@better-me/agent-contracts";
import type { EvidenceRequest, EvidenceResult } from "../../understanding/evidence-broker.js";
import type { SourceCredentialVault } from "../credential-vault.js";
import type { EphemeralCloneManager } from "../ephemeral-clone.js";
import type { TrustedIntranetRegistry } from "../intranet-registry.js";
import type { ControlledRemoteTransport } from "../remote-transport.js";
import type { SnapshotStore } from "../snapshot-store.js";
import { RemoteSourceError } from "../errors.js";

export type AdapterContext = {
  ownerId: string;
  transport: ControlledRemoteTransport;
  credentialVault: SourceCredentialVault;
  intranetRegistry: TrustedIntranetRegistry;
  snapshotStore: SnapshotStore;
  ephemeralClones: EphemeralCloneManager;
  signal?: AbortSignal;
};

export type RemoteReadPayload = {
  bytes: Buffer;
  branch?: string;
  pinnedCommitSha?: string;
  readCoverage?: ReadCoverage;
  pageNumber?: number;
  sectionTitle?: string;
  verificationBasis?: VerificationBasis;
  /** When true, the adapter already persisted a specialized snapshot (e.g., pdf_extracted_pages_v1). */
  snapshotAlreadyHandled?: {
    persisted: boolean;
    snapshotStatus: SnapshotStatus;
    offlineVerifiable: boolean;
    sha256: string;
  };
};

export type RemoteSearchResult = {
  evidence: UnderstandingEvidence[];
  truncated: boolean;
  skipped?: number;
  searchCaveat?: {
    defaultBranchOnly?: boolean;
    absenceNotProven?: boolean;
    note?: string;
  };
};

export type RemoteCheckLatestResult = {
  checkedAt: string;
  verificationBasis: "remote_live";
  pinnedCommitSha?: string;
  remoteHeadSha?: string;
  upToDate: boolean;
  note: string;
};

export interface RemoteSourceAdapter {
  readonly id: string;
  canHandle(url: string, ctx: AdapterContext): Promise<boolean> | boolean;
  inspect(input: SourceInspectRequest, ctx: AdapterContext): Promise<SourceInspectResult>;
  resolveGrant(input: RemoteGrantRequest, ctx: AdapterContext): Promise<UnderstandingGrant>;
  list(grant: UnderstandingGrant, relPath: string, ctx: AdapterContext): Promise<{
    entries: { path: string; kind: "file" | "directory" }[];
    truncated: boolean;
  }>;
  readFile(grant: UnderstandingGrant, relPath: string, ctx: AdapterContext): Promise<RemoteReadPayload>;
  search(
    grant: UnderstandingGrant,
    relPath: string,
    query: string,
    opts: { maxEvidenceFiles?: number },
    ctx: AdapterContext,
  ): Promise<RemoteSearchResult>;
  checkRemoteLatest?(grant: UnderstandingGrant, ctx: AdapterContext): Promise<RemoteCheckLatestResult>;
}

const EXCLUDED_DIRS = new Set([
  "node_modules", "vendor", "dist", "build", "target", "bin", "obj",
  "coverage", "out", "output", "logs", "log", "backups", "cache",
]);

export const REMOTE_TEXT_EXTENSIONS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".cs", ".csproj", ".sln",
  ".fs", ".vb", ".py", ".go", ".rs", ".java", ".kt", ".swift", ".c", ".h",
  ".cpp", ".hpp", ".vue", ".svelte", ".html", ".css", ".scss", ".md", ".mdx",
  ".txt", ".json", ".xml", ".yaml", ".yml", ".toml", ".razor", ".sql",
  ".proto", ".ipynb", ".sh", ".props", ".targets", ".tex", ".bib",
]);

const TEXT_BASENAMES = new Set(["dockerfile", "makefile", "readme", "license"]);

// Same conservative secret pattern as EvidenceBroker.
const SECRET_CONTENT_RE = /-----BEGIN (?:[A-Z ]*PRIVATE KEY)|\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}|\b(?:password|passwd|pwd|api[_-]?key|access[_-]?token|client[_-]?secret|connection[_-]?strings?)["']?\s*[=:]\s*(?:["'][^"'\n]+["']|[^\s;,}"']+)|(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^\s/:]+:[^\s/@]+@/i;

export function isDeniedPathSegment(segment: string): boolean {
  const lower = segment.toLowerCase();
  return lower.startsWith(".")
    || EXCLUDED_DIRS.has(lower)
    || /^(?:appsettings|web\.config|connectionstrings)(?:\.|$)/i.test(lower)
    || /(?:^|[._-])(?:credentials?|secrets?|tokens?|passwords?|id_rsa|id_ed25519)(?:[._-]|$)/i.test(lower)
    || /\.(?:pem|key|pfx|p12|db|sqlite3?|bak|log|lock)$/i.test(lower);
}

export function isAllowedRemoteTextPath(filePath: string): boolean {
  const base = path.posix.basename(filePath).toLowerCase();
  if (base.startsWith("_") && base.endsWith(".md")) return true;
  if (TEXT_BASENAMES.has(base)) return true;
  return REMOTE_TEXT_EXTENSIONS.has(path.posix.extname(base));
}

export function normalizeVirtualPath(raw = ""): string {
  if (!raw || raw === ".") return "";
  if (raw.includes("\0") || raw.startsWith("/") || /^[A-Za-z]:/.test(raw) || raw.startsWith("\\")) {
    throw new RemoteSourceError("path_denied", "只允许访问授权范围内的相对路径。", 403);
  }
  const parts = raw.replaceAll("\\", "/").split("/").filter(Boolean);
  if (parts.some(part => part === ".." || part === "." || isDeniedPathSegment(part))) {
    throw new RemoteSourceError("path_denied", "隐藏目录、敏感文件及越界路径已被排除。", 403);
  }
  return parts.join("/");
}

export function decodeAndScreenUtf8(bytes: Buffer, maxBytes = 256 * 1024): { text: string; lines: string[]; hash: string; oversize: boolean } {
  const hash = createHash("sha256").update(bytes).digest("hex");
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new RemoteSourceError("binary_denied", "仅支持读取 UTF-8 文本源码或文档内容。", 422);
  }
  if (bytes.some(b => b <= 8 || (b >= 14 && b <= 31))) {
    throw new RemoteSourceError("binary_denied", "二进制内容不能作为源码材料读取。", 422);
  }
  if (SECRET_CONTENT_RE.test(text)) {
    throw new RemoteSourceError("sensitive_content", "检测到疑似密钥或凭据内容，已自动排除。", 422);
  }
  return {
    text,
    lines: text.split(/\r?\n/),
    hash,
    oversize: bytes.length > maxBytes,
  };
}

export function sliceEvidenceFromText(
  grant: UnderstandingGrant,
  relPath: string,
  text: string,
  hash: string,
  request: Pick<EvidenceRequest, "startLine" | "endLine" | "offset" | "length">,
  meta: {
    offlineVerifiable?: boolean;
    snapshotStatus?: SnapshotStatus;
    verificationBasis?: VerificationBasis;
    pinnedCommitSha?: string;
    branch?: string;
    pageNumber?: number;
    sectionTitle?: string;
    readCoverage?: ReadCoverage;
  } = {},
): EvidenceResult {
  const lines = text.split(/\r?\n/);
  const start = request.startLine ?? 1;
  const end = request.endLine ?? lines.length;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) {
    throw new RemoteSourceError("range_invalid", "请提供有效的起始与结束行号。", 422);
  }
  const boundedEnd = Math.min(end, lines.length);
  if (start > lines.length) {
    throw new RemoteSourceError("range_invalid", "请求的行号超出文件范围。", 422);
  }
  const breaks = [...text.matchAll(/\r?\n/g)];
  const startOffset = request.offset ?? (start === 1 ? 0 : breaks[start - 2]!.index! + breaks[start - 2]![0].length);
  if (
    !Number.isSafeInteger(startOffset)
    || startOffset < 0
    || (startOffset >= text.length && text.length > 0)
    || (request.length !== undefined && (!Number.isSafeInteger(request.length) || request.length < 1 || request.length > 4000))
  ) {
    throw new RemoteSourceError("range_invalid", "请提供文件范围内的 UTF-16 偏移量及 1–4000 字符长度。", 422);
  }
  const lineEnd = boundedEnd < lines.length ? breaks[boundedEnd - 1]!.index! : text.length;
  const endOffset = Math.min(
    text.length,
    startOffset + (request.length ?? text.length),
    request.offset === undefined ? lineEnd : text.length,
  );
  const excerpt = text.slice(startOffset, endOffset);
  const pageStartLine = text.slice(0, startOffset).split("\n").length;
  const pageEndLine = text.slice(0, endOffset).split("\n").length;
  const record: UnderstandingEvidence = {
    id: `ev_${createHash("sha256").update(`${grant.id}:${relPath}:${hash}:${startOffset}:${endOffset}`).digest("hex").slice(0, 24)}`,
    grantId: grant.id,
    path: relPath,
    hash,
    startLine: pageStartLine,
    endLine: pageEndLine,
    excerpt,
    startOffset,
    endOffset,
    sourceLength: text.length,
    collectedAt: new Date().toISOString(),
    ...(meta.offlineVerifiable !== undefined ? { offlineVerifiable: meta.offlineVerifiable } : {}),
    ...(meta.snapshotStatus ? { snapshotStatus: meta.snapshotStatus } : {}),
    ...(meta.verificationBasis ? { verificationBasis: meta.verificationBasis } : {}),
    ...(meta.pinnedCommitSha ? { pinnedCommitSha: meta.pinnedCommitSha } : {}),
    ...(meta.branch ? { branch: meta.branch } : {}),
    ...(meta.pageNumber !== undefined ? { pageNumber: meta.pageNumber } : {}),
    ...(meta.sectionTitle ? { sectionTitle: meta.sectionTitle } : {}),
    ...(meta.readCoverage ? { readCoverage: meta.readCoverage } : {}),
  };
  return { evidence: [record], truncated: boundedEnd < end };
}

export function searchTextLines(
  grant: UnderstandingGrant,
  relPath: string,
  text: string,
  hash: string,
  query: string,
  maxMatches: number,
  meta: {
    offlineVerifiable?: boolean;
    snapshotStatus?: SnapshotStatus;
    verificationBasis?: VerificationBasis;
    pinnedCommitSha?: string;
    branch?: string;
    readCoverage?: ReadCoverage;
  } = {},
): UnderstandingEvidence[] {
  const lowerQuery = query.toLowerCase();
  const lines = text.split(/\r?\n/);
  const breaks = [...text.matchAll(/\r?\n/g)];
  const out: UnderstandingEvidence[] = [];
  for (let idx = 0; idx < lines.length && out.length < maxMatches; idx++) {
    const line = lines[idx]!;
    if (line.length > 2000 || !line.toLowerCase().includes(lowerQuery)) continue;
    const startOffset = idx === 0 ? 0 : breaks[idx - 1]!.index! + breaks[idx - 1]![0].length;
    const endOffset = startOffset + line.length;
    out.push({
      id: `ev_${createHash("sha256").update(`${grant.id}:${relPath}:${hash}:${startOffset}:${endOffset}`).digest("hex").slice(0, 24)}`,
      grantId: grant.id,
      path: relPath,
      hash,
      startLine: idx + 1,
      endLine: idx + 1,
      excerpt: line,
      startOffset,
      endOffset,
      sourceLength: text.length,
      collectedAt: new Date().toISOString(),
      ...(meta.offlineVerifiable !== undefined ? { offlineVerifiable: meta.offlineVerifiable } : {}),
      ...(meta.snapshotStatus ? { snapshotStatus: meta.snapshotStatus } : {}),
      ...(meta.verificationBasis ? { verificationBasis: meta.verificationBasis } : {}),
      ...(meta.pinnedCommitSha ? { pinnedCommitSha: meta.pinnedCommitSha } : {}),
      ...(meta.branch ? { branch: meta.branch } : {}),
      ...(meta.readCoverage ? { readCoverage: meta.readCoverage } : {}),
    });
  }
  return out;
}
