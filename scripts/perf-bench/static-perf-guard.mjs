import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(__dirname, "../..");

const IGNORED_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "release",
  "output",
  "coverage",
  ".git",
  ".turbo",
  ".agent-memory",
  "results",
  "tests",
  "__tests__",
  "career-strategy-benchmark",
]);

const GUARDED_INFINITE_SHADOW_CSS_FILES = new Set([
  "agent-top-bar-status.css",
  "agent-companion.css",
  "dynamic-island.css",
]);

const MIN_IDLE_WARMUP_DELAY_MS = 4000;

function toPosixPath(p) {
  return p.split(path.sep).join("/");
}

function lineAndColumnAt(text, index) {
  let line = 1;
  let lastNewline = -1;
  const end = Math.min(index, text.length);
  for (let i = 0; i < end; i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
      lastNewline = i;
    }
  }
  return { line, column: end - lastNewline };
}

/**
 * Replaces JS/TS line and block comments with spaces while keeping newlines intact
 * so character offsets map to exact 1-based line numbers in the original source.
 */
const REGEX_PREFIX_KEYWORDS = new Set(["return", "throw", "case", "typeof", "void", "delete", "in", "instanceof", "of", "yield", "await", "new", "else", "do"]);
const REGEX_PREFIX_PUNCT = new Set([..."=(,[!:;&|?+-*%^~{"]);

function stripCodeCommentsPreservingLines(source) {
  const chars = Array.from(source);
  const len = chars.length;
  let i = 0;
  let mode = 0; // 0=code, 1=single, 2=double, 3=template
  let canStartRegex = true;

  while (i < len) {
    const ch = chars[i];
    const next = i + 1 < len ? chars[i + 1] : "";
    if (mode !== 0) {
      if (ch === "\\" && i + 1 < len) { i += 2; continue; }
      if ((mode === 1 && ch === "'") || (mode === 2 && ch === '"') || (mode === 3 && ch === "`")) {
        mode = 0;
        canStartRegex = false;
      }
      i++;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      mode = ch === "'" ? 1 : ch === '"' ? 2 : 3;
      i++;
      continue;
    }
    if (ch === "/" && next === "/") {
      chars[i] = " ";
      chars[i + 1] = " ";
      i += 2;
      while (i < len && chars[i] !== "\n") { if (chars[i] !== "\r") chars[i] = " "; i++; }
      continue;
    }
    if (ch === "/" && next === "*") {
      chars[i] = " ";
      chars[i + 1] = " ";
      i += 2;
      while (i < len && !(chars[i] === "*" && chars[i + 1] === "/")) { if (chars[i] !== "\n" && chars[i] !== "\r") chars[i] = " "; i++; }
      if (i + 1 < len) { chars[i] = " "; chars[i + 1] = " "; i += 2; }
      continue;
    }
    if (ch === "/" && canStartRegex) {
      let j = i + 1, inClass = false;
      while (j < len && chars[j] !== "\n" && chars[j] !== "\r") {
        if (chars[j] === "\\" && j + 1 < len) { j += 2; continue; }
        if (chars[j] === "[") inClass = true;
        else if (chars[j] === "]" && inClass) inClass = false;
        else if (chars[j] === "/" && !inClass) { j++; break; }
        j++;
      }
      while (j < len && /[a-zA-Z]/.test(chars[j])) j++;
      i = j;
      canStartRegex = false;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < len && /[\w$]/.test(chars[j])) j++;
      canStartRegex = REGEX_PREFIX_KEYWORDS.has(chars.slice(i, j).join(""));
      i = j;
      continue;
    }
    if (!/\s/.test(ch)) canStartRegex = REGEX_PREFIX_PUNCT.has(ch);
    i++;
  }
  return chars.join("");
}

function stripCssCommentsPreservingLines(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, (comment) =>
    comment.replace(/[^\r\n]/g, " "),
  );
}

function walkSourceFiles(rootDir, predicate, out = []) {
  if (!fs.existsSync(rootDir)) return out;
  const entries = fs.readdirSync(rootDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      walkSourceFiles(path.join(rootDir, entry.name), predicate, out);
    } else if (entry.isFile()) {
      const fullPath = path.join(rootDir, entry.name);
      if (predicate(fullPath, entry.name)) {
        out.push(fullPath);
      }
    }
  }
  return out;
}

