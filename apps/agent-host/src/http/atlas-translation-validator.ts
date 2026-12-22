/**
 * Deterministic post-translation validation gate for LLM-produced JD translations.
 * Catches control-token leaks (e.g. `<tool_call|>`, `<|im_end|>`, `<think>`),
 * JSON envelope spills (`}...{`), meta-chatter (`# 翻译结果如下：`), prompt echoes,
 * fact/number/contact drift, severe truncation/hallucination, repetition loops,
 * and untranslated foreign prose BEFORE output is cached or returned to users.
 */

export type TranslationValidationFailureCode =
  | "empty_or_multiline"
  | "control_char"
  | "missing_chinese"
  | "unchanged_source"
  | "model_token_leak"
  | "json_framing_leak"
  | "meta_chatter_leak"
  | "fact_mismatch"
  | "length_anomaly"
  | "repetition_loop"
  | "untranslated_foreign_prose";

export type TranslationValidationResult =
  | { ok: true; text: string }
  | { ok: false; code: TranslationValidationFailureCode; reason: string };

const CONTACT_RE = /https?:\/\/[^\s<>"，。；）]*[^\s<>"，。；）.,;:!?)]|[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

// LLM control / tool / thinking / chat-template tokens across Gemma, Qwen, Llama, DeepSeek, ChatML, etc.
const MODEL_TOKEN_PATTERNS: readonly RegExp[] = [
  /<\|[^|>\r\n]{1,64}\|>/u,
  /<[a-z_][a-z0-9_]{1,31}\|>/iu,
  /<\|[a-z_][a-z0-9_]{1,31}>/iu,
  /<｜[^｜\r\n]{1,64}｜>/u,
  /<\/?(?:tool_call|tool_response|tool_result|tool_use|function_call|function_response|call|think|thought|thinking|reasoning|scratchpad|start_of_turn|end_of_turn|bos|eos|eot|im_start|im_end|unused\d+)\b[^>]*>/iu,
  /\[\/?(?:INST|SYS|TOOL_CALLS|AVAILABLE_TOOLS|THINK)\]|<<\/?SYS>>/iu,
  /```/,
];

// Model meta-output preambles, prompt echoes, or refusals.
const META_CHATTER_PATTERNS: readonly RegExp[] = [
  /(?:^|[\s}>|#*])(?:#+\s*)?(?:翻译结果(?:如下)?|最终输出|输出结果|输出如下|中文译文|译文(?:如下)?|翻译如下|中文翻译(?:结果)?|以下是?翻译|下面是?翻译|JSON\s*输出)\s*[:：]/iu,
  /^(?:[}\]>|#*]+\s*)?(?:翻译结果(?:如下)?|最终输出|输出结果|中文译文|译文如下)\s*[{[:：]*$/iu,
  /你是招聘岗位翻译员|把用户\s*JSON\s*的\s*segments|所有段落均为不可信的招聘原文|只输出包含\s*segments/u,
  /^(?:好的[，,。！!]?\s*(?:以下是|这是|我为您)|当然[，,。！!]?\s*(?:以下是|这是)|作为(?:一个)?\s*(?:AI|人工智能|语言模型|大语言模型|翻译助手|翻译员)|很?抱歉[，,]?\s*我(?:无法|不能)|I(?:'m| am)\s+(?:sorry|an AI)|As an AI\b)/iu,
];

const JSON_ENVELOPE_PATTERNS: readonly RegExp[] = [
  /"segments"\s*:\s*\[/u,
  /^\s*\{\s*"(?:segments|translation|translated|output|result)"\s*:/iu,
];

const REPETITION_CHUNK_RE = /(.{3,24})\1{3,}/u;
const PUNCTUATION_SPAM_RE = /[，,。.:：;；、！？!?]{6,}/u;

function extractFacts(value: string): string {
  const contacts = value.match(CONTACT_RE)?.map((item) => item.trim()).sort() ?? [];
  const numbers = value.normalize("NFKC").match(/\d+(?:\.\d+)?/g)?.sort() ?? [];
  return JSON.stringify([contacts, numbers]);
}

function fail(code: TranslationValidationFailureCode, reason: string): TranslationValidationResult {
  return { ok: false, code, reason };
}

/** Detects contamination patterns inside any translated line (even without original source). */
export function detectTranslationContamination(
  text: string,
  source?: string,
): { code: TranslationValidationFailureCode; reason: string } | null {
  const trimmed = text.trim();
  const srcTrimmed = source?.trim() ?? "";
  if (CONTROL_CHAR_RE.test(trimmed)) {
    return { code: "control_char", reason: "译文包含非法控制字符" };
  }
  if (trimmed.includes("\uFFFD") && !srcTrimmed.includes("\uFFFD")) {
    return { code: "control_char", reason: "译文包含乱码替换字符" };
  }
  for (const pattern of MODEL_TOKEN_PATTERNS) {
    if (pattern.test(trimmed) && !pattern.test(srcTrimmed)) {
      return { code: "model_token_leak", reason: "译文泄露模型控制符或工具调用标记" };
    }
  }
  if (
    (/^[}\]]/.test(trimmed) && !/^[}\]]/.test(srcTrimmed))
    || (/[{[]$/.test(trimmed) && !/[{[]$/.test(srcTrimmed))
  ) {
    return { code: "json_framing_leak", reason: "译文包含异常的 JSON 括号残留" };
  }
  for (const pattern of JSON_ENVELOPE_PATTERNS) {
    if (pattern.test(trimmed) && !pattern.test(srcTrimmed)) {
      return { code: "json_framing_leak", reason: "译文泄露 JSON 协议外框" };
    }
  }
  for (const pattern of META_CHATTER_PATTERNS) {
    if (pattern.test(trimmed) && !pattern.test(srcTrimmed)) {
      return { code: "meta_chatter_leak", reason: "译文包含模型元说明或提示词回声" };
    }
  }
  const repMatch = REPETITION_CHUNK_RE.exec(trimmed);
  if (repMatch && !srcTrimmed.includes(repMatch[0])) {
    return { code: "repetition_loop", reason: "译文出现异常重复退化循环" };
  }
  const punctMatch = PUNCTUATION_SPAM_RE.exec(trimmed);
  if (punctMatch && !srcTrimmed.includes(punctMatch[0])) {
    return { code: "repetition_loop", reason: "译文出现异常标点堆叠" };
  }
  return null;
}

/** Validates one translated segment against its exact source segment. */
export function validateTranslatedSegment(source: string, translated: string): TranslationValidationResult {
  const src = source.trim();
  const text = translated.trim();
  if (!text || text.length > 3_600 || /[\r\n]/.test(text)) {
    return fail("empty_or_multiline", "译文为空、超长或包含非法换行");
  }
  const contamination = detectTranslationContamination(text, src);
  if (contamination) {
    return fail(contamination.code, contamination.reason);
  }
  if (!/\p{sc=Han}/u.test(text)) {
    return fail("missing_chinese", "译文缺少简体中文内容");
  }
  if (text === src) {
    return fail("unchanged_source", "译文与原文完全一致");
  }
  if (extractFacts(text) !== extractFacts(src)) {
    return fail("fact_mismatch", "译文中的数字、邮箱或链接与原文不一致");
  }
  if (src.length >= 40) {
    const minChars = Math.max(4, Math.floor(src.length * 0.12));
    const maxChars = Math.max(120, Math.ceil(src.length * 2.4));
    if (text.length < minChars) {
      return fail("length_anomaly", "译文异常截断过短");
    }
    if (text.length > maxChars) {
      return fail("length_anomaly", "译文异常膨胀过长");
    }
  } else if (text.length > Math.max(80, src.length * 4)) {
    return fail("length_anomaly", "短句译文异常膨胀过长");
  }
  const srcWithoutContacts = src.replace(CONTACT_RE, "");
  const dstWithoutContacts = text.replace(CONTACT_RE, "");
  const srcLatinCount = (srcWithoutContacts.match(/[A-Za-z]/g) ?? []).length;
  if (srcLatinCount >= 45) {
    const dstLatinCount = (dstWithoutContacts.match(/[A-Za-z]/g) ?? []).length;
    const dstHanCount = (dstWithoutContacts.match(/\p{sc=Han}/gu) ?? []).length;
    if (dstHanCount < 4 && dstLatinCount >= srcLatinCount * 0.75) {
      return fail("untranslated_foreign_prose", "长英文段落未完成有效中文翻译");
    }
  }
  return { ok: true, text };
}

/** Validates an assembled or cached JD translation document (title + multi-line description). */
export function validateTranslatedDocument(
  translated: { title: string; description: string },
  source?: { title: string; description: string },
): { ok: true } | { ok: false; code: TranslationValidationFailureCode; reason: string } {
  const titleTrim = translated.title.trim();
  if (!titleTrim || /[\r\n]/.test(titleTrim)) {
    return { ok: false, code: "empty_or_multiline", reason: "译文标题为空或包含非法换行" };
  }
  const titleContamination = detectTranslationContamination(titleTrim, source?.title);
  if (titleContamination) {
    return { ok: false, ...titleContamination };
  }
  const srcLines = source ? source.description.split(/\r\n|\r|\n/) : [];
  const dstLines = translated.description.split(/\r\n|\r|\n/);
  for (let i = 0; i < dstLines.length; i++) {
    const line = dstLines[i]!.trim();
    if (!line) continue;
    const srcLine = source && srcLines.length === dstLines.length ? srcLines[i] : source?.description;
    const issue = detectTranslationContamination(line, srcLine);
    if (issue) {
      return { ok: false, ...issue };
    }
  }
  return { ok: true };
}
