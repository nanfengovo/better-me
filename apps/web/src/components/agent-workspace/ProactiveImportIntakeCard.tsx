/** @jsxRuntime automatic */
import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  ClipboardCheck,
  FolderGit2,
  Loader2,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import type { HarvestedProjectEvidence } from "@better-me/agent-contracts";
import {
  formatFactAuditDecisionSummary,
  type FactAuditQuickDecision,
  type ProactiveFactAuditItem,
  type ProactiveResumeIntake,
} from "../../lib/proactive-resume-intake";
import { loadSensitiveTermRules } from "../../lib/local-privacy-guard";
import { scanLocalProjectDirectory } from "../../services/agent-client";
import { ClarificationBundleCard } from "./ClarificationBundleCard";
import type { TranslateFn } from "./AgentReplyActionsCard";
import "./proactive-intake.css";

export interface ProactiveImportIntakeCardProps {
  intake: ProactiveResumeIntake;
  isDark: boolean;
  t: TranslateFn;
  busy?: boolean;
  shareResumeContext: boolean;
  onShareResumeContextChange: (enabled: boolean) => void;
  submittedSummary?: string;
  auditDecisions?: Record<string, FactAuditQuickDecision>;
  onFactAuditDecision?: (item: ProactiveFactAuditItem, decision: FactAuditQuickDecision) => void;
  mountedProjects?: HarvestedProjectEvidence[];
  onMountedProjectsChange?: (projects: HarvestedProjectEvidence[]) => void;
  onSubmitAnswers: (
    formattedAnswers: string,
    authorizeResumeShare: boolean,
    extras: { factAuditSummary: string; harvestedProjects: HarvestedProjectEvidence[] },
  ) => Promise<boolean>;
  onDismiss: () => void;
}

