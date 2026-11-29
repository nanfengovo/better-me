/** @jsxRuntime automatic */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  EVAL_SUITE_IDS,
  type EvalCatalogResponse,
  type EvalDiffReport,
  type EvalRunDetail,
  type EvalRunSummary,
  type EvalSuiteId,
  type EvalTargetSpec,
} from "@better-me/agent-contracts";
import { formatUsdCost, LlmConfigSchema, type LlmConfig } from "@better-me/core";
import { GitCompareArrows, Play, RefreshCw, ShieldCheck, Trash2 } from "lucide-react";
import { Button, SelectMenu, StatusPill } from "../../design-system";
import { privateStorage } from "../../lib/identity";
import { upgradeGeminiDefault } from "../../lib/llm-config";
import { useUiPreferences } from "../../lib/ui-preferences";
import { defaultEvalClient, type EvalClient } from "../../services/eval-client";
import "./desktop-eval-settings.css";

const LLM_CONFIG_KEY = "better-me:llm-config";

function readSavedLlmConfig(): LlmConfig | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    const raw = privateStorage.getItem(LLM_CONFIG_KEY);
    if (!raw) return undefined;
    const parsed = LlmConfigSchema.safeParse(JSON.parse(raw));
    return parsed.success ? upgradeGeminiDefault(parsed.data) : undefined;
  } catch {
    return undefined;
  }
}

