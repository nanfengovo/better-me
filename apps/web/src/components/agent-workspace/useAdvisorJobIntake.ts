import type { z } from "zod";
import { useEffect, useMemo, useRef, useState } from "react";
import type { JdIntakeTask } from "@better-me/agent-contracts";
import type { UiTranslator } from "../../lib/ui-preferences";
import { isPerfLiteActive } from "../../lib/perf-remediation";
import { localBridgeHeaders } from "../../lib/local-bridge-client";
import { extractJobLink } from "../../lib/job-link";
import { applyJdMetadata, extractAndParseJobLink, type ParsedJobInfo } from "../../lib/jd-link-parser";
import { defaultJdIntakeTaskClient } from "../../services/jd-intake-task-client";
import { triggerAgentGuide } from "../../lib/agent-guide";
import {
  BrowserJobSchema,
  advisorJobDraft,
  captureAdvisorJobDraft,
  switchAdvisorJob,
  type AdvisorRecoverySchema,
} from "../../lib/advisor-recovery";

type AdvisorRecovery = z.infer<typeof AdvisorRecoverySchema>;
import type { useAgentTaskRuntime } from "../../lib/agent-task-runtime";

export interface SampleJobPreset {
  id: string;
  chip: string;
  title: string;
  company: string;
  salary: string;
  location: string;
  description: string;
}

export interface UseAdvisorJobIntakeArgs {
  workspaceKey: string;
  agentWorkspaceKey?: string;
  browserReadingAvailable: boolean;
  jobPaneActive: boolean;
  recoveryValue: AdvisorRecovery;
  saveAdvisor: (update: (previous: AdvisorRecovery) => AdvisorRecovery) => void;
  linkInputValue: string;
  setLinkInputValue: (value: string) => void;
  taskRuntime: ReturnType<typeof useAgentTaskRuntime>;
  showLeftPage: (next: "jd" | "chat") => void;
  setMobilePane: (pane: "material" | "result") => void;
  leaveJobConversation: () => void;
  t: UiTranslator;
}