export function ProactiveImportIntakeCard({
  intake,
  isDark,
  t,
  busy = false,
  shareResumeContext,
  onShareResumeContextChange,
  submittedSummary,
  auditDecisions: controlledDecisions,
  onFactAuditDecision,
  mountedProjects: controlledProjects,
  onMountedProjectsChange,
  onSubmitAnswers,
  onDismiss,
}: ProactiveImportIntakeCardProps) {
  const [diagExpanded, setDiagExpanded] = useState(true);
  const [includeResumeOnSubmit, setIncludeResumeOnSubmit] = useState(true);
  const [localDecisions, setLocalDecisions] = useState<Record<string, FactAuditQuickDecision>>({});
  const [repoDirInput, setRepoDirInput] = useState("~/Documents/Code");
  const [repoScannerOpen, setRepoScannerOpen] = useState(false);
  const [scanningRepos, setScanningRepos] = useState(false);
  const [repoScanError, setRepoScanError] = useState("");
  const [scannedCandidates, setScannedCandidates] = useState<HarvestedProjectEvidence[]>([]);
  const [localMountedProjects, setLocalMountedProjects] = useState<HarvestedProjectEvidence[]>([]);

  const decisions = controlledDecisions ?? localDecisions;
  const mountedProjects = controlledProjects ?? localMountedProjects;
  const effectiveShare = shareResumeContext || includeResumeOnSubmit;

  const setProjects = (next: HarvestedProjectEvidence[]) => {
    if (onMountedProjectsChange) onMountedProjectsChange(next);
    else setLocalMountedProjects(next);
  };

  const handlePickDecision = (item: ProactiveFactAuditItem, decision: FactAuditQuickDecision) => {
    setLocalDecisions((prev) => ({ ...prev, [item.id]: decision }));
    onFactAuditDecision?.(item, decision);
  };

  const handleScanLocalDir = async () => {
    if (!repoDirInput.trim() || scanningRepos) return;
    setScanningRepos(true);
    setRepoScanError("");
    try {
      const redactTerms = loadSensitiveTermRules().map((r) => r.term);
      const res = await scanLocalProjectDirectory(repoDirInput.trim(), redactTerms);
      setScannedCandidates(res.projects);
      setProjects(res.projects);
      if (res.projects.length === 0) {
        setRepoScanError(t("该路径下未识别到常见工程清单（.csproj / package.json / pyproject.toml）。", "No project manifests (.csproj / package.json / pyproject.toml) found under that folder."));
      }
    } catch (err) {
      setRepoScanError(err instanceof Error ? err.message : t("本机目录只读扫描失败，请确认 Agent Host 在线且路径在主目录下。", "Local directory scan failed."));
    } finally {
      setScanningRepos(false);
    }
  };

  const toggleProjectMount = (proj: HarvestedProjectEvidence) => {
    const exists = mountedProjects.some((p) => p.id === proj.id);
    setProjects(exists ? mountedProjects.filter((p) => p.id !== proj.id) : [...mountedProjects, proj]);
  };

  return (
    <section
      className={`proactive-intake-card ${isDark ? "is-dark" : ""}`}
      data-testid="proactive-import-intake-card"
      aria-label={t("新简历本机初诊与策略引导", "Local resume checkup & strategy intake")}
    >
      {/* Top 1-line Gemini-style collapsible local thinking summary */}
      <div className="proactive-intake-header">
        <button
          type="button"
          className="proactive-intake-thinking-toggle"
          aria-expanded={diagExpanded}
          onClick={() => setDiagExpanded((prev) => !prev)}
        >
          <Sparkles size={13} className="proactive-intake-sparkle" aria-hidden="true" />
          <span className="proactive-intake-thinking-text">{intake.summaryLine}</span>
          <ChevronRight
            size={13}
            className={`proactive-intake-chevron ${diagExpanded ? "is-open" : ""}`}
            aria-hidden="true"
          />
        </button>
        <button
          type="button"
          className="proactive-intake-dismiss"
          aria-label={t("收起本机初诊引导", "Dismiss local resume checkup")}
          title={t("先自己编辑（收起）", "Edit manually for now")}
          onClick={onDismiss}
        >
          <X size={13} aria-hidden="true" />
        </button>
      </div>

      {/* Collapsible local diagnostic highlights */}
      {diagExpanded && (
        <div className="proactive-intake-diagnosis">
          <div className="proactive-intake-lead">
            <span className="proactive-intake-offline-pill">
              <ShieldCheck size={11} aria-hidden="true" />
              <span>{t("本机离线扫描 · 尚未联网或消耗额度", "Local offline scan · 0 network / 0 tokens")}</span>
            </span>
            {intake.fileName && <span className="proactive-intake-file">{intake.fileName}</span>}
          </div>

          {intake.strengths.length > 0 && (
            <div className="proactive-intake-block">
              <div className="proactive-intake-block-title is-strength">
                <CheckCircle2 size={12} aria-hidden="true" />
                <span>{t("识别到的真实基础优势", "Detected verified strengths")}</span>
              </div>
              <ul className="proactive-intake-list">
                {intake.strengths.slice(0, 4).map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            </div>
          )}

          {intake.findings.length > 0 && (
            <div className="proactive-intake-block">
              <div className="proactive-intake-block-title is-finding">
                <AlertTriangle size={12} aria-hidden="true" />
                <span>{t("投递前需要盯紧的现实卡点", "Key friction signals to address")}</span>
              </div>
              <ul className="proactive-intake-findings">
                {intake.findings.slice(0, 5).map((finding) => (
                  <li key={finding.id} data-severity={finding.severity}>
                    <div className="proactive-finding-head">
                      <span className="proactive-finding-cat">{finding.category}</span>
                      <strong>{finding.title}</strong>
                    </div>
                    <p>{finding.detail}</p>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Inline Claim-Bound Fact & Ownership Quick Audit */}
          {intake.factAuditItems.length > 0 && (
            <div className="proactive-intake-block" data-testid="proactive-fact-audit-block">
              <div className="proactive-intake-block-title is-audit">
                <ClipboardCheck size={12} aria-hidden="true" />
                <span>
                  {t(
                    `逐句事实与归属核查单（点选即写回事实库 · ${Object.keys(decisions).length}/${intake.factAuditItems.length}）`,
                    `Inline Fact & Ownership Check (${Object.keys(decisions).length}/${intake.factAuditItems.length})`,
                  )}
                </span>
              </div>
              <ul className="proactive-audit-list">
                {intake.factAuditItems.map((item) => {
                  const chosen = decisions[item.id];
                  const options: Array<{ id: FactAuditQuickDecision; label: string }> =
                    item.signalKind === "unverified_metric"
                      ? [
                          { id: "confirmed_metric", label: t("✓ 实测真值（保留）", "✓ Real metric (keep)") },
                          { id: "estimate_remove", label: t("✕ 估算值（删数字改机制）", "✕ Estimate (rewrite)") },
                          { id: "team_slice", label: t("团队成果（划清边界）", "Team outcome") },
                        ]
                      : item.signalKind === "ai_vibe_project"
                        ? [
                            { id: "ai_assisted_spec", label: t("Spec-Driven AI 架构主导", "Spec-Driven AI") },
                            { id: "hand_coded", label: t("独立手写完成", "Hand-coded") },
                            { id: "team_slice", label: t("团队协作模块", "Team slice") },
                          ]
                        : [
                            { id: "team_slice", label: t("团队成果（划清个人切片）", "Team slice") },
                            { id: "hand_coded", label: t("本人独立手写", "Hand-coded") },
                          ];

                  return (
                    <li key={item.id} className="proactive-audit-item">
                      <div className="proactive-audit-meta">
                        <strong>{item.orgLabel}</strong>
                        {item.detectedNumber && <span className="proactive-audit-num">{item.detectedNumber}</span>}
                      </div>
                      <p className="proactive-audit-snippet">{item.snippet}</p>
                      <div className="proactive-audit-pills">
                        {options.map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={busy}
                            aria-pressed={chosen === opt.id}
                            onClick={() => handlePickDecision(item, opt.id)}
                            className={`proactive-audit-pill ${chosen === opt.id ? "is-selected" : ""}`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {/* Optional Read-Only Local Code Directory Evidence Harvester */}
          <div className="proactive-repo-mount">
            <button
              type="button"
              onClick={() => setRepoScannerOpen((v) => !v)}
              aria-expanded={repoScannerOpen}
              className="proactive-repo-toggle"
            >
              <FolderGit2 size={12} />
              <span>
                {mountedProjects.length > 0
                  ? t(`已挂载 ${mountedProjects.length} 项本机项目证据（只读元数据 · 源码不出本机）`, `${mountedProjects.length} local project(s) mounted (metadata only)`)
                  : t("+ 挂载本机项目目录交叉核验（挖掘漏写项目 · 源码不出本机）", "+ Mount local code folder (discover omitted projects · 0 source upload)")}
              </span>
            </button>
            {repoScannerOpen && (
              <div className="proactive-repo-body">
                <div className="proactive-repo-input-row">
                  <input
                    type="text"
                    value={repoDirInput}
                    onChange={(e) => setRepoDirInput(e.target.value)}
                    placeholder="~/Documents/Code"
                    aria-label={t("本机项目文件夹路径", "Local project directory path")}
                    className="proactive-repo-input"
                  />
                  <button
                    type="button"
                    disabled={scanningRepos || busy || !repoDirInput.trim()}
                    onClick={() => void handleScanLocalDir()}
                    className="proactive-repo-scan-btn"
                  >
                    {scanningRepos ? <Loader2 size={12} className="animate-spin" /> : null}
                    <span>{t("只读扫描", "Scan")}</span>
                  </button>
                </div>
                {repoScanError && <p className="proactive-repo-error">{repoScanError}</p>}
                {scannedCandidates.length > 0 && (
                  <ul className="proactive-repo-list">
                    {scannedCandidates.map((proj) => {
                      const active = mountedProjects.some((p) => p.id === proj.id);
                      return (
                        <li key={proj.id}>
                          <label className="proactive-repo-item">
                            <input
                              type="checkbox"
                              checked={active}
                              onChange={() => toggleProjectMount(proj)}
                            />
                            <div className="min-w-0">
                              <div className="proactive-repo-name">
                                <strong>{proj.name}</strong>
                                {proj.publicRepoUrl && <small>{t("含公开仓库地址", "Public repo URL")}</small>}
                              </div>
                              <div className="proactive-repo-stack">
                                {proj.detectedStack.join(" · ") || proj.relativePath}
                              </div>
                            </div>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Explicit consent control before sending to LLM */}
      {!submittedSummary && (
        <label className="proactive-intake-consent">
          <input
            type="checkbox"
            checked={effectiveShare}
            disabled={busy}
            onChange={(event) => {
              const checked = event.target.checked;
              setIncludeResumeOnSubmit(checked);
              if (!checked && shareResumeContext) {
                onShareResumeContextChange(false);
              }
            }}
          />
          <span>
            {t(
              "提交时同步发送去敏简历字段、事实核查结论与勾选的项目元数据（不含姓名、手机、邮箱、照片及源码文件），用于生成双语重构方案",
              "Include sanitized resume fields, fact audit decisions & selected project metadata (excludes PII, photo & source code)",
            )}
          </span>
        </label>
      )}

      {/* Interactive 3–4 branching clarification card */}
      <div className="proactive-intake-clarify">
        <ClarificationBundleCard
          cardKey={`proactive-intake:${intake.fileName ?? "active"}`}
          title={t("再确认这 4 个求职红线问题，一次出齐策略与双语简历", "Confirm 4 career constraints to generate strategy & bilingual refactor")}
          summary={t(
            "不用写长文，点选即可；提交后 Agent 会严格按上方核实的归属度与指标边界生成双语重构对比台与伴生面试口径。",
            "Pick the chips that fit; the Agent will honor your verified fact & ownership boundaries to generate a bilingual refactor plan.",
          )}
          questions={intake.questions}
          submitLabel={t("提交并生成专属策略方案", "Generate strategy & bilingual refactor")}
          isDark={isDark}
          t={t}
          disabled={busy}
          submittedSummary={submittedSummary}
          onSubmit={async (_key, formattedAnswers) => {
            if (effectiveShare && !shareResumeContext) {
              onShareResumeContextChange(true);
            }
            const factAuditSummary = formatFactAuditDecisionSummary(intake.factAuditItems, decisions, t);
            return onSubmitAnswers(formattedAnswers, effectiveShare, {
              factAuditSummary,
              harvestedProjects: mountedProjects,
            });
          }}
        />
      </div>
    </section>
  );
}
