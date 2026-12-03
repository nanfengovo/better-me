import { useEffect, useMemo, useState } from "react";
import type { ClaimIssue, FactBase, ResumeView } from "@better-me/core";
import type { AgentTaskSummary, TrainingSummary } from "@better-me/agent-contracts";
import useSWR from "swr";
import {
   EMPTY_AUTOPILOT_TELEMETRY,
  fetchAutopilotKernelTelemetry,
  type AutopilotKernelTelemetry,
} from "../components/autopilot/autopilot-telemetry";
import { msSinceLastUserActivity } from "../app-shell/workspace-preload";
import { currentPrincipal } from "./identity";
import { peekOpportunityLibrary, type Opportunity } from "./opportunities";
import { isStaticPublicPreview } from "./runtime-mode";
import { useShellEvent } from "./shell-bus";
import { resolveUserDisplayName, type DisplayNamePrincipal } from "./user-display-name";
import { defaultLearningClient } from "../services/learning-client";

export interface DesktopLiveTelemetry {
  displayName: string;
  resumeName: string;
  resumeCount: number;
  targetRole: string;
  topCompany: string;
  topExperienceTitle: string;
  experienceCount: number;
  factBulletCount: number;
  issueCount: number;
  verifiedRatio: number; // 0..100
  readinessScore: number; // same formula as ContinuityHomeWorkspace
  opportunityCount: number;
  interviewCount: number;
  pendingCount: number; // real attention tasks + due retests + actionable jobs
  totalTasksCount: number;
  configuredProvider?: string;
  configuredModel?: string;
  activeResumeTab?: "content" | "design";
}

export interface DesktopLiveCounts {
  opportunityCount: number;
  interviewCount: number;
  actionableJobCount: number;
  attentionTaskCount: number;
  dueRetestCount: number;
  pendingCount: number;
  totalTasksCount: number;
  trainingCount: number;
  loading: boolean;
}

export interface ComputeDesktopResumeTelemetryParams {
  factBase: FactBase;
  activeResume?: Pick<ResumeView, "name"> | null;
  resumeName?: string;
  resumeCount?: number;
  issues?: readonly Pick<ClaimIssue, "code">[] | readonly unknown[];
  issueCount?: number;
  locale?: "zh" | "en";
  principal?: DisplayNamePrincipal | null;
  counts?: Partial<
    Pick<
      DesktopLiveCounts,
      "opportunityCount" | "interviewCount" | "pendingCount" | "totalTasksCount" | "trainingCount"
    >
  >;
  opportunityCount?: number;
  interviewCount?: number;
  pendingCount?: number;
  totalTasksCount?: number;
  trainingCount?: number;
  configuredProvider?: string;
  configuredModel?: string;
  activeResumeTab?: "content" | "design";
}

const ATTENTION_STATUSES = new Set<AgentTaskSummary["status"]>([
  "interrupted",
  "awaiting_review",
  "awaiting_answer",
  "paused",
  "budget_exhausted",
]);

const ACTIONABLE_STAGES = new Set<Opportunity["application"]["stage"]>([
  "saved",
  "evaluating",
  "preparing",
  "interview",
]);

function pickLocalizedText(
  value: { zh?: string; en?: string } | undefined,
  locale: "zh" | "en",
): string {
  if (!value) return "";
  return (locale === "en" ? value.en || value.zh : value.zh || value.en)?.trim() ?? "";
}

export function computeDesktopResumeTelemetry(
  params: ComputeDesktopResumeTelemetryParams,
): DesktopLiveTelemetry {
  const locale = params.locale ?? "zh";
  const { factBase } = params;
  const principal = params.principal !== undefined ? params.principal : currentPrincipal();

  const displayName = resolveUserDisplayName(factBase, principal, {
    locale,
    fallback: locale === "en" ? "Welcome back" : "欢迎回来",
  });

  const rawResumeName = params.resumeName?.trim() || params.activeResume?.name?.trim() || "";
  const resumeName =
    !rawResumeName || rawResumeName === "Default"
      ? locale === "en"
        ? "My resume"
        : "我的简历"
      : rawResumeName;

  const resumeCount =
    params.resumeCount !== undefined && Number.isFinite(params.resumeCount)
      ? Math.max(0, Math.floor(params.resumeCount))
      : 1;

  const targetRoles = factBase.profile.targetRoles
    .map((role) => pickLocalizedText(role, locale))
    .filter(Boolean);
  const targetRole = targetRoles[0] ?? pickLocalizedText(factBase.profile.headline, locale);

  const primaryExperience =
    factBase.experiences.find((item) => item.type === "work") ?? factBase.experiences[0];
  const topCompany =
    pickLocalizedText(primaryExperience?.org, locale) ||
    pickLocalizedText(primaryExperience?.projectName, locale);
  const topExperienceTitle = pickLocalizedText(primaryExperience?.title, locale);

  const experienceCount = factBase.experiences.length;
  const factBulletCount = factBase.experiences.reduce((sum, item) => sum + item.claims.length, 0);
  const issueCount = Math.max(0, params.issueCount ?? params.issues?.length ?? 0);

  const opportunityCount = Math.max(
    0,
    params.opportunityCount ?? params.counts?.opportunityCount ?? 0,
  );
  const interviewCount = Math.max(
    0,
    params.interviewCount ?? params.counts?.interviewCount ?? 0,
  );
  const pendingCount = Math.max(0, params.pendingCount ?? params.counts?.pendingCount ?? 0);
  const totalTasksCount = Math.max(
    0,
    params.totalTasksCount ?? params.counts?.totalTasksCount ?? 0,
  );
  const trainingCount = Math.max(0, params.trainingCount ?? params.counts?.trainingCount ?? 0);

  const verifiedRatio =
    factBulletCount > 0
      ? Math.max(
          0,
          Math.min(
            100,
            Math.round(
              ((factBulletCount - Math.min(factBulletCount, issueCount)) / factBulletCount) * 100,
            ),
          ),
        )
      : issueCount === 0
        ? 100
        : 0;

  const readinessScore = Math.max(
    12,
    Math.min(
      100,
      Math.round(
        verifiedRatio * 0.55 +
          (experienceCount > 0 ? 25 : 0) +
          (opportunityCount > 0 ? 10 : 0) +
          (trainingCount > 0 ? 10 : 0),
      ),
    ),
  );

  return {
    displayName,
    resumeName,
    resumeCount,
    targetRole,
    topCompany,
    topExperienceTitle,
    experienceCount,
    factBulletCount,
    issueCount,
    verifiedRatio,
    readinessScore,
    opportunityCount,
    interviewCount,
    pendingCount,
    totalTasksCount,
    ...(params.configuredProvider ? { configuredProvider: params.configuredProvider } : {}),
    ...(params.configuredModel ? { configuredModel: params.configuredModel } : {}),
    ...(params.activeResumeTab ? { activeResumeTab: params.activeResumeTab } : {}),
  };
}

