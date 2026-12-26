import { INTERACTIVE_UI_LIMITS } from "./ui-catalog-registry.js";
import { isInteractiveHtmlFenceLang } from "./interactive-html-sandbox.js";

/**
 * Clean-room zero-dependency Markdown fence scanner and JSX-to-JS transpiler
 * for BetterMe Interactive UI (`bm-ui` blocks). Apache-2.0.
 *
 * Runs identically in Node.js (Host/tests) and Browser Web Workers with zero
 * bundler or WASM compilation overhead.
 */

export function isInteractiveUiFenceLang(lang: string): boolean {
  const token = lang.trim().toLowerCase().split(/\s+/)[0] ?? "";
  return token === "bm-ui" || token === "betterme-ui" || token === "bm-ui-jsx";
}

/**
 * Legacy ReplyDocument JSON fences (` ```bm-ui\n{...}\n``` `) start with `{`.
 * Interactive JSX blocks start with JS statements, comments, or JSX `<...`.
 */
export function isInteractiveUiJsxBlock(lang: string, code: string): boolean {
  if (!isInteractiveUiFenceLang(lang)) return false;
  const trimmed = code.trim();
  if (!trimmed) return false;
  if (lang.trim().toLowerCase().startsWith("bm-ui-jsx") || lang.trim().toLowerCase().startsWith("betterme-ui")) {
    return true;
  }
  return !trimmed.startsWith("{");
}

export type MarkdownInteractiveSegment =
  | { kind: "prose"; text: string }
  | { kind: "interactive-ui"; blockIndex: number; lang: string; code: string; closed: boolean }
  | { kind: "interactive-html"; blockIndex: number; lang: string; code: string; closed: boolean };

export function hasStreamingInteractiveJsxBlock(markdown: string): boolean {
  return scanInteractiveUiMarkdown(markdown).some((seg) => seg.kind === "interactive-ui");
}

/**
 * Line-based Markdown scanner that extracts top-level interactive `bm-ui` JSX
 * blocks while keeping enclosing example fences (longer backticks/tildes) and
 * legacy JSON `bm-ui` blocks inside ordinary prose.
 */
export function scanInteractiveUiMarkdown(markdown: string): MarkdownInteractiveSegment[] {
  if (!markdown) return [];
  const lines = markdown.split(/\r?\n/);
  const segments: MarkdownInteractiveSegment[] = [];
  let proseLines: string[] = [];
  let blockIndex = 0;
  let htmlBlockIndex = 0;

  const flushProse = () => {
    if (!proseLines.length) return;
    segments.push({ kind: "prose", text: proseLines.join("\n") });
    proseLines = [];
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const openMatch = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/.exec(line);
    if (!openMatch) {
      proseLines.push(line);
      i++;
      continue;
    }

    const fenceMarker = openMatch[1]!;
    const fenceChar = fenceMarker[0]!;
    const fenceLen = fenceMarker.length;
    const info = openMatch[2]!.trim();

    // Find matching closing fence (same char, length >= fenceLen, nothing else on line)
    const bodyLines: string[] = [];
    let closed = false;
    let j = i + 1;
    while (j < lines.length) {
      const candidate = lines[j]!;
      const closeMatch = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(candidate);
      if (closeMatch && closeMatch[1]![0] === fenceChar && closeMatch[1]!.length >= fenceLen) {
        closed = true;
        j++;
        break;
      }
      bodyLines.push(candidate);
      j++;
    }

    const code = bodyLines.join("\n");
    if (fenceLen === 3 && isInteractiveUiFenceLang(info) && (isInteractiveUiJsxBlock(info, code) || (!closed && !code.trim().startsWith("{")))) {
      flushProse();
      segments.push({
        kind: "interactive-ui",
        blockIndex: blockIndex++,
        lang: info,
        code,
        closed,
      });
    } else if (fenceLen === 3 && isInteractiveHtmlFenceLang(info)) {
      flushProse();
      segments.push({
        kind: "interactive-html",
        blockIndex: htmlBlockIndex++,
        lang: info,
        code,
        closed,
      });
    } else {
      proseLines.push(...lines.slice(i, j));
    }
    i = j;
  }

  flushProse();
  return segments;
}

