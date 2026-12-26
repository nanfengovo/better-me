/** @jsxRuntime automatic */
import { Fragment, memo, type ReactNode } from "react";
import katex from "katex";
import "katex/dist/katex.min.css";
import "./math-formula.css";

export const MAX_FORMULA = 2048;
const disallowed = /\\(?:[egx]?def|let|futurelet|global|long|(?:new|renew|provide)command|expandafter|csname|catcode|input|include(?:graphics)?|href|url|html\w*|class|style|verb|require|color|textcolor|rule|raisebox|phantom)(?![a-zA-Z])|\\@|\^\^|<[/!?]?[a-z][\w-]*(?:\s+[^<>]*)?>/iu;

/** Only KaTeX's own markup can reach the HTML sink. Hostile TeX, incomplete
 * streams and unsupported commands fall back to escaped React text. */
function typeset(input: string, display: boolean) {
  if (!input || input.length > MAX_FORMULA || disallowed.test(input)) return;
  let depth = 0, commands = 0;
  for (let i = 0; i < input.length; i++) {
    if (input[i] === "\\") {
      if (++commands > 128) return;
      i++;
    } else if (input[i] === "{" && ++depth > 24) return;
    else if (input[i] === "}" && --depth < 0) return;
  }
  if (depth) return;
  const tex = input.trim().replace(/^(\d+)\/(\d+)$/u, "\\frac{$1}{$2}");
  if (!tex) return;
  try {
    const html = katex.renderToString(tex, {
      displayMode: display, output: "htmlAndMathml", throwOnError: true, strict: "error",
      trust: false, macros: {}, globalGroup: false, maxExpand: 96, maxSize: 6,
    });
    if (html.length <= 96_000) return html;
  } catch {
    return;
  }
}

export const MathFormula = memo(function MathFormula({ source, display = false, literal = source }: {
  source: string;
  display?: boolean;
  literal?: string;
}) {
  const html = typeset(source, display);
  if (!html) return <>{literal}</>;
  return <span className="bm-math" dir="ltr" data-math-display={display}
    dangerouslySetInnerHTML={{ __html: html }}/>;
});

interface MathSpan { start: number; end: number; source: string; display: boolean }

/** Bound lookahead per opener. Escaped dollars, code, unclosed input and
 * price ranges such as $10-$20 must survive incremental rendering intact. */
export function mathSpans(text: string) {
  const spans: MathSpan[] = [];
  if (!/[$]|\\[[(]/u.test(text)) return spans;
  for (let i = 0; i < text.length && spans.length < 64;) {
    const first = text[i];
    if (first === "`") {
      let ticks = 1;
      while (text[i + ticks] === "`") ticks++;
      const end = text.indexOf("`".repeat(ticks), i + ticks);
      if (end < 0) break;
      i = end + ticks;
      continue;
    }
    const next = text[i + 1];
    const close = first === "$" ? next === "$" ? "$$" : "$"
      : first === "\\" ? next === "(" ? "\\)" : next === "[" ? "\\]" : "" : "";
    if (!close) { i += first === "\\" ? 2 : 1; continue; }
    const display = close === "$$" || close === "\\]";
    const start = i;
    i += close.length;
    if (close === "$" && /\s/u.test(text[i] ?? "")) continue;
    const limit = Math.min(text.length, i + MAX_FORMULA + 1);
    for (let pos = i; pos < limit; pos++) {
      const ch = text[pos];
      if (ch === "`" || ch === "\uE000" || (!display && (ch === "\n" || ch === "\r"))) break;
      if (text.startsWith(close, pos)) {
        if (close === "$" && (/\s/u.test(text[pos - 1]!) || /\d/u.test(text[pos + 1] ?? ""))) break;
        const source = text.slice(i, pos).trim();
        if (source && !(close === "$" && /^\d[\d,.]*\s+\p{L}{2,}(?:\s+\p{L}+)*$/u.test(source))) {
          i = pos + close.length;
          spans.push({ start, end: i, source, display });
        }
        break;
      }
      if (ch === "\\") {
        if (text[pos + 1] === "(" || text[pos + 1] === "[") break;
        pos++;
      }
    }
  }
  return spans;
}

/** Preserve TeX control words such as \neq and \theta while correcting
 * escaped newlines in older chat records. Never alter a code span. */
export function normalizeMathMarkdown(text: string, normalize: (source: string) => string) {
  if (!text.includes("\\n") || text.includes("\uE010")) return normalize(text);
  const spans = mathSpans(text);
  if (!spans.length) return normalize(text);
  let protectedText = "", pos = 0;
  for (const { start, end } of spans) {
    protectedText += text.slice(pos, start) + text.slice(start, end).replace(/\\(?=[nt][A-Za-z])/gu, "\uE010");
    pos = end;
  }
  return normalize(protectedText + text.slice(pos)).replaceAll("\uE010", "\\");
}

export function renderMathText(text: string, plain: (text: string) => ReactNode = value => value): ReactNode {
  const spans = mathSpans(text);
  if (!spans.length) return plain(text);
  const nodes: ReactNode[] = [];
  let pos = 0;
  for (const { start, end, source, display } of spans) {
    if (start > pos) nodes.push(<Fragment key={pos}>{plain(text.slice(pos, start))}</Fragment>);
    nodes.push(<MathFormula key={start} source={source} display={display} literal={text.slice(start, end)}/>);
    pos = end;
  }
  if (pos < text.length) nodes.push(<Fragment key={pos}>{plain(text.slice(pos))}</Fragment>);
  return nodes;
}
