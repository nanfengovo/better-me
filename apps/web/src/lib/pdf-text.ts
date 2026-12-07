/** The geometry supplied by PDF.js; kept independent of its browser renderer. */
export interface PdfTextItem {
  str?: string;
  transform?: readonly number[];
  width?: number;
  height?: number;
  hasEOL?: boolean;
}

interface TextRun {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  index: number;
  spaceAfterIndex: number | null;
}

interface TextLine {
  runs: TextRun[];
  y: number;
  height: number;
  firstIndex: number;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 10;
}

function normalizeRuns(items: readonly PdfTextItem[]): TextRun[] {
  const runs: TextRun[] = [];
  let previousTextIndex: number | null = null;
  let pendingSpace = false;
  items.forEach((item, index) => {
    if (typeof item.str !== "string") return;
    if (!item.str.trim()) {
      if (item.hasEOL) {
        pendingSpace = false;
        previousTextIndex = null;
      } else if (item.str.length) {
        pendingSpace = true;
      }
      return;
    }
    const transform = item.transform ?? [];
    const height = Math.abs(item.height ?? Math.hypot(transform[2] ?? 0, transform[3] ?? 10)) || 10;
    const text = item.str.trim();
    runs.push({
      text,
      x: transform[4] ?? 0,
      y: transform[5] ?? 0,
      width: Math.abs(item.width ?? text.length * height * 0.5),
      height,
      index,
      spaceAfterIndex: pendingSpace || /^\s/u.test(item.str) ? previousTextIndex : null,
    });
    pendingSpace = /\s$/u.test(item.str);
    previousTextIndex = index;
  });
  return runs;
}

/**
 * A persistent empty vertical gutter separates actual columns. Short, sparse
 * contact rows do not qualify; a full-width body also closes their gutter.
 * Whitespace-only PDF items are excluded because their widths can cross columns.
 */
function findPersistentGutterSplit(runs: TextRun[]): [TextRun[], TextRun[]] | null {
  if (runs.length < 16) return null;
  const left = Math.min(...runs.map((run) => run.x));
  const right = Math.max(...runs.map((run) => run.x + run.width));
  const span = right - left;
  if (span <= 0) return null;
  const fontHeight = median(runs.map((run) => run.height));
  const intervals = runs
    .map((run) => ({ left: run.x, right: run.x + run.width }))
    .sort((a, b) => a.left - b.left);
  let coveredRight = intervals[0]!.right;
  const gutters: Array<{ x: number; width: number }> = [];
  for (const interval of intervals.slice(1)) {
    const width = interval.left - coveredRight;
    if (width >= Math.max(8, fontHeight * 0.7)) {
      const x = (coveredRight + interval.left) / 2;
      if (x - left >= span * 0.2 && right - x >= span * 0.2) {
        gutters.push({ x, width });
      }
    }
    coveredRight = Math.max(coveredRight, interval.right);
  }
  for (const gutter of gutters.sort((a, b) => b.width - a.width)) {
    const leftCol = runs.filter((run) => run.x < gutter.x);
    const rightCol = runs.filter((run) => run.x >= gutter.x);
    if (leftCol.length < 8 || rightCol.length < 8) continue;
    const leftTop = Math.max(...leftCol.map((run) => run.y));
    const leftBottom = Math.min(...leftCol.map((run) => run.y));
    const rightTop = Math.max(...rightCol.map((run) => run.y));
    const rightBottom = Math.min(...rightCol.map((run) => run.y));
    const sharedHeight = Math.min(leftTop, rightTop) - Math.max(leftBottom, rightBottom);
    if (sharedHeight >= fontHeight * 8) return [leftCol, rightCol];
  }
  return null;
}

function isFullWidthSpanningLine(line: TextLine, pageLeft: number, pageRight: number): boolean {
  const pageSpan = pageRight - pageLeft;
  if (pageSpan <= 0 || line.runs.length === 0) return false;
  // A single wide banner/subtitle run crossing the central [35%, 65%] zone directly bridges any column gutter
  const midStart = pageLeft + pageSpan * 0.35;
  const midEnd = pageLeft + pageSpan * 0.65;
  if (line.runs.some((r) => r.x <= midStart && r.x + r.width >= midEnd)) {
    return true;
  }
  const sorted = [...line.runs].sort((a, b) => a.x - b.x);
  const lineLeft = sorted[0]!.x;
  const lineRight = Math.max(...sorted.map((r) => r.x + r.width));
  if (lineRight - lineLeft < pageSpan * 0.62) return false;

  // Distinguish a genuinely connected multi-run banner from a two-column row (which has a wide empty central gutter)
  const centralLeft = pageLeft + pageSpan * 0.2;
  const centralRight = pageRight - pageSpan * 0.2;
  const maxBannerWordGap = Math.max(22, line.height * 2);
  let coveredRight = sorted[0]!.x + sorted[0]!.width;
  for (let i = 1; i < sorted.length; i++) {
    const next = sorted[i]!;
    const gap = next.x - coveredRight;
    const gapMid = (coveredRight + next.x) / 2;
    if (gap >= maxBannerWordGap && gapMid >= centralLeft && gapMid <= centralRight) {
      return false;
    }
    coveredRight = Math.max(coveredRight, next.x + next.width);
  }
  return true;
}

/**
 * XY-Cut++ layout column splitter:
 * 1. Attempts direct persistent vertical gutter split.
 * 2. Pre-masks full-width spanning header/footer banners (top <=28% / bottom <=16% of page height)
 *    before X-gutter projection so a wide name/contact banner never collapses two-column resumes,
 *    while preserving single-column pages whose body itself is full-width.
 */
