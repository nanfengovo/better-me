import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { DEFAULT_RESUME_LAYOUT, resolveResumeTheme, type FactBase, type ProjectedResume, type ResumeView } from "@better-me/core";
import {
  Camera,
  Download,
  ExternalLink,
  Globe,
  Layers,
  Mail,
  MapPin,
  Pencil,
  Phone,
  Plus,
  RotateCw,
  Sparkles,
  Target,
} from "lucide-react";
import {
  extractPortfolioShowcaseItems,
  getDemoShowcaseItems,
  getSnapshotForUrl,
  loadCustomPortfolioCovers,
  persistCustomPortfolioCover,
  portfolioSnapshotKey,
  removeCustomPortfolioCover,
  type PortfolioShowcaseItem,
  type PortfolioSnapshotRecord,
} from "../lib/portfolio-links";
import { safeHref, safeImageSrc } from "../lib/safe-href";
import { useReducedMotion, useUiPreferences } from "../lib/ui-preferences";
import { getResumeTemplate, resolveResumeTemplate } from "./template-catalog";
import { PortfolioLightboxModal, PortfolioShowcaseCard3D } from "./PortfolioShowcaseCard3D";
import "./resume-interactive-3d.css";

export type StageThemeId = "auto" | "porcelain" | "obsidian" | "blueprint";

export interface ResumeInteractiveStage3DProps {
  resume: ProjectedResume;
  view?: ResumeView;
  factBase?: FactBase;
  onSelectAnchor?: (anchor: string) => void;
}

const STAGE_THEME_STORAGE_KEY = "better-me:stage3d-theme:v2";

function loadStageTheme(): StageThemeId {
  try {
    const raw = window.localStorage.getItem(STAGE_THEME_STORAGE_KEY);
    if (raw === "auto" || raw === "obsidian" || raw === "porcelain" || raw === "blueprint") return raw;
  } catch {
    // ignore storage errors
  }
  return "auto";
}

function splitTraitPrefix(trait: string): { label?: string; body: string } {
  const match = /^([\u4e00-\u9fa5A-Za-z0-9+/&\s]{2,12})[:：]\s*(.+)$/.exec(trait.trim());
  if (!match) return { body: trait };
  return { label: match[1]!.trim(), body: match[2]!.trim() };
}

