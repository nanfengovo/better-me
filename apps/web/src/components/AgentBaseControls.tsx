import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ArrowRight, Bot, Brain, RefreshCw, SlidersHorizontal } from "lucide-react";
import type { AgentRoutingPolicy, UnderstandingCapability } from "@better-me/agent-contracts";
import { useUiPreferences } from "../lib/ui-preferences";
import { useAgentRouting } from "../lib/agent-routing";
import { defaultUnderstandingClient, type UnderstandingClient } from "../services/understanding-client";
import { buildProbeCacheKey, invalidateProbeCache } from "../services/probe-cache";
import { nativeToolStatus } from "../lib/native-tool-status";
import "./agent-base-controls.css";

type LegacySource = "current" | "chatgpt";
// Registered tool IDs cannot contain ':'. Keep a model chosen in the composer
// distinct from both the API and a manually pinned routing policy.
const savedNative = "saved:native";
type AgentBaseProps = {
  legacy: LegacySource | { nativeLabel: string };
  onLegacy: (kind: LegacySource) => void;
  model: string;
  chatGptModel?: string;
  disabled?: boolean;
  active?: boolean;
  inSettings?: boolean;
  client?: UnderstandingClient;
};

function sourceValue(policy: AgentRoutingPolicy | undefined, legacy: AgentBaseProps["legacy"]) {
  if (!policy || policy.mode === "legacy") return typeof legacy === "string" ? legacy : savedNative;
  return policy.mode === "auto" ? "auto" : policy.preferred;
}