export function useAdvisorJobIntake({
  workspaceKey,
  agentWorkspaceKey,
  browserReadingAvailable,
  jobPaneActive,
  recoveryValue,
  saveAdvisor,
  linkInputValue,
  setLinkInputValue,
  taskRuntime,
  showLeftPage,
  setMobilePane,
  leaveJobConversation,
  t,
}: UseAdvisorJobIntakeArgs) {
  const { browserJob, lastBrowserSyncAt } = recoveryValue;
  const [isLinkInputOpen, setIsLinkInputOpen] = useState(true);
  const [isExtractingLink, setIsExtractingLink] = useState(false);
  const [extractingStepMessage, setExtractingStepMessage] = useState<string | null>(null);
  const intakeObserver = useRef<AbortController | undefined>(undefined);
  const intakeVersion = useRef(0);
  const [intakeTask, setIntakeTask] = useState<JdIntakeTask>();
  const [intakeBase, setIntakeBase] = useState<ParsedJobInfo>();
  const [intakeResumeConsent, setIntakeResumeConsent] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [linkSuccessNotice, setLinkSuccessNotice] = useState<string | null>(null);

  useEffect(() => {
    const invalidate = () => {
      intakeVersion.current++;
      intakeObserver.current?.abort();
    };
    invalidate();
    setIntakeTask(undefined);
    setIntakeBase(undefined);
    setIntakeResumeConsent(false);
    setIsExtractingLink(false);
    return invalidate;
  }, [taskRuntime.key]);

  function cancelIntake() {
    intakeVersion.current++;
    intakeObserver.current?.abort();
    setIntakeTask(undefined);
    setIntakeBase(undefined);
    setIntakeResumeConsent(false);
    setIsExtractingLink(false);
    setExtractingStepMessage(null);
    setLinkError(null);
    setLinkSuccessNotice(null);
  }

  const lastBrowserSync = useRef(Math.max(Date.now(), lastBrowserSyncAt ?? 0));
  useEffect(() => {
    if (!jobPaneActive || !browserReadingAvailable) return;
    let request: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    const isVisible = () => document.visibilityState !== "hidden";
    const resolveNextDelayMs = () => {
      if (isPerfLiteActive()) return 15_000;
      const focused = typeof document.hasFocus === "function" ? document.hasFocus() : true;
      return focused ? 8_000 : 3_500;
    };
    const scheduleNext = () => {
      if (disposed) return;
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        poll();
      }, resolveNextDelayMs());
    };
    const checkSync = async () => {
      if (request || !isVisible()) return;
      const controller = new AbortController();
      request = controller;
      try {
        const resp = await fetch("/api/jd/sync-extension", { headers: localBridgeHeaders, signal: controller.signal });
        if (!resp.ok) return;
        const data = (await resp.json()) as { latest?: unknown };
        const parsed = BrowserJobSchema.safeParse(data.latest);
        if (controller.signal.aborted || !isVisible() || !parsed.success || parsed.data.syncedAt <= lastBrowserSync.current) return;
        const latest = parsed.data;
        lastBrowserSync.current = latest.syncedAt;
        saveAdvisor((previous) => ({ ...previous, browserJob: latest, lastBrowserSyncAt: latest.syncedAt }));
      } catch {
        /* A missed poll can be retried on the next refresh. */
      } finally {
        if (request === controller) request = undefined;
        if (!disposed && isVisible()) scheduleNext();
      }
    };
    const poll = () => {
      if (disposed || !isVisible()) return;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      void checkSync();
    };
    const visibilityChanged = () => {
      if (document.visibilityState === "hidden") {
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
        request?.abort();
        request = undefined;
      } else poll();
    };
    poll();
    window.addEventListener("focus", poll);
    document.addEventListener("visibilitychange", visibilityChanged);
    return () => {
      disposed = true;
      if (timer !== undefined) clearTimeout(timer);
      request?.abort();
      window.removeEventListener("focus", poll);
      document.removeEventListener("visibilitychange", visibilityChanged);
    };
  }, [jobPaneActive, browserReadingAvailable, saveAdvisor]);

  function importBrowserJob() {
    if (!browserJob) return;
    cancelIntake();
    saveAdvisor((previous) => ({
      ...previous,
      ...advisorJobDraft(browserJob),
      beforeBrowserImport: previous.beforeBrowserImport ?? captureAdvisorJobDraft(previous),
      isEditingJob: Boolean(previous.currentJob?.description),
      browserJob: undefined,
    }));
    setIsLinkInputOpen(false);
    showLeftPage("jd");
    setMobilePane("material");
  }

  function restoreBrowserDraft() {
    cancelIntake();
    saveAdvisor((previous) =>
      previous.beforeBrowserImport
        ? {
            ...previous,
            ...previous.beforeBrowserImport,
            beforeBrowserImport: undefined,
            isEditingJob: Boolean(previous.currentJob?.description) || previous.beforeBrowserImport.isEditingJob,
          }
        : previous,
    );
    setIsLinkInputOpen(true);
    showLeftPage("jd");
    setMobilePane("material");
  }

  function restoreUnassignedDraft() {
    cancelIntake();
    leaveJobConversation();
    saveAdvisor((previous) => ({ ...switchAdvisorJob(previous, null), jobSeed: previous.jobSeed }));
    setIsLinkInputOpen(true);
    showLeftPage("jd");
    setMobilePane("material");
  }

  const sampleJobs = useMemo<SampleJobPreset[]>(
    () => [
      {
        id: "frontend",
        chip: t("前端 / 全栈", "Frontend / Full-stack"),
        title: "资深前端/全栈架构师",
        company: "某知名高科技企业",
        salary: "35k-50k · 16薪",
        location: "上海 / 远程",
        description: `岗位职责：\n1. 负责核心业务中台与高并发系统架构演进，主导微前端与组件库技术标准落地；\n2. 推进系统性能治理与工程化建设，首屏性能与交互流畅度达到行业领先水平；\n3. 协同后端与产品团队，落地多端一体化与自动化测试流程，保障系统 99.99% 高可用；\n4. 深度探索前沿 AI Agent 与大语言模型在研发流程及产品功能中的结合与落地。\n\n任职要求：\n1. 本科及以上学历，5年以上现代前端或全栈工程经验，有大型分布式/高流量系统经验；\n2. 熟练掌握 React / TypeScript / Node.js 等核心栈，具备优秀的系统架构设计与抽象能力；\n3. 具备扎实的工程化与性能调优功底，有实际性能指标量化突破经验者优先；\n4. 优秀的沟通协调、跨团队推动能力与自驱攻坚精神。`,
      },
      {
        id: "backend",
        chip: t("后端 / 云原生", "Backend / Cloud"),
        title: "资深后端开发工程师",
        company: "某互联网平台",
        salary: "30k-45k · 15薪",
        location: "北京 / 深圳",
        description: `岗位职责：\n1. 负责核心交易与中台服务设计与演进，保障高可用与可观测；\n2. 主导 Go / 云原生技术栈落地，优化容量与延迟；\n3. 协同前端与 SRE 完善发布与故障演练。\n\n任职要求：\n1. 本科及以上，5 年及以上后端经验；\n2. 熟练掌握 Go 或 Java，熟悉 Kubernetes 与微服务；\n3. 有高并发或分布式系统落地经验优先。`,
      },
      {
        id: "ai",
        chip: t("AI 应用全栈", "AI Full-stack"),
        title: "AI 应用全栈工程师",
        company: "某 AI 产品公司",
        salary: "40k-65k · 16薪",
        location: "杭州 / 远程",
        description: `岗位职责：\n1. 将 Agent / LLM 能力接入产品与内部工具；\n2. 负责前后端一体交付与评测链路；\n3. 跟进模型成本、延迟与质量指标。\n\n任职要求：\n1. 熟悉 TypeScript 与至少一种后端语言；\n2. 有 Prompt / Agent 或 RAG 落地经验；\n3. 关注事实核验与可追溯输出。`,
      },
    ],
    [t],
  );

  function loadSampleJob(preset: SampleJobPreset) {
    setMobilePane("material");
    cancelIntake();
    saveAdvisor((previous) => ({
      ...previous,
      ...advisorJobDraft(preset),
      isEditingJob: previous.isEditingJob,
      beforeBrowserImport: previous.beforeBrowserImport,
    }));
  }

  const commitParsedFields = (parsed: ParsedJobInfo, fallbackUrl?: string) => {
    saveAdvisor((previous) => ({
      ...previous,
      ...advisorJobDraft({ ...parsed, sourceUrl: parsed.sourceUrl || fallbackUrl }),
      linkInputValue: previous.linkInputValue,
      isEditingJob: previous.isEditingJob,
      beforeBrowserImport: previous.beforeBrowserImport,
    }));
  };

  const handleExtractLink = async (overrideInput?: string, forceMode?: "static" | "browser" | "auto-browser", authorizeModel = false) => {
    if (forceMode === "auto-browser" && !browserReadingAvailable) return;
    const raw = overrideInput ?? linkInputValue;
    if (!raw.trim()) {
      setLinkError(t("请输入或粘贴岗位链接 / 招聘分享文字", "Please enter a job link or share message"));
      return;
    }

    setIsExtractingLink(true);
    setExtractingStepMessage(null);
    setLinkError(null);
    setLinkSuccessNotice(null);

    const normalizedUrl = extractJobLink(raw);
    const inputToProcess = raw.length < 300 && normalizedUrl ? normalizedUrl : raw;

    const controller = new AbortController();
    intakeObserver.current?.abort();
    intakeObserver.current = controller;
    const version = ++intakeVersion.current;
    setIntakeTask(undefined);
    setIntakeBase(undefined);
    setIntakeResumeConsent(false);
    try {
      let parsed: ParsedJobInfo;
      if (forceMode === "auto-browser") {
        setExtractingStepMessage(t("🤖 正在启动自动化浏览器加载岗位...若遇安全验证请协助滑动，系统将自动读取！", "Automated browser active... If captcha appears, complete it and system will auto-read!"));
        parsed = await extractAndParseJobLink(inputToProcess, { signal: controller.signal, mode: "auto-browser" });
      } else {
        try {
          parsed = await extractAndParseJobLink(inputToProcess, { signal: controller.signal, mode: "static" });
        } catch (error) {
          if (version !== intakeVersion.current || controller.signal.aborted) return;
          if (!browserReadingAvailable) throw error;
          setExtractingStepMessage(t("🤖 已启动自动化浏览器接续抓取...若出现滑块验证，请在浏览器中拖动完成，系统将自动继续！", "Automated browser active... If captcha slider appears, please complete it; system will auto-resume!"));
          parsed = await extractAndParseJobLink(inputToProcess, { signal: controller.signal, mode: "auto-browser" });
        }
      }

      if (version !== intakeVersion.current) return;
      if (authorizeModel) {
        taskRuntime.assertSelected();
        setIntakeBase(parsed);
        const task = await defaultJdIntakeTaskClient.generate({
          workspaceKey: `metadata:${workspaceKey}`,
          rootScopeKey: agentWorkspaceKey ?? workspaceKey,
          request: { mode: "metadata", text: parsed.sourceText ?? parsed.description, ...(parsed.sourceUrl ? { sourceUrl: parsed.sourceUrl } : {}) },
          runtime: taskRuntime.runtime,
          preferredRuntimeId: taskRuntime.preferredRuntimeId,
          consent: true,
          signal: controller.signal,
          onTask: (next) => { if (version === intakeVersion.current) setIntakeTask(next); },
        });
        taskRuntime.assertSelected();
        if (version !== intakeVersion.current) return;
        parsed = applyJdMetadata(parsed, task.result!);
      }

      commitParsedFields(parsed, normalizedUrl || undefined);
      setLinkSuccessNotice(t(`已成功提取并填入：${parsed.company} · ${parsed.title}`, `Extracted and filled: ${parsed.company} · ${parsed.title}`));
      triggerAgentGuide({ actionType: "focus", label: `已自动填入目标岗位「${parsed.title}」信息`, text: parsed.title });

      if (!authorizeModel) {
        setTimeout(() => {
          if (version !== intakeVersion.current) return;
          setIsLinkInputOpen(false);
          setLinkSuccessNotice(null);
        }, 2500);
      }
    } catch (err) {
      if (version !== intakeVersion.current || controller.signal.aborted) return;
      setLinkError(err instanceof Error ? err.message : t("未能成功读取岗位链接，请检查网络或直接粘贴 JD 正文", "Failed to extract job link"));
    } finally {
      if (version === intakeVersion.current) {
        setIsExtractingLink(false);
        setExtractingStepMessage(null);
      }
    }
  };

  const resumeMetadata = async () => {
    if (!intakeTask || !intakeBase || !intakeResumeConsent) return;
    const original = intakeTask;
    const base = intakeBase;
    const version = ++intakeVersion.current;
    const controller = new AbortController();
    intakeObserver.current?.abort();
    intakeObserver.current = controller;
    setIntakeResumeConsent(false);
    setIsExtractingLink(true);
    setLinkError(null);
    try {
      taskRuntime.assertSelected();
      const task = await defaultJdIntakeTaskClient.generate({
        workspaceKey: `metadata:${workspaceKey}`,
        rootScopeKey: agentWorkspaceKey ?? workspaceKey,
        request: original.request,
        runtime: taskRuntime.runtime,
        preferredRuntimeId: taskRuntime.preferredRuntimeId,
        consent: true,
        resumeTaskId: original.id,
        signal: controller.signal,
        onTask: (next) => { if (version === intakeVersion.current) setIntakeTask(next); },
      });
      taskRuntime.assertSelected();
      if (version !== intakeVersion.current) return;
      commitParsedFields(applyJdMetadata(base, task.result!));
      setLinkSuccessNotice(t("原任务已返回可核对字段，请审阅表单。", "The original task returned source-backed fields. Review the form."));
    } catch (failure) {
      if (version === intakeVersion.current && !controller.signal.aborted) {
        setLinkError(failure instanceof Error ? failure.message : "模型提取未完成，原任务保留。");
      }
    } finally {
      if (version === intakeVersion.current) setIsExtractingLink(false);
    }
  };

  const pauseMetadataTask = () => {
    if (!intakeTask) return;
    const version = ++intakeVersion.current;
    intakeObserver.current?.abort();
    setIsExtractingLink(false);
    void defaultJdIntakeTaskClient
      .pause(intakeTask.id)
      .then((task) => { if (version === intakeVersion.current) setIntakeTask(task); })
      .catch((failure) => { if (version === intakeVersion.current) setLinkError(failure instanceof Error ? failure.message : "停止结果尚未确认，请核对原任务。"); });
  };

  const handlePasteClipboard = async () => {
    const version = intakeVersion.current;
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.readText) {
        const text = await navigator.clipboard.readText();
        if (text && version === intakeVersion.current) {
          cancelIntake();
          setLinkInputValue(text);
        }
      }
    } catch { /* Ignore clipboard permission or support error */ }
  };

  const handlePasteClipboardAndExtract = async () => {
    const version = intakeVersion.current;
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.readText) {
        const text = await navigator.clipboard.readText();
        if (text?.trim() && version === intakeVersion.current) {
          setLinkInputValue(text.slice(0, 300));
          await handleExtractLink(text);
        }
      }
    } catch { /* Ignore clipboard permission or support error */ }
  };

  return {
    isLinkInputOpen,
    setIsLinkInputOpen,
    isExtractingLink,
    extractingStepMessage,
    intakeTask,
    intakeResumeConsent,
    setIntakeResumeConsent,
    linkError,
    linkSuccessNotice,
    sampleJobs,
    cancelIntake,
    importBrowserJob,
    restoreBrowserDraft,
    restoreUnassignedDraft,
    loadSampleJob,
    handleExtractLink,
    resumeMetadata,
    pauseMetadataTask,
    handlePasteClipboard,
    handlePasteClipboardAndExtract,
  };
}