function checkSimpleIconsGuard(repoRoot, sourceFiles, violations) {
  const viteConfigPath = path.join(repoRoot, "apps", "web", "vite.config.ts");
  const viteRelPath = "apps/web/vite.config.ts";
  let subsetPluginActive = false;

  if (fs.existsSync(viteConfigPath)) {
    const raw = fs.readFileSync(viteConfigPath, "utf8");
    const stripped = stripCodeCommentsPreservingLines(raw);
    const hasPluginDef =
      /\bfunction\s+simpleIconsSubsetPlugin\b/.test(stripped) ||
      /\bconst\s+simpleIconsSubsetPlugin\b/.test(stripped);
    const hasPluginRegistered = /plugins\s*:\s*\[[\s\S]*?\bsimpleIconsSubsetPlugin\s*\(/.test(stripped);
    subsetPluginActive = hasPluginDef && hasPluginRegistered;
  }

  const importRe = /(^|\n)([ \t]*import\s+)([\s\S]*?)(\s+from\s*["']simple-icons["'])/g;
  const sideEffectImportRe = /(^|\n)([ \t]*import\s*["']simple-icons["'])/g;

  for (const fullPath of sourceFiles) {
    const rel = toPosixPath(path.relative(repoRoot, fullPath));
    if (rel === viteRelPath || !/\.[cm]?[jt]sx?$/.test(rel)) continue;
    const raw = fs.readFileSync(fullPath, "utf8");
    if (!raw.includes("simple-icons")) continue;
    const stripped = stripCodeCommentsPreservingLines(raw);

    for (const sideMatch of stripped.matchAll(sideEffectImportRe)) {
      const offset = (sideMatch.index ?? 0) + sideMatch[1].length;
      const loc = lineAndColumnAt(raw, offset);
      violations.push({
        rule: "simple-icons-barrel-import",
        file: rel,
        line: loc.line,
        column: loc.column,
        message: `Side-effect bare import from "simple-icons" pulls the full 5.3 MB icon barrel into the bundle.`,
        remediation: `Import specific named icons (e.g. import { siGithub } from "simple-icons") with simpleIconsSubsetPlugin() enabled in apps/web/vite.config.ts.`,
      });
    }

    for (const match of stripped.matchAll(importRe)) {
      const clause = match[3].trim();
      if (/^type\b/.test(clause)) continue;

      const offset = (match.index ?? 0) + match[1].length;
      const loc = lineAndColumnAt(raw, offset);

      // Namespace or default imports cannot be tree-shaken by simpleIconsSubsetPlugin
      const isNamedOnly = clause.startsWith("{") && clause.endsWith("}");
      if (!isNamedOnly) {
        violations.push({
          rule: "simple-icons-barrel-import",
          file: rel,
          line: loc.line,
          column: loc.column,
          message: `Default or namespace value import (${clause}) from "simple-icons" bypasses simpleIconsSubsetPlugin and bundles 5.3 MB of icons.`,
          remediation: `Use named icon specifiers (import { siX } from "simple-icons") or import type.`,
        });
        continue;
      }

      const inner = clause.slice(1, -1);
      const valueSpecifiers = inner
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && !/^type\s+/.test(s));

      if (valueSpecifiers.length > 0 && !subsetPluginActive) {
        violations.push({
          rule: "simple-icons-barrel-import",
          file: rel,
          line: loc.line,
          column: loc.column,
          message: `Direct bare value import from "simple-icons" (${valueSpecifiers.slice(0, 3).join(", ")}) while simpleIconsSubsetPlugin() is missing/disabled in ${viteRelPath}.`,
          remediation: `Restore simpleIconsSubsetPlugin() in ${viteRelPath} plugins[] so named imports compile to virtual icon subsets.`,
        });
      }
    }
  }
}

function checkSqliteQuickCheckGuard(repoRoot, violations) {
  const repoTsPath = path.join(repoRoot, "apps", "job-service", "src", "repository.ts");
  if (!fs.existsSync(repoTsPath)) return;
  const rel = "apps/job-service/src/repository.ts";
  const raw = fs.readFileSync(repoTsPath, "utf8");
  const stripped = stripCodeCommentsPreservingLines(raw);

  const pragmaRe = /PRAGMA\s+(?:quick_check|integrity_check)\b/gi;
  for (const match of stripped.matchAll(pragmaRe)) {
    const idx = match.index ?? 0;
    const loc = lineAndColumnAt(raw, idx);
    const windowStart = Math.max(0, idx - 650);
    const contextBefore = stripped.slice(windowStart, idx);

    const hasReadOnlyGuard = /!\s*(?:options\.)?readOnly\b|(?:options\.)?readOnly\s*===\s*false/.test(contextBefore);
    const hasPageCountGuard = /\bpage_count\b|\bpageCount\s*<=|\bpageCount\s*</i.test(contextBefore);

    if (!hasReadOnlyGuard || !hasPageCountGuard) {
      const missingGuards = [
        !hasReadOnlyGuard ? "!options.readOnly" : null,
        !hasPageCountGuard ? "page_count / pageCount bound" : null,
      ]
        .filter(Boolean)
        .join(" and ");
      violations.push({
        rule: "sqlite-unbounded-quick-check",
        file: rel,
        line: loc.line,
        column: loc.column,
        message: `Unconditional ${match[0]} in openJobRepository without ${missingGuards} blocks 432 MB SQLite startup for ~26.8s.`,
        remediation: `Guard ${match[0]} behind if (!options.readOnly && pageCount <= 8192) and use PRAGMA quick_check(1).`,
      });
    }
  }
}

function checkWallpaperOcclusionGuard(repoRoot, sourceFiles, violations) {
  const candidates = sourceFiles.filter((f) => path.basename(f) === "DesktopShell.tsx");
  for (const fullPath of candidates) {
    const rel = toPosixPath(path.relative(repoRoot, fullPath));
    const raw = fs.readFileSync(fullPath, "utf8");
    const stripped = stripCodeCommentsPreservingLines(raw);

    const hasOcclusionVar = /\bisWallpaperOccluded\b/.test(stripped);
    const videoTagRe = /<video\b[\s\S]*?>/g;

    for (const tagMatch of stripped.matchAll(videoTagRe)) {
      const tagText = tagMatch[0];
      if (!tagText.includes("os-wallpaper-video")) continue;

      const tagOffset = tagMatch.index ?? 0;
      const autoPlayPropMatch = tagText.match(/\bautoPlay(?:\s*=\s*\{([^}]*)\}|\s*=\s*["']([^"']*)["']|(?=\s|\/|>))/);
      if (!autoPlayPropMatch) continue;

      const propOffset = tagOffset + (autoPlayPropMatch.index ?? 0);
      const loc = lineAndColumnAt(raw, propOffset);
      const expr = autoPlayPropMatch[1]?.trim();

      if (expr === undefined || expr === "true" || autoPlayPropMatch[2] !== undefined) {
        violations.push({
          rule: "unoccluded-wallpaper-video-autoplay",
          file: rel,
          line: loc.line,
          column: loc.column,
          message: `Unconditional autoPlay on .os-wallpaper-video downloads & GPU-decodes 10.6 MB .mp4 behind maximized windows.`,
          remediation: `Bind autoPlay={canPlayWallpaperVideo} gated by !isWallpaperOccluded and gate src behind attachWallpaperMedia.`,
        });
        continue;
      }

      let exprGuardedByOcclusion = hasOcclusionVar && /\bisWallpaperOccluded\b/.test(expr);
      if (!exprGuardedByOcclusion && hasOcclusionVar) {
        const identifiers = expr.match(/\b[A-Za-z_$][A-Za-z0-9_$]*\b/g) ?? [];
        for (const ident of identifiers) {
          const declRe = new RegExp(`\\b(?:const|let|var)\\s+${ident}\\s*=([\\s\\S]{0,260}?);`);
          const declMatch = stripped.match(declRe);
          if (declMatch && /!\s*isWallpaperOccluded\b/.test(declMatch[1])) {
            exprGuardedByOcclusion = true;
            break;
          }
        }
      }

      if (!exprGuardedByOcclusion) {
        violations.push({
          rule: "unoccluded-wallpaper-video-autoplay",
          file: rel,
          line: loc.line,
          column: loc.column,
          message: `.os-wallpaper-video autoPlay={${expr}} is not guarded by !isWallpaperOccluded.`,
          remediation: `Ensure ${expr} requires !isWallpaperOccluded so maximized windows do not decode hidden background video.`,
        });
      }
    }
  }
}

function extractCssBlocks(strippedCss, headerRegex) {
  const blocks = [];
  for (const match of strippedCss.matchAll(headerRegex)) {
    const startIdx = match.index ?? 0;
    const openBraceIdx = strippedCss.indexOf("{", startIdx + match[0].length - 1);
    if (openBraceIdx === -1) continue;
    let depth = 1;
    let cursor = openBraceIdx + 1;
    while (cursor < strippedCss.length && depth > 0) {
      const ch = strippedCss[cursor];
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
      cursor++;
    }
    blocks.push({
      match,
      startIdx,
      bodyStartIdx: openBraceIdx + 1,
      body: strippedCss.slice(openBraceIdx + 1, Math.max(openBraceIdx + 1, cursor - 1)),
    });
  }
  return blocks;
}

function checkGuardedCssBoxShadowKeyframes(repoRoot, cssFiles, violations) {
  for (const fullPath of cssFiles) {
    const base = path.basename(fullPath);
    if (!GUARDED_INFINITE_SHADOW_CSS_FILES.has(base)) continue;

    const rel = toPosixPath(path.relative(repoRoot, fullPath));
    const raw = fs.readFileSync(fullPath, "utf8");
    const stripped = stripCssCommentsPreservingLines(raw);

    const infiniteKeyframeNames = new Set();
    for (const animDecl of stripped.matchAll(/\banimation\s*:\s*([^;{}]+)/gi)) {
      const val = animDecl[1];
      if (!/\binfinite\b/i.test(val)) continue;
      for (const token of val.split(/[\s,]+/)) {
        const clean = token.trim();
        if (
          clean &&
          /^[A-Za-z_-][A-Za-z0-9_-]*$/.test(clean) &&
          !/^(infinite|linear|ease|ease-in|ease-out|ease-in-out|normal|reverse|alternate|alternate-reverse|forwards|backwards|both|none|running|paused|step-start|step-end)$/i.test(
            clean,
          )
        ) {
          infiniteKeyframeNames.add(clean);
        }
      }
    }

    // Also support longhand animation-name + animation-iteration-count: infinite within the same rule block
    for (const ruleBlock of stripped.matchAll(/\{([^{}]+)\}/g)) {
      const body = ruleBlock[1];
      if (!/\banimation-iteration-count\s*:\s*[^;]*\binfinite\b/i.test(body)) continue;
      const nameMatch = body.match(/\banimation-name\s*:\s*([^;]+)/i);
      if (nameMatch) {
        for (const part of nameMatch[1].split(",")) {
          const clean = part.trim();
          if (clean) infiniteKeyframeNames.add(clean);
        }
      }
    }

    const keyframeBlocks = extractCssBlocks(stripped, /@(?:-\w+-)?keyframes\s+([A-Za-z0-9_-]+)\s*\{/gi);
    for (const kf of keyframeBlocks) {
      const kfName = kf.match[1];
      const shadowMatch = kf.body.match(/\bbox-shadow\s*:/i);
      if (!shadowMatch) continue;

      // Flag if referenced by an infinite animation rule (or if no animation rule in the file references it yet)
      const anyUsageRe = new RegExp(`\\banimation(?:-name)?\\s*:[^;{}]*\\b${kfName}\\b`, "i");
      const isInfinite = infiniteKeyframeNames.has(kfName) || !anyUsageRe.test(stripped);
      if (!isInfinite) continue;

      const shadowOffset = kf.bodyStartIdx + (shadowMatch.index ?? 0);
      const loc = lineAndColumnAt(raw, shadowOffset);
      violations.push({
        rule: "non-composited-infinite-keyframes-box-shadow",
        file: rel,
        line: loc.line,
        column: loc.column,
        message: `@keyframes ${kfName} animates non-composited property "box-shadow" infinitely, causing continuous 60fps main-thread paint churn.`,
        remediation: `Animate GPU-composited transform and opacity on a pseudo-element (::after) instead of box-shadow.`,
      });
    }
  }
}

function parseNumericMsLiteral(expr, strippedSource) {
  const trimmed = expr.trim();
  if (/^\d[\d_]*$/.test(trimmed)) {
    return Number(trimmed.replace(/_/g, ""));
  }
  if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(trimmed)) {
    const constRe = new RegExp(`\\bconst\\s+${trimmed}\\s*=\\s*(\\d[\\d_]*)\\b`);
    const match = strippedSource.match(constRe);
    if (match) return Number(match[1].replace(/_/g, ""));
  }
  return null;
}

function checkIdleWorkspaceWarmupGuard(repoRoot, sourceFiles, violations) {
  const targetFiles = sourceFiles.filter((f) => {
    const base = path.basename(f);
    return base === "App.tsx" || base === "workspace-preload.ts";
  });

  for (const fullPath of targetFiles) {
    const rel = toPosixPath(path.relative(repoRoot, fullPath));
    const raw = fs.readFileSync(fullPath, "utf8");
    if (!raw.includes("scheduleIdleWorkspaceWarmup")) continue;
    const stripped = stripCodeCommentsPreservingLines(raw);

    // 1. Check default parameter on function scheduleIdleWorkspaceWarmup(initialDelayMs = ...)
    const fnDefRe = /\bfunction\s+scheduleIdleWorkspaceWarmup\s*\(\s*[A-Za-z0-9_$]+\s*=\s*([^,)]+)/g;
    for (const match of stripped.matchAll(fnDefRe)) {
      const ms = parseNumericMsLiteral(match[1], stripped);
      if (ms !== null && ms < MIN_IDLE_WARMUP_DELAY_MS) {
        const loc = lineAndColumnAt(raw, match.index ?? 0);
        violations.push({
          rule: "eager-idle-workspace-warmup",
          file: rel,
          line: loc.line,
          column: loc.column,
          message: `scheduleIdleWorkspaceWarmup default initialDelayMs=${ms}ms (< ${MIN_IDLE_WARMUP_DELAY_MS}ms) triggers cold-boot chunk flood during initial paint/LCP.`,
          remediation: `Keep scheduleIdleWorkspaceWarmup initialDelayMs >= ${MIN_IDLE_WARMUP_DELAY_MS}ms (recommended >= 12_000ms).`,
        });
      }
    }

    // 2. Check call sites scheduleIdleWorkspaceWarmup(...)
    const callRe = /\bscheduleIdleWorkspaceWarmup\s*\(([^)]*)\)/g;
    for (const match of stripped.matchAll(callRe)) {
      const idx = match.index ?? 0;
      const prefix = stripped.slice(Math.max(0, idx - 24), idx);
      if (/\bfunction\s+$/.test(prefix)) continue;

      const arg = match[1].trim();
      if (!arg) continue;
      const ms = parseNumericMsLiteral(arg, stripped);
      if (ms !== null && ms < MIN_IDLE_WARMUP_DELAY_MS) {
        const loc = lineAndColumnAt(raw, idx);
        violations.push({
          rule: "eager-idle-workspace-warmup",
          file: rel,
          line: loc.line,
          column: loc.column,
          message: `Eager scheduleIdleWorkspaceWarmup(${arg}) (${ms}ms < ${MIN_IDLE_WARMUP_DELAY_MS}ms) competes with cold-boot FCP/LCP and editor typing.`,
          remediation: `Pass an idle warmup delay >= ${MIN_IDLE_WARMUP_DELAY_MS}ms (e.g. scheduleIdleWorkspaceWarmup(15_000)).`,
        });
      }
    }
  }
}

function checkRuntimeGatewayStaticCachingGuard(repoRoot, codeFiles, violations) {
  const gatewayPath = path.join(repoRoot, "apps", "web", "server", "runtime-gateway.ts");
  if (!fs.existsSync(gatewayPath)) return;
  const rel = "apps/web/server/runtime-gateway.ts";

  const serverAndRuntimeFiles = codeFiles.filter((fullPath) => {
    const r = toPosixPath(path.relative(repoRoot, fullPath));
    return r.startsWith("apps/web/server/") || r.startsWith("apps/desktop/src/runtime/");
  });

  const combinedStripped = serverAndRuntimeFiles
    .map((f) => stripCodeCommentsPreservingLines(fs.readFileSync(f, "utf8")))
    .join("\n");

  const hasBrotli = /\b(?:createBrotliCompress|brotliCompress|brotliCompressSync)\b/.test(combinedStripped);
  const hasImmutable = /\bimmutable\b/.test(combinedStripped);
  const hasEtag304 = /\bif-none-match\b/i.test(combinedStripped) && /\b304\b/.test(combinedStripped);

  if (!hasBrotli || !hasImmutable || !hasEtag304) {
    const missing = [
      !hasBrotli ? "Brotli static asset compression" : null,
      !hasImmutable ? "Cache-Control immutable header" : null,
      !hasEtag304 ? "If-None-Match 304 ETag handling" : null,
    ]
      .filter(Boolean)
      .join(", ");
    violations.push({
      rule: "runtime-gateway-missing-static-caching",
      file: rel,
      line: 1,
      column: 1,
      message: `Packaged desktop/runtime HTTP gateway is missing ${missing} for hashed /assets/* bundles.`,
      remediation: `Preserve Brotli compression, Cache-Control: public, max-age=31536000, immutable, and ETag -> 304 Not Modified in ${rel}.`,
    });
  }
}

export function runStaticPerfGuard(options = {}) {
  const t0 = performance.now();
  const repoRoot = path.resolve(options.repoRoot ?? DEFAULT_REPO_ROOT);

  const codeAndStyleFiles = [];
  for (const topDir of ["apps", "packages"]) {
    walkSourceFiles(
      path.join(repoRoot, topDir),
      (_full, name) => /\.(?:[cm]?[jt]sx?|css)$/.test(name),
      codeAndStyleFiles,
    );
  }

  const codeFiles = codeAndStyleFiles.filter((f) => !f.endsWith(".css"));
  const cssFiles = codeAndStyleFiles.filter((f) => f.endsWith(".css"));
  const violations = [];

  checkSimpleIconsGuard(repoRoot, codeFiles, violations);
  checkSqliteQuickCheckGuard(repoRoot, violations);
  checkWallpaperOcclusionGuard(repoRoot, codeFiles, violations);
  checkGuardedCssBoxShadowKeyframes(repoRoot, cssFiles, violations);
  checkIdleWorkspaceWarmupGuard(repoRoot, codeFiles, violations);
  checkRuntimeGatewayStaticCachingGuard(repoRoot, codeFiles, violations);

  const elapsedMs = Number((performance.now() - t0).toFixed(2));
  return {
    ok: violations.length === 0,
    violationCount: violations.length,
    scannedFiles: codeAndStyleFiles.length,
    elapsedMs,
    rulesChecked: [
      "simple-icons-barrel-import",
      "sqlite-unbounded-quick-check",
      "unoccluded-wallpaper-video-autoplay",
      "non-composited-infinite-keyframes-box-shadow",
      "eager-idle-workspace-warmup",
      "runtime-gateway-missing-static-caching",
    ],
    violations,
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const jsonOutput = process.argv.includes("--json");
  const result = runStaticPerfGuard();
  if (jsonOutput) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.ok) {
    console.log(
      `[perf:guard] PASS — 0 performance anti-pattern violations (${result.scannedFiles} files scanned in ${result.elapsedMs}ms)`,
    );
  } else {
    console.error(
      `[perf:guard] FAIL — ${result.violationCount} performance anti-pattern violation(s) detected (${result.elapsedMs}ms):`,
    );
    for (const v of result.violations) {
      console.error(`  - ${v.file}:${v.line}:${v.column} [${v.rule}] ${v.message}`);
      console.error(`    Fix: ${v.remediation}`);
    }
  }
  process.exit(result.ok ? 0 : 1);
}