function parseHexRgb(hex: string | undefined): [number, number, number] | null {
  if (!hex || !/^#[\da-fA-F]{6}$/.test(hex)) return null;
  const clean = hex.slice(1);
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return `#${clamp(r).toString(16).padStart(2, "0")}${clamp(g).toString(16).padStart(2, "0")}${clamp(b).toString(16).padStart(2, "0")}`;
}

function relativeLuminance(r: number, g: number, b: number): number {
  const channel = (c: number) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** Lighten dark template accents on dark surfaces while preserving the original hue. */
function adjustAccentForDark(hex: string): string {
  const rgb = parseHexRgb(hex);
  if (!rgb) return "#38bdf8";
  const lum = relativeLuminance(rgb[0], rgb[1], rgb[2]);
  if (lum >= 0.28) return hex;
  const blend = lum < 0.05 ? 0.56 : 0.36;
  return rgbToHex(
    rgb[0] + (255 - rgb[0]) * blend,
    rgb[1] + (255 - rgb[1]) * blend,
    rgb[2] + (255 - rgb[2]) * blend,
  );
}

function contrastInkForHex(hex: string): "#ffffff" | "#08121e" {
  const rgb = parseHexRgb(hex);
  if (!rgb) return "#ffffff";
  return relativeLuminance(rgb[0], rgb[1], rgb[2]) > 0.44 ? "#08121e" : "#ffffff";
}

export default function ResumeInteractiveStage3D({
  resume,
  view,
  factBase,
  onSelectAnchor,
}: ResumeInteractiveStage3DProps) {
  const isEn = resume.locale === "en";
  const reducedMotion = useReducedMotion();
  const { theme: uiTheme } = useUiPreferences();
  const [stageTheme, setStageTheme] = useState<StageThemeId>(() =>
    typeof window !== "undefined" ? loadStageTheme() : "auto",
  );
  const [heroFlipped, setHeroFlipped] = useState(false);
  const [selectedSkill, setSelectedSkill] = useState<string | null>(null);
  const [showDemoShowcase, setShowDemoShowcase] = useState(false);
  const [snapshots, setSnapshots] = useState<Record<string, PortfolioSnapshotRecord>>(() =>
    loadCustomPortfolioCovers(),
  );
  const [capturingMap, setCapturingMap] = useState<Record<string, boolean>>({});
  const [errorMap, setErrorMap] = useState<Record<string, string>>({});
  const [lightboxItem, setLightboxItem] = useState<PortfolioShowcaseItem | null>(null);
  const [exporting, setExporting] = useState(false);

  const heroObjectRef = useRef<HTMLDivElement>(null);
  const heroRafRef = useRef<number | null>(null);
  const heroTilt = useRef({ curRx: 0, curRy: 0, tgtRx: 0, tgtRy: 0, gx: 78, gy: 18, dirty: false, px: 0, py: 0 });

  // Derive active polarity, accent color, and heading typography from BetterMe UI theme + active resume template/theme
  const effectivePolarity: "light" | "dark" =
    stageTheme === "auto"
      ? uiTheme === "dark"
        ? "dark"
        : "light"
      : stageTheme === "porcelain"
        ? "light"
        : "dark";

  const resolvedVisualTheme =
    stageTheme === "auto" ? (effectivePolarity === "dark" ? "auto-dark" : "auto-light") : stageTheme;

  const stageThemeVars = useMemo(() => {
    if (stageTheme !== "auto") return undefined;
    const resolvedTheme = resume.themeId ? resolveResumeTheme(resume) : null;
    const templateDef = getResumeTemplate(resolveResumeTemplate(resume.templateId));
    const layoutAccent = resume.layout?.accentColor?.toLowerCase();
    const isCustomLayoutAccent = Boolean(layoutAccent && layoutAccent !== DEFAULT_RESUME_LAYOUT.accentColor.toLowerCase());
    const rawAccent =
      resolvedTheme?.tokens.colors.accent ??
      (isCustomLayoutAccent ? layoutAccent : undefined) ??
      templateDef.recommended.accentColor ??
      layoutAccent ??
      "#0f766e";
    const accentColor = effectivePolarity === "dark" ? adjustAccentForDark(rawAccent) : rawAccent;
    const accentInk = contrastInkForHex(accentColor);
    const layoutFont = resume.layout?.fontFamily;
    const isCustomLayoutFont = Boolean(layoutFont && layoutFont !== DEFAULT_RESUME_LAYOUT.fontFamily);
    const fontKey =
      resolvedTheme?.tokens.typography.headingFamily ??
      (isCustomLayoutFont ? layoutFont : undefined) ??
      templateDef.recommended.fontFamily ??
      layoutFont ??
      "sans";
    const headingFont =
      fontKey === "serif"
        ? 'Georgia, "Songti SC", "Noto Serif SC", serif'
        : fontKey === "mono"
          ? 'ui-monospace, "SF Mono", Menlo, Consolas, monospace'
          : "inherit";
    const paperTint =
      effectivePolarity === "light" && resolvedTheme?.tokens.colors.paper
        ? resolvedTheme.tokens.colors.paper
        : undefined;
    return {
      "--s3-accent": accentColor,
      "--s3-accent-2":
        effectivePolarity === "dark"
          ? `color-mix(in srgb, ${accentColor} 76%, #6ee7b7)`
          : `color-mix(in srgb, ${accentColor} 78%, #0284c7)`,
      "--s3-accent-soft":
        effectivePolarity === "dark"
          ? `color-mix(in srgb, ${accentColor} 18%, transparent)`
          : `color-mix(in srgb, ${accentColor} 11%, transparent)`,
      "--s3-accent-ink": accentInk,
      "--s3-heading-font": headingFont,
      ...(paperTint ? { "--s3-paper-tint": paperTint } : {}),
    } as CSSProperties;
  }, [stageTheme, resume, effectivePolarity]);

  const clearHeroTilt = useCallback(() => {
    if (heroRafRef.current !== null) {
      cancelAnimationFrame(heroRafRef.current);
      heroRafRef.current = null;
    }
    const s = heroTilt.current;
    s.curRx = 0;
    s.curRy = 0;
    s.tgtRx = 0;
    s.tgtRy = 0;
    s.dirty = false;
    const node = heroObjectRef.current;
    if (node) {
      node.removeAttribute("data-tilting");
      node.style.removeProperty("--h3-rx");
      node.style.removeProperty("--h3-ry");
      node.style.removeProperty("--h3-gx");
      node.style.removeProperty("--h3-gy");
    }
  }, []);

  useEffect(() => {
    if (reducedMotion || heroFlipped) clearHeroTilt();
  }, [reducedMotion, heroFlipped, clearHeroTilt]);

  useEffect(() => clearHeroTilt, [clearHeroTilt]);

  const stepHeroTilt = useCallback(() => {
    heroRafRef.current = null;
    const node = heroObjectRef.current;
    if (!node) return;
    const s = heroTilt.current;
    if (s.dirty) {
      s.dirty = false;
      const rect = node.getBoundingClientRect();
      const nx = Math.max(0, Math.min(1, (s.px - rect.left) / Math.max(1, rect.width)));
      const ny = Math.max(0, Math.min(1, (s.py - rect.top) / Math.max(1, rect.height)));
      s.tgtRx = (0.5 - ny) * 8;
      s.tgtRy = (nx - 0.5) * 8;
      s.gx = nx * 100;
      s.gy = ny * 100;
    }
    s.curRx += (s.tgtRx - s.curRx) * 0.2;
    s.curRy += (s.tgtRy - s.curRy) * 0.2;
    if (Math.abs(s.tgtRx - s.curRx) < 0.04 && Math.abs(s.tgtRy - s.curRy) < 0.04) {
      s.curRx = s.tgtRx;
      s.curRy = s.tgtRy;
    }
    node.setAttribute("data-tilting", "true");
    node.style.setProperty("--h3-rx", `${s.curRx.toFixed(2)}deg`);
    node.style.setProperty("--h3-ry", `${s.curRy.toFixed(2)}deg`);
    node.style.setProperty("--h3-gx", `${s.gx.toFixed(1)}%`);
    node.style.setProperty("--h3-gy", `${s.gy.toFixed(1)}%`);
    if (Math.abs(s.tgtRx - s.curRx) >= 0.04 || Math.abs(s.tgtRy - s.curRy) >= 0.04) {
      heroRafRef.current = requestAnimationFrame(stepHeroTilt);
    }
  }, []);

  const handleHeroPointerMove = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (reducedMotion || heroFlipped || event.pointerType === "touch") return;
      heroTilt.current.px = event.clientX;
      heroTilt.current.py = event.clientY;
      heroTilt.current.dirty = true;
      if (heroRafRef.current === null && typeof requestAnimationFrame === "function") {
        heroRafRef.current = requestAnimationFrame(stepHeroTilt);
      }
    },
    [reducedMotion, heroFlipped, stepHeroTilt],
  );

  const changeStageTheme = (next: StageThemeId) => {
    setStageTheme(next);
    try {
      window.localStorage.setItem(STAGE_THEME_STORAGE_KEY, next);
    } catch {
      // ignore storage errors
    }
  };

  const realShowcaseItems = useMemo(() => extractPortfolioShowcaseItems(resume), [resume]);
  const showcaseItems = useMemo(
    () => (realShowcaseItems.length > 0 ? realShowcaseItems : showDemoShowcase ? getDemoShowcaseItems(resume.locale) : []),
    [realShowcaseItems, showDemoShowcase, resume.locale],
  );

  const skillEntries = useMemo(() => {
    const map = new Map<string, { name: string; expCount: number; claimCount: number }>();
    const touch = (raw: string, expId?: string, claimsCount = 0) => {
      const name = raw.trim();
      if (!name) return;
      const key = name.toLowerCase();
      const prev = map.get(key) ?? { name, expCount: 0, claimCount: 0 };
      if (expId) prev.expCount += 1;
      prev.claimCount += claimsCount;
      map.set(key, prev);
    };
    for (const s of resume.skills ?? []) touch(s);
    for (const exp of resume.experiences) {
      const seenInExp = new Set<string>();
      for (const tech of exp.techStack) {
        const key = tech.trim().toLowerCase();
        if (!key || seenInExp.has(key)) continue;
        seenInExp.add(key);
        touch(tech, exp.id, exp.claims.length);
      }
    }
    return [...map.values()].slice(0, 24);
  }, [resume.skills, resume.experiences]);

  const filteredExperiences = useMemo(() => {
    if (!selectedSkill) return resume.experiences;
    const needle = selectedSkill.trim().toLowerCase();
    return resume.experiences.filter((exp) => {
      if (exp.techStack.some((t) => t.toLowerCase().includes(needle))) return true;
      return exp.claims.some((c) => c.text.toLowerCase().includes(needle));
    });
  }, [resume.experiences, selectedSkill]);

  const safeAvatarUrl = useMemo(() => safeImageSrc(resume.profile.avatarUrl), [resume.profile.avatarUrl]);
  const safeProfileLinks = useMemo(
    () =>
      resume.profile.links.flatMap((link) => {
        const href = safeHref(link.url, { allowMailtoTel: true });
        return href ? [{ label: link.label || href, href }] : [];
      }),
    [resume.profile.links],
  );

  const verifiedMetricCount = useMemo(
    () => resume.experiences.reduce((sum, exp) => sum + exp.claims.filter((c) => c.metric?.confirmed).length, 0),
    [resume.experiences],
  );

  const handleCapture = useCallback(
    async (item: PortfolioShowcaseItem, forceRefresh = false) => {
      const key = portfolioSnapshotKey(item.url);
      setCapturingMap((prev) => ({ ...prev, [key]: true }));
      setErrorMap((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      try {
        const response = await fetch("/api/portfolio-preview/capture", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: item.url, forceRefresh }),
        });
        const data = (await response.json()) as {
          ok?: boolean;
          imageDataUrl?: string;
          title?: string;
          description?: string;
          themeColor?: string;
          width?: number;
          height?: number;
          capturedAt?: string;
          message?: string;
        };
        if (!response.ok || !data.ok || !data.imageDataUrl) {
          setErrorMap((prev) => ({
            ...prev,
            [key]: data.message || (isEn ? "Capture unavailable; try cover upload." : "快照采集失败，可尝试上传本地 4K 封面。"),
          }));
          return;
        }
        const record: PortfolioSnapshotRecord = {
          dataUrl: data.imageDataUrl,
          title: data.title,
          description: data.description,
          themeColor: data.themeColor,
          width: data.width,
          height: data.height,
          capturedAt: data.capturedAt,
          source: "capture",
        };
        setSnapshots((prev) => ({ ...prev, [key]: record }));
        persistCustomPortfolioCover(item.url, record);
      } catch {
        setErrorMap((prev) => ({
          ...prev,
          [key]: isEn
            ? "Local HD capture endpoint unavailable. Upload a 4K cover or open the live link."
            : "当前环境未连接本机超高清采集服务，可上传 4K 封面图或直接打开原站。",
        }));
      } finally {
        setCapturingMap((prev) => ({ ...prev, [key]: false }));
      }
    },
    [isEn],
  );

  const handleBatchCapture = useCallback(async () => {
    const targets = showcaseItems.filter((item) => !getSnapshotForUrl(snapshots, item.url) && !item.isDemo);
    for (const item of targets.slice(0, 4)) {
      await handleCapture(item, false);
    }
  }, [showcaseItems, snapshots, handleCapture]);

  const handleUploadCover = useCallback((item: PortfolioShowcaseItem, record: PortfolioSnapshotRecord) => {
    const key = portfolioSnapshotKey(item.url);
    setSnapshots((prev) => ({ ...prev, [key]: record }));
    setErrorMap((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    persistCustomPortfolioCover(item.url, record);
  }, []);

  const handleClearCover = useCallback((item: PortfolioShowcaseItem) => {
    const key = portfolioSnapshotKey(item.url);
    setSnapshots((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    removeCustomPortfolioCover(item.url);
  }, []);

  const handleExportHtml = useCallback(async () => {
    if (!factBase || !view || exporting) return;
    setExporting(true);
    try {
      const { exportInteractivePortfolioHtml } = await import("../lib/interactive-portfolio-export");
      const exportTheme: "obsidian" | "porcelain" | "blueprint" =
        effectivePolarity === "light" ? "porcelain" : stageTheme === "blueprint" ? "blueprint" : "obsidian";
      const html = exportInteractivePortfolioHtml({
        factBase,
        view,
        locale: resume.locale,
        includeContact: false,
        stageTheme: exportTheme,
        snapshots,
      });
      const blob = new Blob([html], { type: "text/html;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${resume.profile.displayName || "better-me"}-3d-portfolio-${new Date().toISOString().slice(0, 10)}.html`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } finally {
      setExporting(false);
    }
  }, [factBase, view, exporting, resume.locale, resume.profile.displayName, effectivePolarity, stageTheme, snapshots]);

  const uncapturedRealCount = realShowcaseItems.filter((item) => !getSnapshotForUrl(snapshots, item.url)).length;
  const activeTemplateName = getResumeTemplate(resolveResumeTemplate(resume.templateId))[isEn ? "en" : "name"];
  const templateDisplayName = typeof activeTemplateName === "string" ? activeTemplateName : activeTemplateName.name;

  return (
    <div
      className="bm-stage3d"
      data-stage-theme={resolvedVisualTheme}
      data-appearance={effectivePolarity}
      data-reduce-motion={reducedMotion ? "true" : "false"}
      style={stageThemeVars}
      role="region"
      aria-label={isEn ? "3D interactive resume showcase" : "3D 交互简历展台"}
    >
      <div className="bm-stage3d-inner">
        {/* Control Strip */}
        <div className="bm-stage3d-bar">
          <div className="bm-stage3d-brand">
            <span className="bm-stage3d-brand-dot" aria-hidden="true" />
            <span>
              {stageTheme === "auto"
                ? isEn
                  ? `Spatial 3D · ${templateDisplayName}`
                  : `空间 3D · 跟随「${templateDisplayName}」`
                : isEn
                  ? "Spatial 3D Resume"
                  : "空间 3D 交互展台"}
            </span>
          </div>
          <div className="bm-stage3d-controls">
            <div className="bm-stage3d-themes" role="group" aria-label={isEn ? "Stage theme" : "展台材质主题"}>
              <button
                type="button"
                className="bm-stage3d-theme-btn"
                aria-pressed={stageTheme === "auto"}
                onClick={() => changeStageTheme("auto")}
              >
                <span
                  className="bm-stage3d-swatch"
                  style={{
                    background:
                      effectivePolarity === "dark"
                        ? "linear-gradient(135deg, #0f172a 45%, var(--s3-accent) 100%)"
                        : "linear-gradient(135deg, #ffffff 45%, var(--s3-accent) 100%)",
                  }}
                  aria-hidden="true"
                />
                {isEn ? "Auto" : "跟随主题"}
              </button>
              <button
                type="button"
                className="bm-stage3d-theme-btn"
                aria-pressed={stageTheme === "porcelain"}
                onClick={() => changeStageTheme("porcelain")}
              >
                <span className="bm-stage3d-swatch" style={{ background: "#f8fafc" }} aria-hidden="true" />
                {isEn ? "Light" : "浅色画廊"}
              </button>
              <button
                type="button"
                className="bm-stage3d-theme-btn"
                aria-pressed={stageTheme === "obsidian"}
                onClick={() => changeStageTheme("obsidian")}
              >
                <span className="bm-stage3d-swatch" style={{ background: "#0b1120" }} aria-hidden="true" />
                {isEn ? "Obsidian" : "黑曜深色"}
              </button>
              <button
                type="button"
                className="bm-stage3d-theme-btn"
                aria-pressed={stageTheme === "blueprint"}
                onClick={() => changeStageTheme("blueprint")}
              >
                <span className="bm-stage3d-swatch" style={{ background: "#0c2d52" }} aria-hidden="true" />
                {isEn ? "Blueprint" : "精密蓝图"}
              </button>
            </div>
            {factBase && view && (
              <button
                type="button"
                className="bm-stage3d-btn is-primary"
                disabled={exporting}
                onClick={() => {
                  void handleExportHtml();
                }}
              >
                <Download size={12} aria-hidden="true" />
                <span>{exporting ? (isEn ? "Exporting…" : "导出中…") : isEn ? "Export 3D HTML" : "导出 3D 网页简历"}</span>
              </button>
            )}
          </div>
        </div>

        {/* 1. 3D Spatial Hero Identity Card */}
        <section
          className="bm-hero3d-scene"
          onPointerMove={handleHeroPointerMove}
          onPointerLeave={clearHeroTilt}
          aria-label={isEn ? "Interactive identity card" : "3D 空间个人名片"}
        >
          <div ref={heroObjectRef} className={`bm-hero3d-object${heroFlipped ? " is-flipped" : ""}`}>
            <div className="bm-hero3d-face" aria-hidden={heroFlipped} inert={heroFlipped}>
              <div className="bm-hero3d-top">
                <div className="bm-hero3d-identity">
                  {safeAvatarUrl && (
                    <img className="bm-hero3d-avatar" src={safeAvatarUrl} alt={resume.profile.displayName} />
                  )}
                  <div style={{ minWidth: 0 }}>
                    <h2 className="bm-hero3d-name">{resume.profile.displayName}</h2>
                    {resume.profile.headline && <p className="bm-hero3d-headline">{resume.profile.headline}</p>}
                  </div>
                </div>
                <div className="bm-hero3d-aside">
                  <div className="bm-hero3d-stats">
                    <div className="bm-hero3d-stat">
                      <strong>{resume.experiences.length}</strong>
                      <span>{isEn ? "Roles" : "段经历"}</span>
                    </div>
                    <div className="bm-hero3d-stat">
                      <strong>{verifiedMetricCount}</strong>
                      <span>{isEn ? "Metrics" : "已核实指标"}</span>
                    </div>
                    <div className="bm-hero3d-stat">
                      <strong>{realShowcaseItems.length}</strong>
                      <span>{isEn ? "Links" : "作品链接"}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="bm-stage3d-btn"
                    onClick={() => setHeroFlipped(true)}
                    aria-pressed={heroFlipped}
                  >
                    <RotateCw size={11} aria-hidden="true" />
                    <span>{isEn ? "Flip Card" : "180° 翻转名片"}</span>
                  </button>
                </div>
              </div>

              {resume.profile.targetRoles.length > 0 && (
                <div className="bm-hero3d-roles">
                  <span className="bm-hero3d-role-label">
                    <Target size={11} style={{ verticalAlign: "-1px", marginRight: 4 }} aria-hidden="true" />
                    {isEn ? "Target" : "目标方向"}
                  </span>
                  {resume.profile.targetRoles.map((role, idx) => (
                    <span key={idx} className="bm-hero3d-role-pill">
                      {role}
                    </span>
                  ))}
                </div>
              )}

              <div className="bm-hero3d-meta">
                {resume.profile.location && (
                  <span className="bm-hero3d-meta-item">
                    <MapPin size={12} aria-hidden="true" />
                    {resume.profile.location}
                  </span>
                )}
                {resume.profile.email && (
                  <span className="bm-hero3d-meta-item">
                    <Mail size={12} aria-hidden="true" />
                    {resume.profile.email}
                  </span>
                )}
                {resume.profile.phone && (
                  <span className="bm-hero3d-meta-item">
                    <Phone size={12} aria-hidden="true" />
                    {resume.profile.phone}
                  </span>
                )}
                {safeProfileLinks.map((link) => (
                  <a
                    key={link.href}
                    className="bm-hero3d-link-pill"
                    href={link.href}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <ExternalLink size={10} aria-hidden="true" />
                    <span>{link.label}</span>
                  </a>
                ))}
              </div>
            </div>

            {/* Back Face */}
            <div className="bm-hero3d-face bm-hero3d-back" aria-hidden={!heroFlipped} inert={!heroFlipped}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                <div>
                  <div className="bm-hero3d-role-label">{isEn ? "Quick Dossier" : "快速档案背面"}</div>
                  <h3 style={{ margin: "4px 0 0", fontSize: 18, fontWeight: 760, color: "var(--s3-text)", fontFamily: "var(--s3-heading-font, inherit)" }}>
                    {resume.profile.displayName}
                  </h3>
                </div>
                <button
                  type="button"
                  className="bm-stage3d-btn"
                  onClick={() => setHeroFlipped(false)}
                >
                  <RotateCw size={11} aria-hidden="true" />
                  <span>{isEn ? "Front" : "返回正面"}</span>
                </button>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 10 }}>
                <div className="bm-s3-trait-card">
                  <span className="bm-s3-trait-label">{isEn ? "Target" : "求职定位"}</span>
                  {resume.profile.targetRoles.join(" / ") || resume.profile.headline || "—"}
                </div>
                <div className="bm-s3-trait-card">
                  <span className="bm-s3-trait-label">{isEn ? "Education" : "教育背景"}</span>
                  {resume.profile.education || "—"}
                </div>
                <div className="bm-s3-trait-card">
                  <span className="bm-s3-trait-label">{isEn ? "Portfolio" : "作品网站"}</span>
                  {realShowcaseItems.length > 0
                    ? `${realShowcaseItems.length} ${isEn ? "linked sites" : "个可超高清预览站点"}`
                    : isEn
                      ? "No public URLs added yet"
                      : "尚未添加作品或项目链接"}
                </div>
              </div>
              {onSelectAnchor && (
                <div style={{ display: "flex", justifyContent: "flex-end" }}>
                  <button
                    type="button"
                    className="bm-stage3d-btn"
                    onClick={() => onSelectAnchor("profile:links")}
                  >
                    <Pencil size={11} aria-hidden="true" />
                    <span>{isEn ? "Edit Profile & Links" : "编辑个人信息与作品链接"}</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* 2. Ultra-HD Portfolio & Project Website Showcase */}
        <section className="bm-s3-section" aria-label={isEn ? "Portfolio website showcase" : "作品集与网站超高清展台"}>
          <div className="bm-s3-section-head">
            <div>
              <h3 className="bm-s3-section-title">
                <Globe size={15} aria-hidden="true" style={{ color: "var(--s3-accent)" }} />
                <span>{isEn ? "Ultra-HD Portfolio & Live Sites" : "作品集与项目网站 · 超高清展台"}</span>
              </h3>
              <span className="bm-s3-section-sub">
                {isEn
                  ? "2× Retina 2880×1800 snapshots, live scaled preview, local 4K cover upload & fullscreen zoom"
                  : "支持 2880×1800 Retina 2× 快照采集、本地 4K 封面上传与全屏灯箱放大"}
              </span>
            </div>
            {realShowcaseItems.length > 0 && uncapturedRealCount > 0 && (
              <button
                type="button"
                className="bm-stage3d-btn is-primary"
                onClick={() => {
                  void handleBatchCapture();
                }}
              >
                <Camera size={12} aria-hidden="true" />
                <span>
                  {isEn
                    ? `Capture All (${uncapturedRealCount})`
                    : `批量采集 2× 快照 (${uncapturedRealCount})`}
                </span>
              </button>
            )}
          </div>

          {showcaseItems.length === 0 ? (
            <div className="bm-pf-empty">
              <Sparkles size={22} aria-hidden="true" style={{ color: "var(--s3-accent)" }} />
              <strong>
                {isEn ? "No portfolio or project links yet" : "尚未检测到作品集或项目网站链接"}
              </strong>
              <p>
                {isEn
                  ? "Add GitHub repos, Figma prototypes, or live website URLs in Profile Links or Experience URLs to showcase them as Ultra-HD interactive browser cards."
                  : "在「个人信息 → 链接」或「经历 / 项目 → 项目链接」中填入 GitHub、Figma、个人官网或在线 Demo 地址后，这里会自动生成带 2× 超高清快照与灯箱放大的 3D 展示窗。"}
              </p>
              <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", gap: 8, marginTop: 4 }}>
                {onSelectAnchor && (
                  <button
                    type="button"
                    className="bm-stage3d-btn is-primary"
                    onClick={() => onSelectAnchor("profile:links")}
                  >
                    <Plus size={12} aria-hidden="true" />
                    <span>{isEn ? "Add Portfolio Links" : "去添加作品 / 网站链接"}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="bm-stage3d-btn"
                  onClick={() => setShowDemoShowcase(true)}
                >
                  <Globe size={12} aria-hidden="true" />
                  <span>{isEn ? "Preview Sample Gallery" : "体验示例展台（仅演示）"}</span>
                </button>
              </div>
            </div>
          ) : (
            <>
              {realShowcaseItems.length === 0 && showDemoShowcase && (
                <div className="bm-pf-demo-banner">
                  <span>
                    {isEn
                      ? "Sample gallery preview — never saved to your resume facts."
                      : "当前为示例展台效果演示 · 不会写入你的简历事实库。"}
                  </span>
                  <button type="button" className="bm-stage3d-btn" onClick={() => setShowDemoShowcase(false)}>
                    {isEn ? "Exit Demo" : "关闭示例"}
                  </button>
                </div>
              )}
              <div className={`bm-pf-grid${showcaseItems.length === 1 ? " is-single" : ""}`}>
                {showcaseItems.map((item) => {
                  const key = portfolioSnapshotKey(item.url);
                  return (
                    <PortfolioShowcaseCard3D
                      key={item.id}
                      item={item}
                      snapshot={getSnapshotForUrl(snapshots, item.url)}
                      locale={resume.locale}
                      capturing={Boolean(capturingMap[key])}
                      errorMessage={errorMap[key]}
                      onCapture={(target, force) => {
                        void handleCapture(target, force);
                      }}
                      onUploadCover={handleUploadCover}
                      onClearCover={handleClearCover}
                      onOpenLightbox={(target) => setLightboxItem(target)}
                    />
                  );
                })}
              </div>
            </>
          )}
        </section>

        {/* 3. Core Competencies & Interactive 3D Skill Keycaps */}
        {(resume.profile.traits.length > 0 || skillEntries.length > 0) && (
          <section className="bm-s3-section" aria-label={isEn ? "Core competencies and interactive skills" : "核心优势与交互技能矩阵"}>
            {resume.profile.traits.length > 0 && (
              <>
                <div className="bm-s3-section-head">
                  <h3 className="bm-s3-section-title">
                    <Sparkles size={15} aria-hidden="true" style={{ color: "var(--s3-accent)" }} />
                    <span>{isEn ? "Key Competencies" : "核心优势与专长"}</span>
                  </h3>
                  <span className="bm-s3-section-sub">
                    {isEn ? "Full-width structured view · zero cramped columns" : "全宽结构化卡片视图 · 告别传统窄栏拥挤"}
                  </span>
                </div>
                <div className="bm-s3-traits-grid" style={{ marginBottom: skillEntries.length > 0 ? 18 : 0 }}>
                  {resume.profile.traits.map((trait, idx) => {
                    const parsed = splitTraitPrefix(trait);
                    return (
                      <div key={idx} className="bm-s3-trait-card">
                        {parsed.label && <span className="bm-s3-trait-label">{parsed.label}</span>}
                        <span>{parsed.body}</span>
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            {skillEntries.length > 0 && (
              <>
                <div className="bm-s3-section-head">
                  <h3 className="bm-s3-section-title">
                    <Layers size={15} aria-hidden="true" style={{ color: "var(--s3-accent)" }} />
                    <span>{isEn ? "Interactive Skill Keycaps" : "立体技能键帽 · 点击联动筛选经历"}</span>
                  </h3>
                  {selectedSkill && (
                    <button
                      type="button"
                      className="bm-stage3d-btn"
                      onClick={() => setSelectedSkill(null)}
                    >
                      {isEn ? `Clear "${selectedSkill}"` : `清除筛选「${selectedSkill}」`}
                    </button>
                  )}
                </div>
                <div className="bm-s3-keycaps">
                  {skillEntries.map((skill) => {
                    const active = selectedSkill === skill.name;
                    return (
                      <button
                        key={skill.name}
                        type="button"
                        className="bm-s3-keycap"
                        aria-pressed={active}
                        onClick={() => setSelectedSkill((prev) => (prev === skill.name ? null : skill.name))}
                      >
                        <span>{skill.name}</span>
                        {skill.expCount > 0 && (
                          <small>
                            {skill.expCount}
                            {isEn ? "r" : "段"}
                          </small>
                        )}
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </section>
        )}

        {/* 4. Interactive Experience Timeline */}
        <section className="bm-s3-section" aria-label={isEn ? "Experience timeline" : "交互式经历时间线"}>
          <div className="bm-s3-section-head">
            <h3 className="bm-s3-section-title">
              <span>
                {selectedSkill
                  ? isEn
                    ? `Filtered Experience · ${selectedSkill}`
                    : `关联经历 · ${selectedSkill}`
                  : isEn
                    ? "Experience & Project Timeline"
                    : "工作与项目时间线"}
              </span>
            </h3>
            <span className="bm-s3-section-sub">
              {filteredExperiences.length} / {resume.experiences.length} {isEn ? "entries" : "段"}
            </span>
          </div>

          {filteredExperiences.length === 0 ? (
            <p style={{ margin: 0, fontSize: 12.5, color: "var(--s3-muted)" }}>
              {isEn ? "No matching experiences for the selected skill." : "当前筛选技能下暂无匹配经历。"}
            </p>
          ) : (
            <div className="bm-s3-timeline">
              {filteredExperiences.map((exp) => (
                <article key={exp.id} className="bm-s3-exp-card">
                  <div className="bm-s3-exp-head">
                    <strong>
                      {exp.org} · {exp.title}
                      {exp.projectName &&
                      exp.projectName.trim() !== exp.title.trim() &&
                      exp.projectName.trim() !== exp.org.trim()
                        ? ` — ${exp.projectName}`
                        : ""}
                    </strong>
                    <span className="bm-s3-exp-dates">
                      {exp.start} – {exp.end ?? (isEn ? "Present" : "至今")}
                    </span>
                  </div>
                  {exp.techStack.length > 0 && (
                    <div className="bm-pf-tags" style={{ marginTop: 8 }}>
                      {exp.techStack.map((tech) => (
                        <button
                          key={tech}
                          type="button"
                          className="bm-pf-tag"
                          style={{
                            cursor: "pointer",
                            borderColor: selectedSkill === tech ? "var(--s3-accent)" : undefined,
                            color: selectedSkill === tech ? "var(--s3-accent)" : undefined,
                          }}
                          onClick={() => setSelectedSkill((prev) => (prev === tech ? null : tech))}
                        >
                          {tech}
                        </button>
                      ))}
                    </div>
                  )}
                  {exp.claims.length > 0 && (
                    <ul className="bm-s3-exp-claims">
                      {exp.claims.map((claim) => (
                        <li key={claim.id}>
                          {claim.text}
                          {claim.metric?.confirmed && (
                            <span className="bm-s3-metric-pill">
                              {claim.metric.value}
                              {claim.metric.unit}
                              {claim.metric.baseline ? ` (${claim.metric.baseline})` : ""}
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </article>
              ))}
            </div>
          )}
        </section>
      </div>

      {lightboxItem && (
        <PortfolioLightboxModal
          item={lightboxItem}
          snapshot={getSnapshotForUrl(snapshots, lightboxItem.url)}
          locale={resume.locale}
          appearance={effectivePolarity}
          capturing={Boolean(capturingMap[portfolioSnapshotKey(lightboxItem.url)])}
          onCapture={(target, force) => {
            void handleCapture(target, force);
          }}
          onClose={() => setLightboxItem(null)}
        />
      )}
    </div>
  );
}
