import type { ChatGptModel, ChatGptProfile } from "@better-me/agent-contracts";
import type { AgentState } from "../../lib/betterme-agent/storage";

export const OPEN_MODEL_PICKER_EVENT = "betterme:open-model-picker";

export const DEFAULT_EMPTY_SELECTION: AgentState["selection"] = {
  kind: "current",
  profileId: "",
  model: "",
};

export function isTrustedNativeAuthUrl(parsed: URL): boolean {
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.hash || parsed.port) {
    return false;
  }
  if (parsed.hostname === "auth.openai.com" && (parsed.pathname === "/device" || parsed.pathname === "/codex/device")) {
    return true;
  }
  if (parsed.hostname === "claude.ai" && parsed.pathname === "/oauth/authorize") {
    return true;
  }
  if (parsed.hostname === "claude.com" && parsed.pathname === "/cai/oauth/authorize") {
    return true;
  }
  return false;
}

export async function openTrustedNativeAuthUrl(rawUrl: string): Promise<boolean> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (!isTrustedNativeAuthUrl(parsed)) return false;
  if (typeof window !== "undefined" && window.desktopApi?.openExternal) {
    await window.desktopApi.openExternal(parsed.href);
    return true;
  }
  if (typeof window !== "undefined") {
    const popup = window.open(parsed.href, "_blank", "noopener,noreferrer");
    if (popup) popup.opener = null;
    return Boolean(popup);
  }
  return false;
}

export function inferModelTier(model: ChatGptModel, index: number, total: number): "instant" | "medium" | "high" {
  const s = `${model.slug} ${model.displayName}`.toLowerCase();
  if (/(mini|nano|instant|flash|fast|lite|spark)/.test(s)) return "instant";
  if (/(pro|high|max|ultra|reasoning|thinking|\bo1\b|\bo3\b|\bo4\b)/.test(s)) return "high";
  if (total === 3) return index === 0 ? "instant" : index === 1 ? "medium" : "high";
  return "medium";
}

export function compactModelLabel(model: string, maxLen = 20): string {
  const trimmed = model.trim();
  if (!trimmed) return "";
  return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen - 1)}…` : trimmed;
}

export function compactAccountBadgeLabel(rawLabel: string, compact: boolean): string {
  const cleaned = rawLabel.split("·")[0]!.trim();
  const shortDefault = cleaned === "默认主账号" ? (compact ? "主号" : "主账号") : cleaned;
  const maxChars = compact ? 6 : 9;
  return shortDefault.length > maxChars ? `${shortDefault.slice(0, maxChars - 1)}…` : shortDefault;
}

/** Strips internal hex profile IDs (e.g. `alex@example.com · c66683` -> `alex@example.com`) for human display. */
export function parseChatGptProfileIdentity(item: ChatGptProfile): {
  cleanTitle: string;
  compactTitle: string;
  cleanEmail: string;
  monogram: string;
} {
  const strippedLabel = item.label
    .replace(/\s*·\s*[0-9a-f]{5,}\b/gi, "")
    .replace(/\s*·\s*prof-[\w-]+/gi, "")
    .trim();
  const cleanEmail = (item.email?.trim() || (strippedLabel.includes("@") ? strippedLabel.split("·")[0]!.trim() : "")).trim();
  const cleanTitle = (item.name?.trim() || cleanEmail || strippedLabel || item.label).trim();
  const compactTitle = (
    item.name?.trim()
    || (cleanEmail ? cleanEmail.split("@")[0]!.trim() : "")
    || strippedLabel.split("·")[0]!.trim()
    || cleanTitle
  );
  const firstChar = (cleanTitle[0] ?? "C").toUpperCase();
  return { cleanTitle, compactTitle, cleanEmail, monogram: firstChar };
}

export type ComposerPlacement = {
  left: number;
  width: number;
  maxHeight: number;
  top?: number;
  bottom?: number;
  side: "above" | "below";
};

/**
 * Use viewport coordinates instead of an overflow-clipped sidebar ancestor.
 * Constrains to `sidebar` ONLY when the sidebar is wide enough to fit `preferredWidth`
 * without clipping, allowing the 3-column popover (`672px`) to escape narrow `380px` sidebars.
 */
export function composerPopoverPlacement(
  anchor: Pick<DOMRect, "left" | "right" | "top" | "bottom">,
  viewport: { width: number; height: number },
  preferredWidth: number,
  align: "left" | "right",
  sidebar?: Pick<DOMRect, "left" | "right">,
): ComposerPlacement {
  const margin = 12, gap = 8;
  const maxViewportRight = Math.max(margin, viewport.width - margin);
  let leftBound = margin, rightBound = maxViewportRight;
  if (sidebar) {
    const left = Math.max(leftBound, sidebar.left + margin), right = Math.min(rightBound, sidebar.right - margin);
    if (right - left >= preferredWidth) { leftBound = left; rightBound = right; }
  }
  const availableWidth = Math.max(0, Math.min(viewport.width - margin * 2, rightBound - leftBound));
  const width = Math.max(0, Math.min(preferredWidth, availableWidth));
  const proposedLeft = align === "right" ? anchor.right - width : anchor.left;
  const maxLeft = Math.max(margin, Math.min(rightBound - width, viewport.width - width - margin));
  const left = Math.max(leftBound, Math.min(proposedLeft, maxLeft));
  const above = Math.max(0, anchor.top - margin - gap), below = Math.max(0, viewport.height - anchor.bottom - margin - gap);
  return above >= below
    ? { left, width, maxHeight: above, bottom: Math.max(margin, viewport.height - anchor.top + gap), side: "above" }
    : { left, width, maxHeight: below, top: Math.max(margin, anchor.bottom + gap), side: "below" };
}