function splitColumns(runs: TextRun[]): TextRun[][] {
  if (runs.length < 16) return [runs];
  const directSplit = findPersistentGutterSplit(runs);
  if (directSplit) {
    return directSplit.flatMap(splitColumns);
  }

  const lines = buildOrderedLines(runs);
  if (lines.length < 6) return [runs];
  const pageLeft = Math.min(...runs.map((r) => r.x));
  const pageRight = Math.max(...runs.map((r) => r.x + r.width));
  const pageTop = lines[0]!.y;
  const pageBottom = lines[lines.length - 1]!.y;
  const pageVerticalSpan = pageTop - pageBottom;
  if (pageVerticalSpan <= 0) return [runs];

  let headerLineCount = 0;
  const maxHeaderLines = Math.min(5, Math.floor(lines.length * 0.35));
  while (headerLineCount < maxHeaderLines) {
    const candidate = lines[headerLineCount]!;
    if (pageTop - candidate.y > pageVerticalSpan * 0.3) break;
    if (!isFullWidthSpanningLine(candidate, pageLeft, pageRight)) break;
    headerLineCount++;
  }

  let footerLineCount = 0;
  const maxFooterLines = Math.min(3, Math.floor(lines.length * 0.2));
  while (footerLineCount < maxFooterLines && headerLineCount + footerLineCount < lines.length - 4) {
    const candidate = lines[lines.length - 1 - footerLineCount]!;
    if (candidate.y - pageBottom > pageVerticalSpan * 0.18) break;
    if (!isFullWidthSpanningLine(candidate, pageLeft, pageRight)) break;
    footerLineCount++;
  }

  if (headerLineCount === 0 && footerLineCount === 0) return [runs];

  const headerRuns = lines.slice(0, headerLineCount).flatMap((l) => l.runs);
  const bodyRuns = lines.slice(headerLineCount, lines.length - footerLineCount).flatMap((l) => l.runs);
  const footerRuns = footerLineCount > 0 ? lines.slice(lines.length - footerLineCount).flatMap((l) => l.runs) : [];

  const bodySplit = findPersistentGutterSplit(bodyRuns);
  if (!bodySplit) return [runs];

  return [
    ...(headerRuns.length > 0 ? [headerRuns] : []),
    ...bodySplit.flatMap(splitColumns),
    ...(footerRuns.length > 0 ? [footerRuns] : []),
  ];
}

function sameBaseline(line: TextLine, run: TextRun): boolean {
  return Math.abs(line.y - run.y) <= Math.max(1, Math.min(line.height, run.height) * 0.24);
}

function conflictsWithLine(line: TextLine, run: TextRun): boolean {
  return line.runs.some((other) => {
    const overlap = Math.min(other.x + other.width, run.x + run.width) - Math.max(other.x, run.x);
    // PDF font boxes often overlap slightly around punctuation/kerning. Large
    // overlaps are separate text blocks, including an overlaid section heading.
    return overlap > Math.min(other.width, run.width) * 0.65;
  });
}

function joinLine(runs: TextRun[]): string {
  const sorted = [...runs].sort((a, b) => a.x - b.x || a.index - b.index);
  let text = "";
  let previous: TextRun | undefined;
  for (const run of sorted) {
    if (previous) {
      const gap = run.x - previous.x - previous.width;
      const fontHeight = Math.min(previous.height, run.height);
      const explicitSpace = run.spaceAfterIndex === previous.index;
      // Join adjacent glyph fragments (dates, Chinese headings, ligatures).
      // A visible gap or a source space still separates words and contact fields.
      if (explicitSpace || gap > Math.max(0.8, fontHeight * 0.13)) text += " ";
    }
    text += run.text;
    previous = run;
  }
  return text;
}

function buildOrderedLines(runs: TextRun[]): TextLine[] {
  const lines: TextLine[] = [];
  // Keep source ordering while assigning lines so overlapping text blocks retain
  // their document order rather than being fused by a loose Y-only threshold.
  for (const run of runs) {
    const line = lines.find((candidate) => sameBaseline(candidate, run) && !conflictsWithLine(candidate, run));
    if (line) {
      line.runs.push(run);
      line.height = Math.min(line.height, run.height);
    } else {
      lines.push({ runs: [run], y: run.y, height: run.height, firstIndex: run.index });
    }
  }
  const ordered = lines.sort((a, b) => b.y - a.y || a.firstIndex - b.firstIndex);
  // Sort each set of coincident, conflicting lines by source order. Sorting via
  // a pairwise Y tolerance alone is non-transitive and can shuffle text.
  for (let start = 0; start < ordered.length;) {
    let end = start + 1;
    while (end < ordered.length && Math.abs(ordered[start]!.y - ordered[end]!.y) <= Math.max(1, Math.min(ordered[start]!.height, ordered[end]!.height) * 0.24)) end++;
    if (end - start > 1) {
      ordered.splice(start, end - start, ...ordered.slice(start, end).sort((a, b) => a.firstIndex - b.firstIndex));
    }
    start = end;
  }
  return ordered;
}

function columnText(runs: TextRun[]): string {
  return buildOrderedLines(runs).map((line) => joinLine(line.runs)).join("\n");
}

/** Rebuild a full page without discarding text or inventing spaces per PDF item. */
export function reflowPdfText(items: readonly PdfTextItem[]): string {
  return splitColumns(normalizeRuns(items)).map(columnText).filter(Boolean).join("\n\n");
}
