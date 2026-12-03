import type { LlmConfig } from "@better-me/core";

export type ModelProbeOutcome = {
  state: "verified" | "failed";
  reason?: string;
};

export type ModelUsabilityTier = "verified" | "usable" | "caution" | "unavailable";
export type ModelGroupId = "recommended" | "usable" | "caution" | "unavailable";

export interface ModelClassification {
  id: string;
  tier: ModelUsabilityTier;
  group: ModelGroupId;
  canUse: boolean;
  recommended: boolean;
  statusLabel: string;
  reasonTag?: string;
  detail: string;
}

export interface ModelClassifyContext {
  isFromProviderList: boolean;
  inReturnedList: boolean;
  provider: LlmConfig["provider"];
  probeOutcome?: ModelProbeOutcome;
  t: (zh: string, en: string) => string;
}

const UNAVAILABLE_PATTERNS: Array<{
  pattern: RegExp;
  tagZh: string;
  tagEn: string;
  detailZh: string;
  detailEn: string;
}> = [
  {
    pattern: /(?:^|[-_/.])(?:embed|embedding|text-embedding|bge-|e5-|nomic-embed|mxbai-embed|snowflake-arctic-embed)/i,
    tagZh: "仅向量",
    tagEn: "Embedding",
    detailZh: "向量嵌入模型，不支持文本对话生成",
    detailEn: "Embedding-only model; does not generate chat replies",
  },
  {
    pattern: /(?:imagen|dall-e|gpt-image|image-generation|image-preview|nano-banana|flux|stable-diffusion|midjourney)/i,
    tagZh: "仅生图",
    tagEn: "Image only",
    detailZh: "图像生成模型，不适用于简历文本对话",
    detailEn: "Image generation model; not suited for text chat",
  },
  {
    pattern: /(?:^|[-_/.])(?:veo|sora)(?:$|[-_/.0-9])/i,
    tagZh: "仅视频",
    tagEn: "Video only",
    detailZh: "视频生成模型，不支持文本对话",
    detailEn: "Video generation model; does not support text chat",
  },
  {
    pattern: /(?:-tts\b|\btts[-_]|whisper|transcribe|native-audio|realtime|audio-preview|speech|lyria)/i,
    tagZh: "语音专用",
    tagEn: "Audio/TTS",
    detailZh: "语音/音频实时专用模型，无法用于标准文本对话",
    detailEn: "Audio/TTS/realtime model; incompatible with standard text chat",
  },
  {
    pattern: /(?:-live\b|\bbidi\b)/i,
    tagZh: "实时流",
    tagEn: "Live stream",
    detailZh: "双向实时流接口模型，不适用于常规对话接口",
    detailEn: "Bidirectional live-stream model; not for standard chat completions",
  },
  {
    pattern: /(?:\baqa\b|moderation|robotics|computer-use|deep-research|learnlm|rerank|omni-moderation)/i,
    tagZh: "专用接口",
    tagEn: "Specialized",
    detailZh: "非通用文本对话接口，无法直接用于简历写作",
    detailEn: "Specialized non-chat endpoint; cannot be used for resume writing",
  },
  {
    pattern: /^(?:gemini-1\.0|gemini-pro(?:-vision)?$|gemini-1\.5-(?:pro|flash)-001$|text-bison|chat-bison|code-bison|babbage|davinci|curie|ada|gpt-3\.5-turbo-instruct)/i,
    tagZh: "已停用",
    tagEn: "Retired",
    detailZh: "旧版或已下线模型，通常无法继续调用",
    detailEn: "Legacy or retired model; typically unavailable",
  },
];

const RECOMMENDED_PATTERNS: Array<{
  pattern: RegExp;
  tagZh: string;
  tagEn: string;
  detailZh: string;
  detailEn: string;
}> = [
  {
    pattern: /^gemini-(?:2\.5|3(?:\.\d+)?)-flash-lite/i,
    tagZh: "轻量高速",
    tagEn: "Fast & light",
    detailZh: "响应快、成本低，适合日常简历润色与对话",
    detailEn: "Fast and cost-efficient for everyday resume editing",
  },
  {
    pattern: /^gemini-(?:2\.5|2\.0|3(?:\.\d+)?)-flash(?!-(?:tts|live|native-audio|image))/i,
    tagZh: "快速均衡",
    tagEn: "Balanced",
    detailZh: "速度与质量均衡，适合大多数简历优化与匹配任务",
    detailEn: "Balanced speed and quality for most resume tasks",
  },
  {
    pattern: /^gemini-(?:2\.5|3(?:\.\d+)?)-pro(?!-tts)/i,
    tagZh: "深度推理",
    tagEn: "Deep reasoning",
    detailZh: "复杂分析与深度改写能力强",
    detailEn: "Strong complex analysis and rewriting quality",
  },
  {
    pattern: /^deepseek-(?:flash|chat)$/i,
    tagZh: "快速均衡",
    tagEn: "Balanced",
    detailZh: "适合日常伴写、润色与多轮对话",
    detailEn: "Well suited for daily writing and multi-turn chat",
  },
  {
    pattern: /^deepseek-(?:v4-pro|reasoner)$/i,
    tagZh: "深度推理",
    tagEn: "Reasoning",
    detailZh: "适合深度岗位分析与复杂结构改写",
    detailEn: "Strong for deep JD analysis and complex restructuring",
  },
  {
    pattern: /^gpt-(?:4o-mini|4\.1-mini|4\.1-nano|5-mini)$/i,
    tagZh: "轻量高速",
    tagEn: "Fast & light",
    detailZh: "轻量快速，适合高频日常编辑",
    detailEn: "Lightweight and fast for frequent edits",
  },
  {
    pattern: /^gpt-(?:4o|4\.1|5)(?:$|-(?!audio|realtime|search|transcribe|image))/i,
    tagZh: "主力推荐",
    tagEn: "Recommended",
    detailZh: "综合表现稳定，适合核心写作与匹配分析",
    detailEn: "Reliable all-round performance for writing and analysis",
  },
  {
    pattern: /^(?:o3|o4-mini|claude-(?:sonnet|opus|3\.7|4))/i,
    tagZh: "深度推理",
    tagEn: "Reasoning",
    detailZh: "推理与长文表达能力出色",
    detailEn: "Strong reasoning and long-form writing",
  },
  {
    pattern: /^(?:qwen2\.5|qwen3|llama3|deepseek-r1)(?::|$)/i,
    tagZh: "本地可用",
    tagEn: "Local ready",
    detailZh: "常见本地推理对话模型",
    detailEn: "Common local chat model",
  },
];

