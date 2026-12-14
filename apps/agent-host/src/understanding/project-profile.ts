import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { extractPdfToPageSnapshot } from "../sources/pdf-extractor.js";

const execFileAsync = promisify(execFile);

const MAX_PROFILE_SCAN_ENTRIES = 4_000;
const MAX_PDF_PREFLIGHT_BYTES = 12 * 1024 * 1024;
const MAX_PDF_PREFLIGHT_FILES = 6;
const MAX_MANIFEST_BYTES = 64 * 1024;

export interface RawPdfStructureInspection {
  hasFontResources: boolean;
  hasFormXObject: boolean;
  clickableLinkCount: number;
}

export function inspectRawPdfBufferStructure(bytes: Buffer): RawPdfStructureInspection {
  const raw = bytes.toString("latin1");
  const hasFontResources = /\/Type\s*\/Font\b|\/FontDescriptor\b|\/BaseFont\b/.test(raw);
  const hasFormXObject = /\/Subtype\s*\/Form\b/.test(raw);
  const clickableLinkCount = (raw.match(/\/Subtype\s*\/Link\b/g) ?? []).length;
  return { hasFontResources, hasFormXObject, clickableLinkCount };
}

export async function extractPdfWithAtsPreflight(bytes: Buffer): Promise<{
  text: string;
  numPages: number;
  extractedChars: number;
  clickableLinkCount: number;
  diagnosis: "ok" | "vector_outlined" | "scanned_or_unreadable" | "sparse_text";
}> {
  const structure = inspectRawPdfBufferStructure(bytes);
  const snapshot = await extractPdfToPageSnapshot(bytes);
  const cleanPages = snapshot.pages
    .filter((p) => p.status === "ok")
    .map((p) => `--- Page ${p.pageNumber} ---\n${p.text.trim()}`);
  const bodyText = cleanPages.join("\n\n");
  const extractedChars = bodyText.replace(/--- Page \d+ ---/g, "").replace(/\s+/g, "").length;

  let diagnosis: "ok" | "vector_outlined" | "scanned_or_unreadable" | "sparse_text" = "ok";
  if (extractedChars < 20) {
    diagnosis = !structure.hasFontResources && structure.hasFormXObject ? "vector_outlined" : "scanned_or_unreadable";
  } else if (extractedChars < 80) {
    diagnosis = "sparse_text";
  }

  const preflightHeader =
    diagnosis === "vector_outlined"
      ? `[PDF ATS Preflight CRITICAL: ${snapshot.totalPages} pages, 0 extractable text-layer chars, ${structure.clickableLinkCount} clickable links — text glyphs were converted to vector outlines (/Subtype /Form without embedded /Font); ATS parsers reading PDF text layers will extract 0 characters!]`
      : diagnosis === "scanned_or_unreadable"
        ? `[PDF ATS Preflight CRITICAL: ${snapshot.totalPages} pages, ${extractedChars} extractable text-layer chars, ${structure.clickableLinkCount} clickable links — scanned image or missing text layer; ATS text parsers cannot read content directly!]`
        : diagnosis === "sparse_text"
          ? `[PDF ATS Preflight WARN: ${snapshot.totalPages} pages, ${extractedChars} extractable text-layer chars, ${structure.clickableLinkCount} clickable links — sparse text layer]`
          : `[PDF ATS Preflight OK: ${snapshot.totalPages} pages, ${extractedChars} extractable text-layer chars, ${structure.clickableLinkCount} clickable links]`;

  return {
    text: bodyText ? `${preflightHeader}\n\n${bodyText}` : preflightHeader,
    numPages: snapshot.totalPages,
    extractedChars,
    clickableLinkCount: structure.clickableLinkCount,
    diagnosis,
  };
}

function scrubLogText(line: string, canonicalRoot: string): string {
  return line
    .replaceAll(canonicalRoot, ".")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]")
    .replace(/https?:\/\/[^\s)]+/gi, "[url]")
    .replace(/[\r\n]+/g, " ")
    .trim()
    .slice(0, 140);
}

