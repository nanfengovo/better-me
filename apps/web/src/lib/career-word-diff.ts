type Edit = { kind: "same" | "insert" | "remove"; text: string };
const words = new Intl.Segmenter("zh", { granularity: "word" });

/** Preserve whitespace, punctuation and both source strings exactly. */
export function careerWordDiff(original: string, proposal: string): Edit[] {
  const before = Array.from(words.segment(original), part => part.segment);
  const after = Array.from(words.segment(proposal), part => part.segment);
  const edits: Edit[] = [];
  function append(kind: Edit["kind"], text: string) {
    if (!text) return;
    const last = edits.at(-1);
    if (last?.kind === kind) last.text += text;
    else edits.push({ kind, text });
  }

  let start = 0, endA = before.length, endB = after.length;
  while (start < endA && before[start] === after[start]) start++;
  while (endA > start && endB > start && before[endA - 1] === after[endB - 1]) {
    endA--;
    endB--;
  }
  append("same", before.slice(0, start).join(""));
  const a = before.slice(start, endA), b = after.slice(start, endB);
  // Long pasted documents can contain 12,000 characters per field. Bound the
  // alignment cost and show the unmatched middle as a replacement in that case.
  const width = b.length + 1;
  if (!a.length || !b.length || (a.length + 1) * width > 250_000) {
    append("remove", a.join(""));
    append("insert", b.join(""));
  } else {
    const lengths = new Uint16Array((a.length + 1) * width);
    for (let i = a.length - 1; i >= 0; i--) {
      for (let j = b.length - 1; j >= 0; j--) {
        const cell = i * width + j;
        lengths[cell] = a[i] === b[j]
          ? lengths[cell + width + 1]! + 1
          : Math.max(lengths[cell + width]!, lengths[cell + 1]!);
      }
    }
    let i = 0, j = 0;
    while (i < a.length && j < b.length) {
      const cell = i * width + j;
      if (a[i] === b[j]) {
        append("same", a[i++]!);
        j++;
      } else if (lengths[cell + width]! >= lengths[cell + 1]!) append("remove", a[i++]!);
      else append("insert", b[j++]!);
    }
    append("remove", a.slice(i).join(""));
    append("insert", b.slice(j).join(""));
  }
  append("same", before.slice(endA).join(""));
  return edits;
}
