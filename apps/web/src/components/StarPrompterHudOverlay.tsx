import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { ChevronDown, ChevronUp, Eye, Mic, ShieldAlert, ShieldCheck, X } from "lucide-react";
import { useUiPreferences } from "../lib/ui-preferences";
import {
  toggleStarHudSession,
  updateWebStarHudView,
  useStarHudSession,
} from "../lib/star-hud-bridge";
import type { VerifiedStarCardProjection } from "../lib/micro-app-registry";
import "./star-prompter-hud.css";

const STAR_TAB_META = {
  S: { zh: "背景", en: "Situation" },
  T: { zh: "任务", en: "Task" },
  A: { zh: "行动", en: "Action" },
  R: { zh: "结果", en: "Result" },
} as const;

export function StarPrompterHudOverlay({
  fallbackCards,
  disableGlobalShortcut = false,
}: {
  fallbackCards?: VerifiedStarCardProjection[];
  disableGlobalShortcut?: boolean;
}) {
  const { t, theme, workspaceThemeId } = useUiPreferences();
  const session = useStarHudSession();
  const [tab, setTab] = useState<"S" | "T" | "A" | "R">("S");
  const [alpha, setAlpha] = useState(92);
  const [collapsed, setCollapsed] = useState(false);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const hudRef = useRef<HTMLElement | null>(null);
  const dragStateRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    originX: number;
    originY: number;
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
  } | null>(null);

  useEffect(() => {
    if (disableGlobalShortcut || typeof window === "undefined" || window.desktopApi?.toggleStarPrompterHud) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "h") {
        e.preventDefault();
        toggleStarHudSession(fallbackCards);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [disableGlobalShortcut, fallbackCards]);

  if (!session.open || (typeof window !== "undefined" && Boolean(window.desktopApi?.toggleStarPrompterHud))) {
    return null;
  }

  const cards = session.cards;
  const current = cards.find((c) => c.id === session.activeCardId) ?? cards[0] ?? null;
  const isEn = session.lang === "en";

  const lines = !current
    ? []
    : tab === "S"
      ? [isEn ? current.situationEn : current.situationZh]
      : tab === "T"
        ? [isEn ? current.taskEn : current.taskZh]
        : tab === "A"
          ? isEn
            ? current.actionsEn
            : current.actionsZh
          : isEn
            ? current.resultsEn
            : current.resultsZh;

  const keywords = current ? (isEn ? current.keywordsEn : current.keywordsZh) : [];
  const defenses = current ? (isEn ? current.defensesEn : current.defensesZh) : [];
  const rangePct = `${Math.round(((alpha - 55) / (98 - 55)) * 100)}%`;

  const handleHeaderPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, input, label, a")) return;
    const el = hudRef.current;
    if (!el || typeof window === "undefined") return;
    const rect = el.getBoundingClientRect();
    const margin = 8;
    dragStateRef.current = {
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      originX: offset.x,
      originY: offset.y,
      minX: offset.x - (rect.left - margin),
      maxX: offset.x + (window.innerWidth - margin - rect.right),
      minY: offset.y - (rect.top - margin),
      maxY: offset.y + (window.innerHeight - margin - rect.bottom),
    };
    setDragging(true);
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const handleHeaderPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const rawX = drag.originX + (e.clientX - drag.startClientX);
    const rawY = drag.originY + (e.clientY - drag.startClientY);
    setOffset({
      x: Math.max(drag.minX, Math.min(drag.maxX, rawX)),
      y: Math.max(drag.minY, Math.min(drag.maxY, rawY)),
    });
  };

  const finishHeaderDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragStateRef.current = null;
    setDragging(false);
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const hudStyle = {
    "--star-hud-alpha": String(alpha / 100),
    "--star-hud-pct": `${alpha}%`,
    "--star-hud-x": `${offset.x}px`,
    "--star-hud-y": `${offset.y}px`,
  } as CSSProperties;

  return (
    <aside
      ref={hudRef}
      role="dialog"
      aria-label={t("STAR 实时面试浮动提词 HUD", "STAR floating interview prompter HUD")}
      data-testid="web-star-prompter-hud"
      data-hud-theme={theme}
      data-hud-palette={workspaceThemeId ?? "atelier"}
      data-dragging={dragging ? "true" : undefined}
      data-collapsed={collapsed ? "true" : undefined}
      style={hudStyle}
      className="star-hud"
    >
      <div
        className="star-hud-header"
        onPointerDown={handleHeaderPointerDown}
        onPointerMove={handleHeaderPointerMove}
        onPointerUp={finishHeaderDrag}
        onPointerCancel={finishHeaderDrag}
        onDoubleClick={(e) => {
          if ((e.target as HTMLElement | null)?.closest("button, input")) return;
          setOffset({ x: 0, y: 0 });
        }}
      >
        <div className="star-hud-brand">
          <span className="star-hud-mic-well" aria-hidden="true">
            <Mic size={14} />
          </span>
          <div className="star-hud-title-wrap">
            <span className="star-hud-title">{t("STAR 置顶提词 HUD", "STAR Prompter HUD")}</span>
            <span className="star-hud-status-chip" aria-hidden="true">
              <i className="star-hud-live-dot" />
              <kbd className="star-hud-kbd">⌘⇧H</kbd>
            </span>
          </div>
        </div>

        <div className="star-hud-controls">
          <label className="star-hud-opacity-pill" title={`${t("HUD 透明度", "HUD opacity")} ${alpha}%`}>
            <Eye size={12} aria-hidden="true" />
            <input
              type="range"
              min={55}
              max={98}
              value={alpha}
              onChange={(e) => setAlpha(Number(e.target.value))}
              aria-label={t("HUD 透明度", "HUD opacity")}
              style={{ "--range-pct": rangePct } as CSSProperties}
              className="star-hud-range"
            />
          </label>

          <button
            type="button"
            data-active={isEn ? "true" : undefined}
            onClick={() => updateWebStarHudView({ lang: isEn ? "zh" : "en" })}
            title={t("切换中英文提词", "Toggle Chinese / English")}
            className="star-hud-ctrl-pill"
          >
            {isEn ? "EN" : "中文"}
          </button>

          <button
            type="button"
            data-active={session.cueOnly ? "true" : undefined}
            onClick={() => updateWebStarHudView({ cueOnly: !session.cueOnly })}
            title={t("切换全文或关键词速览", "Toggle full cues or keywords")}
            className="star-hud-ctrl-pill"
          >
            {session.cueOnly ? t("关键词", "Keywords") : t("全文", "Full")}
          </button>

          <button
            type="button"
            aria-expanded={!collapsed}
            aria-label={collapsed ? t("展开提词内容", "Expand prompter") : t("收起为顶部窄条", "Collapse to bar")}
            title={collapsed ? t("展开提词内容", "Expand prompter") : t("收起为顶部窄条", "Collapse to bar")}
            onClick={() => setCollapsed((prev) => !prev)}
            className="star-hud-icon-btn"
          >
            {collapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
          </button>

          <button
            type="button"
            data-close="true"
            aria-label={t("关闭提词 HUD", "Close prompter HUD")}
            title={t("关闭 (⌘+Shift+H)", "Close (⌘+Shift+H)")}
            onClick={() => updateWebStarHudView({ open: false })}
            className="star-hud-icon-btn"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {!collapsed && (
        current ? (
          <>
            <div className="star-hud-toolbar">
              <div className="star-hud-projects" role="tablist" aria-label={t("切换项目经历卡片", "Select experience card")}>
                {cards.map((c, idx) => {
                  const active = c.id === current.id;
                  const label = isEn ? c.projectEn || c.orgEn : c.projectZh || c.orgZh;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      data-active={active ? "true" : undefined}
                      onClick={() => updateWebStarHudView({ activeCardId: c.id })}
                      title={label}
                      className="star-hud-project-pill"
                    >
                      <span className="star-hud-project-idx">#{idx + 1}</span>
                      <span className="star-hud-project-label">{label}</span>
                    </button>
                  );
                })}
              </div>

              <div className="star-hud-segments" role="tablist" aria-label="STAR">
                {(["S", "T", "A", "R"] as const).map((k) => {
                  const active = tab === k;
                  return (
                    <button
                      key={k}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      data-star-tab={k}
                      data-active={active ? "true" : undefined}
                      onClick={() => setTab(k)}
                      className="star-hud-seg-btn"
                    >
                      <strong className="star-hud-seg-key">{k}</strong>
                      <span className="star-hud-seg-name">
                        {isEn ? STAR_TAB_META[k].en : STAR_TAB_META[k].zh}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="star-hud-body">
              <div className="star-hud-provenance">
                <div className="star-hud-provenance-main">
                  <ShieldCheck size={13.5} className="star-hud-provenance-icon" aria-hidden="true" />
                  <div className="star-hud-provenance-text">
                    <span>{isEn ? `${current.orgEn} · ${current.roleEn}` : `${current.orgZh} · ${current.roleZh}`}</span>{" "}
                    <span className="star-hud-provenance-period">({current.period})</span>
                  </div>
                </div>
                <span className="star-hud-ownership-badge">
                  {isEn ? current.ownershipLabelEn : current.ownershipLabelZh}
                </span>
              </div>

              {session.cueOnly ? (
                <div className="star-hud-kw-stage">
                  <div className="star-hud-kw-cloud">
                    {(keywords.length ? keywords : ["FactBase"]).map((kw) => (
                      <span key={kw} className="star-hud-kw-chip">
                        {kw}
                      </span>
                    ))}
                  </div>
                  {lines[0] && (
                    <p className="star-hud-kw-lead">
                      ▸ {lines[0].slice(0, 96)}
                      {lines[0].length > 96 ? "…" : ""}
                    </p>
                  )}
                </div>
              ) : (
                <ul className="star-hud-cue-list">
                  {lines.map((line, i) => (
                    <li key={i} className="star-hud-cue-item">
                      <span className="star-hud-cue-bullet" aria-hidden="true" />
                      <span>{line}</span>
                    </li>
                  ))}
                </ul>
              )}

              <div className="star-hud-defense">
                <div className="star-hud-defense-head">
                  <ShieldAlert size={13.5} aria-hidden="true" />
                  <span>{isEn ? "Verified Follow-up Defense" : "已核实追问与边界防线"}</span>
                </div>
                <ul className="star-hud-defense-list">
                  {defenses.map((d, i) => (
                    <li key={i} className="star-hud-defense-item">
                      • {d}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </>
        ) : (
          <div className="star-hud-empty">
            <div className="star-hud-empty-title">
              {t("尚未同步真实 FactBase 面试提词卡片", "No verified FactBase STAR cards synced yet")}
            </div>
            <p className="star-hud-empty-desc">
              {t(
                "请先在「简历工作室」录入真实经历，或在「自动化工坊 -> #20 沙箱应用工坊 -> STAR 实时提词器」中勾选授权后点击同步。本窗口严格遵循零虚构原则。",
                "Add real experiences in Resume Studio or sync authorized cards from Autopilot #20 STAR Prompter. Zero synthetic stories are pre-filled.",
              )}
            </p>
          </div>
        )
      )}
    </aside>
  );
}