// ── Recursive-Descent JS/JSX Transpiler ─────────────────────────────────

const EXPR_BEFORE_KEYWORDS = new Set([
  "return",
  "case",
  "throw",
  "yield",
  "await",
  "typeof",
  "void",
  "delete",
  "in",
  "of",
  "new",
  "else",
  "do",
  "instanceof",
]);

function isIdentStart(ch: string): boolean {
  return (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_" || ch === "$";
}

function isIdentPart(ch: string): boolean {
  return isIdentStart(ch) || (ch >= "0" && ch <= "9");
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ");
}

/** React/Babel-compatible JSX text whitespace normalization. */
function normalizeJsxText(raw: string): string {
  if (!raw.includes("\n") && !raw.includes("\r")) {
    return decodeHtmlEntities(raw);
  }
  const lines = raw.split(/\r?\n/);
  const cleaned: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]!.replace(/\t/g, " ");
    if (i > 0) line = line.replace(/^ +/, "");
    if (i < lines.length - 1) line = line.replace(/ +$/, "");
    if (line.length > 0) cleaned.push(line);
  }
  return decodeHtmlEntities(cleaned.join(" "));
}

class JsxTranspiler {
  private pos = 0;
  private readonly len: number;

  constructor(private readonly src: string) {
    this.len = src.length;
  }

  transpileAll(): string {
    return this.parseJsUntil(null);
  }

  private peek(offset = 0): string {
    return this.src[this.pos + offset] ?? "";
  }

