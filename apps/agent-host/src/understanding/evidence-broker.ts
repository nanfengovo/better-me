import { assertHostFilesystemAccess, type HostFilesystemAccess } from "../sources/host-filesystem-access.js";
import { EvidenceAccessError } from "../sources/errors.js";
import { passageSample } from "./passage-sample.js";
import { buildProjectProfileSummary, extractPdfWithAtsPreflight } from "./project-profile.js";
import fs from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash, randomUUID } from "node:crypto";
import type { UnderstandingEvidence, UnderstandingGrant } from "@better-me/agent-contracts";

export { EvidenceAccessError };

export type EvidenceRequest = { operation: "list" | "search" | "read" | "profile"; path?: string; query?: string; startLine?: number; endLine?: number; offset?: number; length?: number; maxEvidenceFiles?: number; sample?: boolean };
export type EvidenceResult = {
  evidence: UnderstandingEvidence[];
  entries?: { path: string; kind: "file" | "directory" }[];
  profileLines?: string[];
  suggestedReadTargets?: string[];
  truncated: boolean;
  skipped?: number;
  searchCaveat?: {
    defaultBranchOnly?: boolean;
    absenceNotProven?: boolean;
    note?: string;
  };
};

const excludedDirectories = new Set(["node_modules", "vendor", "dist", "build", "target", "bin", "obj", "coverage", "out", "output", "logs", "log", "backups", "cache"]);
const textExtensions = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".cs", ".csproj", ".sln", ".fs", ".vb", ".py", ".go", ".rs", ".java", ".kt", ".swift", ".c", ".h", ".cpp", ".hpp", ".vue", ".svelte", ".html", ".css", ".scss", ".md", ".mdx", ".txt", ".json", ".xml", ".yaml", ".yml", ".toml",
  ".razor", ".sql", ".proto", ".ipynb", ".sh", ".props", ".targets", ".pdf"]);
const MAX_PDF_SOURCE_BYTES = 12 * 1024 * 1024;
const textBasenames = new Set(["dockerfile", "makefile"]);
// Conservative screening, not a complete DLP guarantee. User consent still controls disclosure.
const secretContent = /-----BEGIN (?:[A-Z ]*PRIVATE KEY)|\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}|\b(?:password|passwd|pwd|api[_-]?key|access[_-]?token|client[_-]?secret|connection[_-]?strings?)["']?\s*[=:]\s*(?:["'][^"'\n]+["']|[^\s;,}"']+)|(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^\s/:]+:[^\s/@]+@/i;

function deniedPart(value: string): boolean {
  const lower = value.toLowerCase();
  return lower.startsWith(".") || excludedDirectories.has(lower) || /^(?:appsettings|web\.config|connectionstrings)(?:\.|$)/i.test(lower)
    || /(?:^|[._-])(?:credentials?|secrets?|tokens?|passwords?|id_rsa|id_ed25519)(?:[._-]|$)/i.test(lower)
    || /\.(?:pem|key|pfx|p12|db|sqlite3?|bak|log|lock)$/i.test(lower);
}
function relativeInput(input = ""): string {
  if (input === "." || input === "") return "";
  if (input.includes("\0") || path.isAbsolute(input) || /^[A-Za-z]:/.test(input) || input.startsWith("\\")) {
    throw new EvidenceAccessError("path_denied", "Only a path relative to the explicit grant is allowed.");
  }
  const parts = input.replaceAll("\\", "/").split("/");
  if (parts.some(part => !part || part === ".." || deniedPart(part))) throw new EvidenceAccessError("path_denied", "Hidden, sensitive, generated and parent paths are excluded.");
  return parts.join(path.sep);
}
function inside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}
function computeLineStarts(text: string): number[] {
  const starts = [0];
  let index = text.indexOf("\n");
  while (index !== -1) {
    starts.push(index + 1);
    index = text.indexOf("\n", index + 1);
  }
  return starts;
}
function lineNumberForOffset(lineStarts: readonly number[], offset: number): number {
  let low = 0, high = lineStarts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (lineStarts[mid]! <= offset) low = mid;
    else high = mid - 1;
  }
  return low + 1;
}

