import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { z } from "zod";
import { ChevronRight, Cpu, FileCheck2, ShieldCheck, GitBranch, ScanLine, Swords, Orbit, Telescope, Boxes, Share2, History, Loader2 } from "lucide-react";
import type { ProjectedResume } from "@better-me/core";
import type { ResumeEditContext } from "@better-me/agent-contracts";
import { StudioOperationSchema, type StudioContext, type StudioLocalRuntime, type StudioOperation, type StudioClaimSchema } from "@better-me/agent-contracts/career-studio";
import { captureIdentityLease } from "../lib/identity";
import { readOpportunityLibrary, type Opportunity } from "../lib/opportunities";
import { createCareerStudioClient, careerStudioError, type StudioRequest } from "../services/career-studio-client";
import { CareerAnalysisPanel, type CommitteeAttempt } from "./CareerAnalysisPanel";
import { CareerEvidenceInbox } from "./CareerEvidenceInbox";
import { CareerJobObservationEditor, emptyCareerJobObservation, parseCareerJobObservation, type CareerJobObservationDraft } from "./CareerJobObservationEditor";
import { CareerArchitectureLab } from "./CareerArchitectureLab";
import { CareerLayoutPanel, type CareerLayoutFinalExportRequest } from "./CareerLayoutPanel";
import { CareerTrustPanel } from "./CareerTrustPanel";
import { CareerReplayFeedbackPanel } from "./CareerReplayFeedbackPanel";
import { createCareerArchitectureAdapters } from "../services/career-architecture-client";
import { createCareerLayoutModelAdapter } from "../services/career-layout-model";
import type { ArchitectureBinding, ArchitectureEvidence } from "../lib/architecture-lab";
import type { CareerLayoutAdoptionContext, CareerLayoutAdoptionReceipt } from "../lib/career-studio-layout";
import type { CommitteeWordingApproval } from "../lib/studio-committee-adoption";
import { sameLayoutScope, type LayoutCandidate, type LayoutScope } from "../lib/layout-compiler";
import "./CareerStudioWorkspace.css";
import { useUiPreferences } from "../lib/ui-preferences";

type Tab = "committee" | "simulation" | "layout" | "architecture" | "harvest" | "forensics" | "spatial" | "trust" | "replay";
type Claim = z.infer<typeof StudioClaimSchema>;
export interface CareerStudioWorkspaceProps {
  active: boolean; workspaceKey: string; resumeId: string; sourceFingerprint: string; resume: ProjectedResume; resumeEditContext?: ResumeEditContext;
  onApplyWording?(proposal: CommitteeWordingApproval): Promise<{ ok: boolean; message?: string }>;
  onAdoptLayout?(candidate: LayoutCandidate, context: CareerLayoutAdoptionContext): Promise<CareerLayoutAdoptionReceipt>;
  onAdoptEvidence?(entryId: string, expectedReviewHash: string): Promise<{ versionId: string; statementId: string }>;
}
const tabs = [{ id: "committee", label: "多角色复核", detail: "01", icon: Swords }, { id: "simulation", label: "技能推演", detail: "02", icon: GitBranch }, { id: "layout", label: "排版闭环", detail: "03", icon: ScanLine },
  { id: "spatial", label: "证据星图", detail: "04", icon: Orbit }, { id: "architecture", label: "面试白板", detail: "05", icon: Boxes }, { id: "harvest", label: "高光收件箱", detail: "06", icon: Telescope },
  { id: "forensics", label: "岗位取证", detail: "07", icon: ShieldCheck }, { id: "trust", label: "公开与隐私", detail: "08–10", icon: Share2 }, { id: "replay", label: "面试复盘与回放", detail: "11–12", icon: History }] as const;
const client = createCareerStudioClient();
const exportReadiness = z.enum(["not_configured", "configured", "unavailable"]);
const exportCapabilities = z.object({ pdf: exportReadiness, docx: exportReadiness }).strict();
const canonicalId = (value: string) => value.replace(/[^A-Za-z0-9_.:-]/g, "-").slice(0, 130) || "selected";
const validDate = (value: string | undefined) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const skillList = (value: string) => [...new Set(value.split(/[,，]/).map(s => s.trim()).filter(Boolean))].slice(0, 100);

const studioSpotlightFrames = new WeakMap<HTMLElement, number>();
function isStudioReducedMotion(target?: HTMLElement) {
  return typeof document !== "undefined" && (
    document.documentElement.dataset.reduceMotion === "true" ||
    document.documentElement.dataset.reducedMotion === "true" ||
    Boolean(target?.closest('[data-reduced-motion="true"]')) ||
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true
  );
}