async function readGitProvenanceSummary(
  canonicalRoot: string,
  isAllowedRelativePath: (rel: string) => boolean,
  signal?: AbortSignal,
): Promise<string[]> {
  const gitMarker = await fs.lstat(path.join(canonicalRoot, ".git")).catch(() => undefined);
  if (!gitMarker || gitMarker.isSymbolicLink()) return [];

  const runGit = async (args: string[]) => {
    const { stdout } = await execFileAsync("git", ["-C", canonicalRoot, "--no-optional-locks", ...args], {
      timeout: 3_000,
      maxBuffer: 256 * 1024,
      signal,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
    });
    return stdout.trim();
  };

  const lines: string[] = [];
  try {
    const datesRaw = await runGit(["log", "--format=%cs", "-n", "250"]);
    const dates = datesRaw.split(/\r?\n/).map((s) => s.trim()).filter((s) => /^\d{4}-\d{2}-\d{2}$/.test(s));
    if (dates.length > 0) {
      const latest = dates[0]!;
      const earliest = dates.at(-1)!;
      lines.push(`gitTimeline: ${earliest} .. ${latest} (sampled ${dates.length} commits)`);
    }
  } catch {
    // Ignore git log failures (e.g. unborn HEAD)
  }

  try {
    const statusRaw = await runGit(["status", "--porcelain", "-uall"]);
    if (!statusRaw) {
      lines.push("gitWorkingTree: clean (0 uncommitted source files)");
    } else {
      const dirtyPaths: string[] = [];
      for (const row of statusRaw.split(/\r?\n/)) {
        if (row.length < 4) continue;
        const code = row.slice(0, 2).trim() || "M";
        const rawPath = row.slice(3).trim().replace(/^"(.*)"$/, "$1").split(" -> ").at(-1) ?? "";
        const normalized = rawPath.replaceAll("\\", "/");
        if (!normalized || !isAllowedRelativePath(normalized)) continue;
        dirtyPaths.push(`${code}:${normalized}`);
      }
      if (dirtyPaths.length === 0) {
        lines.push("gitWorkingTree: clean across allowlisted source paths");
      } else {
        lines.push(
          `gitWorkingTree: ${dirtyPaths.length} uncommitted file(s) [${dirtyPaths.slice(0, 10).join(", ")}${dirtyPaths.length > 10 ? ", ..." : ""}] (note: distinguish uncommitted working-tree edits from verified production code)`,
        );
      }
    }
  } catch {
    // Ignore git status errors
  }

  try {
    const recentRaw = await runGit(["log", "-n", "6", "--format=%h %cs %s"]);
    const recent = recentRaw
      .split(/\r?\n/)
      .map((row) => scrubLogText(row, canonicalRoot))
      .filter(Boolean);
    if (recent.length > 0) {
      lines.push(`gitRecentCommits: ${recent.join(" | ")}`);
    }
  } catch {
    // Ignore git log errors
  }

  return lines;
}

async function summarizeManifestFile(fullPath: string, relPath: string): Promise<string | undefined> {
  try {
    const stat = await fs.lstat(fullPath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_MANIFEST_BYTES) return undefined;
    const text = await fs.readFile(fullPath, "utf8");
    const base = path.basename(relPath).toLowerCase();
    if (base === "package.json") {
      const parsed = JSON.parse(text) as {
        dependencies?: Record<string, unknown>;
        devDependencies?: Record<string, unknown>;
      };
      const deps = [
        ...Object.keys(parsed.dependencies ?? {}),
        ...Object.keys(parsed.devDependencies ?? {}),
      ].slice(0, 16);
      return deps.length ? `${relPath} deps=[${deps.join(", ")}]` : undefined;
    }
    if (base.endsWith(".csproj")) {
      const tfm = text.match(/<TargetFrameworks?>([^<]+)<\/TargetFrameworks?>/i)?.[1]?.trim();
      const pkgs = Array.from(text.matchAll(/<PackageReference\s+Include="([^"]+)"/gi), (m) => m[1]!).slice(0, 12);
      const parts = [...(tfm ? [`tfm=${tfm}`] : []), ...(pkgs.length ? [`pkgs=[${pkgs.join(", ")}]`] : [])];
      return parts.length ? `${relPath} ${parts.join(" ")}` : undefined;
    }
  } catch {
    // Ignore malformed manifests
  }
  return undefined;
}

