import { useEffect, useRef, useState } from "react";
import { ChevronDown, Compass, Settings2, SlidersHorizontal } from "lucide-react";
import { WorkspacePreferences } from "./WorkspacePreferences";
import { IdentityMenu } from "./IdentityGate";
import { RecoveryArchives } from "./RecoveryArchives";
import { currentPrincipal } from "../lib/identity";
import { openSystemSettings } from "../lib/settings-navigation";
import { useUiPreferences } from "../lib/ui-preferences";
import { useAnimatedPresence } from "../lib/useAnimatedPresence";
import "./workspace-chrome.css";

export function WorkspaceMenu({ initial, onGuide, onAiConfig }: { initial: string; onGuide: () => void; onAiConfig: () => void }) {
  const { t } = useUiPreferences();
  const [open, setOpen] = useState(false);
  const panelPresence = useAnimatedPresence(open, 140);
  const root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null);
  const hasPrincipal = Boolean(currentPrincipal());
  useEffect(() => {
    const stageEl = root.current?.closest<HTMLElement>(".os-stage");
    if (stageEl) {
      if (open) stageEl.dataset.workspaceMenuOpen = "true";
      else delete stageEl.dataset.workspaceMenuOpen;
    }
    if (!open) return () => { if (stageEl) delete stageEl.dataset.workspaceMenuOpen; };
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false); };
    document.addEventListener("pointerdown", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      if (stageEl) delete stageEl.dataset.workspaceMenuOpen;
    };
  }, [open]);
  const launch = (action: () => void) => { setOpen(false); trigger.current?.focus(); action(); };
  return <div className="workspace-menu" ref={root} onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); setOpen(false); trigger.current?.focus(); } }}>
    <button ref={trigger} className="workspace-menu-trigger" type="button" aria-label={t("工作台设置", "Workspace settings")} aria-expanded={open} onClick={() => setOpen(value => !value)}><span>{initial}</span><ChevronDown size={12} /></button>
    <section
      className="workspace-menu-panel"
      hidden={!panelPresence.mounted}
      data-state={panelPresence.mounted ? panelPresence.phase : undefined}
      aria-hidden={panelPresence.mounted && panelPresence.phase === "closing" ? "true" : undefined}
      onAnimationEnd={panelPresence.onAnimationEnd}
      aria-label={t("工作台偏好", "Workspace preferences")}
    >
      {panelPresence.mounted && (
        <>
          <header className="workspace-menu-head">
            <h2>{t("工作台设置", "Workspace settings")}</h2>
            <span className="workspace-menu-caption">{t("外观与账号", "Preferences")}</span>
          </header>
          <div className="workspace-menu-section">
            <WorkspacePreferences richPaletteMenu />
          </div>
          <div className="workspace-menu-links">
            <button type="button" onClick={() => launch(onGuide)}><Compass size={15} aria-hidden="true" />{t("新手引导", "Workspace tour")}</button>
            <button data-onboarding="ai" type="button" onClick={() => launch(onAiConfig)}><Settings2 size={15} aria-hidden="true" />{t("AI 配置", "AI settings")}</button>
            <button type="button" onClick={() => launch(() => openSystemSettings("appearance"))}><SlidersHorizontal size={15} aria-hidden="true" />{t("系统设置", "System settings")}</button>
          </div>
          <IdentityMenu beforeSignOut={<RecoveryArchives />} />
          {!hasPrincipal && <RecoveryArchives />}
        </>
      )}
    </section>
  </div>;
}
