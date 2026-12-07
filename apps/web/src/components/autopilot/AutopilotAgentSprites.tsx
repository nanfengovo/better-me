// ============================================================================
// 1. 四大可选 AI AGENT 内核配置
// ============================================================================
export interface AgentKernelConfig {
  id: string;
  shortName: string;
  brandName: string;
  fullTitle: string;
  cliHeaderTitle: string;
  cliVersion: string;
  heroBannerPrefix: string;
  mascotName: string;
  mascotRole: string;
  modelSpec: string;
  computeBadge: string;
  primaryHex: string;
  secondaryHex: string;
  glowRgba: string;
  spotlightRgba: string;
  borderAccent: string;
  terminalBoxBorder: string;
  ambientBg: string;
  signatureQuote: string;
}

export const AGENT_KERNELS: Record<string, AgentKernelConfig> = {
  "opus-5.5": {
    id: "opus-5.5",
    shortName: "Opus 5.5",
    brandName: "Claude Code",
    fullTitle: "Claude Code · Opus 5.5 Max",
    cliHeaderTitle: "Claude Code",
    cliVersion: "v2.1.104",
    heroBannerPrefix: "OPUS 5.5 + FACTBASE",
    mascotName: "Clawd-5.5",
    mascotRole: "16-Bit 像素赛博蟹 · 实证审计官",
    modelSpec: "claude-opus-5.5-202611 · 200k ctx",
    computeBadge: "Anthropic Max · Zero-Hallucination",
    primaryHex: "#F59E0B",
    secondaryHex: "#22D3EE",
    glowRgba: "rgba(245, 158, 11, 0.42)",
    spotlightRgba: "rgba(34, 211, 238, 0.36)",
    borderAccent: "#F59E0B",
    terminalBoxBorder: "rgba(245, 158, 11, 0.45)",
    ambientBg:
      "radial-gradient(circle at 50% 8%, rgba(245, 158, 11, 0.11) 0%, rgba(34, 211, 238, 0.06) 35%, transparent 65%)",
    signatureQuote: "Every resume claim is grounded in the local FactBase.",
  },
  "deepseek-r2": {
    id: "deepseek-r2",
    shortName: "DeepSeek R2",
    brandName: "OpenCode CLI",
    fullTitle: "OpenCode · DeepSeek-R2 671B",
    cliHeaderTitle: "OpenCode // DeepSeek-R2",
    cliVersion: "v1.9.4-r2",
    heroBannerPrefix: "DEEPSEEK R2 + FACTBASE",
    mascotName: "Fin-R2",
    mascotRole: "全息深海赛博鲸 · 链式推演引擎",
    modelSpec: "deepseek-r2-671b-moe · CoT Stream",
    computeBadge: "DeepSeek Native · 128k Reasoning",
    primaryHex: "#38BDF8",
    secondaryHex: "#818CF8",
    glowRgba: "rgba(56, 189, 248, 0.45)",
    spotlightRgba: "rgba(129, 140, 248, 0.38)",
    borderAccent: "#38BDF8",
    terminalBoxBorder: "rgba(56, 189, 248, 0.48)",
    ambientBg:
      "radial-gradient(circle at 50% 8%, rgba(56, 189, 248, 0.14) 0%, rgba(129, 140, 248, 0.08) 38%, transparent 65%)",
    signatureQuote: "Multi-hop chain-of-thought decompilation across JD hidden weights & salary bands.",
  },
  "gpt-5.2": {
    id: "gpt-5.2",
    shortName: "GPT-5.2 Pro",
    brandName: "Codex CLI",
    fullTitle: "OpenAI Codex · GPT-5.2 Pro",
    cliHeaderTitle: "Codex CLI // GPT-5.2",
    cliVersion: "v3.6.0-pro",
    heroBannerPrefix: "GPT-5.2 PRO + FACTBASE",
    mascotName: "Hex-5.2",
    mascotRole: "六轴翡翠矩阵无人机 · 沙箱架构师",
    modelSpec: "gpt-5.2-pro-codex · High-Compute",
    computeBadge: "OpenAI Pro · AST Sandbox Verified",
    primaryHex: "#10B981",
    secondaryHex: "#2DD4BF",
    glowRgba: "rgba(16, 185, 129, 0.42)",
    spotlightRgba: "rgba(45, 212, 191, 0.36)",
    borderAccent: "#10B981",
    terminalBoxBorder: "rgba(16, 185, 129, 0.45)",
    ambientBg:
      "radial-gradient(circle at 50% 8%, rgba(16, 185, 129, 0.13) 0%, rgba(45, 212, 191, 0.07) 36%, transparent 65%)",
    signatureQuote: "Autonomous Workday ATS DOM simulation & zero-defect micro-app compilation.",
  },
  "ollama-qwen3": {
    id: "ollama-qwen3",
    shortName: "Qwen3-32B Local",
    brandName: "Ollama Local",
    fullTitle: "Ollama · Qwen3-Coder 32B (RTX 4060)",
    cliHeaderTitle: "Ollama // Qwen3-Coder",
    cliVersion: "v0.9.8-cuda",
    heroBannerPrefix: "QWEN3 LOCAL + FACTBASE",
    mascotName: "Tensor-Q3",
    mascotRole: "机甲羊驼算力核 · 全隔离本地隐私沙箱",
    modelSpec: "qwen3-coder:32b-q4_K_M · CUDA:0",
    computeBadge: "Local RTX 4060 · Air-Gapped Privacy",
    primaryHex: "#A855F7",
    secondaryHex: "#EC4899",
    glowRgba: "rgba(168, 85, 247, 0.45)",
    spotlightRgba: "rgba(236, 72, 153, 0.36)",
    borderAccent: "#A855F7",
    terminalBoxBorder: "rgba(168, 85, 247, 0.48)",
    ambientBg:
      "radial-gradient(circle at 50% 8%, rgba(168, 85, 247, 0.14) 0%, rgba(236, 72, 153, 0.07) 36%, transparent 65%)",
    signatureQuote: "Air-gapped local tensor inference — your resume stays on localhost.",
  },
};
