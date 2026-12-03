import { getHighlightColor, rebaseTextStyles, type FactBase, type ResumeView, type TextStyleRange } from "@better-me/core";
export { rebaseTextStyles };

export type TextStylePatch = Partial<Omit<TextStyleRange, "start" | "end">>;
const STYLE_KEYS = ["bold", "italic", "underline", "highlight", "highlightColor", "fontScale"] as const;

/** Store disjoint runs so toggling one selection never loses adjacent formatting. */
export function formatSelection(
  text: string,
  ranges: TextStyleRange[],
  start: number,
  end: number,
  patch: TextStylePatch | "clear",
): TextStyleRange[] {
  start = Math.max(0, Math.min(text.length, start));
  end = Math.max(start, Math.min(text.length, end));
  if (start === end) return ranges;
  const boundaries = [...new Set([0, text.length, start, end, ...ranges.flatMap((run) => [Math.max(0, Math.min(text.length, run.start)), Math.max(0, Math.min(text.length, run.end))])])].sort((a, b) => a - b);
  const result: TextStyleRange[] = [];
  for (let index = 0; index < boundaries.length - 1; index++) {
    const from = boundaries[index]!;
    const to = boundaries[index + 1]!;
    if (from === to) continue;
    let style: TextStylePatch = {};
    for (const range of ranges) {
      if (range.start <= from && range.end >= to) {
        for (const key of STYLE_KEYS) if (range[key] !== undefined) Object.assign(style, { [key]: range[key] });
      }
    }
    if (from >= start && to <= end) style = patch === "clear" ? {} : { ...style, ...patch };
    for (const key of STYLE_KEYS) if (style[key] === false || (key === "fontScale" && style[key] === 1)) delete style[key];
    if (!style.highlight) delete style.highlightColor;
    else if (style.highlightColor !== undefined) style.highlightColor = getHighlightColor(style);
    if (Object.keys(style).length === 0) continue;
    const previous = result[result.length - 1];
    const previousStyle = previous ? Object.fromEntries(STYLE_KEYS.filter((key) => previous[key] !== undefined).map((key) => [key, previous[key]])) : null;
    if (previous && previous.end === from && JSON.stringify(previousStyle) === JSON.stringify(style)) previous.end = to;
    else result.push({ start: from, end: to, ...style });
  }
  return result;
}

function formattedFields(base: FactBase): Map<string, string> {
  const fields = new Map<string, string>();
  for (const locale of ["zh", "en"] as const) {
    fields.set(`profile:displayName:${locale}`, base.profile.displayName[locale] ?? "");
    fields.set(`profile:headline:${locale}`, base.profile.headline?.[locale] ?? "");
    for (const experience of base.experiences) for (const claim of experience.claims) fields.set(`claim:${claim.id}:${locale}`, claim.text[locale] ?? "");
  }
  return fields;
}

export function rebaseViewTextStyles(previous: FactBase, next: FactBase, views: ResumeView[], isolatedResumeId?: string): ResumeView[] {
  const hasCandidateStyles = views.some((view) => {
    if (isolatedResumeId !== undefined ? view.id !== isolatedResumeId || !view.isolatedFactBase : !!view.isolatedFactBase) {
      return false;
    }
    return Boolean(view.textStyles && Object.keys(view.textStyles).length > 0);
  });
  if (!hasCandidateStyles) return views;

  const before = formattedFields(previous);
  const after = formattedFields(next);
  let anyViewChanged = false;
  const mapped = views.map((view) => {
    if (isolatedResumeId !== undefined ? view.id !== isolatedResumeId || !view.isolatedFactBase : !!view.isolatedFactBase) return view;
    if (!view.textStyles || Object.keys(view.textStyles).length === 0) return view;
    let viewChanged = false;
    const textStyles: Record<string, TextStyleRange[]> = {};
    for (const [key, ranges] of Object.entries(view.textStyles)) {
      const nextText = after.get(key);
      if (nextText === undefined) {
        viewChanged = true;
        continue;
      }
      const prevText = before.get(key) ?? "";
      if (prevText === nextText) {
        if (ranges.length) textStyles[key] = ranges;
        else viewChanged = true;
        continue;
      }
      const rebased = rebaseTextStyles(prevText, nextText, ranges);
      if (rebased.length !== ranges.length || rebased.some((r, idx) => r.start !== ranges[idx]?.start || r.end !== ranges[idx]?.end)) {
        viewChanged = true;
      }
      if (rebased.length) textStyles[key] = rebased;
      else if (ranges.length) viewChanged = true;
    }
    if (!viewChanged) return view;
    anyViewChanged = true;
    return { ...view, textStyles };
  });
  return anyViewChanged ? mapped : views;
}