  private skipWsAndComments(): string {
    const start = this.pos;
    while (this.pos < this.len) {
      const ch = this.src[this.pos]!;
      if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
        this.pos++;
      } else if (ch === "/" && this.src[this.pos + 1] === "/") {
        this.pos += 2;
        while (this.pos < this.len && this.src[this.pos] !== "\n") this.pos++;
      } else if (ch === "/" && this.src[this.pos + 1] === "*") {
        this.pos += 2;
        while (this.pos < this.len && !(this.src[this.pos] === "*" && this.src[this.pos + 1] === "/")) {
          this.pos++;
        }
        if (this.pos < this.len) this.pos += 2;
      } else {
        break;
      }
    }
    return this.src.slice(start, this.pos);
  }

  private readString(quote: string, jsxAttribute=false): string {
    const start = this.pos;
    this.pos++; // skip opening quote
    while (this.pos < this.len) {
      const ch = this.src[this.pos]!;
      if (ch === "\\") {
        this.pos += 2;
        continue;
      }
      if (ch === quote) {
        this.pos++;
        return this.src.slice(start, this.pos);
      }
      if (!jsxAttribute && (ch === "\n" || ch === "\r")) {
        throw new Error("Unterminated string literal");
      }
      this.pos++;
    }
    throw new Error("Unterminated string literal");
  }

  private readTemplateLiteral(): string {
    let out = "`";
    this.pos++; // skip `
    while (this.pos < this.len) {
      const ch = this.src[this.pos]!;
      if (ch === "\\") {
        out += this.src.slice(this.pos, this.pos + 2);
        this.pos += 2;
        continue;
      }
      if (ch === "`") {
        out += "`";
        this.pos++;
        return out;
      }
      if (ch === "$" && this.src[this.pos + 1] === "{") {
        out += "${";
        this.pos += 2;
        out += this.parseJsUntil("}");
        if (this.src[this.pos] !== "}") throw new Error("Unterminated template expression");
        out += "}";
        this.pos++;
        continue;
      }
      out += ch;
      this.pos++;
    }
    throw new Error("Unterminated template literal");
  }

  private readRegexLiteral(): string {
    const start = this.pos;
    this.pos++; // skip /
    let inClass = false;
    while (this.pos < this.len) {
      const ch = this.src[this.pos]!;
      if (ch === "\\") {
        this.pos += 2;
        continue;
      }
      if (ch === "[") inClass = true;
      else if (ch === "]") inClass = false;
      else if (ch === "/" && !inClass) {
        this.pos++;
        while (this.pos < this.len && isIdentStart(this.src[this.pos]!)) this.pos++;
        return this.src.slice(start, this.pos);
      } else if (ch === "\n" || ch === "\r") {
        throw new Error("Unterminated regex literal");
      }
      this.pos++;
    }
    throw new Error("Unterminated regex literal");
  }

  private looksLikeJsxStart(): boolean {
    if (this.src[this.pos] !== "<") return false;
    const next = this.src[this.pos + 1] ?? "";
    if (next === ">") return true; // Fragment <>
    if (!isIdentStart(next)) return false;
    // Scan tag name and verify the following char is valid in JSX tag head
    let k = this.pos + 1;
    while (k < this.len && (isIdentPart(this.src[k]!) || this.src[k] === "." || this.src[k] === "-" || this.src[k] === ":")) {
      k++;
    }
    const after = this.src[k] ?? "";
    return (
      after === ">" ||
      after === "/" ||
      after === " " ||
      after === "\t" ||
      after === "\n" ||
      after === "\r"
    );
  }

  private parseJsUntil(stopChar: "}" | null): string {
    let out = "";
    let braceDepth = 0, parenDepth=0, bracketDepth=0;
    let canStartExpr = true, statementBoundary=true;

    while (this.pos < this.len) {
      const ch = this.src[this.pos]!;

      if (stopChar === "}" && ch === "}" && braceDepth === 0) {
        return out;
      }

      // Whitespace
      if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
        out += ch;
        this.pos++;
        continue;
      }

      // Line comment
      if (ch === "/" && this.src[this.pos + 1] === "/") {
        const start = this.pos;
        this.pos += 2;
        while (this.pos < this.len && this.src[this.pos] !== "\n") this.pos++;
        out += this.src.slice(start, this.pos);
        continue;
      }

      // Block comment
      if (ch === "/" && this.src[this.pos + 1] === "*") {
        const start = this.pos;
        this.pos += 2;
        while (this.pos < this.len && !(this.src[this.pos] === "*" && this.src[this.pos + 1] === "/")) {
          this.pos++;
        }
        if (this.pos >= this.len) throw new Error("Unterminated block comment");
        this.pos += 2;
        out += this.src.slice(start, this.pos);
        continue;
      }

      // Comments and whitespace do not create a statement boundary.
      const rootBoundary=statementBoundary;statementBoundary=false;
      // Strings & templates
      if (ch === '"' || ch === "'") {
        out += this.readString(ch);
        canStartExpr = false;
        continue;
      }
      if (ch === "`") {
        out += this.readTemplateLiteral();
        canStartExpr = false;
        continue;
      }

      // Regex vs division
      if (ch === "/" && canStartExpr) {
        out += this.readRegexLiteral();
        canStartExpr = false;
        continue;
      }

      // JSX element or fragment
      if (ch === "<" && canStartExpr && this.looksLikeJsxStart()) {
        const standaloneRoot=stopChar===null&&braceDepth===0&&parenDepth===0&&bracketDepth===0&&rootBoundary;
        const element=this.parseJsxElement();
        // A final standalone JSX expression after completed top-level
        // statements is the view, just like an entirely bare JSX fence.
        // Do not rewrite nested expressions, assignments, or unfinished JS.
        out += standaloneRoot&&/^\s*;?\s*$/u.test(this.src.slice(this.pos))?"return ("+element+")":element;
        canStartExpr = false;
        continue;
      }

      // Identifiers & keywords
      if (isIdentStart(ch)) {
        const start = this.pos;
        this.pos++;
        while (this.pos < this.len && isIdentPart(this.src[this.pos]!)) this.pos++;
        const word = this.src.slice(start, this.pos);
        out += word;
        canStartExpr = EXPR_BEFORE_KEYWORDS.has(word);
        continue;
      }

      // Numbers
      if (ch >= "0" && ch <= "9") {
        const start = this.pos;
        this.pos++;
        while (this.pos < this.len && /[0-9a-zA-Z._]/.test(this.src[this.pos]!)) this.pos++;
        out += this.src.slice(start, this.pos);
        canStartExpr = false;
        continue;
      }

      // Arrow =>
      if (ch === "=" && this.src[this.pos + 1] === ">") {
        out += "=>";
        this.pos += 2;
        canStartExpr = true;
        continue;
      }

      // ++ / --
      if ((ch === "+" && this.src[this.pos + 1] === "+") || (ch === "-" && this.src[this.pos + 1] === "-")) {
        out += ch + ch;
        this.pos += 2;
        continue;
      }

      // Braces
      if (ch === "{") {
        braceDepth++;
        out += ch;
        this.pos++;
        canStartExpr = true;
        continue;
      }
      if (ch === "}") {
        if (braceDepth > 0) braceDepth--;
        out += ch;
        this.pos++;
        canStartExpr = true;
        continue;
      }

      if(ch==="(")parenDepth++;
      if(ch==="[")bracketDepth++;
      if (ch === ")" || ch === "]") {
        if(ch===")")parenDepth=Math.max(0,parenDepth-1);else bracketDepth=Math.max(0,bracketDepth-1);
        out += ch;
        this.pos++;
        canStartExpr = false;
        continue;
      }

      // Operators / punctuation that allow an expression next
      if(ch===";"&&braceDepth===0&&parenDepth===0&&bracketDepth===0)statementBoundary=true;
      out += ch;
      this.pos++;
      canStartExpr = true;
    }

    if (stopChar === "}") {
      throw new Error("Unexpected end of input inside JSX expression");
    }
    return out;
  }

  private parseJsxTagName(): string {
    const start = this.pos;
    if (!isIdentStart(this.peek())) throw new Error("Expected JSX tag name");
    this.pos++;
    while (this.pos < this.len && (isIdentPart(this.src[this.pos]!) || this.src[this.pos] === "." || this.src[this.pos] === "-" || this.src[this.pos] === ":")) {
      this.pos++;
    }
    return this.src.slice(start, this.pos);
  }

  private emitTagRef(tagName: string): string {
    if (tagName === "") return "__bmFrag";
    if (tagName.includes(".") || tagName.includes("-") || tagName.includes(":")) {
      return tagName.includes(".") ? tagName : JSON.stringify(tagName);
    }
    const first = tagName[0]!;
    if (first >= "A" && first <= "Z") {
      // Resolves local helper function component if defined, else built-in catalog tag string
      return `__bmTag(${JSON.stringify(tagName)},typeof ${tagName}==="function"?${tagName}:void 0)`;
    }
    return JSON.stringify(tagName);
  }

  private parseJsxElement(): string {
    if (this.src[this.pos] !== "<") throw new Error("Expected '<'");
    const site = this.pos;
    this.pos++; // skip '<'

    // Fragment <>...</>
    if (this.src[this.pos] === ">") {
      this.pos++;
      const children = this.parseJsxChildren("");
      return children.length
        ? `__bmJsx(__bmFrag,null,${children.join(",")})`
        : `__bmJsx(__bmFrag,null)`;
    }

    const tagName = this.parseJsxTagName();
    const propEntries: string[] = [];
    let selfClosing = false;

    while (this.pos < this.len) {
      this.skipWsAndComments();
      if (this.src[this.pos] === "/" && this.src[this.pos + 1] === ">") {
        selfClosing = true;
        this.pos += 2;
        break;
      }
      if (this.src[this.pos] === ">") {
        this.pos++;
        break;
      }
      // Spread prop {...expr}
      if (this.src[this.pos] === "{") {
        this.pos++;
        this.skipWsAndComments();
        if (this.src.slice(this.pos, this.pos + 3) !== "...") {
          throw new Error("Expected spread '...' in JSX attribute expression");
        }
        this.pos += 3;
        const spreadExpr = this.parseJsUntil("}").trim();
        if (this.src[this.pos] !== "}") throw new Error("Unterminated JSX spread prop");
        this.pos++;
        propEntries.push(`...(${spreadExpr})`);
        continue;
      }

      // Named attribute
      const attrStart = this.pos;
      if (!isIdentStart(this.peek())) {
        throw new Error(`Unexpected token in JSX attributes of <${tagName}>`);
      }
      this.pos++;
      while (this.pos < this.len && (isIdentPart(this.src[this.pos]!) || this.src[this.pos] === "-" || this.src[this.pos] === ":")) {
        this.pos++;
      }
      const attrName = this.src.slice(attrStart, this.pos);
      this.skipWsAndComments();

      const propKey = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(attrName) ? attrName : JSON.stringify(attrName);
      if (this.src[this.pos] !== "=") {
        propEntries.push(`${propKey}:true`);
        continue;
      }
      this.pos++; // skip '='
      this.skipWsAndComments();

      const valChar = this.src[this.pos];
      if (valChar === '"' || valChar === "'") {
        const rawStr = this.readString(valChar,true);
        const inner = rawStr.slice(1, -1);
        propEntries.push(`${propKey}:${JSON.stringify(decodeHtmlEntities(inner))}`);
      } else if (valChar === "{") {
        this.pos++;
        const expr = this.parseJsUntil("}").trim();
        if (this.src[this.pos] !== "}") throw new Error(`Unterminated JSX prop {${attrName}}`);
        this.pos++;
        propEntries.push(`${propKey}:(${expr})`);
      } else {
        throw new Error(`Invalid JSX attribute value for ${attrName}`);
      }
    }

    // Callback numbers are assigned in render order and can be reused by a
    // conditional branch. Keep a stable source location across projections.
    if (/^[A-Z]/.test(tagName) || /^(slider|range)$/i.test(tagName)) propEntries.push(`__bmSite:${site}`);
    const propsCode = propEntries.length ? `{${propEntries.join(",")}}` : "null";
    const tagRef = this.emitTagRef(tagName);
    if (selfClosing) {
      return `__bmJsx(${tagRef},${propsCode})`;
    }
    const children = this.parseJsxChildren(tagName);
    return children.length
      ? `__bmJsx(${tagRef},${propsCode},${children.join(",")})`
      : `__bmJsx(${tagRef},${propsCode})`;
  }

  private parseJsxChildren(expectedTag: string): string[] {
    const children: string[] = [];
    while (this.pos < this.len) {
      // Closing tag </Tag> or </>
      if (this.src[this.pos] === "<" && this.src[this.pos + 1] === "/") {
        this.pos += 2;
        this.skipWsAndComments();
        if (expectedTag === "") {
          if (this.src[this.pos] !== ">") throw new Error("Expected '>' for closing fragment");
          this.pos++;
          return children;
        }
        const closeTag = this.parseJsxTagName();
        this.skipWsAndComments();
        if (this.src[this.pos] !== ">") throw new Error(`Expected '>' for closing </${closeTag}>`);
        this.pos++;
        if (closeTag !== expectedTag) {
          throw new Error(`Mismatched JSX closing tag: expected </${expectedTag}>, got </${closeTag}>`);
        }
        return children;
      }

      // Nested JSX element
      if (this.src[this.pos] === "<") {
        children.push(this.parseJsxElement());
        continue;
      }

      // Embedded expression { ... }
      if (this.src[this.pos] === "{") {
        this.pos++;
        const expr = this.parseJsUntil("}").trim();
        if (this.src[this.pos] !== "}") throw new Error("Unterminated JSX child expression");
        this.pos++;
        if (expr.length > 0) {
          // Ignore comment-only expressions {/* comment */}
          const withoutComments = expr
            .replace(/\/\*[\s\S]*?\*\//g, "")
            .replace(/\/\/[^\n]*/g, "")
            .trim();
          if (withoutComments.length > 0) {
            children.push(`(${expr})`);
          }
        }
        continue;
      }

      // Raw JSX text
      const textStart = this.pos;
      while (this.pos < this.len && this.src[this.pos] !== "<" && this.src[this.pos] !== "{") {
        this.pos++;
      }
      const normalized = normalizeJsxText(this.src.slice(textStart, this.pos));
      if (normalized.length > 0) {
        children.push(JSON.stringify(normalized));
      }
    }
    throw new Error(`Unclosed JSX tag <${expectedTag || ""}>`);
  }
}

