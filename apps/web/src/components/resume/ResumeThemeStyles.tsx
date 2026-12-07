import { useEffect, useState } from "react";
import { JSONRESUME_COMMUNITY_TEMPLATES } from "../templates/jsonresume-community-catalog";

export type ResumeThemeFamily =
  | "rendercv-themes"
  | "jsonresume-themes"
  | "jsonresume-community-themes"
  | "jsonresume-extra-themes"
  | "newfuture-theme"
  | "billryan-theme"
  | "best-resume-themes"
  | "community-themes"
  | "lppl-community-themes"
  | "cc-community-themes"
  | "deedy-theme"
  | "rickosborne-theme";

const BUILTIN_ORIGINAL_IDS = new Set([
  "zh-classic",
  "en-ats",
  "clean-modern",
  "editorial",
  "sidebar",
  "compact",
]);

const JSONRESUME_COMMUNITY_IDS = new Set<string>(JSONRESUME_COMMUNITY_TEMPLATES.map((template) => template.id));

const THEME_FAMILY_LOADERS: Record<ResumeThemeFamily, () => Promise<{ default?: unknown }>> = {
  "rendercv-themes": () => import("../templates/rendercv-themes.css?inline"),
  "jsonresume-themes": () => import("../templates/jsonresume-themes.css?inline"),
  "jsonresume-community-themes": () => import("../templates/jsonresume-community-themes.css?inline"),
  "jsonresume-extra-themes": () => import("../templates/jsonresume-extra-themes.css?inline"),
  "newfuture-theme": () => import("../templates/newfuture-theme.css?inline"),
  "billryan-theme": () => import("../templates/billryan-theme.css?inline"),
  "best-resume-themes": () => import("../templates/best-resume-themes.css?inline"),
  "community-themes": () => import("../templates/community-themes.css?inline"),
  "lppl-community-themes": () => import("../templates/lppl-community-themes.css?inline"),
  "cc-community-themes": () => import("../templates/cc-community-themes.css?inline"),
  "deedy-theme": () => import("../templates/deedy-theme.css?inline"),
  "rickosborne-theme": () => import("../templates/rickosborne-theme.css?inline"),
};

const loadedFamilyCssCache = new Map<ResumeThemeFamily, string>();
const pendingFamilyLoads = new Map<ResumeThemeFamily, Promise<string | null>>();

/**
 * Resolves the single stylesheet family required for `templateId`, or `null`
 * for built-in BetterMe templates styled solely by `resume-paper.css`.
 */
export function resolveResumeThemeFamily(templateId?: string): ResumeThemeFamily | null {
  if (!templateId || BUILTIN_ORIGINAL_IDS.has(templateId)) return null;
  if (templateId === "jsonresume-rickosborne") return "rickosborne-theme";
  if (templateId === "community-pandoc" || templateId === "community-mcc108") return "cc-community-themes";
  if (
    templateId === "community-geekplux" ||
    templateId === "community-resume-ng" ||
    templateId === "community-liweitianux"
  ) {
    return "lppl-community-themes";
  }
  if (templateId === "billryan") return "billryan-theme";
  if (templateId === "deedy") return "deedy-theme";
  if (templateId.startsWith("best-resume-")) return "best-resume-themes";
  if (templateId.startsWith("newfuture")) return "newfuture-theme";
  if (templateId.startsWith("rendercv-")) return "rendercv-themes";
  if (templateId.startsWith("community-")) return "community-themes";
  if (templateId === "jsonresume-stackoverflow" || templateId === "jsonresume-kendall") return "jsonresume-themes";
  if (JSONRESUME_COMMUNITY_IDS.has(templateId)) return "jsonresume-community-themes";
  if (templateId.startsWith("jsonresume-")) return "jsonresume-extra-themes";
  return null;
}

export function getCachedResumeThemeFamilies(): ResumeThemeFamily[] {
  return [...loadedFamilyCssCache.keys()];
}

async function loadThemeFamilyCss(family: ResumeThemeFamily): Promise<string | null> {
  const cached = loadedFamilyCssCache.get(family);
  if (cached !== undefined) return cached;

  const inflight = pendingFamilyLoads.get(family);
  if (inflight) return inflight;

  const task = (async () => {
    try {
      const mod = await THEME_FAMILY_LOADERS[family]();
      if (typeof mod?.default === "string" && mod.default.length > 0) {
        loadedFamilyCssCache.set(family, mod.default);
        return mod.default;
      }
      return null;
    } catch {
      // Node/tsx unit tests without Vite `?inline` transforms resolve cleanly as no-op.
      return null;
    } finally {
      pendingFamilyLoads.delete(family);
    }
  })();

  pendingFamilyLoads.set(family, task);
  return task;
}

export default function ResumeThemeStyles({ templateId }: { templateId?: string }) {
  const family = resolveResumeThemeFamily(templateId);
  const [loaded, setLoaded] = useState<{ family: ResumeThemeFamily; css: string } | null>(() => {
    if (!family) return null;
    const cached = loadedFamilyCssCache.get(family);
    return cached !== undefined ? { family, css: cached } : null;
  });

  useEffect(() => {
    if (!family || typeof document === "undefined") {
      setLoaded(null);
      return;
    }
    const cached = loadedFamilyCssCache.get(family);
    if (cached !== undefined) {
      setLoaded({ family, css: cached });
      return;
    }
    let cancelled = false;
    void loadThemeFamilyCss(family).then((css) => {
      if (!cancelled && css !== null) {
        setLoaded({ family, css });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [family]);

  if (!family || !loaded || loaded.family !== family) {
    return null;
  }

  return <style data-resume-theme-family={family}>{loaded.css}</style>;
}