function isPreviewOrExperimental(id: string): boolean {
  return /(?:^|[-_/.])(?:preview|exp|experimental|beta|alpha|latest|thinking)(?:$|[-_/.0-9])/i.test(id);
}

export function classifyModelUsability(
  modelId: string,
  { isFromProviderList, inReturnedList, provider, probeOutcome, t }: ModelClassifyContext,
): ModelClassification {
  const id = modelId.trim();

  if (probeOutcome?.state === "verified") {
    return {
      id,
      tier: "verified",
      group: "recommended",
      canUse: true,
      recommended: true,
      statusLabel: t("实测可用", "Verified"),
      reasonTag: t("文本生成通过", "Probe passed"),
      detail: t("本页生成测试已返回有效答复，可直接保存使用", "Passed the text generation probe on this page"),
    };
  }

  if (probeOutcome?.state === "failed") {
    const compactReason = probeOutcome.reason ? probeOutcome.reason.slice(0, 48) : undefined;
    return {
      id,
      tier: "unavailable",
      group: "unavailable",
      canUse: false,
      recommended: false,
      statusLabel: t("实测不可用", "Failed probe"),
      reasonTag: compactReason ? compactReason : t("测试失败", "Failed"),
      detail: compactReason
        ? t(`生成测试未通过（${compactReason}），建议切换其他可用模型`, `Generation probe failed (${compactReason}); try another model`)
        : t("生成测试未通过，建议切换其他可用模型", "Generation probe failed; try another model"),
    };
  }

  for (const rule of UNAVAILABLE_PATTERNS) {
    if (rule.pattern.test(id)) {
      return {
        id,
        tier: "unavailable",
        group: "unavailable",
        canUse: false,
        recommended: false,
        statusLabel: t("不可用", "Unavailable"),
        reasonTag: t(rule.tagZh, rule.tagEn),
        detail: t(rule.detailZh, rule.detailEn),
      };
    }
  }

  if (isFromProviderList && !inReturnedList) {
    return {
      id,
      tier: "caution",
      group: "caution",
      canUse: false,
      recommended: false,
      statusLabel: t("未在列表", "Not listed"),
      reasonTag: t("可能不可用", "Check access"),
      detail: t("服务商返回列表中不含此名称，可能无权限或已下线", "Not returned by the provider; may be retired or lack access"),
    };
  }

  const preview = isPreviewOrExperimental(id);
  for (const rec of RECOMMENDED_PATTERNS) {
    if (rec.pattern.test(id)) {
      return {
        id,
        tier: "usable",
        group: "recommended",
        canUse: true,
        recommended: !preview,
        statusLabel: !isFromProviderList
          ? t("可用 · 预设", "Preset")
          : preview
            ? t("可用", "Usable")
            : t("推荐可用", "Recommended"),
        reasonTag: preview ? t("预览版", "Preview") : t(rec.tagZh, rec.tagEn),
        detail: !isFromProviderList
          ? t("预设示例模型，点击「刷新列表」可核对服务商当前列表", "Preset example; refresh to inspect live provider models")
          : t(rec.detailZh, rec.detailEn),
      };
    }
  }

  if (!isFromProviderList) {
    return {
      id,
      tier: "usable",
      group: "usable",
      canUse: true,
      recommended: false,
      statusLabel: t("可用 · 预设", "Preset"),
      reasonTag: provider === "ollama" ? t("本地模型", "Local") : t("待刷新", "Unchecked"),
      detail: t("预设示例模型，刷新列表或实测生成后可进一步确认", "Preset example; refresh list or run a probe to confirm"),
    };
  }

  if (/^gemma-/i.test(id)) {
    return {
      id,
      tier: "usable",
      group: "usable",
      canUse: true,
      recommended: false,
      statusLabel: t("可用", "Usable"),
      reasonTag: t("开源轻量", "Open weight"),
      detail: t("开源轻量对话模型，复杂简历任务建议优先选用主流模型", "Lightweight open-weight chat model"),
    };
  }

  return {
    id,
    tier: "usable",
    group: "usable",
    canUse: true,
    recommended: false,
    statusLabel: t("可用", "Usable"),
    reasonTag: preview ? t("预览版", "Preview") : t("对话模型", "Chat"),
    detail: preview
      ? t("预览/实验版本，稳定性与配额以服务商规则为准", "Preview/experimental release; quotas and stability may vary")
      : t("支持文本对话，实际权限与额度以调用或生成测试为准", "Text chat model; exact access and quota confirmed on call"),
  };
}
