import type { AdaptiveBlock } from "@better-me/agent-contracts";

export type FeedbackBlock = Extract<AdaptiveBlock, { type: "app" | "calculator" | "choice" | "checklist" | "plot" }>;
export type FeedbackActivity = {
  changes: number;
  button?: string;
  privateEntry: boolean;
  pending: number;
  rejected: boolean;
};
export type FeedbackSnapshot = {
  type: FeedbackBlock["type"];
  title: string;
  changes: number;
  button?: string;
  controls?: { label: string; value: string | number | boolean }[];
  metrics?: { label: string; value: number; unit?: string }[];
};

const sensitive = /(?:密[码钥]|口令|验证码|身份证|护照|手机|电话|邮箱|账号|令牌|password|passcode|secret|token|api[_ -]?key|credential|\bpin\b|\botp\b|[\p{Cf}\p{Cs}@<>]|\d{6,}|https?:\/\/|[\w-]{30})/iu;

export function feedbackLabel(text?: string | null): string | undefined {
  const label = text?.trim().replace(/\s+/gu, " ");
  if (!label || sensitive.test(label) || /[\p{Cc}]/u.test(label)) return;
  return Array.from(label).slice(0, 48).join("");
}

function number(text?: string | null): number | undefined {
  if (!text) return;
  const normalized = text.trim().replace(/,(?=\d{3}(?:\D|$))/gu, "");
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu.test(normalized) || /^\d{6,}$/u.test(normalized)) return;
  const value = Number(normalized);
  if (Number.isFinite(value) && Math.abs(value) <= 1e12) return value;
}

function visible(element: Element) {
  return !element.closest("[hidden],[aria-hidden=true],details:not([open])");
}

// Only take text from known, visible label spans. In particular, no option
// identifiers, scripts, arbitrary children, unselected answers or data-* fields.
function labelIn(row: Element, selector: string): string | undefined {
  const item = row.querySelector(selector);
  if (item && visible(item) && !item.childElementCount) return feedbackLabel(item.textContent);
}

function readControl(row: Element, block: FeedbackBlock) {
  if (row.matches(".bm-iui-checkbox")) {
    const label = labelIn(row, ".bm-iui-checkbox-label");
    const input = row.querySelector<HTMLInputElement>('input[type="checkbox"]');
    if (label && input) return { label, value: input.checked };
  } else if (row.matches(".bm-iui-switch-row")) {
    const label = labelIn(row, "span");
    if (label) return { label, value: row.querySelector('[role="switch"]')?.getAttribute("aria-checked") === "true" };
  } else if (row.matches(".bm-iui-slider, .bm-plot-parameter")) {
    const label = labelIn(row, ".bm-iui-slider-head > span, .bm-plot-input-name");
    const value = number(row.querySelector<HTMLInputElement>('input[type="range"]')?.value);
    if (label && value !== undefined) return { label, value };
  } else if (row.matches(".bm-iui-radio-group")) {
    const value = labelIn(row, '[role="radio"][aria-checked="true"] .bm-iui-radio-copy > span:first-child');
    if (value) return { label: labelIn(row, ".bm-iui-radio-label") ?? "Radio", value };
  } else if (row.matches(".bm-iui-tab")) {
    const value = feedbackLabel(row.textContent);
    if (value) return { label: "Tab", value };
  } else {
    const label = labelIn(row, ".bm-iui-field-label");
    if (!label) return;
    const selected = row.querySelector<HTMLSelectElement>("select")?.selectedOptions[0];
    const value = selected && feedbackLabel(selected.textContent);
    if (value) return { label, value };
    // Only a first-party calculator has numeric-only text editors. Never
    // touch the value of an arbitrary app's Input or Textarea.
    if (block.type === "calculator") {
      const numeric = number(row.querySelector<HTMLInputElement>("input.bm-iui-input")?.value);
      if (numeric !== undefined) return { label, value: numeric };
    }
  }
}

function* readMetrics(row: Element, index: number) {
  if (row.matches(".bm-iui-text")) {
    if (row.childElementCount) return;
    const text = row.textContent?.trim();
    if (!text || sensitive.test(text)) return;
    let end = 0;
    for (const match of text.matchAll(/(?<![\d.])[+-]?\d+(?:\.\d+)?(?![\d.])/gu)) {
      const value = number(match[0]);
      const prefix = text.slice(end, match.index).replace(/^[\s·，,|、;；/]+|[：:=·\s]+$/gu, "");
      end = match.index + match[0].length;
      if (value === undefined) continue;
      const label = /^[\p{L} _-]{1,24}$/u.test(prefix) ? prefix : "Text " + index;
      yield { label, value };
      index++;
    }
    return;
  }
  const label = labelIn(row, "dt");
  const numeric = row.querySelector("dd > span:first-child:not(.bm-ui-metric-numerals), .bm-ui-metric-accepted bdi, .bm-plot-number");
  const value = numeric && visible(numeric) ? number(numeric.textContent) : undefined;
  if (!label || value === undefined) return;
  const unit = labelIn(row, ".bm-iui-metric-unit, .bm-plot-unit");
  yield { label, value, ...(unit ? { unit } : {}) };
}

/** Read the rendered Catalog body only when the user asks for a preview.
 * No worker snapshots, raw event payloads or original chat context are used.
 * A free entry may be reflected in any later app output, including a label.
 * Suppress all such outputs for the remainder of this worker's lifetime. */
export function feedbackSnapshot(root: Element | null, block: FeedbackBlock, activity: FeedbackActivity): FeedbackSnapshot {
  const snapshot: FeedbackSnapshot = {
    type: block.type,
    title: feedbackLabel(block.type === "choice" ? block.question : block.title) ?? block.type,
    changes: activity.changes,
  };
  const plot = block.type === "plot";
  const body = root?.querySelector(plot ? ".bm-plot" : ".bm-iui-body");
  if (!body || activity.privateEntry || (block.type === "app" && body.querySelector("textarea, input.bm-iui-input"))) return snapshot;
  if (activity.button) snapshot.button = activity.button;
  const controls = body.querySelectorAll(plot ? ".bm-plot-parameter" :
    '.bm-iui-checkbox, .bm-iui-switch-row, .bm-iui-slider, .bm-iui-radio-group, .bm-iui-field, .bm-iui-tab[aria-selected="true"]');
  for (const row of controls) {
    if (!visible(row)) continue;
    const control = readControl(row, block);
    if (control) (snapshot.controls ??= []).push(control);
    if (snapshot.controls?.length === 16) break;
  }
  for (const row of body.querySelectorAll(plot ? ".bm-plot-stat" : ".bm-iui-metric, .bm-iui-text")) {
    if (!visible(row)) continue;
    for (const metric of readMetrics(row, (snapshot.metrics?.length ?? 0) + 1)) {
      (snapshot.metrics ??= []).push(metric);
      if (snapshot.metrics.length === 8) break;
    }
    if (snapshot.metrics?.length === 8) break;
  }
  while (JSON.stringify(snapshot).length > 1800) {
    const list = (snapshot.controls?.length ?? 0) > (snapshot.metrics?.length ?? 0) ? snapshot.controls : snapshot.metrics;
    if (!list?.pop()) break;
  }
  return snapshot;
}

export function feedbackMessage(intent: string, snapshot: FeedbackSnapshot) {
  return intent.trim() + "\n\n[UI feedback]\n" + JSON.stringify(snapshot);
}
