import type { CSSProperties } from "react";
import { useUiPreferences } from "../lib/ui-preferences";

export interface StudioBootShellProps {
  hint?: string;
}

const SHELL_STYLE: CSSProperties = {
  width: "100%",
  minHeight: "100dvh",
  boxSizing: "border-box",
  display: "flex",
  flexDirection: "column",
  alignItems: "stretch",
  justifyContent: "flex-start",
  gap: 0,
  padding: 0,
  background: "var(--ui-canvas, #f4f6fa)",
  color: "var(--ui-text, #0f172a)",
};

const MENUBAR_STYLE: CSSProperties = {
  height: 28,
  flexShrink: 0,
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  padding: "0 14px",
  borderBottom: "1px solid var(--ui-border, rgba(148, 163, 184, 0.22))",
  background: "var(--ui-surface, rgba(255, 255, 255, 0.88))",
  fontSize: 12,
  fontWeight: 600,
};

const STAGE_STYLE: CSSProperties = {
  flex: "1 1 auto",
  minHeight: 0,
  display: "flex",
  flexDirection: "column",
  background: "var(--ui-surface, #ffffff)",
};

const TOOLBAR_STYLE: CSSProperties = {
  height: 46,
  flexShrink: 0,
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  padding: "0 18px",
  borderBottom: "1px solid var(--ui-border, rgba(148, 163, 184, 0.2))",
};

const SPLIT_STYLE: CSSProperties = {
  flex: "1 1 auto",
  minHeight: 0,
};

const HERO_PANE_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  justifyContent: "center",
  padding: "clamp(24px, 5vw, 56px) clamp(20px, 5vw, 56px)",
  gap: 12,
};

const EYEBROW_STYLE: CSSProperties = {
  fontSize: 11.5,
  fontWeight: 650,
  letterSpacing: "0.08em",
  textTransform: "uppercase",
  color: "var(--ui-accent, #0b5cab)",
};

const HEADING_STYLE: CSSProperties = {
  margin: 0,
  maxWidth: 560,
  fontSize: "clamp(22px, 2.2vw, 28px)",
  lineHeight: 1.32,
  fontWeight: 680,
  letterSpacing: "-0.02em",
  color: "var(--ui-text, #0f172a)",
};

const COPY_STYLE: CSSProperties = {
  margin: 0,
  maxWidth: 540,
  fontSize: 14.5,
  lineHeight: 1.65,
  color: "var(--ui-text-muted, #475569)",
};

const PROGRESS_TRACK_STYLE: CSSProperties = {
  marginTop: 6,
  width: "min(220px, 100%)",
  height: 4,
  borderRadius: 999,
  overflow: "hidden",
  background: "var(--ui-border, rgba(148, 163, 184, 0.25))",
};

const PROGRESS_BAR_STYLE: CSSProperties = {
  width: "42%",
  height: "100%",
  borderRadius: 999,
  background: "var(--ui-accent, #0b5cab)",
};

const PREVIEW_DESK_STYLE: CSSProperties = {
  alignItems: "flex-start",
  justifyContent: "center",
  padding: "28px 24px",
  borderLeft: "1px solid var(--ui-border, rgba(148, 163, 184, 0.18))",
  background: "color-mix(in srgb, var(--ui-canvas, #eef2f7) 60%, var(--ui-surface, #ffffff))",
};

const PAPER_SKELETON_STYLE: CSSProperties = {
  width: "min(100%, 540px)",
  minHeight: "min(68dvh, 680px)",
  borderRadius: 10,
  border: "1px solid var(--ui-border, rgba(148, 163, 184, 0.22))",
  background: "var(--ui-surface, #ffffff)",
  boxShadow: "0 8px 28px rgba(15, 23, 42, 0.06)",
};

/**
 * Full-bleed studio shell frame rendered immediately during cold/warm module & IndexedDB hydration
 * so returning users never face a blank viewport or late layout shift when DesktopShell mounts.
 */
export function StudioBootShell({ hint }: StudioBootShellProps) {
  const { t } = useUiPreferences();
  const statusCopy =
    hint ??
    t(
      "正在恢复本地保存的简历底稿、版式视图与工作区状态，已保存的资料不会改变。",
      "Restoring your locally saved resume facts, layout views, and workspace state. Saved data will not change.",
    );

  return (
    <div className="studio-loading" role="status" aria-busy="true" style={SHELL_STYLE}>
      <div aria-hidden="true" style={MENUBAR_STYLE}>
        <span>BetterMe</span>
        <span style={{ color: "var(--ui-text-muted, #64748b)", fontWeight: 500 }}>
          {t("简历工作室", "Resume Studio")}
        </span>
      </div>
      <div style={STAGE_STYLE}>
        <div aria-hidden="true" style={TOOLBAR_STYLE}>
          <span style={{ fontSize: 13.5, fontWeight: 650 }}>
            {t("我的简历", "My resume")}
          </span>
          <span style={{ fontSize: 12, color: "var(--ui-text-muted, #64748b)" }}>
            {t("本地优先存储", "Local-first storage")}
          </span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2" style={SPLIT_STYLE}>
          <section style={HERO_PANE_STYLE}>
            <span style={EYEBROW_STYLE}>
              {t("BETTERME · 本地优先职业工作台", "BETTERME · LOCAL-FIRST CAREER STUDIO")}
            </span>
            <h2 style={HEADING_STYLE}>
              {t(
                "梳理真实经历，打磨每一次清晰有力的表达。",
                "Shape your real experience into clear, credible impact.",
              )}
            </h2>
            <p style={COPY_STYLE}>{statusCopy}</p>
            <div aria-hidden="true" style={PROGRESS_TRACK_STYLE}>
              <div style={PROGRESS_BAR_STYLE} />
            </div>
          </section>
          <div aria-hidden="true" className="hidden md:flex" style={PREVIEW_DESK_STYLE}>
            <div style={PAPER_SKELETON_STYLE} />
          </div>
        </div>
      </div>
    </div>
  );
}
