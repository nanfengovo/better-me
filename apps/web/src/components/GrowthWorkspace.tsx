import { lazy, startTransition, Suspense, useCallback, useEffect, useRef, useState } from "react";
import type { LlmConfig } from "@better-me/core";
import type { TrainingMockInterviewSource } from "@better-me/agent-contracts";
import { capturePrivateStorage } from "../lib/identity";
import { useUiPreferences } from "../lib/ui-preferences";
import { showResumeEditor } from "../lib/agent-navigation";
import { LearningPathWorkspace } from "./LearningPathWorkspace";
import { TrainingKitPanel } from "./TrainingKitPanel";
import "./learning-path-workspace.css";

const Synthetic = lazy(() =>
  import("./GrowthJourneyWorkspace").then(module => ({
    default: module.GrowthJourneyWorkspace,
  })),
);

const DualHorizonPlanner = lazy(() =>
  import("./AgentPlannerWorkspace").then(module => ({
    default: module.AgentPlannerWorkspace,
  })),
);

/** Both paths use the existing entry. An unfinished legacy exercise stays intact. */
export function GrowthWorkspace({
  cloudConfig,
  mockInterviewSeed,
  initialTab,
  onNavigateToResume,
}: {
  cloudConfig?: LlmConfig;
  mockInterviewSeed?: TrainingMockInterviewSource;
  initialTab?: "materials" | "synthetic" | "workshop" | "planner";
  onNavigateToResume?: () => void;
} = {}) {
  const { t } = useUiPreferences();
  const hostRef = useRef<HTMLDivElement>(null);
  const [hibernated, setHibernated] = useState(false);
  const [tab, setTab] = useState<"materials" | "synthetic" | "workshop" | "planner">(() => {
    if (mockInterviewSeed) return "workshop";
    if (initialTab) return initialTab;
    try {
      return capturePrivateStorage().getItem("growth-journey.active.v1") ? "synthetic" : "materials";
    } catch {
      return "materials";
    }
  });

  useEffect(() => {
    if (mockInterviewSeed) setTab("workshop");
    else if (initialTab) setTab(initialTab);
  }, [mockInterviewSeed, initialTab]);

  useEffect(() => {
    const el = hostRef.current;
    const slot = el?.closest<HTMLElement>(".secondary-workspace, .cs-growth-slot");
    if (!slot || typeof MutationObserver !== "function") return;
    const sync = () => {
      const isHidden = slot.hidden;
      if (isHidden) startTransition(() => setHibernated(true));
      else setHibernated(false);
    };
    sync();
    const obs = new MutationObserver(sync);
    obs.observe(slot, { attributes: true, attributeFilter: ["hidden"] });
    return () => obs.disconnect();
  }, []);

  const handlePlannerNavigate = useCallback((route: string, params?: Record<string, string>) => {
    if (route === "/growth") {
      const nextTab = params?.tab;
      if (nextTab === "materials" || nextTab === "synthetic" || nextTab === "workshop" || nextTab === "planner") {
        setTab(nextTab);
      }
      return;
    }
    if (route === "/resume") {
      onNavigateToResume?.();
      showResumeEditor();
    }
  }, [onNavigateToResume]);

  return (
    <div ref={hostRef} className="growth-workspace" hidden={hibernated} aria-hidden={hibernated || undefined}>
      {!hibernated && (
        <>
          <nav className="learning-tabs" aria-label={t("成长练习方式", "Learning exercise type")}>
            <button type="button" className="bm-context-pill" aria-pressed={tab === "materials"} onClick={() => setTab("materials")}>
              {t("资料与隔时复测", "Materials & delayed retest")}
            </button>
            <button type="button" className="bm-context-pill" aria-pressed={tab === "workshop"} onClick={() => setTab("workshop")}>
              {t("按需训练工坊", "Personal training workshop")}
            </button>
            <button type="button" className="bm-context-pill" aria-pressed={tab === "planner"} onClick={() => setTab("planner")}>
              {t("长短期规划", "Long & Short Plans")}
            </button>
            <button type="button" className="bm-context-pill" data-tone="warm" aria-pressed={tab === "synthetic"} onClick={() => setTab("synthetic")}>
              {t("演示练习（非掌握证明）", "Demo exercise (not proof of mastery)")}
            </button>
          </nav>
          <Suspense
            fallback={
              <p className="learning-loading" role="status">
                {t("正在打开成长记录…", "Opening learning records…")}
              </p>
            }
          >
            {tab === "materials" ? (
              <LearningPathWorkspace cloudConfig={cloudConfig} />
            ) : tab === "workshop" ? (
              <TrainingKitPanel mockInterviewSeed={mockInterviewSeed} />
            ) : tab === "planner" ? (
              <DualHorizonPlanner onNavigateRoute={handlePlannerNavigate} />
            ) : (
              <Synthetic />
            )}
          </Suspense>
        </>
      )}
    </div>
  );
}
