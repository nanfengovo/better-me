import { projectResume, type FactBase, type Locale, type ResumeView } from "@better-me/core";
import { buildSkillEvidenceGraph } from "./skill-evidence-graph";
import { extractPortfolioShowcaseItems, getSnapshotForUrl, type PortfolioSnapshotRecord } from "./portfolio-links";

export interface InteractivePortfolioExportOptions {
  factBase: FactBase;
  view: ResumeView;
  locale?: Locale;
  /** Redact direct phone/email by default for safer public sharing. */
  includeContact?: boolean;
  /** Initial visual theme for the 3D interactive showcase. */
  stageTheme?: "obsidian" | "porcelain" | "blueprint";
  /** Optional captured/uploaded HD raster cover snapshots keyed by URL. */
  snapshots?: Record<string, PortfolioSnapshotRecord>;
}

const SAFE_RASTER_SNAPSHOT_RE = /^data:image\/(?:png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=\s]+$/i;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safePortfolioHref(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "mailto:") {
      return parsed.href;
    }
  } catch {
    // Reject malformed or dangerous schemes (javascript:, data:, vbscript:)
  }
  return null;
}

function safeSnapshotDataUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return SAFE_RASTER_SNAPSHOT_RE.test(trimmed) ? trimmed : null;
}

function safeJsonForScript(payload: unknown): string {
  return JSON.stringify(payload).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
}

function splitTraitPrefix(trait: string): { label?: string; body: string } {
  const match = /^([\u4e00-\u9fa5A-Za-z0-9+/&\s]{2,12})[:：]\s*(.+)$/.exec(trait.trim());
  if (!match) return { body: trait };
  return { label: match[1]!.trim(), body: match[2]!.trim() };
}

/**
 * Export a 100% self-contained, zero-CDN, zero-tracker single-file HTML 3D interactive
 * portfolio combining a spatial glass hero card, compact target-role strip, prose-aware
 * competency grid, tactile skill keycaps, Ultra-HD portfolio website showcase cards,
 * and a print-ready Classic CV mode — backed exclusively by verified FactBase data.
 */
