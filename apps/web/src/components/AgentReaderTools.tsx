import { useCallback, useEffect, useState } from "react";
import { ChevronRight, CircleHelp, RefreshCw } from "lucide-react";
import type { UnderstandingCapability } from "@better-me/agent-contracts";
import { onAntigravityStateChanged } from "../services/acp-client";
import { invalidateProbeCache } from "../services/probe-cache";
import { defaultUnderstandingClient, type UnderstandingClient } from "../services/understanding-client";
import { useAgentSidebar } from "./AgentSidebar";
import { useBetterMeAgent } from "../lib/betterme-agent/react";
import { nativeToolStatus } from "../lib/native-tool-status";
import { NativeToolConnections } from "./NativeToolConnections";
import { agentBaseLabel, useAgentRouting } from "../lib/agent-routing";
import { useUiPreferences } from "../lib/ui-preferences";

type Notice = "checked" | "none" | "offline" | "";

export function AgentReaderTools({ client = defaultUnderstandingClient, active = true }: { client?: UnderstandingClient; active?: boolean }) {
  const { t } = useUiPreferences();
  const sidebar = useAgentSidebar();
  const { snapshot } = useBetterMeAgent();
  const routing = useAgentRouting();
  const [items, setItems] = useState<UnderstandingCapability[]>([]), [notice, setNotice] = useState<Notice>("");
  const [loading, setLoading] = useState(false), [version, setVersion] = useState(0);
  const refresh = useCallback(() => {
    invalidateProbeCache("understanding:capabilities");
    setVersion(value => value + 1);
    const EventCtor = (window as unknown as { Event?: typeof Event }).Event ?? Event;
    window.dispatchEvent(new EventCtor("betterme:native-tools-changed"));
  }, []);
  const hasSidebar = Boolean(sidebar);
  useEffect(() => {
    if (!active || !hasSidebar) return;
    return onAntigravityStateChanged(() => {
      invalidateProbeCache("understanding:capabilities");
      setVersion(value => value + 1);
    });
  }, [active, hasSidebar]);
  useEffect(() => {
    if (!active || !hasSidebar) return;
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    // A tab may mount and be discarded in the same commit. Only probe a surviving panel.
    queueMicrotask(async () => {
      if (signal.aborted) return;
      try {
        const result = await client.getCapabilities(signal);
        if (signal.aborted) return;
        setItems(result);
        setNotice(result.length ? "checked" : "none");
      } catch {
        if (signal.aborted) return;
        setItems([]);
        setNotice("offline");
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    });
    return () => controller.abort();
  }, [active, client, hasSidebar, version]);
  if (!sidebar) return null;
  const selected = items.find(item => item.id === sidebar.readerRuntime);
  const unavailable = sidebar.readerRuntime !== "model" && !selected;
  const noticeText = notice === "checked" ? t("已核对本机工具能力。", "Local tool capabilities checked.")
    : notice === "none" ? t("未发现可用于受控阅读的本机 Agent；仍可明确选择配置模型。", "No local agent available for controlled reading was found; you can still choose a configured model explicitly.")
    : notice === "offline" ? t("暂时无法连接本机 Agent，未自动改用其他工具。请检查配套服务后刷新。", "Cannot reach the local agent right now, and no other tool was substituted. Check the companion service and refresh.")
    : "";
  const runtimeLabel = t("项目阅读运行方式", "Project reading runtime");
  const installedCount = items.filter(item => item.available).length;

  return (
    <section tabIndex={-1} className="agent-reader-tools" data-agent-guide="agent-reader" aria-label={t("项目阅读工具", "Project reading tools")}>
      <div className="agent-reader-head">
        <div className="agent-reader-head-copy">
          <strong>{t("项目阅读与工具授权", "Project reading and tool access")}</strong>
          <p>
            {routing?.enabled
              ? t(`项目阅读使用 ${agentBaseLabel(routing.policy)}。目录访问需单独授权。`, `Project reading uses ${agentBaseLabel(routing.policy, t)}. Folder access requires separate permission.`)
              : t("可单独选择项目阅读工具，已有记录保持不变。", "Choose a separate reader without changing earlier records.")}
          </p>
        </div>
        <div className="agent-reader-actions">
          <button type="button" className="agent-reader-btn" disabled={loading} onClick={refresh}>
            <RefreshCw size={12} aria-hidden="true" />
            {t("刷新工具能力", "Refresh tool capabilities")}
          </button>
          <button type="button" className="agent-reader-btn is-ghost" onClick={() => sidebar.learn("tools")}>
            <CircleHelp size={12} aria-hidden="true" />
            {t("如何选择与授权", "How to choose and authorize")}
          </button>
        </div>
      </div>

      {!routing?.enabled && (
        <label className="agent-reader-select-row">
          <span>{runtimeLabel}</span>
          <select
            aria-label={runtimeLabel}
            value={sidebar.readerRuntime}
            disabled={loading || snapshot?.data.tasks.some(task => task.status === "running")}
            onChange={event => sidebar.setReaderRuntime(event.target.value)}
          >
            <option value="model">{t("统一 Agent 所选模型", "Model chosen in the unified Agent")}</option>
            {unavailable && <option value={sidebar.readerRuntime} disabled>{t("此前工具 · 当前不可确认", "Previous tool · cannot be confirmed now")}</option>}
            {items.map(item => (
              <option key={item.id} value={item.id} disabled={!item.available || !item.supported}>
                {item.name} · {nativeToolStatus(item, t)}
              </option>
            ))}
          </select>
        </label>
      )}

      <p role="status" className="agent-reader-status" data-tone={notice || "idle"}>
        <span className="agent-reader-status-dot" aria-hidden="true" />
        {loading ? t("正在检查已安装工具…", "Checking installed tools…") : noticeText}
      </p>

      {items.length > 0 && (
        <details open={installedCount > 0} className="agent-reader-disclosure">
          <summary>
            <span className="agent-reader-summary-left">
              <ChevronRight size={14} className="agent-reader-summary-chevron" aria-hidden="true" />
              <span>{t("本账号工具授权与状态", "Tool authorization and status for this account")}</span>
            </span>
            <span className="agent-reader-summary-badge">
              {installedCount}/{items.length} {t("已安装", "installed")}
            </span>
          </summary>
          <NativeToolConnections items={items} client={client} onChange={refresh} />
        </details>
      )}

      <p className="agent-reader-footnote">
        {t("原生工具仍可能使用云端账号。不会绕过登录、安装工具或静默切换付费 API；Docker 内未安装的宿主机工具不会自动可用。", "Native tools may still use a cloud account. This never bypasses sign-in, installs tools, or silently switches to a paid API; host tools not installed inside Docker are not available automatically.")}
      </p>
    </section>
  );
}