export async function buildProjectProfileSummary(options: {
  canonicalRoot: string;
  rootId: string;
  rootLabel: string;
  isDeniedSegment: (segment: string) => boolean;
  isAllowedFile: (fileName: string) => boolean;
  assertNotPrivate: (candidate: string) => Promise<void>;
  signal?: AbortSignal;
}): Promise<{ summaryLines: string[]; keyReadTargets: string[] }> {
  const { canonicalRoot, rootId, rootLabel, isDeniedSegment, isAllowedFile, assertNotPrivate, signal } = options;
  const extCounts = new Map<string, number>();
  const topModules: string[] = [];
  const testDirs: string[] = [];
  const docFiles: string[] = [];
  const pdfFiles: Array<{ rel: string; full: string }> = [];
  const manifestFiles: Array<{ rel: string; full: string }> = [];
  const keyReadTargets: string[] = [];

  const queue: Array<{ rel: string; depth: number }> = [{ rel: "", depth: 0 }];
  let scanned = 0;
  let totalFiles = 0;
  let truncated = false;

  while (queue.length > 0 && scanned < MAX_PROFILE_SCAN_ENTRIES) {
    const current = queue.shift()!;
    const currentFull = current.rel ? path.join(canonicalRoot, current.rel) : canonicalRoot;
    let dir;
    try {
      dir = await fs.opendir(currentFull);
    } catch {
      continue;
    }
    for await (const entry of dir) {
      signal?.throwIfAborted();
      if (++scanned > MAX_PROFILE_SCAN_ENTRIES) {
        truncated = true;
        break;
      }
      if (isDeniedSegment(entry.name) || entry.isSymbolicLink()) continue;
      const childRel = current.rel ? `${current.rel}/${entry.name}` : entry.name;
      const childFull = path.join(canonicalRoot, childRel);
      try {
        await assertNotPrivate(childFull);
      } catch {
        continue;
      }

      if (entry.isDirectory()) {
        if (current.depth === 0 && topModules.length < 18) topModules.push(`${childRel}/`);
        if (/(?:^|\/)(?:tests?|__tests__|specs?)$|\.Tests$/i.test(childRel) && testDirs.length < 12) {
          testDirs.push(`${childRel}/`);
        }
        if (current.depth < 7) queue.push({ rel: childRel, depth: current.depth + 1 });
        continue;
      }

      if (!entry.isFile() || !isAllowedFile(entry.name)) continue;
      totalFiles += 1;
      const ext = (path.extname(entry.name).toLowerCase() || path.basename(entry.name).toLowerCase());
      extCounts.set(ext, (extCounts.get(ext) ?? 0) + 1);

      const lowerName = entry.name.toLowerCase();
      if (ext === ".pdf" && pdfFiles.length < MAX_PDF_PREFLIGHT_FILES) {
        pdfFiles.push({ rel: childRel, full: childFull });
      }
      if ((lowerName === "package.json" || lowerName.endsWith(".csproj")) && current.depth <= 3 && manifestFiles.length < 6) {
        manifestFiles.push({ rel: childRel, full: childFull });
      }
      if ((/^readme/i.test(entry.name) || /手册|manual|architecture|design|诊断/i.test(entry.name)) && docFiles.length < 10) {
        docFiles.push(childRel);
      }
      if (
        keyReadTargets.length < 10 &&
        (/(?:Service|Engine|Dispatcher|Executor|Handler|Manager|Validator|Controller|Tests?)\.(?:cs|ts|tsx|py|js|jsx|vue)$/i.test(entry.name) ||
          /^readme\.md$/i.test(entry.name))
      ) {
        keyReadTargets.push(`${rootId}:${childRel}`);
      }
    }
  }

  const sortedExts = [...extCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 12)
    .map(([ext, count]) => `${ext}=${count}`);

  const summaryLines: string[] = [
    `${rootId} (${rootLabel}): ${totalFiles} allowlisted files${truncated ? " (scan bounded)" : ""}; languages/types: ${sortedExts.join(", ") || "none"}`,
  ];
  if (topModules.length > 0) summaryLines.push(`  topEntries: ${topModules.join(", ")}`);
  if (testDirs.length > 0) summaryLines.push(`  testSuites: ${testDirs.join(", ")}`);
  if (docFiles.length > 0) summaryLines.push(`  docs: ${docFiles.join(", ")}`);

  const manifests: string[] = [];
  for (const item of manifestFiles) {
    const info = await summarizeManifestFile(item.full, item.rel);
    if (info) manifests.push(info);
  }
  if (manifests.length > 0) summaryLines.push(`  manifests: ${manifests.join(" | ")}`);

  const gitLines = await readGitProvenanceSummary(
    canonicalRoot,
    (rel) => {
      const parts = rel.split("/").filter(Boolean);
      return parts.length > 0 && !parts.some(isDeniedSegment) && isAllowedFile(parts.at(-1)!);
    },
    signal,
  );
  for (const gitLine of gitLines) summaryLines.push(`  ${gitLine}`);

  for (const pdf of pdfFiles) {
    try {
      const stat = await fs.lstat(pdf.full);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_PDF_PREFLIGHT_BYTES) continue;
      const bytes = await fs.readFile(pdf.full);
      const report = await extractPdfWithAtsPreflight(bytes);
      summaryLines.push(
        `  pdfPreflight(${pdf.rel}): pages=${report.numPages}, textLayerChars=${report.extractedChars}, clickableLinks=${report.clickableLinkCount}, status=${report.diagnosis}`,
      );
      if (!keyReadTargets.includes(`${rootId}:${pdf.rel}`) && keyReadTargets.length < 12) {
        keyReadTargets.push(`${rootId}:${pdf.rel}`);
      }
    } catch {
      summaryLines.push(`  pdfPreflight(${pdf.rel}): unreadable`);
    }
  }

  return { summaryLines, keyReadTargets };
}
