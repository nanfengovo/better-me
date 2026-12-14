import type { ClarificationQuestion } from "./agent-chat.js";

/** Extract sequential inline lettered options (`A) ... B) ...`) when `options` is empty. */
export function extractInlineClarificationOptions(prompt: string): {
  prompt: string;
  options: Array<{ id: string; label: string }>;
  inferredSelection?: "single";
} {
  const regex = /(?:^|[\s:：；;，,（(])([A-F])[)）、.](?=\s*\S)/g;
  const matches: Array<{ letter: string; letterIndex: number; contentStart: number }> = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(prompt)) !== null) {
    const letter = match[1]!;
    const letterIndex = match.index + (match[0].length - 2);
    matches.push({ letter, letterIndex, contentStart: regex.lastIndex });
  }
  if (matches.length < 2 || matches[0]!.letter !== "A") {
    return { prompt, options: [] };
  }
  const seq: typeof matches = [matches[0]!];
  for (let i = 1; i < matches.length; i++) {
    const expectedCode = "A".charCodeAt(0) + seq.length;
    if (matches[i]!.letter.charCodeAt(0) === expectedCode) {
      seq.push(matches[i]!);
    }
  }
  if (seq.length < 2) return { prompt, options: [] };

  const options: Array<{ id: string; label: string }> = [];
  for (let i = 0; i < seq.length; i++) {
    const cur = seq[i]!;
    const next = seq[i + 1];
    const body = prompt
      .slice(cur.contentStart, next ? next.letterIndex : prompt.length)
      .trim()
      .replace(/[;；。\s]+$/u, "")
      .trim();
    if (!body || body.length > 220) return { prompt, options: [] };
    options.push({ id: cur.letter, label: `${cur.letter}) ${body}`.slice(0, 240) });
  }

  const stem = prompt
    .slice(0, seq[0]!.letterIndex)
    .trim()
    .replace(/(?:例如|如|e\.g\.)\s*[:：]?\s*$/iu, "")
    .replace(/[:：；;，,\s]+$/u, "")
    .trim();
  const cleanPrompt = stem.length >= 4 ? stem : prompt;
  const inferredSelection = /(?:请选择一个|单选|choose one|select one)/i.test(cleanPrompt) ? "single" : undefined;
  return { prompt: cleanPrompt, options, inferredSelection };
}

/** Deduplicates question & option IDs (preventing React state collisions across questions)
 * and extracts inline A/B/C/D options when local models leave `options` empty. */
export function normalizeClarificationQuestions(
  questions: readonly ClarificationQuestion[],
): ClarificationQuestion[] {
  const usedQuestionIds = new Set<string>();
  return questions.map((question, index) => {
    const baseId = question.id.trim() || `q_${index + 1}`;
    let id = baseId;
    if (usedQuestionIds.has(id)) {
      let suffix = index + 1;
      while (usedQuestionIds.has(`${baseId}__${suffix}`)) suffix++;
      id = `${baseId}__${suffix}`;
    }
    usedQuestionIds.add(id);

    let prompt = question.prompt;
    let options = question.options;
    let selection = question.selection;

    if (options.length === 0) {
      const extracted = extractInlineClarificationOptions(prompt);
      if (extracted.options.length >= 2) {
        prompt = extracted.prompt;
        options = extracted.options;
        if (extracted.inferredSelection) selection = extracted.inferredSelection;
      }
    }

    const usedOptionIds = new Set<string>();
    const normalizedOptions = options.map((opt, optIdx) => {
      const optBase = opt.id.trim() || `opt_${optIdx + 1}`;
      let optId = optBase;
      if (usedOptionIds.has(optId)) {
        let suffix = optIdx + 1;
        while (usedOptionIds.has(`${optBase}__${suffix}`)) suffix++;
        optId = `${optBase}__${suffix}`;
      }
      usedOptionIds.add(optId);
      return { id: optId, label: opt.label };
    });

    return {
      ...question,
      id,
      prompt,
      selection,
      options: normalizedOptions,
      allowFreeText: !normalizedOptions.length || question.allowFreeText,
    };
  });
}
