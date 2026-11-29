import type { FactBase } from "@better-me/core";

export interface DisplayNamePrincipal {
  displayName?: string | null;
  username?: string | null;
}

const DEMO_PLACEHOLDER_NAMES = new Set(["你的名字", "your name"]);

export function isPlaceholderDisplayName(value: string | undefined | null): boolean {
  const normalized = value?.trim().toLowerCase() ?? "";
  return !normalized || DEMO_PLACEHOLDER_NAMES.has(normalized);
}

/**
 * Resolves the user-facing display name for headers, greetings, and avatars.
 * Treats uncustomized demo placeholders ("你的名字" / "Your Name") as empty and
 * falls back to the signed-in principal's displayName/username before the caller fallback.
 */
export function resolveUserDisplayName(
  factBase: Pick<FactBase, "profile"> | null | undefined,
  principal: DisplayNamePrincipal | null | undefined,
  options: { locale?: "zh" | "en"; fallback?: string } = {},
): string {
  const locale = options.locale ?? "zh";
  const preferredFact = (locale === "en"
    ? factBase?.profile?.displayName?.en
    : factBase?.profile?.displayName?.zh)?.trim();
  if (preferredFact && !isPlaceholderDisplayName(preferredFact)) return preferredFact;

  const secondaryFact = (locale === "en"
    ? factBase?.profile?.displayName?.zh
    : factBase?.profile?.displayName?.en)?.trim();
  if (secondaryFact && !isPlaceholderDisplayName(secondaryFact)) return secondaryFact;

  const principalDisplay = principal?.displayName?.trim();
  if (principalDisplay && !isPlaceholderDisplayName(principalDisplay)) return principalDisplay;

  const principalUsername = principal?.username?.trim();
  if (principalUsername && !isPlaceholderDisplayName(principalUsername)) return principalUsername;

  return options.fallback ?? (locale === "en" ? "Welcome back" : "欢迎回来");
}

export function resolveUserAvatarInitial(
  factBase: Pick<FactBase, "profile"> | null | undefined,
  principal: DisplayNamePrincipal | null | undefined,
  fallback = "我",
): string {
  const resolved = resolveUserDisplayName(factBase, principal, { fallback: "" }).trim();
  if (!resolved) return fallback;
  const first = Array.from(resolved)[0];
  return first ? first.toUpperCase() : fallback;
}
