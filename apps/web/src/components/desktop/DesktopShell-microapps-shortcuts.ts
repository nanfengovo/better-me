import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import type { FactBase } from "@better-me/core";
import {
  projectOffersFromOpportunityLibrary,
  projectStarCardsFromFactBase,
  useInstalledMicroApps,
  type InstalledMicroApp,
} from "../../lib/micro-app-registry";
import { readOpportunityLibrary, saveOpportunityLibrary, updateApplication } from "../../lib/opportunities";
import { clearStarHudSession, toggleStarHudSession, useStarHudSession } from "../../lib/star-hud-bridge";
import { emitShellEvent, useShellEvent } from "../../lib/shell-bus";
import type { SandboxedAppDecisionEvent } from "../SandboxedAppHost";
import { clearWindowTextureCache } from "./captureWindowTexture";
import { dispatchGlassToast } from "./DesktopToastStack";

export const IPHONE_SCREENSHOT_EVENT = "betterme:iphone-screenshot";
export const IPHONE_TOGGLE_REMOTE_EVENT = "betterme:iphone-toggle-remote";

const VALID_SETTINGS_SECTIONS = [
  "connections",
  "tools",
  "sources",
  "evals",
  "research",
  "desktop",
  "appearance",
  "accessibility",
  "shortcuts",
  "mcp",
];

export function desktopEventElement(target: EventTarget | null): Element | null {
  if (!target) return null;
  if (typeof Element !== "undefined" && target instanceof Element) return target;
  if (typeof (target as { closest?: unknown }).closest === "function") return target as Element;
  const parent = (target as { parentElement?: unknown }).parentElement;
  return parent && typeof Element !== "undefined" && parent instanceof Element ? parent : null;
}