export function exportInteractivePortfolioHtml({
  factBase,
  view,
  locale: explicitLocale,
  includeContact = false,
  stageTheme = "porcelain",
  snapshots = {},
}: InteractivePortfolioExportOptions): string {
  const locale = explicitLocale ?? view.locale ?? "zh";
  const isEn = locale === "en";
  const projected = projectResume(factBase, { ...view, locale });
  const graph = buildSkillEvidenceGraph(factBase, { ...view, locale }, locale);

  const visibleTimeline = graph.timeline
    .filter((exp) => exp.includedInResume)
    .map((exp) => ({
      ...exp,
      claims: exp.claims
        .filter((c) => c.includedInResume)
        .map((c) => ({
          claimId: c.claimId,
          text: c.text,
          verifiedMetric: c.metric?.confirmed
            ? `${c.metric.value}${c.metric.unit}${c.metric.baseline ? ` (${c.metric.baseline})` : ""}`
            : undefined,
        })),
    }));

  const visibleSkills = graph.skills
    .map((s) => ({
      id: s.id,
      name: s.name,
      experienceIds: s.experiences.filter((e) => e.includedInResume).map((e) => e.experienceId),
      claimCount: s.experiences
        .filter((e) => e.includedInResume)
        .reduce((sum, e) => sum + e.claims.filter((c) => c.includedInResume).length, 0),
      verifiedMetricCount: s.experiences
        .filter((e) => e.includedInResume)
        .reduce((sum, e) => sum + e.claims.filter((c) => c.includedInResume && c.metric?.confirmed).length, 0),
    }))
    .filter((s) => s.experienceIds.length > 0);

  const contactBits = [
    projected.profile.location,
    projected.profile.education,
    ...(includeContact ? [projected.profile.email, projected.profile.phone] : []),
  ].filter(Boolean) as string[];

  const showcase = extractPortfolioShowcaseItems(projected).map((item) => {
    const snap = getSnapshotForUrl(snapshots, item.url);
    const safeSnap = safeSnapshotDataUrl(snap?.dataUrl);
    return {
      id: item.id,
      url: item.url,
      hostname: item.hostname,
      displayPath: item.displayPath,
      title: snap?.title && item.source === "profile" ? snap.title : item.title,
      subtitle: item.subtitle,
      platform: item.platform,
      techStack: item.techStack,
      highlights: item.highlights,
      snapshotDataUrl: safeSnap ?? undefined,
      snapshotWidth: safeSnap ? snap?.width : undefined,
      snapshotHeight: safeSnap ? snap?.height : undefined,
    };
  });

  const payload = {
    locale,
    name: projected.profile.displayName || (isEn ? "Career Portfolio" : "个人职业档案"),
    headline: projected.profile.headline || "",
    targetRoles: projected.profile.targetRoles,
    traits: projected.profile.traits.map(splitTraitPrefix),
    contacts: contactBits,
    links: projected.profile.links.flatMap((l) => {
      const href = safePortfolioHref(l.url);
      return href ? [{ label: l.label, url: href }] : [];
    }),
    showcase,
    skills: visibleSkills,
    experiences: visibleTimeline,
  };

  const initialThemeAttr = stageTheme === "porcelain" ? "light" : stageTheme === "blueprint" ? "blueprint" : "dark";
  const title = `${payload.name} · ${isEn ? "3D Interactive Career Portfolio" : "3D 交互式职业档案"}`;

  return `<!doctype html>
<html lang="${isEn ? "en" : "zh-CN"}" data-theme="${initialThemeAttr}" data-motion="full">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
  :root {
    --bg: #f3f5f8; --surface: rgba(255,255,255,0.88); --surface-strong: #ffffff; --surface-soft: rgba(15,23,42,0.045); --border: rgba(15,23,42,0.11);
    --text: #111827; --text-2: #334155; --muted: #64748b; --accent: #0f766e; --accent-2: #2563eb; --accent-soft: rgba(15,118,110,0.1); --accent-ink: #ffffff;
    --shadow: 0 22px 50px -24px rgba(15,23,42,0.18), 0 4px 12px -4px rgba(15,23,42,0.06);
    --grid-line: rgba(15,23,42,0.032);
    --font-sans: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Segoe UI", sans-serif;
    --font-serif: Georgia, "Songti SC", "Noto Serif SC", serif;
    --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  }
  html[data-theme="dark"] {
    --bg: #07090e; --surface: rgba(17,22,32,0.84); --surface-strong: #131823; --surface-soft: rgba(255,255,255,0.055); --border: rgba(255,255,255,0.12);
    --text: #f3f6fb; --text-2: #cbd5e1; --muted: #8b9bb4; --accent: #38bdf8; --accent-2: #34d399; --accent-soft: rgba(56,189,248,0.14); --accent-ink: #062133;
    --shadow: 0 24px 60px -24px rgba(0,0,0,0.82);
    --grid-line: rgba(148,163,184,0.055);
  }
  html[data-theme="blueprint"] {
    --bg: #08182b; --surface: rgba(10,31,56,0.84); --surface-strong: #0c2542; --surface-soft: rgba(147,197,253,0.08); --border: rgba(147,197,253,0.24);
    --text: #eaf4ff; --text-2: #bfd9f6; --muted: #7fa7d4; --accent: #7dd3fc; --accent-2: #a5f3fc; --accent-soft: rgba(125,211,252,0.14); --accent-ink: #06213b;
    --shadow: 0 24px 60px -24px rgba(0,8,22,0.85);
    --grid-line: rgba(125,211,252,0.085);
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; color: var(--text); font-family: var(--font-sans); line-height: 1.6;
    background:
      radial-gradient(640px 360px at 12% 0%, color-mix(in srgb, var(--accent) 16%, transparent), transparent 72%),
      radial-gradient(560px 320px at 88% 8%, color-mix(in srgb, var(--accent-2) 13%, transparent), transparent 70%),
      linear-gradient(to right, var(--grid-line) 1px, transparent 1px),
      linear-gradient(to bottom, var(--grid-line) 1px, transparent 1px),
      var(--bg);
    background-size: auto, auto, 32px 32px, 32px 32px, auto;
  }
  .nav { position: sticky; top: 0; z-index: 20; border-bottom: 1px solid var(--border); background: color-mix(in srgb, var(--bg) 82%, transparent); backdrop-filter: blur(18px); }
  .nav-inner { max-width: 1080px; margin: 0 auto; padding: 11px 20px; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; }
  .brand { font-weight: 800; font-size: 15px; letter-spacing: -0.02em; }
  .controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .seg { display: inline-flex; padding: 3px; border-radius: 10px; background: var(--surface-soft); border: 1px solid var(--border); gap: 2px; }
  .seg button, .btn { border: 0; border-radius: 7px; padding: 6px 11px; font-size: 12px; font-weight: 600; cursor: pointer; background: transparent; color: var(--text-2); transition: background-color 140ms ease, color 140ms ease, transform 110ms ease; }
  .seg button:active, .btn:active { transform: scale(0.97); }
  .seg button[aria-pressed="true"] { background: var(--surface-strong); color: var(--text); box-shadow: 0 1px 4px rgba(0,0,0,0.1); }
  .btn { border: 1px solid var(--border); background: var(--surface-strong); color: var(--text); }
  .btn.primary { background: linear-gradient(135deg, var(--accent), var(--accent-2)); color: var(--accent-ink); border-color: transparent; }
  .wrap { max-width: 1080px; margin: 0 auto; padding: 26px 20px 64px; display: flex; flex-direction: column; gap: 20px; }
  .hero-scene { perspective: 1400px; }
  .hero-card {
    border-radius: 22px; padding: 26px 28px; background: var(--surface); border: 1px solid var(--border); box-shadow: var(--shadow);
    backdrop-filter: blur(24px); transform-style: preserve-3d; transition: transform 320ms cubic-bezier(0.23,1,0.32,1);
    transform: rotateX(var(--rx, 0deg)) rotateY(var(--ry, 0deg));
  }
  .hero-card h1 { margin: 0 0 6px; font-size: clamp(28px, 4vw, 38px); letter-spacing: -0.03em; line-height: 1.12; }
  .hero-card p { margin: 0 0 12px; max-width: 68ch; color: var(--text-2); font-size: 14.5px; }
  .roles { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; margin: 10px 0 14px; }
  .role-label { font-size: 10.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; color: var(--muted); }
  .role-pill { padding: 4px 11px; border-radius: 999px; background: var(--accent-soft); border: 1px solid color-mix(in srgb, var(--accent) 42%, transparent); color: var(--accent); font-size: 12px; font-weight: 700; }
  .meta-row { display: flex; flex-wrap: wrap; gap: 8px 16px; padding-top: 12px; border-top: 1px solid var(--border); font-size: 12.5px; color: var(--muted); }
  .meta-row a { color: var(--accent); text-decoration: none; font-weight: 600; }
  .panel { border-radius: 18px; background: var(--surface); border: 1px solid var(--border); box-shadow: var(--shadow); padding: 20px; backdrop-filter: blur(20px); }
  .panel-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 14px; font-size: 12.5px; color: var(--muted); }
  .panel-head strong { color: var(--text); font-size: 14px; }
  .traits-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px; }
  .trait-card { padding: 10px 12px; border-radius: 12px; background: var(--surface-soft); border: 1px solid var(--border); font-size: 12.5px; color: var(--text-2); }
  .trait-label { display: inline-block; margin-right: 6px; padding: 1px 6px; border-radius: 5px; background: var(--accent-soft); color: var(--accent); font-size: 11px; font-weight: 700; }
  .pf-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
  .pf-card { border-radius: 16px; overflow: hidden; border: 1px solid var(--border); background: var(--surface-strong); display: flex; flex-direction: column; }
  .pf-bar { display: flex; align-items: center; gap: 8px; padding: 8px 11px; background: var(--surface-soft); border-bottom: 1px solid var(--border); font-family: var(--font-mono); font-size: 10.5px; color: var(--muted); }
  .pf-dots { display: inline-flex; gap: 4px; }
  .pf-dots span { width: 8px; height: 8px; border-radius: 999px; }
  .pf-dots span:nth-child(1) { background: #ff5f57; } .pf-dots span:nth-child(2) { background: #febc2e; } .pf-dots span:nth-child(3) { background: #28c840; }
  .pf-stage { position: relative; aspect-ratio: 16 / 10; background: linear-gradient(150deg, color-mix(in srgb, var(--accent) 18%, var(--bg)), var(--bg)); overflow: hidden; display: flex; align-items: center; justify-content: center; cursor: pointer; }
  .pf-stage img { width: 100%; height: 100%; object-fit: cover; object-position: top center; display: block; }
  .pf-body { padding: 12px 14px; display: flex; flex-direction: column; gap: 6px; }
  .pf-body a { color: var(--accent); text-decoration: none; font-size: 12px; font-weight: 600; }
  .grid { display: grid; grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.1fr); gap: 20px; align-items: start; }
  .odometer { font-family: var(--font-mono); padding: 2px 8px; border-radius: 6px; background: var(--surface-soft); color: var(--text); border: 1px solid var(--border); }
  .search { width: 100%; height: 34px; padding: 0 11px; margin-bottom: 12px; border-radius: 9px; border: 1px solid var(--border); background: var(--surface-soft); color: var(--text); font-size: 12.5px; }
  .deck { display: grid; grid-template-columns: repeat(auto-fill, minmax(112px, 1fr)); gap: 10px; }
  .keycap { display: flex; flex-direction: column; justify-content: space-between; gap: 8px; min-height: 68px; padding: 10px 11px; border-radius: 12px; border: 1px solid var(--border); background: var(--surface-strong); color: var(--text); text-align: left; cursor: pointer; box-shadow: 0 4px 0 rgba(15,23,42,0.16); transition: transform 90ms ease, box-shadow 90ms ease; }
  .keycap:hover { transform: translateY(1px); box-shadow: 0 3px 0 rgba(15,23,42,0.16); }
  .keycap[aria-pressed="true"] { transform: translateY(3px); box-shadow: 0 1px 0 var(--accent); border-color: var(--accent); background: var(--accent-soft); }
  .keycap strong { font-size: 12.5px; line-height: 1.25; }
  .keycap small { font-family: var(--font-mono); font-size: 10px; color: var(--muted); }
  .exp-card { border-radius: 12px; border: 1px solid var(--border); background: var(--surface-soft); padding: 14px 16px; margin-bottom: 12px; }
  .exp-card:last-child { margin-bottom: 0; }
  .exp-top { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
  .exp-top strong { font-size: 14px; }
  .exp-top span { font-family: var(--font-mono); font-size: 11px; color: var(--accent); }
  .claims { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: var(--text-2); }
  .metric-pill { display: inline-block; margin-left: 6px; padding: 1px 7px; border-radius: 999px; background: var(--accent-soft); color: var(--accent); font-size: 11px; font-weight: 600; font-family: var(--font-mono); }
  .cv-paper { max-width: 780px; margin: 0 auto; padding: 36px 42px; border-radius: 14px; background: var(--surface-strong); border: 1px solid var(--border); }
  .cv-section { margin-top: 22px; }
  .cv-section h2 { margin: 0 0 10px; padding-bottom: 5px; border-bottom: 1px solid var(--border); font-family: var(--font-serif); font-size: 15px; color: var(--accent); }
  .lightbox { position: fixed; inset: 0; z-index: 999; display: none; align-items: center; justify-content: center; padding: 20px; background: rgba(2,6,14,0.85); backdrop-filter: blur(14px); }
  .lightbox.is-open { display: flex; }
  .lightbox img { max-width: 96vw; max-height: 88vh; border-radius: 12px; border: 1px solid rgba(255,255,255,0.2); }
  .footer { max-width: 1080px; margin: 0 auto; padding: 16px 20px 40px; font-size: 11.5px; color: var(--muted); display: flex; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
  html[data-motion="reduced"] * { transition: none !important; transform: none !important; }
  @media (prefers-reduced-motion: reduce) { .seg button, .btn, .keycap, .hero-card { transition: none; } .hero-card { transform: none !important; } }
  @media (max-width: 820px) { .grid, .traits-grid, .pf-grid { grid-template-columns: 1fr; } .cv-paper { padding: 24px 20px; } }
  @media print { .nav, .footer, #explorer-view, .lightbox { display: none !important; } #classic-view { display: block !important; } .cv-paper { border: 0; padding: 0; box-shadow: none; } body { background: #fff; color: #111; } }
</style>
</head>
<body>
  <nav class="nav">
    <div class="nav-inner">
      <span class="brand">${escapeHtml(payload.name)}</span>
      <div class="controls">
        <div class="seg" role="group" aria-label="${isEn ? "View mode" : "视图模式"}">
          <button id="btn-explorer" type="button" aria-pressed="true">${isEn ? "3D Explorer" : "3D 探索展台"}</button>
          <button id="btn-classic" type="button" aria-pressed="false">${isEn ? "Classic CV" : "经典简历"}</button>
        </div>
        <button id="btn-motion" class="btn" type="button">${isEn ? "Reduce motion" : "减少动效"}</button>
        <button id="btn-theme" class="btn" type="button">${initialThemeAttr === "dark" ? (isEn ? "Light" : "浅色") : (isEn ? "Dark" : "深色")}</button>
        <button id="btn-print" class="btn primary" type="button">${isEn ? "Print / PDF" : "打印 / PDF"}</button>
      </div>
    </div>
  </nav>

  <main class="wrap">
    <section id="explorer-view" style="display:flex;flex-direction:column;gap:20px">
      <div class="hero-scene" id="hero-scene">
        <header class="hero-card" id="hero-card">
          <h1>${escapeHtml(payload.name)}</h1>
          ${payload.headline ? `<p>${escapeHtml(payload.headline)}</p>` : ""}
          ${payload.targetRoles.length ? `<div class="roles"><span class="role-label">${isEn ? "Target" : "目标方向"}</span>${payload.targetRoles.map((r) => `<span class="role-pill">${escapeHtml(r)}</span>`).join("")}</div>` : ""}
          <div class="meta-row">
            ${payload.contacts.map((c) => `<span>${escapeHtml(c)}</span>`).join("")}
            ${payload.links.map((l) => {
              const href = safePortfolioHref(l.url);
              return href
                ? `<a href="${escapeHtml(href)}" target="_blank" rel="noreferrer">${escapeHtml(l.label)}</a>`
                : `<span>${escapeHtml(l.label)}</span>`;
            }).join("")}
          </div>
        </header>
      </div>

      ${payload.showcase.length ? `<div class="panel">
        <div class="panel-head">
          <strong>${isEn ? "Ultra-HD Portfolio & Project Websites" : "作品集与项目网站 · 超高清展台"}</strong>
          <span>${payload.showcase.length} ${isEn ? "sites" : "个站点"}</span>
        </div>
        <div id="portfolio-grid" class="pf-grid"></div>
      </div>` : ""}

      ${payload.traits.length ? `<div class="panel">
        <div class="panel-head"><strong>${isEn ? "Key Competencies" : "核心优势与专长"}</strong></div>
        <div class="traits-grid">
          ${payload.traits.map((t) => `<div class="trait-card">${t.label ? `<span class="trait-label">${escapeHtml(t.label)}</span>` : ""}${escapeHtml(t.body)}</div>`).join("")}
        </div>
      </div>` : ""}

      <div class="grid">
        <div class="panel">
          <div class="panel-head">
            <span>${isEn ? "Press a skill keycap to trace real project evidence" : "点击技能键帽，追溯真实经历与已核实证据"}</span>
            <span id="odometer" class="odometer">0000</span>
          </div>
          <input id="skill-search" class="search" type="search" placeholder="${isEn ? "Filter skills or keywords..." : "筛选技能或关键词…"}" />
          <div id="skill-deck" class="deck"></div>
        </div>
        <div class="panel">
          <div class="panel-head">
            <strong id="report-title">${isEn ? "All Verified Experiences" : "全部已核实经历"}</strong>
            <button id="btn-reset-skill" class="btn" type="button" style="display:none">${isEn ? "Show all" : "查看全部"}</button>
          </div>
          <div id="evidence-list"></div>
        </div>
      </div>
    </section>

    <section id="classic-view" style="display:none">
      <article class="cv-paper">
        <h1 style="margin:0 0 6px;font-family:var(--font-serif);font-size:28px">${escapeHtml(payload.name)}</h1>
        ${payload.headline ? `<p style="margin:0 0 8px;color:var(--text-2);font-size:13.5px">${escapeHtml(payload.headline)}</p>` : ""}
        ${payload.targetRoles.length ? `<p style="margin:0 0 10px;font-size:12.5px;color:var(--accent);font-weight:700">${isEn ? "Target: " : "目标方向："}${payload.targetRoles.map((r) => escapeHtml(r)).join(" · ")}</p>` : ""}
        <div class="meta-row">
          ${payload.contacts.map((c) => `<span>${escapeHtml(c)}</span>`).join("")}
          ${payload.links.map((l) => {
            const href = safePortfolioHref(l.url);
            const cleanLabel = l.label.trim();
            const text = href ? (cleanLabel && cleanLabel !== href && !cleanLabel.includes(href) ? `${cleanLabel}: ${href}` : href) : cleanLabel;
            return href
              ? `<a href="${escapeHtml(href)}" target="_blank" rel="noreferrer">${escapeHtml(text)}</a>`
              : text ? `<span>${escapeHtml(text)}</span>` : "";
          }).join("")}
        </div>
        ${payload.traits.length ? `<div class="cv-section"><h2>${isEn ? "Key Competencies" : "核心优势与专长"}</h2><ul class="claims">${payload.traits.map((t) => `<li>${t.label ? `<strong>${escapeHtml(t.label)}：</strong>` : ""}${escapeHtml(t.body)}</li>`).join("")}</ul></div>` : ""}
        ${payload.skills.length ? `<div class="cv-section"><h2>${isEn ? "Skills" : "专业技能"}</h2><p style="margin:0;font-size:13px;color:var(--text-2)">${payload.skills.map((s) => escapeHtml(s.name)).join(" · ")}</p></div>` : ""}
        <div class="cv-section">
          <h2>${isEn ? "Experience & Projects" : "经历与项目"}</h2>
          ${payload.experiences
            .map(
              (exp) => `<div style="margin-bottom:14px">
                <div class="exp-top"><strong>${escapeHtml(exp.org)} · ${escapeHtml(exp.title)}</strong><span>${escapeHtml(exp.period)}</span></div>
                ${exp.claims.length ? `<ul class="claims">${exp.claims.map((c) => `<li>${escapeHtml(c.text)}${c.verifiedMetric ? `<span class="metric-pill">${escapeHtml(c.verifiedMetric)}</span>` : ""}</li>`).join("")}</ul>` : ""}
              </div>`,
            )
            .join("")}
        </div>
      </article>
    </section>
  </main>

  <div id="lightbox" class="lightbox" role="dialog" aria-modal="true" aria-label="${isEn ? "Ultra-HD preview" : "超高清预览"}">
    <img id="lightbox-img" alt="" />
  </div>

  <footer class="footer">
    <span>${isEn ? "Generated locally by BetterMe · Zero trackers · Unverified metrics withheld" : "由 BetterMe 本地生成 · 零追踪脚本 · 未核实指标已自动过滤"}</span>
    <span>${escapeHtml(new Date().toISOString().slice(0, 10))}</span>
  </footer>

  <script>
    const DATA = ${safeJsonForScript(payload)};
    const isEn = DATA.locale === "en";
    let selectedSkill = null;
    let presses = 0;

    const elDeck = document.getElementById("skill-deck");
    const elList = document.getElementById("evidence-list");
    const elTitle = document.getElementById("report-title");
    const elReset = document.getElementById("btn-reset-skill");
    const elOdo = document.getElementById("odometer");
    const elSearch = document.getElementById("skill-search");
    const elPfGrid = document.getElementById("portfolio-grid");
    const elLightbox = document.getElementById("lightbox");
    const elLightboxImg = document.getElementById("lightbox-img");

    function esc(s) { return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;"); }
    function safeHref(u) { try { const p = new URL(String(u)); return (p.protocol === "http:" || p.protocol === "https:") ? p.href : ""; } catch { return ""; } }

    function renderPortfolio() {
      if (!elPfGrid) return;
      elPfGrid.innerHTML = DATA.showcase.map((item) => {
        const href = safeHref(item.url);
        const visual = item.snapshotDataUrl
          ? '<img src="' + esc(item.snapshotDataUrl) + '" alt="' + esc(item.title) + '" data-zoom="' + esc(item.snapshotDataUrl) + '" />'
          : '<div style="padding:18px;text-align:center"><strong style="display:block;font-size:15px">' + esc(item.title) + '</strong><span style="font-size:11.5px;color:var(--muted)">' + esc(item.hostname + (item.displayPath || "")) + '</span></div>';
        return '<article class="pf-card">' +
          '<div class="pf-bar"><span class="pf-dots"><span></span><span></span><span></span></span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(item.hostname + (item.displayPath || "")) + '</span></div>' +
          '<div class="pf-stage">' + visual + '</div>' +
          '<div class="pf-body"><strong>' + esc(item.title) + '</strong>' +
          (item.subtitle ? '<span style="font-size:11.5px;color:var(--muted)">' + esc(item.subtitle) + '</span>' : '') +
          (href ? '<a href="' + esc(href) + '" target="_blank" rel="noreferrer">' + (isEn ? 'Open website ↗' : '打开原站 ↗') + '</a>' : '') +
          '</div></article>';
      }).join("");
      elPfGrid.querySelectorAll("img[data-zoom]").forEach((img) => {
        img.addEventListener("click", () => {
          elLightboxImg.setAttribute("src", img.getAttribute("data-zoom") || "");
          elLightbox.classList.add("is-open");
        });
      });
    }
    if (elLightbox) {
      elLightbox.addEventListener("click", () => elLightbox.classList.remove("is-open"));
      window.addEventListener("keydown", (e) => { if (e.key === "Escape") elLightbox.classList.remove("is-open"); });
    }

    const heroScene = document.getElementById("hero-scene");
    const heroCard = document.getElementById("hero-card");
    if (heroScene && heroCard) {
      heroScene.addEventListener("pointermove", (e) => {
        if (document.documentElement.getAttribute("data-motion") === "reduced") return;
        const r = heroCard.getBoundingClientRect();
        const x = (e.clientX - r.left) / Math.max(1, r.width);
        const y = (e.clientY - r.top) / Math.max(1, r.height);
        heroCard.style.setProperty("--rx", ((0.5 - y) * 7).toFixed(2) + "deg");
        heroCard.style.setProperty("--ry", ((x - 0.5) * 7).toFixed(2) + "deg");
      });
      heroScene.addEventListener("pointerleave", () => {
        heroCard.style.removeProperty("--rx");
        heroCard.style.removeProperty("--ry");
      });
    }

    function renderDeck() {
      const q = (elSearch.value || "").trim().toLowerCase();
      const items = DATA.skills.filter(s => !q || s.name.toLowerCase().includes(q));
      elDeck.innerHTML = items.map(s => {
        const active = selectedSkill && selectedSkill.id === s.id;
        return '<button type="button" class="keycap" data-skill="' + esc(s.id) + '" aria-pressed="' + (active ? "true" : "false") + '">' +
          '<strong>' + esc(s.name) + '</strong>' +
          '<small>' + s.experienceIds.length + (isEn ? 'r · ' : '段 · ') + s.claimCount + (isEn ? 'c' : '条') + '</small>' +
        '</button>';
      }).join("");
      elDeck.querySelectorAll("button.keycap").forEach(btn => {
        btn.addEventListener("click", () => {
          const id = btn.getAttribute("data-skill");
          selectedSkill = (selectedSkill && selectedSkill.id === id) ? null : DATA.skills.find(x => x.id === id) || null;
          presses += 1;
          elOdo.textContent = String(presses).padStart(4, "0");
          renderDeck();
          renderEvidence();
        });
      });
    }

    function renderEvidence() {
      const q = (elSearch.value || "").trim().toLowerCase();
      const allowed = selectedSkill ? new Set(selectedSkill.experienceIds) : null;
      const exps = DATA.experiences.filter(e => {
        if (allowed && !allowed.has(e.experienceId)) return false;
        if (!q) return true;
        return (e.org + " " + e.title + " " + e.claims.map(c => c.text).join(" ")).toLowerCase().includes(q);
      });
      elTitle.textContent = selectedSkill
        ? selectedSkill.name + (isEn ? " · Linked Evidence" : " · 关联真实证据")
        : (isEn ? "All Verified Experiences" : "全部已核实经历");
      elReset.style.display = selectedSkill ? "inline-block" : "none";
      elList.innerHTML = exps.map(e =>
        '<div class="exp-card"><div class="exp-top"><strong>' + esc(e.org) + ' · ' + esc(e.title) + '</strong><span>' + esc(e.period) + '</span></div>' +
        (e.claims.length ? '<ul class="claims">' + e.claims.map(c => '<li>' + esc(c.text) + (c.verifiedMetric ? '<span class="metric-pill">' + esc(c.verifiedMetric) + '</span>' : '') + '</li>').join("") + '</ul>' : '') +
        '</div>'
      ).join("") || '<p style="font-size:13px;color:var(--muted)">' + (isEn ? "No matching records." : "暂无匹配记录。") + '</p>';
    }

    elSearch.addEventListener("input", () => { renderDeck(); renderEvidence(); });
    elReset.addEventListener("click", () => { selectedSkill = null; renderDeck(); renderEvidence(); });

    const btnExp = document.getElementById("btn-explorer");
    const btnCls = document.getElementById("btn-classic");
    const secExp = document.getElementById("explorer-view");
    const secCls = document.getElementById("classic-view");
    btnExp.addEventListener("click", () => { btnExp.setAttribute("aria-pressed","true"); btnCls.setAttribute("aria-pressed","false"); secExp.style.display="flex"; secCls.style.display="none"; });
    btnCls.addEventListener("click", () => { btnCls.setAttribute("aria-pressed","true"); btnExp.setAttribute("aria-pressed","false"); secCls.style.display=""; secExp.style.display="none"; });

    document.getElementById("btn-theme").addEventListener("click", (e) => {
      const dark = document.documentElement.getAttribute("data-theme") === "dark";
      document.documentElement.setAttribute("data-theme", dark ? "light" : "dark");
      e.currentTarget.textContent = dark ? (isEn ? "Dark" : "深色") : (isEn ? "Light" : "浅色");
    });
    document.getElementById("btn-motion").addEventListener("click", (e) => {
      const reduced = document.documentElement.getAttribute("data-motion") === "reduced";
      document.documentElement.setAttribute("data-motion", reduced ? "full" : "reduced");
      e.currentTarget.setAttribute("aria-pressed", reduced ? "false" : "true");
    });
    document.getElementById("btn-print").addEventListener("click", () => {
      btnCls.click();
      window.print();
    });

    renderPortfolio();
    renderDeck();
    renderEvidence();
  </script>
</body>
</html>`;
}