function handleStudioSpotlightMove(event: PointerEvent<HTMLElement>) {
  if (event.pointerType === "touch" || isStudioReducedMotion(event.currentTarget)) return;
  const target = event.currentTarget;
  const clientX = event.clientX;
  const clientY = event.clientY;
  if (studioSpotlightFrames.has(target)) return;
  const frame = requestAnimationFrame(() => {
    studioSpotlightFrames.delete(target);
    const rect = target.getBoundingClientRect();
    target.style.setProperty("--spot-x", `${clientX - rect.left}px`);
    target.style.setProperty("--spot-y", `${clientY - rect.top}px`);
    target.style.setProperty("--spot-opacity", "1");
  });
  studioSpotlightFrames.set(target, frame);
}

function handleStudioSpotlightLeave(event: PointerEvent<HTMLElement>) {
  const target = event.currentTarget;
  const pending = studioSpotlightFrames.get(target);
  if (pending !== undefined) {
    cancelAnimationFrame(pending);
    studioSpotlightFrames.delete(target);
  }
  target.style.setProperty("--spot-opacity", "0");
}

export function CareerStudioWorkspace(props: CareerStudioWorkspaceProps) {
  const { t } = useUiPreferences();
  const [tab, setTab] = useState<Tab>("committee"), [runtimes, setRuntimes] = useState<StudioLocalRuntime[]>([]), [runtime, setRuntime] = useState<StudioLocalRuntime>();
  const [context, setContext] = useState<StudioContext>(), [claims, setClaims] = useState<Claim[]>([]), [selected, setSelected] = useState<string[]>([]), [library, setLibrary] = useState<Opportunity[]>([]), [jobIds, setJobIds] = useState<string[]>([]), [jobSkills, setJobSkills] = useState<Record<string, string>>({});
  const [jobObservations, setJobObservations] = useState<Record<string, CareerJobObservationDraft>>({});
  const [consent, setConsent] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState(""), [operations, setOperations] = useState<Record<string, StudioOperation>>({});
  const [committeeAttempt, setCommitteeAttempt] = useState<CommitteeAttempt>();
  const lifetime = useRef<AbortController>(new AbortController()), contextRef = useRef(context), latest = useRef(props), sessionGeneration = useRef(1);
  const adopting = useRef<{ contextId: string } | undefined>(undefined), pendingInvalidation = useRef<string | undefined>(undefined);
  const lease = useRef(captureIdentityLease()); latest.current = props; contextRef.current = context;
  const layoutSource = useRef<{ contextId: string; resume: ProjectedResume } | undefined>(undefined);
  const ownLayoutSave = useRef<{ sourceFingerprint: string; message: string } | undefined>(undefined);
  // The authorized context owns a frozen projection. In particular, an own CAS
  // save updates App props before its asynchronous version readback finishes;
  // forwarding that projection would remount the Panel and abort the receipt.
  // External changes still fail getScope immediately and revoke this context.
  if (layoutSource.current?.contextId !== context?.id) layoutSource.current = context
    ? { contextId: context.id, resume: JSON.parse(JSON.stringify(props.resume)) as ProjectedResume } : undefined;
  const architectureEvidence = useRef<{ contextId: string; evidence: ArchitectureEvidence[] } | undefined>(undefined);
  const architectureRuntime = useRef(runtime); architectureRuntime.current = runtime;
  if (architectureEvidence.current?.contextId !== context?.id) architectureEvidence.current = context ? { contextId: context.id,
    evidence: context.claims.map(claim => ({ id: claim.id, label: "本人选择的原句（自述，非独立源码证据）", excerpt: claim.text })) } : undefined;
  const fields = useMemo(() => props.resumeEditContext?.experiences.flatMap((e, ei) => e.claims.map((c, ci) => ({ id: `claim-${ei}-${ci}`, label: `${e.organization} · ${e.title}`, targetRef: c.targetRef, text: c.text, tags: c.tags }))) ?? [], [props.resumeEditContext]);
  const targets = useMemo(() => Object.fromEntries(fields.map(f => [f.id, f.targetRef])), [fields]);
  useEffect(() => { setClaims(fields.map(f => ({ id: f.id, text: f.text, skillIds: f.tags ?? [], contribution: "unknown", confirmedByUser: false, confirmedNumericTokens: [] }))); setSelected([]); setConsent(false); }, [fields]);
  useEffect(() => { setConsent(false); }, [selected, jobIds, claims, jobSkills, jobObservations, runtime]);
  const invalidate = useCallback(() => {
    adopting.current = undefined; pendingInvalidation.current = undefined;
    const previous = contextRef.current; contextRef.current = undefined; lifetime.current.abort(); lifetime.current = new AbortController(); setContext(undefined); setOperations({}); setCommitteeAttempt(undefined); setConsent(false);
    if (previous) void client.request("/context/revoke", { contextId: previous.id }).catch(() => {});
  }, []);
  useEffect(() => {
    const selectedContext = contextRef.current;
    if (selectedContext && (selectedContext.sourceFingerprint !== props.sourceFingerprint || selectedContext.resumeId !== props.resumeId || selectedContext.workspaceKey !== props.workspaceKey)) {
      if (adopting.current?.contextId === selectedContext.id) pendingInvalidation.current = selectedContext.id;
      else { invalidate(); setNotice(ownLayoutSave.current?.sourceFingerprint === props.sourceFingerprint
        ? `${ownLayoutSave.current.message} 旧分析授权已关闭，请重新选择新版本。`
        : "原稿已变化，旧分析授权已关闭；历史产物仍保留，不会自动应用旧结果。请重新选择资料。"); }
    }
  }, [props.sourceFingerprint, props.resumeId, props.workspaceKey, invalidate]);
  useEffect(() => {
    // Development StrictMode replays setup/cleanup while keeping refs. A retired
    // mount's controller is not the authorization of the replayed live mount.
    if (lifetime.current.signal.aborted) lifetime.current = new AbortController();
    return () => { lifetime.current.abort(); const selectedContext = contextRef.current; if (selectedContext) void client.request("/context/revoke", { contextId: selectedContext.id }).catch(() => {}); };
  }, []);
  const run = async (work: () => Promise<unknown>) => { if (busy) return; setBusy(true); setError(""); try { await work(); } catch (cause) { setError(careerStudioError(cause)); } finally { setBusy(false); } };
  const scopedRequest: StudioRequest = useCallback(async (route, body, signal) => {
    lease.current.assert(); const selectedContext = contextRef.current;
    if (!selectedContext || selectedContext.ownerId !== lease.current.ownerId || selectedContext.sourceFingerprint !== latest.current.sourceFingerprint || selectedContext.resumeId !== latest.current.resumeId) throw new Error("资料已变化，请重新选择授权。");
    const token = lifetime.current.signal, result = await client.request(route, body, signal ? AbortSignal.any([token, signal]) : token);
    lease.current.assert(); if (token.aborted || contextRef.current?.id !== selectedContext.id || latest.current.sourceFingerprint !== selectedContext.sourceFingerprint) throw new Error("晚结果未采用：资料或授权已变化。");
    return result;
  }, []);
  const onOperation = useCallback((operation: StudioOperation) => { if (operation.contextId === contextRef.current?.id) setOperations(previous => ({ ...previous, [operation.kind]: operation })); }, []);
  const onCommitteeAttempt = useCallback((contextId: string, attempt: CommitteeAttempt | undefined) => {
    if (contextRef.current?.id === contextId && !lifetime.current.signal.aborted && !lease.current.signal.aborted) setCommitteeAttempt(attempt);
  }, []);
  useEffect(() => {
    if (!context || !props.active) return;
    const running = Object.values(operations).filter(o => o.status === "running" && o.taskStatus !== "ready"); if (!running.length) return;
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try { for (const operation of running) { const result = StudioOperationSchema.parse(await scopedRequest("/operation/read", { contextId: context.id, operationId: operation.id }, controller.signal)); if (!controller.signal.aborted) onOperation(result); } }
      catch (cause) { if (!controller.signal.aborted) setError(careerStudioError(cause)); }
      if (!controller.signal.aborted) timer = setTimeout(() => void poll(), 1500);
    }; timer = setTimeout(() => void poll(), 1200); return () => { controller.abort(); clearTimeout(timer); };
  }, [context, operations, props.active, scopedRequest, onOperation]);
  const scope = useMemo<LayoutScope | undefined>(() => context ? { ownerId: context.ownerId, sessionGeneration: sessionGeneration.current, documentId: context.resumeId, revision: context.sourceFingerprint, contentHash: context.sourceFingerprint } : undefined, [context]);
  const getScope = useCallback((): LayoutScope => {
    lease.current.assert(); const current = contextRef.current; if (!current || current.resumeId !== latest.current.resumeId
      || (adopting.current?.contextId !== current.id && current.sourceFingerprint !== latest.current.sourceFingerprint && ownLayoutSave.current?.sourceFingerprint !== latest.current.sourceFingerprint)) throw new Error("排版授权已变化。");
    return { ownerId: current.ownerId, sessionGeneration: sessionGeneration.current, documentId: current.resumeId, revision: latest.current.sourceFingerprint, contentHash: latest.current.sourceFingerprint };
  }, []);
  const architectureBinding: ArchitectureBinding | undefined = scope && context ? { ownerId: scope.ownerId, sessionGeneration: scope.sessionGeneration, projectId: context.resumeId, revision: scope.revision, contentHash: scope.contentHash } : undefined;
  const getArchitectureBinding = useCallback((): ArchitectureBinding => { const current = getScope(), ctx = contextRef.current; if (!ctx) throw new Error("架构来源已失效。"); return { ownerId: current.ownerId, sessionGeneration: current.sessionGeneration, projectId: ctx.resumeId, revision: current.revision, contentHash: current.contentHash }; }, [getScope]);
  const getArchitectureEvidence = useCallback(() => { getArchitectureBinding(); const current = architectureEvidence.current;
    if (!current || current.contextId !== contextRef.current?.id) throw new Error("当前架构引用库存已失效。"); return current.evidence;
  }, [getArchitectureBinding]);
  const updateArchitectureEvidence = (evidence: readonly ArchitectureEvidence[]) => { getArchitectureBinding(); const current = contextRef.current;
    if (current) architectureEvidence.current = { contextId: current.id, evidence: evidence.map(item => ({ ...item })) };
  };
  const architecture = useMemo(() => context ? createCareerArchitectureAdapters({ contextId: context.id, workspaceKey: context.workspaceKey, runtime, request: scopedRequest,
    getCurrentBinding: getArchitectureBinding, getCurrentEvidence: getArchitectureEvidence, getCurrentRuntime: () => architectureRuntime.current }) : undefined, [context, runtime, scopedRequest, getArchitectureBinding, getArchitectureEvidence]);
  const layoutModel = useMemo(() => context && scope && runtime ? createCareerLayoutModelAdapter({ contextId: context.id, scope, runtime, getCurrentScope: getScope, getCurrentRuntime: () => runtime,
    request: async (body, signal) => { const result = z.object({ output: z.unknown(), contextId: z.string(), inputHash: z.string(), runtime: z.object({ model: z.string(), modelDigest: z.string() }).passthrough(), adopted: z.literal(false) }).parse(await scopedRequest("/model", body, signal)); return { ...result, output: result.output }; }, reviewUsesFreshContext: true }) : undefined, [context, scope, runtime, getScope, scopedRequest]);
  const probeFinalExport = useCallback(async (signal: AbortSignal) =>
    exportCapabilities.parse(await scopedRequest("/layout/export/capabilities", undefined, signal)), [scopedRequest]);
  const finalExporter = useMemo(() => context ? async (request: CareerLayoutFinalExportRequest) => {
    const { createCareerFinalExporter } = await import("../services/career-final-export");
    return createCareerFinalExporter({ contextId: context.id, request: scopedRequest, getCurrentScope: getScope })(request);
  } : undefined, [context, scopedRequest, getScope]);
  const finishAdoption = (token: { contextId: string }) => {
    // A retired callback may finish after explicit reauthorization and a new
    // write. Its finally must not release that write's marker or revoke it.
    if (adopting.current !== token) return;
    adopting.current = undefined;
    if (pendingInvalidation.current === token.contextId) {
      pendingInvalidation.current = undefined;
      setTimeout(() => { if (contextRef.current?.id === token.contextId) invalidate(); }, 100);
    }
  };
  const adoptLayout = async (candidate: LayoutCandidate, adoptionContext: CareerLayoutAdoptionContext) => {
    if (!props.onAdoptLayout) throw new Error("未连接正式版本命令。");
    const selectedContext = contextRef.current, adoptionLease = lease.current;
    if (!selectedContext) throw new Error("排版采用授权已变化，未发出新的写入。");
    if (adopting.current?.contextId === selectedContext.id) throw new Error("当前范围已有采用正在回读，请先核对其结果，不会自动重复写入。");
    const adoptionToken = { contextId: selectedContext.id }; adopting.current = adoptionToken;
    try {
      adoptionLease.assert(); const receipt = await props.onAdoptLayout(candidate, adoptionContext); adoptionLease.assert();
      const currentScope = getScope();
      if (!receipt.versionId?.trim() || !sameLayoutScope(receipt.baseScope, adoptionContext.baseScope)
        || receipt.candidateFingerprint !== adoptionContext.candidateFingerprint
        || adopting.current !== adoptionToken || contextRef.current?.id !== selectedContext.id || latest.current.workspaceKey !== selectedContext.workspaceKey || latest.current.resumeId !== selectedContext.resumeId
        || (receipt.resultScope && (receipt.resultScope.ownerId !== adoptionContext.baseScope.ownerId
          || receipt.resultScope.sessionGeneration !== adoptionContext.baseScope.sessionGeneration || receipt.resultScope.documentId !== adoptionContext.baseScope.documentId))
        || (!sameLayoutScope(adoptionContext.baseScope, currentScope) && !(receipt.resultScope && sameLayoutScope(receipt.resultScope, currentScope)))) throw new Error("正式采用回执与当前版本不符。结果可能未知，请先查看版本历史，不会自动重试。");
      const message = `排版候选已写入并回读正式版本 ${receipt.versionId}。还须分别核对最终PDF和DOCX。`;
      ownLayoutSave.current = { sourceFingerprint: receipt.resultScope?.contentHash ?? adoptionContext.baseScope.contentHash, message };
      setNotice(message); return receipt;
    } catch (cause) {
      try { adoptionLease.assert(); if (contextRef.current?.id === selectedContext.id) setError(careerStudioError(cause)); } catch { /* A retired owner must not publish an old callback error into a new scope. */ }
      throw cause;
    } finally { finishAdoption(adoptionToken); }
  };
  const adoptEvidence = async (entryId: string, expectedReviewHash: string) => {
    if (!props.onAdoptEvidence) throw new Error("未连接正式证据归档命令。");
    const selectedContext = contextRef.current, adoptionLease = lease.current;
    if (!selectedContext) throw new Error("证据采用授权已变化，未发出新的写入。");
    if (adopting.current?.contextId === selectedContext.id) throw new Error("当前范围已有采用正在回读，请先核对其结果，不会自动重复写入。");
    const adoptionToken = { contextId: selectedContext.id }; adopting.current = adoptionToken;
    try {
      adoptionLease.assert(); const receipt = await props.onAdoptEvidence(entryId, expectedReviewHash); adoptionLease.assert();
      if (adopting.current !== adoptionToken || contextRef.current?.id !== selectedContext.id
        || latest.current.workspaceKey !== selectedContext.workspaceKey || latest.current.resumeId !== selectedContext.resumeId) throw new Error("证据归档回执所属范围已变化。结果可能未知，请先查看版本历史，不会自动重试。");
      return receipt;
    } finally { finishAdoption(adoptionToken); }
  };
  const createContext = async (layoutOnly = false) => {
    const creationLease = captureIdentityLease(), creationSignal = lifetime.current.signal;
    lease.current = creationLease; creationLease.assert(); sessionGeneration.current++;
    const originalFingerprint = props.sourceFingerprint, originalResume = props.resumeId, originalWorkspace = props.workspaceKey;
    const assertCreationCurrent = () => {
      creationLease.assert();
      if (creationSignal.aborted || latest.current.sourceFingerprint !== originalFingerprint || latest.current.resumeId !== originalResume || latest.current.workspaceKey !== originalWorkspace) throw new Error("创建期间原稿或授权变化，未保留旧授权。");
    };
    const jobs = layoutOnly ? [] : library.filter(j => jobIds.includes(j.id)).map(j => ({ id: canonicalId(j.id), title: j.title, company: j.company, description: j.description.slice(0, 50_000), sourceUrl: /^https?:\/\//.test(j.sourceUrl) ? j.sourceUrl : null,
      platform: j.sourcePlatform || "manual", capturedAt: validDate(j.collectedAt) ?? new Date().toISOString(), firstSeenAt: validDate(j.firstDiscoveredAt), lastSeenAt: validDate(j.lastVerifiedAt), publishedAt: validDate(j.sourcePublishedAt),
      availability: j.lastVerificationMethod === "source-read" && j.lastVerifiedAt ? j.status === "open" ? "active" as const : j.status === "closed" ? "closed" as const : "unknown" as const : "unknown" as const,
      verifiedAt: j.lastVerificationMethod === "source-read" ? validDate(j.lastVerifiedAt) : null, skillIds: skillList(jobSkills[j.id] ?? ""), salaryText: j.salaryText,
      ...parseCareerJobObservation(jobObservations[j.id] ?? emptyCareerJobObservation(), skillList(jobSkills[j.id] ?? "")) }));
    const result = await client.context({ workspaceKey: canonicalId(props.workspaceKey), resumeId: canonicalId(props.resumeId), sourceFingerprint: originalFingerprint, claims: layoutOnly ? [] : claims.filter(c => selected.includes(c.id)), jobs, consent: true });
    try {
      assertCreationCurrent();
      if (!layoutOnly) await client.request("/runtime/select", { contextId: result.context.id, runtime, consent: true }, creationSignal);
      // Pinning is a separate asynchronous boundary. A source/owner change may
      // have happened while no active context existed for the invalidation effect.
      assertCreationCurrent();
      lifetime.current.abort(); lifetime.current = new AbortController(); ownLayoutSave.current = undefined; setOperations({}); setContext(result.context);
      if (layoutOnly) { setRuntime(undefined); setTab("layout"); }
      setNotice(layoutOnly ? t("仅检查排版，未调用模型。生成最终文件前会另行征求同意。", "Layout only. No model was called. File generation requires separate permission.") : "已创建限时只读快照。本地模型固定，修改原稿后须重新授权。");
    } catch (cause) {
      try { creationLease.assert(); await client.request("/context/revoke", { contextId: result.context.id }); } catch { /* A retired identity must not send its context under a new owner. */ }
      throw cause;
    }
  };
  const missingSetup = [
    ...(!runtime ? [t("选择模型：先读取已安装模型，再明确选择一个。", "Model: load installed models and choose one explicitly.")] : []),
    ...(!selected.length && !jobIds.length ? [t("选择材料：至少选择一条简历要点或一个岗位。", "Material: select at least one resume entry or job.")] : []),
    ...(!props.sourceFingerprint ? [t("当前资料版本未就绪：返回简历完成保存后重新进入。", "Source version unavailable: save your resume and reopen this workspace.")] : []),
    ...(!consent ? [t("复核授权：确认所选材料、贡献边界和本次快照用途。", "Review: confirm material, contribution boundaries and snapshot use.")] : []),
    ...(busy ? [t("正在处理当前操作，请等待回执。", "An operation is in progress. Wait for its receipt.")] : []),
  ];
  const activeStep = !runtime ? 1 : (!selected.length && !jobIds.length) ? 2 : 3;
  const isInactive = props.active === false;
  return <div className="career-studio" data-testid="career-studio" hidden={isInactive} aria-hidden={isInactive || undefined}><header className="cs-header"><div><h1>{t("演练与证据", "Practice & evidence")}</h1><p>{t("基于简历经历与目标岗位开展模拟演练、项目复盘与证据沉淀。", "Run structured practice, project reviews and evidence collection around your material.")}</p></div></header>
    {notice && <p className="cs-notice" role="status">{notice}</p>}{error && <p className="cs-error" role="alert">{error}</p>}
    {!context ? <section className="cs-setup" aria-label={t("选择本次资料和权限", "Choose material and permissions")}>
      <div className="cs-setup-intro"><h2>{t("选择本次范围", "Choose this session's scope")}</h2><p>{t("按步骤选择模型与材料，建立限时只读演练范围。", "Choose a local model and material to create a read-only practice scope.")}</p>
        <button type="button" disabled={busy || !props.sourceFingerprint} onClick={() => void run(() => createContext(true))}>
          <ScanLine size={16} />{t("仅检查排版，不调用模型", "Check layout without a model")}
        </button>
        <small>{t("点击仅向服务端登记工作区、简历编号和版本指纹，有效期 30 分钟。不发送简历正文或岗位。", "This registers only workspace, resume ID and revision for 30 minutes. No resume or job text is sent.")}</small>
      </div>
      <div className={`cs-step-card bm-spotlight-card bm-card-pattern-dots${activeStep === 1 ? " bm-gradient-border" : ""}`} onPointerMove={handleStudioSpotlightMove} onPointerLeave={handleStudioSpotlightLeave}>
        <div className="cs-step-head"><span className="cs-icon-well bm-icon-well" aria-hidden="true"><Cpu size={20} strokeWidth={1.75} /></span><div><h3>{t("1 · 选择模型", "1 · Choose a model")}</h3><p>{runtime ? `${runtime.model}` : t("先读取已安装的本机模型，再明确选择一个。", "Load installed local models, then select one explicitly.")}</p></div></div>
        <hr className="cs-glow-divider bm-glow-divider" aria-hidden="true" />
        <details open={!runtime}><summary><ChevronRight size={14} strokeWidth={1.75} className="bm-details-chevron" aria-hidden="true" /><span>{t("1 · 选择模型", "1 · Choose a model")}{runtime ? `: ${runtime.model}` : t("（尚未选择）", " (not selected)")}</span></summary><div className="cs-form-grid"><button type="button" disabled={busy} onClick={() => void run(async () => { const models = await client.runtimes(); setRuntimes(models); if (!models.length) setNotice(t("没有发现可用的本地模型。云代理模型不视为本地，未自动安装或发起计费请求。", "No local model is available. Cloud proxies are not local models. Nothing was installed and no billable request was made.")); })}>{t("读取已安装的本地模型", "Load installed local models")}</button><label>{t("明确选择本地模型", "Choose a local model explicitly")}<select value={runtime?.model ?? ""} onChange={e => { setRuntime(runtimes.find(r => r.model === e.target.value)); setConsent(false); }}><option value="">{t("不自动选择", "No automatic selection")}</option>{runtimes.map(r => <option key={r.modelDigest + r.model} value={r.model}>{r.model} · {r.modelDigest.slice(0, 12)}</option>)}</select></label><button type="button" disabled={busy} onClick={() => void run(async () => { const read = readOpportunityLibrary(); if (read.error) throw new Error(read.error); setLibrary(read.library.jobs.slice(0, 200)); })}>{t("读取当前账号的岗位池（不更改）", "Read this account's saved jobs (no changes)")}</button></div></details>
      </div>
      <div className={`cs-step-card bm-spotlight-card bm-card-pattern-dots${activeStep === 2 ? " bm-gradient-border" : ""}`} onPointerMove={handleStudioSpotlightMove} onPointerLeave={handleStudioSpotlightLeave}>
        <div className="cs-step-head"><span className="cs-icon-well bm-icon-well" aria-hidden="true"><FileCheck2 size={20} strokeWidth={1.75} /></span><div><h3>{t("2 · 选择材料", "2 · Select material")}</h3><p>{t("每条材料单独选择；展开已选要点，逐项核对个人贡献。", "Select material individually, then review each contribution boundary.")}</p></div></div>
        <hr className="cs-glow-divider bm-glow-divider" aria-hidden="true" />
        <details open={Boolean(runtime)}><summary><ChevronRight size={14} strokeWidth={1.75} className="bm-details-chevron" aria-hidden="true" /><span>{t(`简历要点 · 已选 ${selected.length} / ${claims.length}`, `Resume entries · ${selected.length} / ${claims.length} selected`)}</span></summary><div className="cs-selection-list">{claims.map((claim, index) => <div className="cs-selection-row" key={claim.id}><label className="cs-check"><input type="checkbox" checked={selected.includes(claim.id)} onChange={e => setSelected(e.target.checked ? [...selected, claim.id] : selected.filter(i => i !== claim.id))} /><span><small>{fields[index]?.label}</small>{claim.text}</span></label>{selected.includes(claim.id) && <div className="cs-form-grid"><strong>{t("核对这条材料的贡献边界", "Review this entry's contribution boundary")}</strong><label>{t("本人贡献边界", "Personal contribution boundary")}<select value={claim.contribution} onChange={e => setClaims(previous => previous.map(c => c.id === claim.id ? { ...c, contribution: e.target.value as Claim["contribution"], confirmedByUser: false } : c))}><option value="unknown">{t("未知，不计作本人已实现", "Unknown; not treated as personal implementation")}</option><option value="implementation">{t("本人参与实现", "I contributed to implementation")}</option><option value="design">{t("本人仅作设计", "I contributed design only")}</option><option value="not_mine">{t("不是本人贡献", "Not my contribution")}</option></select></label><label>{t("明确技能编号（逗号分隔）", "Explicit skill IDs (comma-separated)")}<input value={claim.skillIds.join(", ")} onChange={e => setClaims(previous => previous.map(c => c.id === claim.id ? { ...c, skillIds: skillList(e.target.value) } : c))} /></label><label className="cs-check"><input type="checkbox" checked={claim.confirmedByUser} disabled={claim.contribution === "unknown"} onChange={e => setClaims(previous => previous.map(c => c.id === claim.id ? { ...c, confirmedByUser: e.target.checked } : c))} />{t("本人明确确认这条原话和所选贡献边界（自述，不是独立核验）", "I confirm this wording and contribution boundary (self-reported, not independently verified)")}</label></div>}</div>)}</div></details>
        {!!library.length && <details><summary><ChevronRight size={14} strokeWidth={1.75} className="bm-details-chevron" aria-hidden="true" /><span>{t(`目标岗位池 · 已选 ${jobIds.length} / ${library.length}`, `Target jobs · ${jobIds.length} / ${library.length} selected`)}</span></summary>{library.map(job => <div className="cs-selection-row" key={job.id}><label className="cs-check"><input type="checkbox" checked={jobIds.includes(job.id)} onChange={e => setJobIds(e.target.checked ? [...jobIds, job.id] : jobIds.filter(id => id !== job.id))} /><span>{job.company} · {job.title}<small>{t(`采集：${job.collectedAt} · 在招状态保留原观察，不将导入当作验证`, `Collected: ${job.collectedAt} · Original availability observation retained; importing is not verification`)}</small></span></label>{jobIds.includes(job.id) && <><label>{t("JD明确要求的技能编号（核对原文后填写）", "Skill IDs required by the JD (verify the source first)")}<input value={jobSkills[job.id] ?? ""} onChange={e => setJobSkills(previous => ({ ...previous, [job.id]: e.target.value }))} /></label><CareerJobObservationEditor skills={skillList(jobSkills[job.id] ?? "")} value={jobObservations[job.id] ?? emptyCareerJobObservation()} onChange={value => setJobObservations(previous => ({ ...previous, [job.id]: value }))} /></>}</div>)}</details>}
      </div>
      <div className={`cs-step-card bm-spotlight-card bm-card-pattern-dots${activeStep === 3 ? " bm-gradient-border" : ""}`} onPointerMove={handleStudioSpotlightMove} onPointerLeave={handleStudioSpotlightLeave}>
        <div className="cs-step-head"><span className="cs-icon-well bm-icon-well" aria-hidden="true"><ShieldCheck size={20} strokeWidth={1.75} /></span><div><h3>{t("3 · 授权复核", "3 · Review permissions")}</h3><p>{t(`本次模型：${runtime?.model ?? "未选择"}；材料：${selected.length} 条简历要点、${jobIds.length} 个岗位。未知贡献不会被认证为本人实现。`, `Model: ${runtime?.model ?? "not selected"}; material: ${selected.length} entries, ${jobIds.length} jobs. Unknown contributions remain unverified.`)}</p></div></div>
        <hr className="cs-glow-divider bm-glow-divider" aria-hidden="true" />
        {missingSetup.length > 0 && <div id="career-setup-missing" className="workspace-notice" role="status"><ul>{missingSetup.map(item => <li key={item}>{item}</li>)}</ul></div>}
        <label className="cs-check"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />{t("同意创建当前账号30分钟的冻结内容快照，供下面明确发起的分析使用；不授权自动投递、发布或事实写入", "Create a 30-minute frozen snapshot for explicitly requested analysis. This does not authorize applications, publishing or fact changes.")}</label><button type="button" className="cs-primary" aria-describedby={missingSetup.length ? "career-setup-missing" : undefined} disabled={missingSetup.length > 0} onClick={() => void run(createContext)}>{busy ? <Loader2 size={16} className="animate-spin" /> : <ShieldCheck size={16} />}{t("建立本次演练范围", "Create this practice scope")}</button>
      </div>
    </section> : <><div className="cs-snapshot-bar"><div><strong>{t("只读快照已锁定", "Read-only snapshot locked")}</strong><span>{t(`${context.claims.length}句 · ${context.jobs.length}岗`, `${context.claims.length} entries · ${context.jobs.length} jobs`)} · {runtime?.model ?? t("仅排版", "Layout only")} · {context.sourceFingerprint.slice(0, 12)} · {t(`${new Date(context.expiresAt).toLocaleTimeString()}到期`, `Expires ${new Date(context.expiresAt).toLocaleTimeString()}`)}</span></div><button type="button" onClick={invalidate}>{t("撤销本次范围并重新选择", "Revoke scope and choose again")}</button></div><nav className="cs-tabs" aria-label={t("职业实验能力", "Career practice tools")}>{tabs.filter(item => runtime || item.id === "layout").map(({ id, label, icon: Icon }) => <button type="button" key={id} aria-current={tab === id ? "page" : undefined} onClick={() => setTab(id)}><Icon size={17} /><span>{t(label, { committee: "Multi-role review", simulation: "Skill practice", layout: "Layout", spatial: "Evidence map", architecture: "Whiteboard", harvest: "Evidence inbox", forensics: "Job research", trust: "Privacy", replay: "Interview review & replay" }[id])}</span></button>)}</nav><main className="cs-content" key={context.id}>
      {runtime && ["committee", "simulation", "forensics", "spatial"].includes(tab) && <CareerAnalysisPanel key={tab} kind={tab as "committee" | "simulation" | "forensics" | "spatial"} context={context} runtime={runtime} request={scopedRequest} operation={operations[tab === "spatial" ? "badge" : tab]} onOperation={onOperation} claimTargets={targets} onApplyWording={props.onApplyWording} committeeAttempt={committeeAttempt} onCommitteeAttempt={onCommitteeAttempt}
        spatialBinding={{ ownerId: context.ownerId, sessionGeneration: sessionGeneration.current, contextId: context.id, revision: context.sourceFingerprint }} getSpatialBinding={() => { const current = getScope(), ctx = contextRef.current; if (!ctx) throw new Error("星图授权已失效。"); return { ownerId: current.ownerId, sessionGeneration: current.sessionGeneration, contextId: ctx.id, revision: current.revision }; }} />}
      {tab === "harvest" && runtime && <CareerEvidenceInbox runtime={runtime} request={scopedRequest} onAdoptEvidence={props.onAdoptEvidence ? adoptEvidence : undefined} />}
      {tab === "layout" && scope && layoutSource.current && <CareerLayoutPanel resume={layoutSource.current.resume} scope={scope} getCurrentScope={getScope} model={layoutModel} onAdopt={runtime && props.onAdoptLayout ? adoptLayout : undefined} exportFinalArtifact={finalExporter} probeFinalExport={probeFinalExport} finalOperationTimeoutMs={120_000} />}
      {tab === "architecture" && architectureBinding && <CareerArchitectureLab binding={architectureBinding} getCurrentBinding={getArchitectureBinding} evidence={architectureEvidence.current?.evidence ?? []}
        importEvidence={architecture && operations.committee?.status === "completed" ? (binding, signal) => architecture.importEvidence(binding, operations.committee!.id, signal) : undefined}
        onEvidenceInventoryChanged={updateArchitectureEvidence} interviewer={architecture?.interview} storage={architecture?.storage} onExport={artifact => { const blob = new Blob([artifact.text], { type: artifact.mime }), url = URL.createObjectURL(blob), anchor = document.createElement("a"); anchor.href = url; anchor.download = artifact.filename; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }} />}
      {tab === "trust" && runtime && <CareerTrustPanel contextId={context.id} runtime={runtime} request={scopedRequest} />}
      {tab === "replay" && runtime && <CareerReplayFeedbackPanel contextId={context.id} runtime={runtime} request={scopedRequest} />}
    </main></>}
    <footer className="cs-footer">{t("仅采纳后的建议会写入简历资料。", "Only adopted suggestions update your resume.")}</footer>
  </div>;
}
