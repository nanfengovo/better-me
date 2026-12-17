/** @jsxRuntime automatic */
import { useEffect, useRef, useState } from "react";
import { LlmConfigSchema } from "@better-me/core";
import { AppWindow, ChevronRight, MonitorCog, Play, RefreshCw, ShieldAlert } from "lucide-react";
import { Button } from "../../design-system";
import { privateStorage } from "../../lib/identity";
import { upgradeGeminiDefault } from "../../lib/llm-config";
import { useUiPreferences } from "../../lib/ui-preferences";
import type { CuaClient, CuaInvokeResponse, CuaRunResponse, CuaStatusResponse } from "../../services/cua-client";

function readSavedGeminiKey(): string {
  if (typeof window === "undefined") return "";
  try {
    const raw = privateStorage.getItem("better-me:llm-config");
    if (!raw) return "";
    const parsed = LlmConfigSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return "";
    const upgraded = upgradeGeminiDefault(parsed.data);
    return upgraded.provider === "gemini" ? upgraded.apiKey.trim() : "";
  } catch {
    return "";
  }
}

interface DriverProps {
  client: CuaClient;
  active: boolean;
  status: CuaStatusResponse | null;
  loading: boolean;
  error: string;
  refresh: () => void;
}

export function DesktopMcpDriver({ client, active, status, loading, error, refresh }: DriverProps) {
  const { t } = useUiPreferences();
  const [probing, setProbing] = useState(false);
  const [probe, setProbe] = useState<CuaInvokeResponse | null>(null);
  const [probeError, setProbeError] = useState("");
  const [goal, setGoal] = useState("");
  const [targetApp, setTargetApp] = useState("");
  const [model, setModel] = useState("gemini-2.5-pro");
  const [apiKey, setApiKey] = useState(readSavedGeminiKey);
  const editedKey = useRef(false);
  const [consent, setConsent] = useState(false);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<CuaRunResponse | null>(null);
  const [runError, setRunError] = useState("");
  const probeController = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!active) {
      setConsent(false);
      setProbe(null);
      setProbeError("");
      setProbing(false);
      return;
    }
    const syncKey = () => {
      if (editedKey.current) return;
      setApiKey(readSavedGeminiKey());
      setConsent(false);
    };
    syncKey();
    window.addEventListener("betterme:llm-config-changed", syncKey);
    return () => {
      probeController.current?.abort();
      window.removeEventListener("betterme:llm-config-changed", syncKey);
    };
  }, [active]);

  const ready = !!(active && !loading && !error && status?.installed && status.mcpReady);
  const tools = ready ? status.tools : [];
  const canRun = tools.length > 0 && !!goal.trim() && !running && !probing;
  const probeTool = ["list_windows", "list_apps"].find(name => tools.some(tool => tool.name === name));
  const state = loading ? t("检测中…", "Checking…")
    : error ? t("检测失败", "Check failed")
    : !status?.installed ? t("未安装", "Not installed")
    : status.mcpReady ? t("已安装 · MCP 就绪", "Installed · MCP ready")
    : t("已安装 · MCP 未就绪", "Installed · MCP not ready");
  const driverError = error || (status?.error !== "cua_driver_not_installed" && status?.error);

  function resetTask() {
    setConsent(false);
    setRunError("");
    setResult(null);
  }

  async function handleProbe() {
    if (!probeTool || probing || running) return;
    const controller = new AbortController();
    probeController.current = controller;
    setProbing(true);
    setProbe(null);
    setProbeError("");
    try {
      const next = await client.invokeTool({ tool: probeTool, args: {}, consent: true }, controller.signal);
      if (!controller.signal.aborted) setProbe(next);
    } catch (reason) {
      if (!controller.signal.aborted) setProbeError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (!controller.signal.aborted) setProbing(false);
    }
  }

  async function handleRun() {
    if (!canRun || !consent) return;
    resetTask();
    setRunning(true);
    try {
      setResult(await client.runTask({
        goal: goal.trim(),
        ...(targetApp.trim() ? { targetApp: targetApp.trim() } : {}),
        ...(model.trim() ? { model: model.trim() } : {}),
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        consent: true,
      }));
    } catch (reason) {
      setRunError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setRunning(false);
    }
  }

  return (
    <section className="os-settings-card mcp-driver">
      <header className="mcp-bar">
        <div className="mcp-title">
          <span className="mcp-symbol"><MonitorCog size={17} aria-hidden="true" /></span>
          <div>
            <h2>Cua Driver</h2>
            <small role="status" className="mcp-state" data-ready={ready} data-error={!!driverError && !loading}>{state}</small>
          </div>
        </div>
        <Button size="sm" disabled={running || probing} onClick={() => {
          setConsent(false);
          setProbe(null);
          setProbeError("");
          refresh();
        }}>
          <RefreshCw size={14} aria-hidden="true" />{loading ? t("重新检测", "Check again") : t("刷新状态", "Refresh status")}
        </Button>
      </header>
      {!loading && (status?.version || status?.binaryPath) && (
        <code className="mcp-version">{[status.version, status.binaryPath].filter(Boolean).join(" · ")}</code>
      )}
      {!loading && driverError && <p role="alert" className="mcp-message">{driverError}</p>}
      {!loading && status?.permissionsHint && (
        <p className="mcp-notice">
          <ShieldAlert size={15} aria-hidden="true" />
          <span>{t("macOS 辅助功能与录屏权限", "macOS Accessibility and Screen Recording")} · {status.permissionsHint}</span>
        </p>
      )}
      {!loading && status && !status.installed && <p className="mcp-note">
        {t("后台桌面任务需要安装 Cua Driver。BetterMe 本地工具可独立使用。", "Install Cua Driver for desktop tasks. BetterMe’s local tools work independently.")}
      </p>}
      {ready && !tools.length && <p className="mcp-note">
        {t("没有可用的桌面工具，暂时无法执行后台任务。", "No desktop tools available. Background tasks are unavailable.")}
      </p>}
      {tools.length > 0 && (
        <div className="mcp-probe">
          <details>
            <summary className="mcp-bar">
              <span>{t("桌面工具", "Desktop tools")}</span>
              <span className="mcp-aside">{tools.length}<ChevronRight size={15} aria-hidden="true" /></span>
            </summary>
            <div className="mcp-names">{tools.map(tool => <code key={tool.name}>{tool.name}</code>)}</div>
          </details>
          {probeTool && (
            <Button size="sm" onClick={() => void handleProbe()} disabled={probing || running}>
              <AppWindow size={14} aria-hidden="true" />
              {probing ? t("读取中…", "Reading…") : probeTool === "list_windows"
                ? t("列出当前桌面窗口", "List desktop windows") : t("列出应用", "List apps")}
            </Button>
          )}
        </div>
      )}
      {(probeError || probe?.ok === false) && <p role="alert" className="mcp-message">
        {t("读取失败", "Read failed")}{probeError && " · " + probeError}
      </p>}
      {probe && <div className="mcp-output">
        <small>{probe.tool} · {probe.durationMs} ms</small>
        <pre tabIndex={0}>{JSON.stringify(probe.result, null, 2)}</pre>
      </div>}
      <details className="mcp-task" onToggle={e => { if (!e.currentTarget.open) setConsent(false); }}>
        <summary className="mcp-bar">
          <strong>{t("Gemini 后台桌面任务", "Gemini background tasks")}</strong>
          <span className="mcp-aside">
            {running && t("执行中…", "Running…")}
            <ChevronRight size={15} aria-hidden="true" />
          </span>
        </summary>
        <fieldset disabled={running} className="mcp-task-fields" onChange={resetTask}>
          <label>
            <span>{t("任务目标", "Task goal")}</span>
            <input value={goal} onChange={e => setGoal(e.target.value)} maxLength={2000}
              placeholder={t("例如，读取 Safari 当前窗口的标题", "Read the title of the active Safari window")} />
          </label>
          <label>
            <span>{t("目标应用（可选提示）", "App hint (optional)")}</span>
            <input value={targetApp} onChange={e => setTargetApp(e.target.value)} placeholder="Safari / Chrome / Finder" />
          </label>
          <label>
            <span>{t("Gemini 模型", "Gemini model")}</span>
            <input value={model} onChange={e => setModel(e.target.value)} spellCheck={false} />
          </label>
          <label>
            <span>Gemini API Key</span>
            <input type="password" autoComplete="off" value={apiKey}
              onChange={e => { editedKey.current = true; setApiKey(e.target.value); }}
              placeholder={t("可使用本机已保存的密钥", "Uses your saved key if available")} />
          </label>
        </fieldset>
        <label className="mcp-check">
          <input type="checkbox" checked={consent} disabled={!canRun}
            onChange={e => setConsent(e.target.checked)} />
          <span>{t("允许本次任务在后台操作桌面，并将任务和工具返回的内容发送给 Gemini。", "Allow this task to operate the desktop in the background and send the task and tool results to Gemini.")}</span>
        </label>
        <Button variant="primary" size="sm" onClick={() => void handleRun()}
          disabled={!canRun || !consent}>
          <Play size={13} aria-hidden="true" />
          {running ? t("执行中…", "Running…") : t("执行后台任务", "Run background task")}
        </Button>
        {(runError || result?.ok === false) && <p role="alert" className="mcp-message">
          {t("任务未完成", "Task incomplete")}{runError && " · " + runError}
        </p>}
        {result && <div className="mcp-output">
          {result.steps.map(step => (
            <div key={step.step}>
              <code>#{step.step} {step.tool}</code>
              <small className={step.ok ? undefined : "mcp-error"}>
                {step.ok ? t("完成", "Done") : t("失败", "Failed")} · {step.durationMs} ms
              </small>
              <p>{step.summary}</p>
            </div>
          ))}
          {result.finalAnswer && <pre tabIndex={0}>{result.finalAnswer}</pre>}
        </div>}
      </details>
    </section>
  );
}