export function useDesktopMicroAppsAndShortcuts({
  factBase,
  iphoneMirrorOpen,
  setIphoneMirrorOpen,
  setIphoneRemoteControl,
  setSettingsOpen,
  setSettingsRequest,
  cancelGenieFlight,
  toggleDesktopWidgets,
  t,
}: {
  factBase?: FactBase;
  iphoneMirrorOpen: boolean;
  setIphoneMirrorOpen: Dispatch<SetStateAction<boolean>>;
  setIphoneRemoteControl: Dispatch<SetStateAction<boolean>>;
  setSettingsOpen: Dispatch<SetStateAction<boolean>>;
  setSettingsRequest: Dispatch<SetStateAction<{ section: string; id: number } | undefined>>;
  cancelGenieFlight: () => void;
  toggleDesktopWidgets: () => void;
  t: (zh: string, en: string) => string;
}) {
  const installedMicroApps = useInstalledMicroApps();
  const pinnedMicroApps = useMemo(
    () => installedMicroApps.filter((app) => app.pinnedToDock),
    [installedMicroApps],
  );
  const [activeMicroApp, setActiveMicroApp] = useState<InstalledMicroApp | null>(null);
  const [microAppForeground, setMicroAppForeground] = useState(false);
  const [opportunityTick, setOpportunityTick] = useState(0);
  const starHudSession = useStarHudSession();
  const factBaseRef = useRef(factBase);
  factBaseRef.current = factBase;

  useEffect(() => {
    if (!activeMicroApp) return;
    const bump = () => setOpportunityTick((n) => n + 1);
    window.addEventListener("betterme:opportunities-updated", bump);
    window.addEventListener("storage", bump);
    return () => {
      window.removeEventListener("betterme:opportunities-updated", bump);
      window.removeEventListener("storage", bump);
    };
  }, [activeMicroApp]);

  const availableOffers = useMemo(
    () => (activeMicroApp ? projectOffersFromOpportunityLibrary() : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeMicroApp, opportunityTick],
  );
  const needsStarCards = Boolean(activeMicroApp || starHudSession.open);
  const availableStarCards = useMemo(
    () => (needsStarCards ? projectStarCardsFromFactBase(factBase) : []),
    [needsStarCards, factBase],
  );

  const handleMicroAppDecision = useCallback(
    (decision: SandboxedAppDecisionEvent) => {
      try {
        const { library, error } = readOpportunityLibrary();
        if (error) throw new Error(error);
        const target = library.jobs.find((j) => j.id === decision.offerId);
        if (!target) throw new Error(t("未找到对应本地岗位记录。", "Saved opportunity record not found."));
        const stamp = new Date().toISOString().slice(0, 10);
        const actionLine =
          decision.action === "onboard"
            ? `[${stamp} 沙箱决胜台确认] 标记为首选跟进意向${decision.summary ? `（${decision.summary}）` : ""}`
            : `[${stamp} 沙箱决胜台谈薪备忘] 准备推进薪资与福利沟通${decision.summary ? `（${decision.summary}）` : ""}`;
        const nextAction =
          decision.action === "onboard"
            ? t("核对书面 Offer 条款并确认入职细节", "Verify written Offer terms & onboarding details")
            : t("依据税后净时薪锚点与 HR 推进谈薪沟通", "Follow up on compensation negotiation with HR");
        const mergedNotes = [target.application.notes.trim(), actionLine].filter(Boolean).join("\n").slice(0, 980);
        saveOpportunityLibrary(
          updateApplication(library, target.id, {
            stage: target.application.stage,
            notes: mergedNotes,
            nextAction,
          }),
        );
        emitShellEvent("betterme:opportunities-updated");
        setOpportunityTick((n) => n + 1);
        dispatchGlassToast({
          id: `microapp-decision-${Date.now()}`,
          title: t(`已更新「${decision.company}」跟进备忘`, `Updated follow-up for ${decision.company}`),
          body: nextAction,
          tone: "emerald",
        });
      } catch (err) {
        dispatchGlassToast({
          id: `microapp-decision-err-${Date.now()}`,
          title: t("未能写入机会库", "Could not update opportunity library"),
          body: err instanceof Error ? err.message : String(err),
          tone: "amber",
        });
      }
    },
    [t],
  );

  useShellEvent("betterme:open-micro-app", (detail) => {
    if (!detail?.appId) return;
    setActiveMicroApp(detail);
    setMicroAppForeground(true);
    setSettingsOpen(false);
  });
  useShellEvent("betterme:before-sign-out", () => {
    cancelGenieFlight();
    clearWindowTextureCache();
    setActiveMicroApp(null);
    setMicroAppForeground(false);
    setSettingsOpen(false);
    setIphoneMirrorOpen(false);
    setIphoneRemoteControl(false);
    clearStarHudSession();
  });
  useShellEvent("betterme:open-settings", (section) => {
    if (!VALID_SETTINGS_SECTIONS.includes(section)) return;
    setMicroAppForeground(false);
    setSettingsRequest((previous) => ({ section, id: (previous?.id ?? 0) + 1 }));
    cancelGenieFlight();
    setSettingsOpen(true);
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const target = desktopEventElement(event.target);
      if (target?.closest('input:not(.os-iphone-ime-input), textarea, select, [contenteditable="true"]')) return;
      if (event.key === "F8") {
        event.preventDefault();
        if (!iphoneMirrorOpen) setIphoneMirrorOpen(true);
        else window.dispatchEvent(new window.Event(IPHONE_TOGGLE_REMOTE_EVENT));
        return;
      }
      if (event.key === "F9" && iphoneMirrorOpen) {
        event.preventDefault();
        window.dispatchEvent(new window.Event(IPHONE_SCREENSHOT_EVENT));
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === "w") {
        event.preventDefault();
        toggleDesktopWidgets();
        return;
      }
      if (
        (event.metaKey || event.ctrlKey) &&
        event.shiftKey &&
        event.key.toLowerCase() === "h" &&
        !window.desktopApi?.toggleStarPrompterHud
      ) {
        event.preventDefault();
        toggleStarHudSession(projectStarCardsFromFactBase(factBaseRef.current));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [iphoneMirrorOpen, setIphoneMirrorOpen, toggleDesktopWidgets]);

  return {
    pinnedMicroApps,
    activeMicroApp,
    setActiveMicroApp,
    microAppForeground,
    setMicroAppForeground,
    starHudSession,
    availableOffers,
    availableStarCards,
    handleMicroAppDecision,
  };
}
