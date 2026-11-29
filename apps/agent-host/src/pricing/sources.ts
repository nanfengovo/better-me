export const PRICING_SOURCE_URLS = {
  openai: [
    "https://developers.openai.com/api/docs/pricing.md",
    "https://developers.openai.com/api/docs/pricing",
  ],
  deepseek: ["https://api-docs.deepseek.com/quick_start/pricing/"],
  gemini: [
    "https://aistudio.google.com/docs/pricing.md",
    "https://ai.google.dev/gemini-api/docs/pricing.md",
  ],
  anthropic: [
    "https://platform.claude.com/docs/en/about-claude/pricing.md",
    "https://platform.claude.com/docs/en/about-claude/pricing",
    "https://docs.anthropic.com/en/docs/about-claude/pricing",
  ],
  openrouter: ["https://openrouter.ai/api/v1/models"],
  registry: ["https://models.dev/api.json"],
} as const;

export type PricingProvider = keyof typeof PRICING_SOURCE_URLS;
export const PRICING_PROVIDERS = Object.keys(PRICING_SOURCE_URLS) as PricingProvider[];

export function isRegistrySource(provider: PricingProvider): boolean {
  return provider === "registry" || provider === "openrouter";
}