/** No shell, native runtime, network or arbitrary absolute-path tool is exposed. */
export class EvidenceBroker {
  private readonly maxFileBytes: number;
  private readonly maxEntries: number;
  private readonly forbiddenRoots: string[];
  constructor(private readonly options: { maxFileBytes?: number; maxEntries?: number; forbiddenRoots?: string[]; hostFilesystemAccess?: HostFilesystemAccess } = {}) {
    this.maxFileBytes = Math.max(1, Math.min(options.maxFileBytes ?? 256 * 1024, 1024 * 1024));
    this.maxEntries = Math.max(1, Math.min(options.maxEntries ?? 100, 200));
    this.forbiddenRoots = (options.forbiddenRoots ?? []).map(root => path.resolve(root));
  }
  private async resolveForbiddenRoots(): Promise<readonly string[]> {
    if (!this.forbiddenRoots.length) return this.forbiddenRoots;
    return Promise.all(this.forbiddenRoots.map(root => fs.realpath(root).catch(() => root)));
  }
  private async assertNotPrivate(candidate: string, resolvedForbidden?: readonly string[]) {
    const roots = resolvedForbidden ?? await this.resolveForbiddenRoots();
    for (const canonical of roots) {
      if (inside(canonical, candidate)) throw new EvidenceAccessError("private_store_denied", "BetterMe 账号、记忆、任务及凭据目录不能作为项目源码授权。");
    }
  }

  async grant(explicitPath: string): Promise<UnderstandingGrant> {
    assertHostFilesystemAccess(this.options.hostFilesystemAccess);
    if (typeof explicitPath !== "string" || !explicitPath.trim() || !path.isAbsolute(explicitPath) || explicitPath.includes("\0")) {
      throw new EvidenceAccessError("grant_path_required", "请选择明确的项目目录或源码文件绝对路径。");
    }
    const requested = path.resolve(explicitPath.trim());
    // System aliases are canonicalized; arbitrary ancestor aliases cannot silently widen a grant.
    let ancestor = path.parse(requested).root;
    for (const part of requested.slice(ancestor.length).split(path.sep).filter(Boolean)) {
      ancestor = path.join(ancestor, part);
      const ancestorStat = await fs.lstat(ancestor).catch(() => undefined);
      if (ancestorStat?.isSymbolicLink()) {
        const systemAlias = (ancestor === "/tmp" && await fs.realpath(ancestor) === "/private/tmp") || (ancestor === "/var" && await fs.realpath(ancestor) === "/private/var");
        if (!systemAlias) throw new EvidenceAccessError("grant_path_denied", "授权路径不能经过符号链接；请选择实际源码路径。");
      }
    }
    const stat = await fs.lstat(requested).catch(() => undefined);
    if ((!stat?.isDirectory() && !stat?.isFile()) || stat.isSymbolicLink()) throw new EvidenceAccessError("grant_path_denied", "A real project directory or exact source file is required; symlink grants are not allowed.");
    const canonical = await fs.realpath(requested);
    await this.assertNotPrivate(canonical);
    const home = os.homedir();
    const broad = [path.parse(canonical).root, home, path.dirname(home), os.tmpdir(), "/", "/Users", "/home", "/tmp", "/var", "/private", "/private/var", "/private/tmp", "/etc", "/private/etc", "/System", "/Library", "/Applications", "/usr", "/opt", "/Volumes",
      ...["Documents", "Desktop", "Downloads", "Library", "AppData", "OneDrive"].map(name => path.join(home, name))];
    const resolvedBroad = await Promise.all(broad.map(value => fs.realpath(value).catch(() => path.resolve(value))));
    if (resolvedBroad.includes(canonical) || canonical.split(path.sep).filter(Boolean).some(deniedPart)) {
      throw new EvidenceAccessError("grant_too_broad", "Grant a specific source project, not a home, system, hidden or data directory.");
    }
    if (stat.isFile() && (!this.isSource(canonical) || stat.nlink > 1 || stat.size > (canonical.toLowerCase().endsWith(".pdf") ? MAX_PDF_SOURCE_BYTES : this.maxFileBytes))) throw new EvidenceAccessError("grant_path_denied", "An exact-file grant must be an allowlisted, bounded source file without hard links.");
    // Persist exact-file scope in the opaque grant ID without broadening the shared grant contract.
    return { id: `${stat.isFile() ? "file_grant" : "grant"}_${randomUUID()}`, path: canonical, label: path.basename(canonical), createdAt: new Date().toISOString() };
  }

