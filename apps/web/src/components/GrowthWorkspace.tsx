import { lazy, startTransition, Suspense, useEffect, useRef, useState } from "react";
import type { LlmConfig } from "@better-me/core";
import type { TrainingMockInterviewSource } from "@better-me/agent-contracts";
import { capturePrivateStorage } from "../lib/identity";
import { useUiPreferences } from "../lib/ui-preferences";
import { LearningPathWorkspace } from "./LearningPathWorkspace";
import { TrainingKitPanel } from "./TrainingKitPanel";
import "./learning-path-workspace.css";

const Synthetic = lazy(() =>
  import("./GrowthJourneyWorkspace").then(module => ({
    default: module.GrowthJourneyWorkspace,
  })),
);

/** Both paths use the existing entry. An unfinished legacy exercise stays intact. */
export function GrowthWorkspace({
  cloudConfig,
  mockInterviewSeed,
  initialTab,
}: {
  cloudConfig?: LlmConfig;
  mockInterviewSeed?: TrainingMockInterviewSource;
  initialTab?: "materials" | "synthetic" | "workshop";
} = {}) {
  const { t } = useUiPreferences();
  const hostRef = useRef<HTMLDivElement>(null);
  const [hibernated, setHibernated] = useState(false);
  const [tab, setTab] = useState<"materials" | "synthetic" | "workshop">(() => {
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

  if (hibernated) {
    return <div ref={hostRef} className="growth-workspace" aria-hidden="true" />;
  }

  return (
    <div ref={hostRef} className="growth-workspace">
      <nav className="learning-tabs" aria-label={t("成长练习方式", "Learning exercise type")}>
        <button type="button" className="bm-context-pill" aria-pressed={tab === "materials"} onClick={() => setTab("materials")}>
          {t("资料与隔时复测", "Materials & delayed retest")}
        </button>
        <button type="button" className="bm-context-pill" aria-pressed={tab === "workshop"} onClick={() => setTab("workshop")}>
          {t("按需训练工坊", "Personal training workshop")}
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
        ) : (
          <Synthetic />
        )}
      </Suspense>
    </div>
  );
}