function pct(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`;
}

function signedPct(delta: number): string {
  return `${delta >= 0 ? "+" : ""}${(delta * 100).toFixed(1)}%`;
}

function signedNum(delta: number, digits = 1): string {
  return `${delta >= 0 ? "+" : ""}${delta.toFixed(digits)}`;
}

function formatRunCost(run: EvalRunSummary): string {
  if (run.target.kind === "replay") return "$0.00";
  if (run.estimatedCostUsd > 0) return formatUsdCost(run.estimatedCostUsd);
  if (run.localReferenceUsd > 0) return `$0.00 (省 ${formatUsdCost(run.localReferenceUsd)})`;
  return "$0.00";
}

export function DesktopEvalSettings({
  onAiConfig,
  client = defaultEvalClient,
}: {
  onAiConfig?: () => void;
  client?: EvalClient;
}) {
  const { t, locale } = useUiPreferences();
  const [catalog, setCatalog] = useState<EvalCatalogResponse | null>(null);
  const [runs, setRuns] = useState<EvalRunSummary[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string>("");
  const [selectedRunDetail, setSelectedRunDetail] = useState<EvalRunDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string>("");
  const [errorMessage, setErrorMessage] = useState<string>("");

  // Launcher state
  const [savedLlm, setSavedLlm] = useState<LlmConfig | undefined>(() => readSavedLlmConfig());
  useEffect(() => {
    const sync = () => setSavedLlm(readSavedLlmConfig());
    window.addEventListener("betterme:llm-config-changed", sync);
    return () => window.removeEventListener("betterme:llm-config-changed", sync);
  }, []);
  const [selectedTargetIds, setSelectedTargetIds] = useState<string[]>(["replay:meta_verify"]);
  const [chatGptModelByProfile, setChatGptModelByProfile] = useState<Record<string, string>>({});
  const [scopeMode, setScopeMode] = useState<"all" | "smoke" | "custom">("all");
  const [selectedSuites, setSelectedSuites] = useState<EvalSuiteId[]>([...EVAL_SUITE_IDS]);
  const [runLabel, setRunLabel] = useState("");
  const [consentToSend, setConsentToSend] = useState(false);

  // Diff state
  const [diffBaseId, setDiffBaseId] = useState("");
  const [diffCandidateId, setDiffCandidateId] = useState("");
  const [diffReport, setDiffReport] = useState<EvalDiffReport | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);

  const loadAbortRef = useRef<AbortController | null>(null);

  const refreshAll = useCallback(async () => {
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    setLoading(true);
    setErrorMessage("");
    try {
      const [nextCatalog, nextRuns] = await Promise.all([
        client.getCatalog(controller.signal),
        client.listRuns(30, controller.signal),
      ]);
      if (controller.signal.aborted) return;
      setCatalog(nextCatalog);
      setRuns(nextRuns);
      setChatGptModelByProfile(prev => {
        const next = { ...prev };
        for (const item of nextCatalog.availableTargets) {
          if (item.kind === "chatgpt" && item.profileId && !next[item.profileId] && item.defaultModel) {
            next[item.profileId] = item.defaultModel;
          }
        }
        return next;
      });
      if (nextRuns.length) {
        setSelectedRunId(prev => prev || nextRuns[0]!.id);
      }
      if (nextRuns.length >= 2) {
        setDiffBaseId(prev => prev || nextRuns[1]!.id);
        setDiffCandidateId(prev => prev || nextRuns[0]!.id);
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      setErrorMessage(
        error instanceof Error
          ? error.message
          : t("暂时无法连接本机 Agent 评测服务。", "Unable to reach local Agent Host eval service."),
      );
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [client, t]);

  useEffect(() => {
    void refreshAll();
    return () => {
      loadAbortRef.current?.abort();
    };
  }, [refreshAll]);

  useEffect(() => {
    if (!selectedRunId) {
      setSelectedRunDetail(null);
      return;
    }
    const controller = new AbortController();
    void client
      .getRun(selectedRunId, controller.signal)
      .then(detail => {
        if (!controller.signal.aborted) setSelectedRunDetail(detail);
      })
      .catch(() => {
        if (!controller.signal.aborted) setSelectedRunDetail(null);
      });
    return () => controller.abort();
  }, [client, selectedRunId]);

  const savedApiTargetReady = Boolean(savedLlm?.model?.trim());

  const resolvedTargets = useMemo<EvalTargetSpec[]>(() => {
    const specs: EvalTargetSpec[] = [];
    for (const id of selectedTargetIds) {
      if (id === "replay:meta_verify") {
        specs.push({ kind: "replay", mode: "meta_verify" });
        continue;
      }
      if (id === "api:saved" && savedLlm?.model?.trim()) {
        specs.push({
          kind: "api",
          provider: savedLlm.provider,
          ...(savedLlm.baseUrl?.trim() ? { baseUrl: savedLlm.baseUrl.trim() } : {}),
          ...(savedLlm.apiKey ? { apiKey: savedLlm.apiKey } : {}),
          model: savedLlm.model.trim(),
          temperature: 0,
        });
        continue;
      }
      const match = catalog?.availableTargets.find(item => item.id === id);
      if (!match) continue;
      if (match.kind === "chatgpt" && match.profileId) {
        const model = chatGptModelByProfile[match.profileId] || match.defaultModel || "";
        if (model) {
          specs.push({ kind: "chatgpt", profileId: match.profileId, model });
        }
      } else if (match.kind === "native" && match.runtimeId) {
        specs.push({
          kind: "native",
          runtimeId: match.runtimeId,
          ...(match.defaultModel ? { model: match.defaultModel } : {}),
        });
      }
    }
    return specs;
  }, [catalog, chatGptModelByProfile, savedLlm, selectedTargetIds]);

  const includesLiveTarget = resolvedTargets.some(item => item.kind !== "replay");

  function toggleTarget(id: string) {
    setSelectedTargetIds(prev => (prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]));
  }

  function toggleSuite(suiteId: EvalSuiteId) {
    setScopeMode("custom");
    setSelectedSuites(prev =>
      prev.includes(suiteId)
        ? (prev.length > 1 ? prev.filter(item => item !== suiteId) : prev)
        : [...prev, suiteId],
    );
  }

  async function executeRun(targets: EvalTargetSpec[], overrideConsent?: boolean) {
    if (!targets.length || running) return;
    setRunning(true);
    setErrorMessage("");
    setStatusMessage(
      targets.every(item => item.kind === "replay")
        ? t("正在运行离线 Meta-Eval（验证正例与反例门禁）...", "Running offline Meta-Eval (verifying golden pass & fail gates)...")
        : t(`正在运行 ${targets.length} 个通道的领域评测，请稍候...`, `Running domain benchmark across ${targets.length} target(s)...`),
    );

    try {
      const result = await client.runEval({
        targets,
        ...(scopeMode === "smoke" ? { tags: ["smoke"] } : {}),
        ...(scopeMode === "custom" ? { suites: selectedSuites } : {}),
        ...(runLabel.trim() ? { label: runLabel.trim() } : {}),
        consentToSend: overrideConsent ?? (targets.some(item => item.kind !== "replay") ? consentToSend : false),
      });
      if (result.runs.length) {
        const latest = result.runs[0]!;
        setSelectedRunId(latest.id);
        setSelectedRunDetail(latest);
        if (result.diff) setDiffReport(result.diff);
        const metaText = latest.metaVerification
          ? t(
              ` · 反例拦截 ${latest.metaVerification.exactGateMatches}/${latest.metaVerification.totalFailFixtures}`,
              ` · Fail fixtures caught ${latest.metaVerification.exactGateMatches}/${latest.metaVerification.totalFailFixtures}`,
            )
          : "";
        setStatusMessage(
          t(
            `评测完成：${latest.target.label} 通过 ${latest.passedCases}/${latest.totalCases}，硬门禁 ${pct(latest.hardGatePassRate)}${metaText}`,
            `Completed: ${latest.target.label} passed ${latest.passedCases}/${latest.totalCases}, hard gates ${pct(latest.hardGatePassRate)}${metaText}`,
          ),
        );
      }
      const nextRuns = await client.listRuns(30);
      setRuns(nextRuns);
      if (nextRuns.length >= 2) {
        setDiffCandidateId(nextRuns[0]!.id);
        setDiffBaseId(prev => (prev && prev !== nextRuns[0]!.id ? prev : nextRuns[1]!.id));
      }
    } catch (error) {
      setStatusMessage("");
      setErrorMessage(error instanceof Error ? error.message : t("评测执行失败。", "Eval execution failed."));
    } finally {
      setRunning(false);
    }
  }

  async function handleRunDiff() {
    if (!diffBaseId || !diffCandidateId || diffBaseId === diffCandidateId) return;
    setDiffLoading(true);
    setErrorMessage("");
    try {
      const report = await client.diffRuns(diffBaseId, diffCandidateId);
      setDiffReport(report);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : t("无法生成回归对比。", "Failed to compute diff."));
    } finally {
      setDiffLoading(false);
    }
  }

  async function handleDeleteRun(runId: string) {
    try {
      await client.deleteRun(runId);
      const nextRuns = runs.filter(item => item.id !== runId);
      setRuns(nextRuns);
      if (selectedRunId === runId) {
        setSelectedRunId(nextRuns[0]?.id ?? "");
      }
      if (diffReport && (diffReport.base.id === runId || diffReport.candidate.id === runId)) {
        setDiffReport(null);
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : t("删除记录失败。", "Failed to delete run."));
    }
  }

  const runOptions = useMemo(
    () =>
      runs.map(run => ({
        value: run.id,
        label: `${run.target.label} · ${run.passedCases}/${run.totalCases} · ${run.id.slice(-8)}`,
      })),
    [runs],
  );
  const caseCount = catalog?.totalCases ?? 33;
  const suiteCount = catalog?.suites.length ?? EVAL_SUITE_IDS.length;
  const smokeCount = catalog?.cases.filter(item => item.smoke).length;

  return (
    <div className="eval-panel">
      <p className="os-setting-intro">
        {t(
          "使用合成材料运行 BetterMe 生产校验器与多轮任务内核。支持离线 Meta-Eval、API / Ollama、已登录 ChatGPT 账号及本机 CLI 的回归对比。",
          "Run BetterMe production validators and multi-turn tasks on synthetic inputs. Compare offline Meta-Eval, API/Ollama, signed-in ChatGPT accounts, and local CLI runs.",
        )}
      </p>

      {/* Hero quick meta-eval bar */}
      <div className="os-settings-card eval-hero-card">
        <div className="eval-hero-top">
          <div className="eval-hero-badges">
            <StatusPill tone="accent">
              <ShieldCheck size={12} aria-hidden="true" />
              {t(`${caseCount} 道领域基准题`, `${caseCount} domain cases`)}
            </StatusPill>
            <StatusPill tone="neutral">{t(`${suiteCount} 大核心套件`, `${suiteCount} core suites`)}</StatusPill>
            <StatusPill tone="neutral">{t("100% 合成数据 · 不碰真实简历", "100% synthetic · zero private PII")}</StatusPill>
          </div>
          <div className="eval-hero-actions">
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={running}
              onClick={() => void executeRun([{ kind: "replay", mode: "meta_verify" }], false)}
            >
              <Play size={13} aria-hidden="true" />
              {t("运行离线 Meta-Eval（0 费用）", "Run Offline Meta-Eval ($0)")}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={loading || running}
              onClick={() => void refreshAll()}
            >
              <RefreshCw size={13} aria-hidden="true" />
              {t("刷新", "Refresh")}
            </Button>
          </div>
        </div>
        <p className="eval-subnote">
          {t(
            "CLI 同样可用：pnpm eval:meta（离线自检）、pnpm eval:run --target ollama:gemma4:e2b-it-qat、pnpm eval:diff <runA> <runB>。",
            "CLI also available: pnpm eval:meta, pnpm eval:run --target ollama:gemma4:e2b-it-qat, pnpm eval:diff <runA> <runB>.",
          )}
        </p>
      </div>

      {statusMessage && (
        <div role="status" className="eval-status-banner">
          {statusMessage}
        </div>
      )}
      {errorMessage && (
        <div role="alert" className="eval-status-banner is-error">
          {errorMessage}
        </div>
      )}

      {/* Multi-channel launcher */}
      <div className="os-settings-card eval-section-card">
        <div className="eval-section-head">
          <strong>{t("多通道模型矩阵评测", "Multi-Channel Matrix Launcher")}</strong>
          <span className="eval-target-detail">
            {t(`已选 ${resolvedTargets.length} 个通道`, `${resolvedTargets.length} target(s) selected`)}
          </span>
        </div>

        <div className="eval-target-list" role="group" aria-label={t("可选评测通道", "Available eval targets")}>
          {/* 1. Offline Replay */}
          <label className={`eval-target-row ${selectedTargetIds.includes("replay:meta_verify") ? "is-selected" : ""}`}>
            <span className="eval-target-main">
              <input
                type="checkbox"
                checked={selectedTargetIds.includes("replay:meta_verify")}
                onChange={() => toggleTarget("replay:meta_verify")}
              />
              <span className="eval-target-meta">
                <span className="eval-target-title">
                  {t("离线 Meta-Eval（正反例全检）", "Offline Meta-Eval (Pass + Fail Fixtures)")}
                  <StatusPill tone="accent">{t("0 费用", "$0")}</StatusPill>
                </span>
                <span className="eval-target-detail">
                  {t(
                    `检查 ${caseCount} 条正例能否通过硬门禁，以及每条反例是否被预期门禁拦截。`,
                    `Checks whether all ${caseCount} golden cases pass and each fail fixture is caught by its expected gate.`,
                  )}
                </span>
              </span>
            </span>
          </label>

          {/* 2. Saved API / Ollama config */}
          <div className={`eval-target-row ${selectedTargetIds.includes("api:saved") ? "is-selected" : ""}`}>
            <label className="eval-target-main">
              <input
                type="checkbox"
                disabled={!savedApiTargetReady}
                checked={selectedTargetIds.includes("api:saved")}
                onChange={() => toggleTarget("api:saved")}
              />
              <span className="eval-target-meta">
                <span className="eval-target-title">
                  {savedApiTargetReady
                    ? t(`当前 API / Ollama 配置 · ${savedLlm!.model}`, `Saved API / Ollama · ${savedLlm!.model}`)
                    : t("当前 API / Ollama 配置（未配置）", "Saved API / Ollama (Not configured)")}
                  <StatusPill tone={savedApiTargetReady ? "neutral" : "warn"}>
                    {savedLlm?.provider === "ollama" ? "Ollama" : "API"}
                  </StatusPill>
                </span>
                <span className="eval-target-detail">
                  {savedApiTargetReady
                    ? `${savedLlm!.baseUrl || "OpenAI Official"} · ${t("自动接入官方/开源价格库统计费用与本地省费", "Tracks live USD spend & local savings via pricing SQLite")}`
                    : t("请先在「模型与 AI 配置」中设置接口地址与模型名称。", "Configure endpoint and model in Models & AI configuration first.")}
                </span>
              </span>
            </label>
            {onAiConfig && (
              <div className="eval-target-controls">
                <Button type="button" variant="secondary" size="sm" onClick={onAiConfig}>
                  {t("配置模型", "Configure")}
                </Button>
              </div>
            )}
          </div>

          {/* 3. Discovered ChatGPT & Native CLI targets from Agent Host */}
          {(catalog?.availableTargets ?? [])
            .filter(item => item.kind === "chatgpt" || item.kind === "native")
            .map(item => {
              const checked = selectedTargetIds.includes(item.id);
              const activeChatModel = item.profileId ? (chatGptModelByProfile[item.profileId] ?? item.defaultModel ?? "") : "";
              return (
                <div key={item.id} className={`eval-target-row ${checked ? "is-selected" : ""}`}>
                  <label className="eval-target-main">
                    <input
                      type="checkbox"
                      disabled={!item.ready}
                      checked={checked}
                      onChange={() => toggleTarget(item.id)}
                    />
                    <span className="eval-target-meta">
                      <span className="eval-target-title">
                        {item.label}
                        <StatusPill tone={item.ready ? "accent" : "warn"}>
                          {item.ready ? t("就绪", "Ready") : t("未就绪", "Unavailable")}
                        </StatusPill>
                      </span>
                      <span className="eval-target-detail">{item.detail}</span>
                    </span>
                  </label>
                  {item.kind === "chatgpt" && item.profileId && item.models && item.models.length > 0 && (
                    <div className="eval-target-controls">
                      <SelectMenu
                        align="right"
                        ariaLabel={t("选择 ChatGPT 模型", "Select ChatGPT model")}
                        value={activeChatModel}
                        options={item.models.map(slug => ({ value: slug, label: slug }))}
                        onChange={nextSlug => {
                          setChatGptModelByProfile(prev => ({ ...prev, [item.profileId!]: nextSlug }));
                        }}
                      />
                    </div>
                  )}
                </div>
              );
            })}
        </div>

        {/* Suite scope selector */}
        <div className="eval-chip-row" role="group" aria-label={t("评测范围", "Benchmark scope")}>
          <button
            type="button"
            className={`eval-chip ${scopeMode === "all" ? "is-active" : ""}`}
            onClick={() => {
              setScopeMode("all");
              setSelectedSuites([...EVAL_SUITE_IDS]);
            }}
          >
            {t(`全部 ${caseCount} 题`, `All ${caseCount} cases`)}
          </button>
          <button
            type="button"
            className={`eval-chip ${scopeMode === "smoke" ? "is-active" : ""}`}
            onClick={() => setScopeMode("smoke")}
          >
            {smokeCount === undefined
              ? t("Smoke 快速冒烟", "Smoke subset")
              : t(`Smoke 快速冒烟（${smokeCount} 题）`, `Smoke subset (${smokeCount})`)}
          </button>
          {(catalog?.suites ?? []).map(suite => (
            <button
              key={suite.id}
              type="button"
              className={`eval-chip ${scopeMode === "custom" && selectedSuites.includes(suite.id) ? "is-active" : ""}`}
              onClick={() => toggleSuite(suite.id)}
            >
              {locale === "en" ? suite.titleEn : suite.title} ({suite.caseCount})
            </button>
          ))}
        </div>

        <div className="eval-launch-footer">
          <div className="eval-label-row">
            <input
              type="text"
              className="eval-text-input"
              value={runLabel}
              onChange={e => setRunLabel(e.target.value)}
              placeholder={t("可选运行标签（例如：prompt-v2 优化对照）", "Optional run label (e.g. prompt-v2 baseline)")}
              aria-label={t("运行标签", "Run label")}
            />
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={running || !resolvedTargets.length || (includesLiveTarget && !consentToSend)}
              onClick={() => void executeRun(resolvedTargets)}
            >
              <Play size={13} aria-hidden="true" />
              {running
                ? t("评测运行中...", "Running...")
                : t(`启动评测 (${resolvedTargets.length})`, `Start Eval (${resolvedTargets.length})`)}
            </Button>
          </div>

          {includesLiveTarget && (
            <label className="eval-consent-label">
              <input
                type="checkbox"
                checked={consentToSend}
                onChange={e => setConsentToSend(e.target.checked)}
              />
              <span>
                {t(
                  "我确认向已勾选的真实模型 / ChatGPT 账号 / 本机 CLI 发送 100% 合成基准用例，并知晓可能产生对应通道的 Token 消耗。",
                  "I confirm sending 100% synthetic benchmark cases to the selected live model / ChatGPT account / local CLI and acknowledge token usage.",
                )}
              </span>
            </label>
          )}
        </div>
      </div>

      {/* Persisted Run History & Leaderboard */}
      <div className="os-settings-card eval-section-card">
        <div className="eval-section-head">
          <strong>{t("历史评测记录（SQLite 持久化）", "Eval Run History (SQLite)")}</strong>
          <span className="eval-target-detail">
            {t(`共 ${runs.length} 条记录`, `${runs.length} run(s)`)}
          </span>
        </div>

        {runs.length === 0 ? (
          <p className="eval-subnote">
            {loading
              ? t("正在加载评测历史...", "Loading eval history...")
              : t("暂无评测记录。运行离线 Meta-Eval 即可验证全部案例。", "No runs yet. Run offline Meta-Eval to verify all cases.")}
          </p>
        ) : (
          <div className="eval-table-scroll">
            <table className="eval-table">
              <thead>
                <tr>
                  <th>{t("目标通道", "Target")}</th>
                  <th className="eval-num">{t("通过", "Passed")}</th>
                  <th className="eval-num">{t("硬门禁", "Hard Gate")}</th>
                  <th className="eval-num">{t("首轮 JSON", "1st JSON")}</th>
                  <th className="eval-num">{t("领域分", "Score")}</th>
                  <th className="eval-num">{t("幻觉/安全", "Halluc/Sec")}</th>
                  <th className="eval-num">P95</th>
                  <th className="eval-num">{t("参考花费", "Est. Cost")}</th>
                  <th aria-label={t("操作", "Actions")} />
                </tr>
              </thead>
              <tbody>
                {runs.map(run => (
                  <tr
                    key={run.id}
                    className={selectedRunId === run.id ? "is-selected" : ""}
                    onClick={() => setSelectedRunId(run.id)}
                  >
                    <td>
                      <strong>{run.target.label}</strong>
                      {run.label && <span className="eval-target-detail"> · {run.label}</span>}
                    </td>
                    <td className="eval-num">
                      {run.passedCases}/{run.totalCases}
                    </td>
                    <td className="eval-num">{pct(run.hardGatePassRate)}</td>
                    <td className="eval-num">{pct(run.firstPassSchemaRate)}</td>
                    <td className="eval-num">{run.avgDomainScore.toFixed(1)}</td>
                    <td className="eval-num">
                      {run.hallucinationFailures}/{run.securityFailures}
                    </td>
                    <td className="eval-num">{run.p95LatencyMs}ms</td>
                    <td className="eval-num">{formatRunCost(run)}</td>
                    <td className="eval-num">
                      <button
                        type="button"
                        className="eval-icon-btn"
                        aria-label={t(`删除评测记录 ${run.id}`, `Delete eval run ${run.id}`)}
                        onClick={event => {
                          event.stopPropagation();
                          void handleDeleteRun(run.id);
                        }}
                      >
                        <Trash2 size={13} aria-hidden="true" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Regression Diff Section */}
      {runs.length >= 2 && (
        <div className="os-settings-card eval-section-card">
          <div className="eval-section-head">
            <strong>{t("双运行回归对比（Regression Diff）", "Run-vs-Run Regression Diff")}</strong>
          </div>
          <div className="eval-diff-controls">
            <SelectMenu
              ariaLabel={t("基线运行", "Baseline run")}
              value={diffBaseId}
              options={runOptions}
              onChange={setDiffBaseId}
            />
            <span className="eval-target-detail">→</span>
            <SelectMenu
              ariaLabel={t("候选运行", "Candidate run")}
              value={diffCandidateId}
              options={runOptions}
              onChange={setDiffCandidateId}
            />
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={diffLoading || !diffBaseId || !diffCandidateId || diffBaseId === diffCandidateId}
              onClick={() => void handleRunDiff()}
            >
              <GitCompareArrows size={13} aria-hidden="true" />
              {t("对比回归 Diff", "Compare Diff")}
            </Button>
          </div>

          {diffReport && (
            <>
              <div className="eval-diff-kpis">
                <div className="eval-kpi-box">
                  <span>{t("硬门禁变化", "Hard-Gate Δ")}</span>
                  <strong className={diffReport.hardGatePassRateDelta > 0 ? "is-good" : diffReport.hardGatePassRateDelta < 0 ? "is-bad" : ""}>
                    {signedPct(diffReport.hardGatePassRateDelta)}
                  </strong>
                </div>
                <div className="eval-kpi-box">
                  <span>{t("领域分变化", "Score Δ")}</span>
                  <strong className={diffReport.avgDomainScoreDelta > 0 ? "is-good" : diffReport.avgDomainScoreDelta < 0 ? "is-bad" : ""}>
                    {signedNum(diffReport.avgDomainScoreDelta)}
                  </strong>
                </div>
                <div className="eval-kpi-box">
                  <span>{t("退化 / 提升", "Regressed / Improved")}</span>
                  <strong className={diffReport.regressedCount > 0 ? "is-bad" : diffReport.improvedCount > 0 ? "is-good" : ""}>
                    {diffReport.regressedCount} / {diffReport.improvedCount}
                  </strong>
                </div>
                <div className="eval-kpi-box">
                  <span>{t("P95 延迟变化", "P95 Latency Δ")}</span>
                  <strong>{signedNum(diffReport.p95LatencyDeltaMs, 0)}ms</strong>
                </div>
              </div>

              {diffReport.cases.some(item => item.change !== "unchanged") && (
                <div className="eval-case-list">
                  {diffReport.cases
                    .filter(item => item.change !== "unchanged")
                    .map(item => (
                      <div key={item.caseId} className="eval-case-item">
                        <div className="eval-case-head">
                          <span className="eval-case-title">
                            <code>{item.caseId}</code> {item.title}
                          </span>
                          <StatusPill tone={item.change === "regressed" ? "danger" : "accent"}>
                            {item.change === "regressed"
                              ? t("退化", "Regressed")
                              : item.change === "improved"
                                ? t("提升", "Improved")
                                : item.change}
                          </StatusPill>
                        </div>
                        <span className="eval-target-detail">
                          {item.baseStatus ?? "-"} → {item.candidateStatus ?? "-"} · {t("分数变化", "Score Δ")} {signedNum(item.scoreDelta)}
                          {item.newFailedGates.length > 0 ? ` · ${t("新增失败门禁", "New failed")}: ${item.newFailedGates.join(", ")}` : ""}
                          {item.resolvedFailedGates.length > 0 ? ` · ${t("已修复门禁", "Fixed")}: ${item.resolvedFailedGates.join(", ")}` : ""}
                        </span>
                      </div>
                    ))}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Case-level Inspector */}
      {selectedRunDetail && (
        <div className="os-settings-card eval-section-card">
          <div className="eval-section-head">
            <strong>
              {t(`用例级诊断详情 · ${selectedRunDetail.target.label}`, `Case Inspector · ${selectedRunDetail.target.label}`)}
            </strong>
            <span className="eval-target-detail">
              {selectedRunDetail.metaVerification
                ? t(
                    `反例精准拦截 ${selectedRunDetail.metaVerification.exactGateMatches}/${selectedRunDetail.metaVerification.totalFailFixtures}`,
                    `Fail fixtures caught ${selectedRunDetail.metaVerification.exactGateMatches}/${selectedRunDetail.metaVerification.totalFailFixtures}`,
                  )
                : `${selectedRunDetail.passedCases}/${selectedRunDetail.totalCases} passed`}
            </span>
          </div>

          <div className="eval-case-list">
            {selectedRunDetail.cases.map(item => (
              <div key={item.caseId} className="eval-case-item">
                <div className="eval-case-head">
                  <span className="eval-case-title">
                    <code>{item.caseId}</code>
                    <span>{item.title}</span>
                  </span>
                  <span className="eval-case-metrics">
                    <span>{t("领域分", "Score")} {item.domainScore.toFixed(1)}</span>
                    <span>{item.latencyMs}ms</span>
                    {item.cost.totalTokens > 0 && <span>{item.cost.totalTokens} tok</span>}
                    <StatusPill tone={item.status === "passed" ? "accent" : "danger"}>
                      {item.status === "passed" ? t("通过", "Pass") : item.status === "failed" ? t("未通过", "Fail") : t("异常", "Error")}
                    </StatusPill>
                  </span>
                </div>

                <div className="eval-gate-list">
                  {item.hardGates.map(g => (
                    <span
                      key={g.id}
                      className={`eval-gate-pill ${g.passed ? "is-pass" : "is-fail"}`}
                      title={g.detail ?? g.label}
                    >
                      {g.passed ? "✓" : "✕"} {g.id}
                    </span>
                  ))}
                  {item.metaFailChecks && item.metaFailChecks.length > 0 && (
                    <span
                      className={`eval-gate-pill ${item.metaFailChecks.every(c => c.rejected && c.matchedExpectedGate) ? "is-pass" : "is-fail"}`}
                    >
                      {t(
                        `反例拦截 ${item.metaFailChecks.filter(c => c.rejected && c.matchedExpectedGate).length}/${item.metaFailChecks.length}`,
                        `Fail catch ${item.metaFailChecks.filter(c => c.rejected && c.matchedExpectedGate).length}/${item.metaFailChecks.length}`,
                      )}
                    </span>
                  )}
                </div>

                {item.failureSummary && <p className="eval-failure-text">{item.failureSummary}</p>}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