  async execute(grant: UnderstandingGrant, request: EvidenceRequest, signal?: AbortSignal): Promise<EvidenceResult> {
    assertHostFilesystemAccess(this.options.hostFilesystemAccess);
    signal?.throwIfAborted();
    if (grant.revokedAt) throw new EvidenceAccessError("grant_revoked", "This source grant was revoked.");
    const resolvedForbidden = await this.resolveForbiddenRoots();
    await this.assertNotPrivate(await fs.realpath(grant.path), resolvedForbidden);
    let relative = relativeInput(request.path);
    const rootStat = await fs.lstat(grant.path).catch(() => undefined);
    const exactFile = grant.id.startsWith("file_grant_");
    if (exactFile !== (rootStat?.isFile() === true)) throw new EvidenceAccessError("grant_changed", "授权对象类型发生变化，请重新授权。");
    if (exactFile) {
      if (relative && relative !== path.basename(grant.path)) throw new EvidenceAccessError("path_denied", "This grant permits only its exact file, never the parent directory.");
      relative = path.basename(grant.path);
      if (request.operation === "list") return { evidence: [], entries: [{ path: relative, kind: "file" }], truncated: false };
      if (request.operation === "profile") {
        const source = await this.textFile(grant, relative, signal, resolvedForbidden);
        return {
          evidence: [],
          profileLines: [`file(${relative}): ${source.lines.length} lines, ${source.text.length} chars`],
          suggestedReadTargets: [relative],
          truncated: false,
        };
      }
      if (request.operation === "search") {
        if (!request.query?.trim() || request.query.length > 200) throw new EvidenceAccessError("query_invalid", "Provide a literal search query of 1–200 characters.");
        const source = await this.textFile(grant, relative, signal, resolvedForbidden);
        const queryLower = request.query.toLowerCase();
        const matches: UnderstandingEvidence[] = [];
        let truncated = false;
        for (let index = 0; index < source.lines.length; index++) {
          const line = source.lines[index]!;
          if (line.toLowerCase().includes(queryLower) && line.length <= 2000) {
            if (matches.length >= 20) { truncated = true; break; }
            matches.push(this.record(grant, relative, source.hash, index + 1, index + 1, line, source.text, undefined, source.lineStarts));
          }
        }
        return { evidence: matches, truncated };
      }
    }
    const resolved = await this.resolve(grant, relative, resolvedForbidden);
    if (request.operation === "read") {
      const source = await this.textFile(grant, relative, signal, resolvedForbidden);
      const start = request.startLine ?? 1;
      const end = request.endLine ?? source.lines.length;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) throw new EvidenceAccessError("range_invalid", "Use a positive ordered line range.");
      const boundedEnd = Math.min(end, source.lines.length);
      if (start > source.lines.length) throw new EvidenceAccessError("range_invalid", "The requested line is beyond this file.");
      const startOffset = request.offset ?? source.lineStarts[start - 1]!;
      if (!Number.isSafeInteger(startOffset) || startOffset < 0 || startOffset >= source.text.length && source.text.length > 0
        || request.length !== undefined && (!Number.isSafeInteger(request.length) || request.length < 1 || request.length > 4000)) {
        throw new EvidenceAccessError("range_invalid", "Use an in-source UTF-16 offset and a page length of 1–4000.");
      }
      let lineEnd: number;
      if (boundedEnd < source.lines.length) {
        const nextLineStart = source.lineStarts[boundedEnd]!;
        lineEnd = nextLineStart >= 2 && source.text.charCodeAt(nextLineStart - 2) === 13 ? nextLineStart - 2 : nextLineStart - 1;
      } else {
        lineEnd = source.text.length;
      }
      const endOffset = Math.min(source.text.length, startOffset + (request.length ?? source.text.length), request.offset === undefined ? lineEnd : source.text.length);
      const excerpt = source.text.slice(startOffset, endOffset);
      const coordinates = { startOffset, endOffset, sourceLength: source.text.length };
      const pageStartLine = lineNumberForOffset(source.lineStarts, startOffset);
      const pageEndLine = lineNumberForOffset(source.lineStarts, endOffset);
      return { evidence: [this.record(grant, relative, source.hash, pageStartLine, pageEndLine, excerpt, source.text, coordinates, source.lineStarts)], truncated: boundedEnd < end };
    }
    if (!(await fs.lstat(resolved)).isDirectory()) throw new EvidenceAccessError("directory_required", "List and search require a directory.");
    if (request.operation === "profile") {
      const profile = await buildProjectProfileSummary({
        canonicalRoot: resolved,
        rootId: relative || ".",
        rootLabel: grant.label,
        isDeniedSegment: deniedPart,
        isAllowedFile: (name) => this.isSource(name),
        assertNotPrivate: (candidate) => this.assertNotPrivate(candidate, resolvedForbidden),
        signal,
      });
      return {
        evidence: [],
        profileLines: profile.summaryLines,
        suggestedReadTargets: profile.keyReadTargets,
        truncated: false,
      };
    }
    if (request.operation === "list") {
      const entries: NonNullable<EvidenceResult["entries"]> = [];
      let scanned = 0;
      const directory = await fs.opendir(resolved);
      for await (const entry of directory) {
        signal?.throwIfAborted();
        if (++scanned > 2000 || entries.length >= this.maxEntries) return { entries, evidence: [], truncated: true };
        if (deniedPart(entry.name) || entry.isSymbolicLink() || (!entry.isDirectory() && !this.isSource(entry.name))) continue;
        try { await this.assertNotPrivate(path.join(resolved, entry.name), resolvedForbidden); }
        catch (error) { if (error instanceof EvidenceAccessError) continue; throw error; }
        entries.push({ path: path.join(relative, entry.name).split(path.sep).join("/"), kind: entry.isDirectory() ? "directory" : "file" });
      }
      entries.sort((a, b) => a.path.localeCompare(b.path));
      return { entries, evidence: [], truncated: false };
    }
    if (request.operation !== "search" || !request.query?.trim() || request.query.length > 200) throw new EvidenceAccessError("query_invalid", "Provide a literal search query of 1–200 characters.");
    const query = request.query.toLowerCase();
    const sample = request.sample ? passageSample(query) : undefined;
    const evidence: UnderstandingEvidence[] = [];
    const queue = [relative];
    let scanned = 0, files = 0, skipped = 0, matchedFiles = 0;
    const maxEvidenceFiles = Math.max(1, Math.min(20, request.maxEvidenceFiles ?? 20));
    while (queue.length && scanned < 2000 && files < 100 && evidence.length < 20 && matchedFiles < maxEvidenceFiles) {
      const current = queue.shift()!;
      const directory = await fs.opendir(await this.resolve(grant, current, resolvedForbidden));
      for await (const entry of directory) {
        signal?.throwIfAborted();
        if (++scanned >= 2000 || files >= 100 || evidence.length >= 20 || matchedFiles >= maxEvidenceFiles) break;
        if (deniedPart(entry.name) || entry.isSymbolicLink()) continue;
        if (sample && (/(?:^|[._-])(?:logs?|coverage(?:report)?|changelog|generated|bundle|min)(?:[._-]|$)/iu.test(entry.name)
          || /Logs$/u.test(entry.name) || /[-_]\d{8}\.txt$/u.test(entry.name))) { skipped++; continue; }
        const child = path.join(current, entry.name);
        try { await this.assertNotPrivate(path.join(grant.path, child), resolvedForbidden); }
        catch (error) { if (error instanceof EvidenceAccessError) { skipped++; continue; } throw error; }
        if (entry.isDirectory()) { if (child.split(path.sep).length <= 12) queue.push(child); continue; }
        if (!entry.isFile() || !this.isSource(entry.name)) continue;
        files++;
        try {
          const source = await this.textFile(grant, child, signal, resolvedForbidden), before = evidence.length;
          if (sample) {
            sample.consider(child, source.lines, (from, to) => {
              const start = source.lineStarts[from - 1]!;
              const end = source.lineStarts[to - 1]! + source.lines[to - 1]!.length;
              return this.record(grant, child, source.hash, from, to, source.text.slice(start, end), source.text, undefined, source.lineStarts);
            });
            continue;
          }
          for (let index = 0; index < source.lines.length && evidence.length < 20; index++) {
            const line = source.lines[index]!;
            if (line.toLowerCase().includes(query) && line.length <= 2000) evidence.push(this.record(grant, child, source.hash, index + 1, index + 1, line, source.text, undefined, source.lineStarts));
          }
          if (evidence.length > before) matchedFiles++;
        } catch (error) { signal?.throwIfAborted(); if (!(error instanceof EvidenceAccessError)) throw error; skipped++; }
      }
    }
    if (sample) return { evidence: sample.select(Math.min(3, maxEvidenceFiles)), skipped, truncated: true };
    return { evidence, skipped, truncated: queue.length > 0 || scanned >= 2000 || files >= 100 || evidence.length >= 20 || matchedFiles >= maxEvidenceFiles };
  }

  /** Revalidate scope and directory identity without enumerating it again. No file content cache. */
  async directoryVersion(grant: UnderstandingGrant, requestedPath = ""): Promise<string | undefined> {
    assertHostFilesystemAccess(this.options.hostFilesystemAccess);
    if (grant.revokedAt) throw new EvidenceAccessError("grant_revoked", "This source grant was revoked.");
    if (grant.id.startsWith("file_grant_")) return undefined;
    const resolved = await this.resolve(grant, relativeInput(requestedPath));
    const stat = await fs.lstat(resolved);
    if (!stat.isDirectory()) throw new EvidenceAccessError("directory_required", "List requires a directory.");
    return `${stat.dev}:${stat.ino}:${stat.mtimeMs}:${stat.ctimeMs}`;
  }

  private isSource(file: string): boolean {
    return textExtensions.has(path.extname(file).toLowerCase()) || textBasenames.has(path.basename(file).toLowerCase());
  }
  private async resolve(grant: UnderstandingGrant, relative: string, resolvedForbidden?: readonly string[]): Promise<string> {
    const rootStat = await fs.lstat(grant.path).catch(() => undefined);
    if ((!rootStat?.isDirectory() && !rootStat?.isFile()) || rootStat.isSymbolicLink() || await fs.realpath(grant.path) !== grant.path) throw new EvidenceAccessError("grant_changed", "The granted source path has changed.");
    if (rootStat.isFile() !== grant.id.startsWith("file_grant_")) throw new EvidenceAccessError("grant_changed", "授权对象类型发生变化，请重新授权。");
    const forbidden = resolvedForbidden ?? await this.resolveForbiddenRoots();
    await this.assertNotPrivate(grant.path, forbidden);
    if (rootStat.isFile()) {
      if (relative !== path.basename(grant.path)) throw new EvidenceAccessError("path_denied", "Only the exact granted file is available.");
      return grant.path;
    }
    let cursor = grant.path;
    for (const part of relative.split(path.sep).filter(Boolean)) {
      cursor = path.join(cursor, part);
      const stat = await fs.lstat(cursor).catch(() => undefined);
      if (!stat || stat.isSymbolicLink()) throw new EvidenceAccessError("path_denied", "Missing paths and symlinks cannot be read.");
    }
    const canonical = await fs.realpath(cursor);
    await this.assertNotPrivate(canonical, forbidden);
    if (!inside(grant.path, canonical)) throw new EvidenceAccessError("path_escape", "The path escapes its grant.");
    return canonical;
  }
  private async textFile(grant: UnderstandingGrant, relative: string, signal?: AbortSignal, resolvedForbidden?: readonly string[]): Promise<{ text: string; lines: string[]; lineStarts: number[]; hash: string }> {
    if (!relative || !this.isSource(relative)) throw new EvidenceAccessError("file_type_denied", "Only allowlisted source and text files may be read.");
    const isPdf = relative.toLowerCase().endsWith(".pdf");
    const maxBytes = isPdf ? MAX_PDF_SOURCE_BYTES : this.maxFileBytes;
    const filename = await this.resolve(grant, relative, resolvedForbidden);
    const handle = await fs.open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.nlink > 1 || stat.size > maxBytes) throw new EvidenceAccessError("file_too_large", "Binary, special, hard-linked and oversized files are excluded.");
      const current = await fs.stat(await this.resolve(grant, relative, resolvedForbidden));
      if (current.ino !== stat.ino || current.dev !== stat.dev) throw new EvidenceAccessError("file_changed", "The source changed while opening it.");
      signal?.throwIfAborted();
      const bytes = Buffer.alloc(Math.min(maxBytes, stat.size) + 1);
      let length = 0;
      while (length < bytes.length) {
        signal?.throwIfAborted();
        const read = await handle.read(bytes, length, bytes.length - length, length);
        if (!read.bytesRead) break;
        length += read.bytesRead;
      }
      if (length > maxBytes) throw new EvidenceAccessError("file_too_large", "The file exceeds the source read budget.");
      const data = bytes.subarray(0, length);
      const rawHash = createHash("sha256").update(data).digest("hex");
      if (isPdf) {
        const extracted = await extractPdfWithAtsPreflight(Buffer.from(data));
        if (secretContent.test(extracted.text)) throw new EvidenceAccessError("sensitive_content", "Potential credential content is excluded.");
        return { text: extracted.text, lines: extracted.text.split(/\r?\n/), lineStarts: computeLineStarts(extracted.text), hash: rawHash };
      }
      let text: string;
      try { text = new TextDecoder("utf-8", { fatal: true }).decode(data); } catch { throw new EvidenceAccessError("binary_denied", "Only UTF-8 text is supported."); }
      if (data.some(byte => byte <= 8 || (byte >= 14 && byte <= 31))) throw new EvidenceAccessError("binary_denied", "二进制内容不能作为源码材料读取。");
      if (secretContent.test(text)) throw new EvidenceAccessError("sensitive_content", "Potential credential content is excluded.");
      return { text, lines: text.split(/\r?\n/), lineStarts: computeLineStarts(text), hash: rawHash };
    } finally { await handle.close(); }
  }
  private record(grant: UnderstandingGrant, relative: string, hash: string, startLine: number, endLine: number, excerpt: string, full: string,
    coordinates?: { startOffset: number; endOffset: number; sourceLength: number }, lineStarts?: readonly number[]): UnderstandingEvidence {
    const sourcePath = relative.split(path.sep).join("/");
    let startOffset: number;
    if (coordinates !== undefined) {
      startOffset = coordinates.startOffset;
    } else if (lineStarts) {
      startOffset = lineStarts[startLine - 1]!;
    } else {
      const starts = computeLineStarts(full);
      startOffset = starts[startLine - 1]!;
    }
    const span = coordinates ?? { startOffset, endOffset: startOffset + excerpt.length, sourceLength: full.length };
    return { id: `ev_${createHash("sha256").update(`${grant.id}:${sourcePath}:${hash}:${span.startOffset}:${span.endOffset}`).digest("hex").slice(0, 24)}`, grantId: grant.id, path: sourcePath, hash, startLine, endLine, excerpt, ...span, collectedAt: new Date().toISOString() };
  }
}