export function AgentBaseControls({
  legacy, onLegacy, model, chatGptModel, disabled, active = true, inSettings = false, client = defaultUnderstandingClient,
}: AgentBaseProps) {
  const routing = useAgentRouting();
  const { t } = useUiPreferences();
  const helpId = useId();
  const [items, setItems] = useState<UnderstandingCapability[]>([]);
  const [draft, setDraft] = useState<AgentRoutingPolicy>();
  const [consent, setConsent] = useState(false);
  const [notice, setNotice] = useState("");
  const [selectionError, setSelectionError] = useState("");
  const [toolsFailed, setToolsFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const probe = useRef<AbortController | null>(null);
  const policy = routing?.policy;
  const revision = policy?.revision;

  const checkTools = useCallback(async () => {
    probe.current?.abort();
    const controller = new AbortController();
    probe.current = controller;
    try {
      const result = await client.getCapabilities(controller.signal);
      if (controller.signal.aborted) return;
      setItems(result);
      setToolsFailed(false);
    } catch {
      if (controller.signal.aborted) return;
      setItems([]);
      setToolsFailed(true);
    }
  }, [client]);

  useEffect(() => {
    if (revision === undefined) {
      setItems([]);
      setToolsFailed(false);
      return;
    }
    if (!active) return;
    const refresh = () => { void checkTools(); };
    refresh();
    window.addEventListener("betterme:native-tools-changed", refresh);
    return () => {
      probe.current?.abort();
      window.removeEventListener("betterme:native-tools-changed", refresh);
    };
  }, [active, checkTools, revision]);
  useEffect(() => { setDraft(undefined); setConsent(false); }, [revision]);

  async function refreshStatus() {
    if (!routing || refreshing) return;
    setRefreshing(true);
    setNotice("");
    setSelectionError("");
    // A user-initiated check must also update installation and account status at the same revision.
    invalidateProbeCache(buildProbeCacheKey("agent:routing"));
    if (client === defaultUnderstandingClient) invalidateProbeCache(buildProbeCacheKey("understanding:capabilities"));
    try {
      await Promise.all([routing.refresh(), policy && checkTools()]);
    } finally {
      setRefreshing(false);
    }
  }

  const selection = draft ?? policy;
  const value = sourceValue(selection, legacy);
  const name = (id: string) => items.find(item => item.id === id)?.name ?? id;
  const sourceLabel = (id: string) => {
    if (id === savedNative && typeof legacy !== "string") return legacy.nativeLabel;
    if (id === "chatgpt") return t("ChatGPT 套餐共享", "ChatGPT plan sharing");
    if (id === "current") return t("当前配置模型", "Configured model");
    if (id === "auto") return t("自动选择", "Automatic selection");
    return name(id);
  };
  const activeLabel = sourceLabel(sourceValue(policy, legacy));
  const directLabel = sourceLabel(sourceValue(undefined, legacy));
  const routeModel = value === "chatgpt" ? chatGptModel : model;
  const preferred = selection?.preferred;
  const options = items.map(item => (
    <option key={item.id} value={item.id}>{item.name} · {nativeToolStatus(item, t)}</option>
  ));
  const missing = preferred && !items.some(item => item.id === preferred) && (
    <option value={preferred}>{preferred} · {t("状态待核对", "Status unverified")}</option>
  );

  function describeSource() {
    if (value === "chatgpt") {
      return inSettings
        ? t("授权失效或套餐额度用尽时，任务会停止。", "Tasks stop if authorization expires or plan quota runs out.")
        : t("使用 ChatGPT 套餐推理（不是 Codex CLI）。授权或额度异常时停止。", "Uses the ChatGPT plan for reasoning. Stops on authorization or quota errors. Separate from Codex CLI.");
    }
    if (value === "current") return t("BetterMe 执行任务，使用已配置的 API 模型。", "BetterMe executes tasks using the configured API model.");
    if (value === "auto") return t("仅在任务启动前按已批准的顺序尝试备用工具。", "Only approved backups are tried, in order, before a task starts.");
    return t("固定使用所选工具，不自动切换。", "Uses the selected tool without automatic fallback.");
  }

  function edit(next?: AgentRoutingPolicy) {
    setDraft(next);
    setConsent(false);
    setNotice("");
    setSelectionError("");
  }

  async function choose(next: string) {
    if (disabled || routing?.busy) return;
    setSelectionError("");
    if (next === savedNative) {
      edit();
      return;
    }
    if (next === "current" || next === "chatgpt") {
      edit();
      // Cancelling a preview must not reinitialise the saved account or its selected model.
      try {
        if (policy && policy.mode !== "legacy") await routing?.update({ ...policy, mode: "legacy" });
        if (next !== legacy) onLegacy(next);
      } catch (error) {
        setSelectionError(error instanceof Error ? error.message : t("未能保存来源选择，请重试。", "Could not save the source. Please retry."));
      }
      return;
    }
    if (!policy) return;
    edit(next === "auto" ? { ...policy, mode: "auto" } : {
      ...policy, mode: "manual", preferred: next, backups: policy.backups.filter(id => id !== next),
    });
  }

  async function save() {
    if (!consent || !routing || !draft || routing.busy || disabled) return;
    setSelectionError("");
    try {
      await routing.update(draft);
      edit();
      setNotice(t("已保存到本账号。未发送资料或调用模型。", "Saved for this account. No materials were sent or models called."));
    } catch (error) {
      setSelectionError(error instanceof Error ? error.message : t("底座配置保存失败，请刷新状态后重试。", "Failed to save source settings. Refresh and retry."));
    }
  }

  const refreshText = t("刷新底座状态", "Refresh source status");
  const orderText = t("调整首选与备用顺序", "Configure preferred and backup order");
  return (
    <section className="agent-base-controls" aria-label={t("统一 Agent 底座设置", "Unified Agent source settings")}>
      <label className="agent-base-source-field">
        {t("统一 Agent 来源", "Agent source")}
        <select
          aria-label={t("统一 Agent 来源", "Agent source")}
          aria-describedby={helpId}
          value={value}
          disabled={routing?.busy || disabled}
          onChange={event => void choose(event.target.value)}
        >
          {typeof legacy !== "string" && (!policy || policy.mode === "legacy" || value === savedNative) && (
            <option value={savedNative}>{legacy.nativeLabel}</option>
          )}
          <option value="current">{t(`当前明确配置模型 · ${model || "未配置"}`, `Configured API model · ${model || "not set"}`)}</option>
          <option value="chatgpt">{sourceLabel("chatgpt")}</option>
          {policy && <option value="auto">{t("自动选择 · 仅本人批准的备选", "Automatic selection · approved backups only")}</option>}
          {options}
          {selection?.mode === "manual" && missing}
        </select>
      </label>
      {draft && (
        <p className="agent-base-preview" role="status">
          {t(`正在编辑，当前仍使用 ${activeLabel}`, `Editing settings. Still using ${activeLabel}.`)}
        </p>
      )}
      <div className="agent-base-route" data-kind={value}>
        {value === "chatgpt" || value === "current" ? (
          <div className="agent-base-route-flow" role="group" aria-label={t("执行与推理", "Execution and reasoning")}>
            <div className="agent-base-route-node">
              <Bot size={19} aria-hidden="true" />
              <div><span>{t("任务执行", "Task execution")}</span><strong>BetterMe Agent</strong></div>
            </div>
            <ArrowRight className="agent-base-route-arrow" size={16} aria-hidden="true" />
            <div className="agent-base-route-node">
              <Brain size={19} aria-hidden="true" />
              <div>
                <span>{value === "chatgpt" ? t("GPT 推理 · 套餐额度", "GPT reasoning · plan quota") : t("API 模型推理", "API model reasoning")}</span>
                <strong title={routeModel} className={!routeModel ? "is-unset" : undefined}>
                  {routeModel || (inSettings ? t("待选择模型", "Choose a model") : t("尚未选择", "Not selected"))}
                </strong>
              </div>
            </div>
          </div>
        ) : (
          <strong>{value === "auto" && preferred ? t(`自动选择 · 首选 ${name(preferred)}`, `Automatic selection · preferred ${name(preferred)}`) : sourceLabel(value)}</strong>
        )}
        <p id={helpId}>{describeSource()}</p>
      </div>
      <div className="agent-base-footer">
        <p className="agent-base-binding-note">{t("切换可能中断请求，已绑定任务沿用原模型。", "Switching may interrupt requests. Bound tasks keep their model.")}</p>
        <div className="agent-base-actions">
          {policy && !draft && (
            <button type="button" aria-label={orderText} title={orderText} disabled={disabled || routing?.busy} onClick={() => edit({ ...policy })}>
              <SlidersHorizontal size={14} aria-hidden="true" />{inSettings ? t("首选与备用", "Routing order") : orderText}
            </button>
          )}
          {routing && (
            <button type="button" aria-label={refreshText} title={refreshText} aria-busy={refreshing}
              disabled={routing.busy || refreshing} onClick={() => void refreshStatus()}>
              <RefreshCw size={14} aria-hidden="true" />{inSettings ? t("刷新", "Refresh") : refreshText}
            </button>
          )}
        </div>
      </div>
      {draft && (
        <form onSubmit={event => { event.preventDefault(); void save(); }}>
          <label>
            {t("运行策略", "Routing mode")}
            <select value={draft.mode} onChange={event => edit({ ...draft, mode: event.target.value as AgentRoutingPolicy["mode"] })}>
              <option value="manual">{t("手动固定底座", "Pinned manual source")}</option>
              <option value="auto">{t("自动选择与启动前备援", "Automatic selection with pre-launch backup")}</option>
              <option value="legacy">{directLabel}</option>
            </select>
          </label>
          {draft.mode === "legacy" && <p>{t("选择自动模式可设置首选工具和备用顺序。", "Select automatic routing to set the preferred tool and backup order.")}</p>}
          {draft.mode !== "legacy" && (
            <>
              <label>
                {t("首选底座", "Preferred source")}
                <select value={draft.preferred} onChange={event => {
                  const preferred = event.target.value;
                  edit({ ...draft, preferred, backups: draft.backups.filter(id => id !== preferred) });
                }}>
                  {options}{missing}
                </select>
              </label>
              {draft.mode === "auto" && (
                <>
                  <p>{t("先检查工具的原生登录，再检查已单独批准的 API 通道。", "Checks native login before separately approved API backups.")}</p>
                  <ol aria-label={t("底座备用顺序", "Backup source order")}>
                    {draft.backups.map((id, index) => (
                      <li key={id}>
                        <span>{name(id)}</span>
                        <button type="button" aria-label={t(`上移 ${name(id)}`, `Move ${name(id)} up`)} disabled={index === 0}
                          onClick={() => {
                            const backups = [...draft.backups];
                            [backups[index - 1], backups[index]] = [backups[index]!, backups[index - 1]!];
                            edit({ ...draft, backups });
                          }}>{t("上移", "Move up")}</button>
                        <button type="button" aria-label={t(`移除 ${name(id)}`, `Remove ${name(id)}`)}
                          onClick={() => edit({ ...draft, backups: draft.backups.filter(value => value !== id) })}>
                          {t("移除", "Remove")}
                        </button>
                      </li>
                    ))}
                  </ol>
                  <label>
                    {t("加入备用底座", "Add backup source")}
                    <select value="" onChange={event => {
                      if (event.target.value) edit({ ...draft, backups: [...draft.backups, event.target.value] });
                    }}>
                      <option value="">{t("请选择", "Select")}</option>
                      {items.filter(item => item.id !== draft.preferred && !draft.backups.includes(item.id))
                        .map(item => <option key={item.id} value={item.id}>{item.name} · {nativeToolStatus(item, t)}</option>)}
                    </select>
                  </label>
                  <label className="agent-base-consent">
                    <input type="checkbox" checked={draft.allowApiBackups} onChange={event => edit({ ...draft, allowApiBackups: event.target.checked })} />
                    {t("允许自动备援使用上述工具已单独授权的 API Key 额度，可能产生费用。不含当前配置模型或其他 API。", "Allow automatic fallback to use separately authorized API key quota for these tools. Charges may apply. Excludes the configured model and other APIs.")}
                  </label>
                </>
              )}
              <p>{t("发送后若超时、输出损坏、权限变化或结果不明，任务会停止，不自动重试或升级权限。手动选择 API 工具即同意本轮使用其已授权额度。", "Timeouts, corrupted output, permission changes or unknown results stop the task without retry or privilege escalation. Choosing an API tool manually uses its authorized quota for that turn.")}</p>
            </>
          )}
          <label className="agent-base-consent">
            <input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} />
            {t("仅为当前 BetterMe 账号保存选择。我同意将每轮内容和该入口已授权的资料发送给执行任务的工具。", "Save this choice for the current BetterMe account only. I agree to send each turn and the materials authorized for that workspace to the tool running the task.")}
          </label>
          <div>
            <button type="submit" disabled={!consent || routing?.busy || disabled}>{t("保存底座选择", "Save source settings")}</button>
            <button type="button" disabled={routing?.busy} onClick={() => edit()}>{t("取消调整", "Cancel")}</button>
          </div>
        </form>
      )}
      {(routing?.error || selectionError) && <p role="alert">{routing?.error || selectionError}</p>}
      {toolsFailed && <p role="status">{t("工具安装和授权状态尚未确认。请刷新后重试。", "Tool installation and authorization could not be verified. Refresh to retry.")}</p>}
      {notice && <p role="status">{notice}</p>}
      {routing?.trace && (
        <details open className="agent-base-trace">
          <summary>
            {t("最近一轮底座", "Latest source")} · {routing.trace.runtimeId ? name(routing.trace.runtimeId) : t("尚未选中", "Not selected")} · {routing.trace.state === "completed" ? t("已完成", "Completed") : routing.trace.state === "running" ? t("运行中", "Running") : t("已停止", "Stopped")}
          </summary>
          <ol>
            {routing.trace.attempts.map((attempt, index) => (
              <li key={index}><strong>{name(attempt.runtimeId)}</strong><span>{attempt.reason}</span><small>{attempt.code}</small></li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}