function stripLeadingMarkerComment(source: string): string {
  return source.replace(/^\s*\/\/\s*@(?:bm-ui|betterme-ui|openblocks)[^\n]*\r?\n?/i, "");
}

function hasTopLevelReturn(code: string): boolean {
  let depth = 0;
  let i = 0;
  const n = code.length;
  while (i < n) {
    const ch = code[i]!;
    if (ch === '"' || ch === "'" || ch === "`") {
      const q = ch;
      i++;
      while (i < n) {
        if (code[i] === "\\") { i += 2; continue; }
        if (code[i] === q) { i++; break; }
        i++;
      }
      continue;
    }
    if (ch === "/" && code[i + 1] === "/") {
      while (i < n && code[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && code[i + 1] === "*") {
      i += 2;
      while (i < n && !(code[i] === "*" && code[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    if (ch === "{" || ch === "(" || ch === "[") depth++;
    else if (ch === "}" || ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
    else if (depth === 0 && code.startsWith("return", i)) {
      const before = i > 0 ? code[i - 1]! : " ";
      const after = code[i + 6] ?? " ";
      if (!isIdentPart(before) && !isIdentPart(after)) return true;
    }
    i++;
  }
  return false;
}

function detectSingleZeroArgComponentName(code: string): string | undefined {
  const matches = [...code.matchAll(/\bfunction\s+([A-Z][A-Za-z0-9_]*)\s*\(\s*\)\s*\{/g)];
  if (matches.length === 1) return matches[0]![1];
  return undefined;
}

export type TranspileInteractiveJsxResult =
  | { ok: true; code: string }
  | { ok: false; error: string };

/**
 * Transpiles an authored `bm-ui` JSX block into a synchronous JS function body
 * ready to execute inside our isolated QuickJS-WASM guest.
 */
export function transpileInteractiveJsx(rawSource: string): TranspileInteractiveJsxResult {
  const bytes = new TextEncoder().encode(rawSource).length;
  if (!rawSource.trim()) return { ok: false, error: "empty_source" };
  if (bytes > INTERACTIVE_UI_LIMITS.maxSourceBytes) {
    return { ok: false, error: "source_budget_exceeded" };
  }

  const stripped = stripLeadingMarkerComment(rawSource).trim();
  if (/^\s*(?:import|export)\s/m.test(stripped)) {
    return { ok: false, error: "module_syntax_disallowed" };
  }

  let prepared = stripped;
  if (prepared.startsWith("<")) {
    prepared = `return (\n${prepared.replace(/;\s*$/, "")}\n);`;
  }

  try {
    let transpiled = new JsxTranspiler(prepared).transpileAll();
    if (!hasTopLevelReturn(transpiled)) {
      const compName = detectSingleZeroArgComponentName(transpiled);
      if (compName) {
        transpiled += `\nreturn __bmJsx(${compName}, null);`;
      }
    }
    return { ok: true, code: transpiled };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "jsx_transpile_failed" };
  }
}

/**
 * Conservative streaming prefix closer: when an interactive fence is still
 * streaming (`closed === false`), trims back to the last complete `>` or `/>`
 * tag boundary and closes open outer JSX tags so completed subtrees render
 * early without inventing incomplete handlers or expressions.
 */
export function closeStreamingJsxPrefix(partialSource: string): string | null {
  const trimmed = stripLeadingMarkerComment(partialSource).trim();
  if (!trimmed || trimmed.length < 12) return null;

  // Find the last '>' that could end a completed JSX tag
  const lastGt = trimmed.lastIndexOf(">");
  if (lastGt < 0) return null;
  const prefix = trimmed.slice(0, lastGt + 1);

  // Track open JSX tags after the last top-level 'return' (or from start if bare JSX)
  const returnIdx = prefix.lastIndexOf("return");
  const jsxStart = returnIdx >= 0 ? prefix.indexOf("<", returnIdx) : prefix.startsWith("<") ? 0 : -1;
  if (jsxStart < 0) return null;

  const stack: string[] = [];
  let inString: string | null = null;
  let braceDepth = 0;
  let i = jsxStart;

  while (i < prefix.length) {
    const ch = prefix[i]!;
    if (inString) {
      if (ch === "\\") { i += 2; continue; }
      if (ch === inString) inString = null;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      inString = ch;
      i++;
      continue;
    }
    if (ch === "{") { braceDepth++; i++; continue; }
    if (ch === "}") { braceDepth = Math.max(0, braceDepth - 1); i++; continue; }
    if (braceDepth > 0) { i++; continue; }

    if (ch === "<") {
      if (prefix[i + 1] === "/") {
        const end = prefix.indexOf(">", i + 2);
        if (end < 0) return null;
        const closeName = prefix.slice(i + 2, end).trim();
        if (stack.length && stack[stack.length - 1] === closeName) {
          stack.pop();
        }
        i = end + 1;
        continue;
      }
      if (prefix[i + 1] === ">") {
        stack.push("");
        i += 2;
        continue;
      }
      // Opening tag
      let k = i + 1;
      while (k < prefix.length && (isIdentPart(prefix[k]!) || prefix[k] === "." || prefix[k] === "-")) k++;
      const tagName = prefix.slice(i + 1, k);
      if (!tagName) { i++; continue; }
      // Advance to closing '>' of opening tag, respecting quotes and braces
      let attrBrace = 0;
      let attrStr: string | null = null;
      let tagEnd = -1;
      while (k < prefix.length) {
        const c = prefix[k]!;
        if (attrStr) {
          if (c === "\\") { k += 2; continue; }
          if (c === attrStr) attrStr = null;
          k++;
          continue;
        }
        if (c === '"' || c === "'" || c === "`") { attrStr = c; k++; continue; }
        if (c === "{") { attrBrace++; k++; continue; }
        if (c === "}") { attrBrace = Math.max(0, attrBrace - 1); k++; continue; }
        if (attrBrace === 0 && c === ">") { tagEnd = k; break; }
        k++;
      }
      if (tagEnd < 0) return null;
      const isSelfClosing = prefix[tagEnd - 1] === "/";
      if (!isSelfClosing) stack.push(tagName);
      i = tagEnd + 1;
      continue;
    }
    i++;
  }

  if (inString || braceDepth > 0) return null;

  const closing = [...stack].reverse().map((tag) => (tag === "" ? "</>" : `</${tag}>`)).join("");
  const openParens = (prefix.slice(Math.max(0, returnIdx)).match(/\(/g) ?? []).length;
  const closeParens = (prefix.slice(Math.max(0, returnIdx)).match(/\)/g) ?? []).length;
  const parenTail = openParens > closeParens ? ")".repeat(openParens - closeParens) : "";
  const candidate = prefix + closing + parenTail;

  const check = transpileInteractiveJsx(candidate);
  return check.ok ? candidate : null;
}
