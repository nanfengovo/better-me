import { formatWritingSourceLabel, type WritingSource } from "./resume-copilot";
import type { UiLocale } from "./ui-preferences";

export type CareerFieldItem = WritingSource & { id: string };

export type CareerFieldGroup = {
  key: string;
  title: string;
  locale: "zh" | "en";
  items: CareerFieldItem[];
};

export type ObjectivePreset = {
  id: string;
  label: string;
  value: string;
};

export function getObjectivePresets(uiLocale: UiLocale): ObjectivePreset[] {
  if (uiLocale === "en") {
    return [
      {
        id: "tailor",
        label: "Tailor item by item",
        value: "Review the job requirements against my experience, draft an evidence-backed tailored resume item by item, and list the facts still missing.",
      },
      {
        id: "gaps",
        label: "Gap check & questions",
        value: "Compare the target role against my selected entries first, list concrete evidence gaps and follow-up questions I should verify, without forcing premature rewrites.",
      },
      {
        id: "ats",
        label: "Tighten for English ATS",
        value: "Align selected bullets with the role's key requirements using concise action-led English ATS wording strictly grounded in verified experience.",
      },
    ];
  }
  return [
    {
      id: "tailor",
      label: "逐条对齐定制",
      value: "核对岗位要求与我的经历，生成逐条有依据的定制简历草稿，列出仍缺少的事实。",
    },
    {
      id: "gaps",
      label: "先诊缺口与追问",
      value: "先核对岗位核心要求与所选经历的差距，列出关键缺口与需要我补充证实的追问，暂不强行大改。",
    },
    {
      id: "ats",
      label: "精简适配英文 ATS",
      value: "用英文撰写适合目标岗位的 ATS 简历。以具体动作开头，突出已证实的技术机制、成果和本人分工，保留指标的适用条件。",
    },
  ];
}

export function groupCareerFields(fields: CareerFieldItem[], uiLocale: UiLocale): CareerFieldGroup[] {
  const groups: CareerFieldGroup[] = [];
  const byKey = new Map<string, CareerFieldGroup>();

  for (const field of fields) {
    const isHeadline = field.targetRef.kind === "profile_headline";
    const key = field.targetRef.kind === "claim_text" ? `exp:${field.targetRef.experienceId}` : "profile";
    let group = byKey.get(key);
    if (!group) {
      const formattedLabel = formatWritingSourceLabel(field.label, uiLocale);
      const rawTitle = isHeadline
        ? (uiLocale === "en" ? "Profile" : "个人简介")
        : formattedLabel.split(/\s*·\s*(?:要点|Point)\s*\d+/i)[0]?.trim() || formattedLabel;
      group = {
        key,
        title: rawTitle,
        locale: field.targetRef.locale,
        items: [],
      };
      byKey.set(key, group);
      groups.push(group);
    }
    group.items.push(field);
  }
  return groups;
}

const KNOWN_HOST_LABELS: Array<[RegExp, string]> = [
  [/generativelanguage\.googleapis\.com/i, "Gemini API"],
  [/api\.openai\.com/i, "OpenAI"],
  [/api\.anthropic\.com/i, "Anthropic"],
  [/api\.deepseek\.com/i, "DeepSeek"],
  [/openrouter\.ai/i, "OpenRouter"],
  [/dashscope\.aliyuncs\.com/i, "Qwen DashScope"],
  [/^(?:localhost|127\.0\.0\.1|\[::1\])$/i, "Local Ollama"],
];

function prettifyHost(rawHost: string): string {
  const cleaned = rawHost.replace(/^https?:\/\//i, "").replace(/\/.*$/, "").trim();
  const hostname = cleaned.replace(/:\d+$/, "");
  for (const [pattern, name] of KNOWN_HOST_LABELS) {
    if (pattern.test(hostname)) return name;
  }
  return cleaned;
}

export function formatCompactRuntimeLabel(bindingLabel: string, endpoint?: string): { primary: string; hostHint?: string } {
  const parts = bindingLabel.split("·").map(part => part.trim()).filter(Boolean);
  if (parts.length >= 2 && /^https?:\/\//i.test(parts[0]!)) {
    const provider = prettifyHost(parts[0]!);
    const rest = parts.slice(1).join(" · ");
    return {
      primary: `${provider} · ${rest}`,
      hostHint: endpoint || parts[0],
    };
  }
  return {
    primary: bindingLabel,
    hostHint: endpoint,
  };
}

export function computeCareerTaskMissingSteps(params: {
  hasJob: boolean;
  selectedFieldCount: number;
  hasObjective: boolean;
  hasRuntime: boolean;
  hasConsent: boolean;
  hasValidBudget: boolean;
  hasValidMaterials: boolean;
  focusInvalid: boolean;
  uiLocale: UiLocale;
}): string[] {
  const en = params.uiLocale === "en";
  const missing: string[] = [];
  if (params.focusInvalid) missing.push(en ? "Re-select changed source" : "重新选择已变动的原文");
  if (!params.hasJob) missing.push(en ? "Target job" : "目标岗位");
  if (params.selectedFieldCount === 0) missing.push(en ? "At least 1 field" : "至少勾选 1 条经历");
  if (!params.hasObjective) missing.push(en ? "Delivery objective" : "交付目标");
  if (!params.hasRuntime) missing.push(en ? "Available model" : "可用模型");
  if (!params.hasValidBudget) missing.push(en ? "Valid budget" : "有效预算");
  if (!params.hasValidMaterials) missing.push(en ? "Complete material fields" : "补全材料名称与内容");
  if (missing.length === 0 && !params.hasConsent) missing.push(en ? "Check authorization" : "勾选授权确认");
  return missing;
}