interface RemoteContinuitySnapshot {
  kernel: AutopilotKernelTelemetry;
  training: TrainingSummary[];
}

async function fetchRemoteContinuitySnapshot(ownerId: string): Promise<RemoteContinuitySnapshot> {
  const [kernel, training] = await Promise.all([
    fetchAutopilotKernelTelemetry(ownerId),
    defaultLearningClient.training.list().catch(() => [] as TrainingSummary[]),
  ]);
  return { kernel, training };
}

export function useDesktopLiveCounts(active: boolean): DesktopLiveCounts {
  const staticPreview = isStaticPublicPreview();
  const ownerId = currentPrincipal()?.id;

  const [initialOwnerId] = useState(ownerId);
  const [localReady, setLocalReady] = useState(
    () => typeof window === "undefined" || typeof window.requestIdleCallback !== "function",
  );
  const [opportunities, setOpportunities] = useState<Opportunity[]>(() =>
    typeof window === "undefined" || typeof window.requestIdleCallback !== "function"
      ? (peekOpportunityLibrary().library?.jobs ?? [])
      : [],
  );

  useEffect(() => {
    if (!active) return;
    if (!localReady) {
      const idleId = window.requestIdleCallback(
        () => {
          setLocalReady(true);
          setOpportunities(peekOpportunityLibrary().library?.jobs ?? []);
        },
        { timeout: 500 },
      );
      return () => window.cancelIdleCallback(idleId);
    }
    if (ownerId !== initialOwnerId) {
      setOpportunities(peekOpportunityLibrary().library?.jobs ?? []);
    }
    return undefined;
  }, [active, localReady, ownerId, initialOwnerId]);

  useShellEvent("betterme:opportunities-updated", () => {
    if (!active) return;
    setOpportunities(peekOpportunityLibrary().library?.jobs ?? []);
  });

  const [remoteReady, setRemoteReady] = useState(false);
  useEffect(() => {
    if (!active || staticPreview || !ownerId || remoteReady) return;
    let idleId: number | null = null;
    let timer: number | null = null;
    const schedule = (delayMs: number) => {
      timer = window.setTimeout(() => {
        timer = null;
        if (msSinceLastUserActivity() < 2_500) {
          schedule(3_000);
          return;
        }
        if (typeof window.requestIdleCallback === "function") {
          idleId = window.requestIdleCallback(() => {
            if (msSinceLastUserActivity() < 2_500) {
              schedule(3_000);
              return;
            }
            setRemoteReady(true);
          }, { timeout: 1_500 });
        } else {
          setRemoteReady(true);
        }
      }, delayMs);
    };
    schedule(9_000);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      if (idleId !== null && typeof window.cancelIdleCallback === "function") {
        window.cancelIdleCallback(idleId);
      }
    };
  }, [active, staticPreview, ownerId, remoteReady]);

  const swrKey = active && remoteReady && ownerId && !staticPreview ? `desktop-live-counts:${ownerId}` : null;
  const remote = useSWR(swrKey, () => fetchRemoteContinuitySnapshot(ownerId!), {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
    keepPreviousData: true,
    dedupingInterval: 15_000,
  });

  return useMemo(() => {
    const kernel = ownerId && !staticPreview ? (remote.data?.kernel ?? EMPTY_AUTOPILOT_TELEMETRY) : EMPTY_AUTOPILOT_TELEMETRY;
    const training = ownerId && !staticPreview ? (remote.data?.training ?? []) : [];

    const opportunityCount = opportunities.length;
    const interviewCount = opportunities.filter(
      (job) => job.application.stage === "interview",
    ).length;
    const actionableJobCount = opportunities.filter((job) =>
      ACTIONABLE_STAGES.has(job.application.stage),
    ).length;
    const attentionTaskCount = kernel.tasks.filter((task) =>
      ATTENTION_STATUSES.has(task.status),
    ).length;
    const dueRetestCount = training.filter((kit) => kit.stage === "retest").length;
    const pendingCount = attentionTaskCount + dueRetestCount + actionableJobCount;
    const totalTasksCount = kernel.totalTasks;
    const trainingCount = training.length;

    return {
      opportunityCount,
      interviewCount,
      actionableJobCount,
      attentionTaskCount,
      dueRetestCount,
      pendingCount,
      totalTasksCount,
      trainingCount,
      loading: Boolean(remote.isLoading),
    };
  }, [opportunities, ownerId, remote.data, remote.isLoading, staticPreview]);
}
