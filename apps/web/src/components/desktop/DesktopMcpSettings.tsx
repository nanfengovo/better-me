/** @jsxRuntime automatic */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LlmConfigSchema } from "@better-me/core";
import { Check, Copy, Monitor, Play, Plug, RefreshCw, ShieldAlert } from "lucide-react";
import { Button, SegmentedControl, StatusPill } from "../../design-system";
import { privateStorage } from "../../lib/identity";
import { upgradeGeminiDefault } from "../../lib/llm-config";
import { useUiPreferences } from "../../lib/ui-preferences";
import {
  defaultCuaClient,
  type CuaClient,
  type CuaInvokeResponse,
  type CuaRunResponse,
  type CuaStatusResponse,
} from "../../services/cua-client";

type McpClientKind = "claude" | "cursor" | "antigravity";

const LLM_CONFIG_KEY = "better-me:llm-config";
const DEFAULT_CUA_BINARY_PATH = "/Users/feng/.local/bin/cua-driver";
const DEFAULT_CUA_GEMINI_MODEL = "gemini-2.5-pro";

function readSavedGeminiKey(): string {
  if (typeof window === "undefined") return "";
  try {
    const raw = privateStorage.getItem(LLM_CONFIG_KEY);
    if (!raw) return "";
    const parsed = LlmConfigSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return "";
    const upgraded = upgradeGeminiDefault(parsed.data);
    return upgraded.provider === "gemini" ? upgraded.apiKey.trim() : "";
  } catch {
    return "";
  }
}

const inputStyle = {
  width: "100%",
  minWidth: 0,
  minHeight: 38,
  boxSizing: "border-box" as const,
  padding: "7px 9px",
  borderRadius: 7,
  border: "1px solid var(--ui-border)",
  background: "var(--ui-input, var(--ui-surface-soft))",
  color: "var(--ui-text)",
  fontFamily: "ui-monospace, monospace",
  fontSize: 11.5,
};

const codeBlockStyle = {
  margin: 0,
  padding: "10px 12px",
  borderRadius: 10,
  border: "1px solid var(--ui-border)",
  background: "var(--ui-surface-soft)",
  color: "var(--ui-text)",
  fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
  fontSize: 11,
  lineHeight: 1.42,
  overflowX: "auto" as const,
  maxWidth: "100%",
};

/**
 * Settings → MCP Connector panel (inspired by Dossier's MCP Connector guide).
 * Generates ready-to-paste stdio MCP config for Claude Desktop, Cursor, and Antigravity,
 * and integrates local Cua Driver + Gemini Computer Use background desktop control.
 */
export function DesktopMcpSettings({ client: cuaClient = defaultCuaClient }: { client?: CuaClient } = {}) {
  const { t } = useUiPreferences();
  const [client, setClient] = useState<McpClientKind>("claude");
  const [repoPath, setRepoPath] = useState("/path/to/better-me-agent-os");
  const [resumePath, setResumePath] = useState("/path/to/betterme-data/resume-backup.json");
  const [opportunitiesPath, setOpportunitiesPath] = useState("/path/to/betterme-data/opportunities.json");
  const [draftsDir, setDraftsDir] = useState("/path/to/betterme-data/drafts");
  const [includeCuaInAntigravity, setIncludeCuaInAntigravity] = useState(true);
  const [copied, setCopied] = useState(false);

  // Cua Driver status & probe state
  const [cuaStatus, setCuaStatus] = useState<CuaStatusResponse | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusError, setStatusError] = useState("");
  const [showAllTools, setShowAllTools] = useState(false);

  const [probeLoading, setProbeLoading] = useState(false);
  const [probeResult, setProbeResult] = useState<CuaInvokeResponse | null>(null);
  const [probeError, setProbeError] = useState("");

  // Gemini + Cua runner state
  const [goal, setGoal] = useState("");
  const [targetApp, setTargetApp] = useState("");
  const [geminiModel, setGeminiModel] = useState(DEFAULT_CUA_GEMINI_MODEL);
  const [geminiApiKey, setGeminiApiKey] = useState(() => readSavedGeminiKey());
  const apiKeyEditedRef = useRef(false);
  const [consent, setConsent] = useState(false);
  const [runLoading, setRunLoading] = useState(false);
  const [runError, setRunError] = useState("");
  const [runResult, setRunResult] = useState<CuaRunResponse | null>(null);

  const statusAbortRef = useRef<AbortController | null>(null);

  const refreshCuaStatus = useCallback(async () => {
    statusAbortRef.current?.abort();
    const controller = new AbortController();
    statusAbortRef.current = controller;
    setStatusLoading(true);
    setStatusError("");
    try {
      const next = await cuaClient.getStatus(controller.signal);
      if (!controller.signal.aborted) {
        setCuaStatus(next);
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setStatusError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (!controller.signal.aborted) {
        setStatusLoading(false);
      }
    }
  }, [cuaClient]);

  useEffect(() => {
    void refreshCuaStatus();
    return () => statusAbortRef.current?.abort();
  }, [refreshCuaStatus]);

  useEffect(() => {
    const syncKey = () => {
      if (!apiKeyEditedRef.current) {
        setGeminiApiKey(readSavedGeminiKey());
      }
    };
    window.addEventListener("betterme:llm-config-changed", syncKey);
    return () => window.removeEventListener("betterme:llm-config-changed", syncKey);
  }, []);

  const cuaBinaryPath = cuaStatus?.binaryPath || DEFAULT_CUA_BINARY_PATH;

  const configJson = useMemo(() => {
    const cleanRepo = repoPath.trim() || "/path/to/better-me-agent-os";
    const cleanResume = resumePath.trim() || "/path/to/betterme-data/resume-backup.json";
    const cleanOpps = opportunitiesPath.trim();
    const cleanDrafts = draftsDir.trim();

    if (client === "claude") {
      const args = ["--dir", cleanRepo, "mcp:start", "--", "--resume", cleanResume];
      if (cleanOpps) args.push("--opportunities", cleanOpps);
      if (cleanDrafts) args.push("--drafts-dir", cleanDrafts);
      return JSON.stringify(
        { mcpServers: { betterme: { command: "pnpm", args } } },
        null,
        2,
      );
    }

    const env: Record<string, string> = { BETTERME_RESUME_FILE: cleanResume };
    if (cleanOpps) env.BETTERME_OPPORTUNITIES_FILE = cleanOpps;
    if (cleanDrafts) env.BETTERME_DRAFTS_DIR = cleanDrafts;
    const mcpServers: Record<string, unknown> = {
      betterme: {
        command: "node",
        args: ["--import", "tsx", `${cleanRepo.replace(/\/+$/, "")}/apps/agent-host/src/career-mcp/local-cli.ts`],
        env,
      },
    };
    if (client === "antigravity" && includeCuaInAntigravity) {
      mcpServers["cua-driver"] = {
        command: cuaBinaryPath,
        args: ["mcp"],
      };
    }
    return JSON.stringify({ mcpServers }, null, 2);
  }, [client, repoPath, resumePath, opportunitiesPath, draftsDir, includeCuaInAntigravity, cuaBinaryPath]);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(configJson);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      /* Clipboard unavailable in restricted contexts. */
    }
  }

  async function handleProbeWindows() {
    setProbeLoading(true);
    setProbeError("");
    try {
      const toolNames = new Set((cuaStatus?.tools ?? []).map((item) => item.name));
      const tool = toolNames.has("list_windows")
        ? "list_windows"
        : toolNames.has("list_apps")
          ? "list_apps"
          : "list_windows";
      const result = await cuaClient.invokeTool({ tool, args: {}, consent: true });
      setProbeResult(result);
    } catch (error) {
      setProbeError(error instanceof Error ? error.message : String(error));
    } finally {
      setProbeLoading(false);
    }
  }

  async function handleRunGeminiTask() {
    if (!consent || !goal.trim()) return;
    setRunLoading(true);
    setRunError("");
    try {
      const result = await cuaClient.runTask({
        goal: goal.trim(),
        ...(targetApp.trim() ? { targetApp: targetApp.trim() } : {}),
        ...(geminiModel.trim() ? { model: geminiModel.trim() } : {}),
        ...(geminiApiKey.trim() ? { apiKey: geminiApiKey.trim() } : {}),
        consent: true,
      });
      setRunResult(result);
    } catch (error) {
      setRunError(error instanceof Error ? error.message : String(error));
    } finally {
      setRunLoading(false);
    }
  }

  const tools = cuaStatus?.tools ?? [];
  const visibleTools = showAllTools ? tools : tools.slice(0, 12);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <p className="os-setting-intro">
        {t(
          "通过本地 stdio MCP 协议，将你的 BetterMe 事实库（FactBase）与机会库安全开放给 Claude Desktop、Cursor 或 Antigravity 调用。",
          "Expose your verified BetterMe FactBase and Opportunity Library locally over stdio MCP to Claude Desktop, Cursor, or Antigravity.",
        )}
      </p>

      <div className="os-settings-card" style={{ padding: "11px 14px", display: "flex", flexDirection: "column", gap: 6 }}>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
          <StatusPill tone="accent">{t("默认脱敏邮箱与电话", "Contact PII redacted by default")}</StatusPill>
          <StatusPill tone="neutral">{t("未核实指标自动过滤", "Unverified metrics withheld")}</StatusPill>
          <StatusPill tone="neutral">{t("绝不覆写主档 / 绝不自动投递", "Read-only master · No auto-apply")}</StatusPill>
        </div>
        <small style={{ color: "var(--os-muted)", fontSize: 11.5, lineHeight: 1.5 }}>
          {t(
            "内置 6 项工具：get_fact_base_summary、list_verified_claims、list_opportunities、check_rewrite_grounding（_novel_numbers 防编造守卫）、score_resume_against_jd、save_tailored_draft（仅写隔离草稿目录）。",
            "Exposes 6 tools: get_fact_base_summary, list_verified_claims, list_opportunities, check_rewrite_grounding (_novel_numbers guard), score_resume_against_jd, and isolated save_tailored_draft.",
          )}
        </small>
      </div>

      <div className="os-settings-card" style={{ padding: "11px 14px", display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
          <strong style={{ fontSize: 12.5, display: "inline-flex", alignItems: "center", gap: 6 }}>
            <Plug size={14} aria-hidden="true" />
            {t("选择客户端并生成配置", "Choose client & generate config")}
          </strong>
          <SegmentedControl
            value={client}
            ariaLabel={t("MCP 客户端类型", "MCP client")}
            options={[
              { value: "claude", label: "Claude Desktop" },
              { value: "cursor", label: "Cursor" },
              { value: "antigravity", label: "Antigravity" },
            ]}
            onChange={setClient}
          />
        </div>

        <label style={{ display: "grid", gap: 4, fontSize: 11.5, minWidth: 0 }}>
          <span>{t("BetterMe 仓库路径", "BetterMe repository path")}</span>
          <input value={repoPath} onChange={(e) => setRepoPath(e.target.value)} style={inputStyle} />
        </label>
        <label style={{ display: "grid", gap: 4, fontSize: 11.5, minWidth: 0 }}>
          <span>{t("简历 JSON 备份路径（简历工作室 ··· → 下载 JSON 备份）", "Resume JSON backup path (Resume Studio ··· → Download JSON backup)")}</span>
          <input value={resumePath} onChange={(e) => setResumePath(e.target.value)} style={inputStyle} />
        </label>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 8 }}>
          <label style={{ display: "grid", gap: 4, fontSize: 11.5, minWidth: 0 }}>
            <span>{t("机会库备份路径（可选）", "Opportunities JSON (optional)")}</span>
            <input value={opportunitiesPath} onChange={(e) => setOpportunitiesPath(e.target.value)} style={inputStyle} />
          </label>
          <label style={{ display: "grid", gap: 4, fontSize: 11.5, minWidth: 0 }}>
            <span>{t("隔离草稿输出目录（可选）", "Isolated drafts dir (optional)")}</span>
            <input value={draftsDir} onChange={(e) => setDraftsDir(e.target.value)} style={inputStyle} />
          </label>
        </div>

        {client === "antigravity" ? (
          <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 11.5, cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={includeCuaInAntigravity}
              onChange={(e) => setIncludeCuaInAntigravity(e.target.checked)}
            />
            <span>{t("同时包含 Cua Driver 后台桌面操控服务", "Include Cua Driver background desktop automation")}</span>
          </label>
        ) : null}

        <div style={{ display: "flex", flexDirection: "column", gap: 6, minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
            <span style={{ fontSize: 11, fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace", color: "var(--os-muted)" }}>
              mcpServers.betterme{client === "antigravity" && includeCuaInAntigravity ? " + cua-driver" : ""}
            </span>
            <Button variant="secondary" size="xs" onClick={() => void handleCopy()}>
              {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
              <span>{copied ? t("已复制配置", "Copied") : t("复制 JSON", "Copy JSON")}</span>
            </Button>
          </div>
          <pre style={codeBlockStyle}>
            {configJson}
          </pre>
        </div>
      </div>

      <div className="os-settings-card" style={{ padding: "11px 14px", display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
          <strong style={{ fontSize: 12.5, display: "inline-flex", alignItems: "center", gap: 6 }}>
            <Monitor size={14} aria-hidden="true" />
            {t("Cua Driver · 后台桌面操控 (Gemini Computer Use)", "Cua Driver · Background Desktop Control (Gemini Computer Use)")}
          </strong>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            {statusLoading ? (
              <StatusPill tone="neutral">{t("检测中...", "Checking...")}</StatusPill>
            ) : cuaStatus?.installed && cuaStatus.mcpReady ? (
              <StatusPill tone="accent">{t("已安装 · MCP 就绪", "Installed · MCP Ready")}</StatusPill>
            ) : cuaStatus?.installed ? (
              <StatusPill tone="neutral">{t("已安装 · MCP 未就绪", "Installed · MCP Pending")}</StatusPill>
            ) : (
              <StatusPill tone="neutral">{t("未安装", "Not Installed")}</StatusPill>
            )}
            <Button variant="secondary" size="xs" onClick={() => void refreshCuaStatus()} disabled={statusLoading}>
              <RefreshCw size={12} aria-hidden="true" />
              <span>{t("刷新状态", "Refresh Status")}</span>
            </Button>
          </div>
        </div>

        {cuaStatus?.binaryPath || cuaStatus?.version ? (
          <small style={{ color: "var(--os-muted)", fontSize: 11, fontFamily: "ui-monospace, monospace" }}>
            {[cuaStatus.version, cuaStatus.binaryPath].filter(Boolean).join(" · ")}
          </small>
        ) : null}

        {statusError || cuaStatus?.error ? (
          <div style={{ fontSize: 11.5, color: "var(--ui-danger, #b91c1c)" }}>
            {statusError || cuaStatus?.error}
          </div>
        ) : null}

        {cuaStatus?.permissionsHint ? (
          <div
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: 6,
              padding: "8px 10px",
              borderRadius: 8,
              border: "1px solid var(--ui-border)",
              background: "var(--ui-surface-soft)",
              fontSize: 11.5,
              lineHeight: 1.45,
            }}
          >
            <ShieldAlert size={14} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
            <span>
              {t(
                `macOS 辅助功能与录屏权限提示：${cuaStatus.permissionsHint}`,
                `macOS Accessibility & Screen Recording hint: ${cuaStatus.permissionsHint}`,
              )}
            </span>
          </div>
        ) : null}

        {tools.length > 0 ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <span style={{ fontSize: 11.5, color: "var(--os-muted)" }}>
                {t(`已发现 ${tools.length} 个 MCP 工具`, `Discovered ${tools.length} MCP tools`)}
              </span>
              {tools.length > 12 ? (
                <Button variant="secondary" size="xs" onClick={() => setShowAllTools((prev) => !prev)}>
                  {showAllTools ? t("收起工具列表", "Collapse tools") : t(`展开全部 (${tools.length})`, `Show all (${tools.length})`)}
                </Button>
              ) : null}
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
              {visibleTools.map((tool) => (
                <StatusPill key={tool.name} tone="neutral">
                  {tool.name}
                </StatusPill>
              ))}
            </div>
          </div>
        ) : null}

        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <Button
              variant="secondary"
              size="xs"
              onClick={() => void handleProbeWindows()}
              disabled={probeLoading || !cuaStatus?.mcpReady}
            >
              <span>{probeLoading ? t("读取中...", "Probing...") : t("列出当前桌面窗口 (后台不抢焦点)", "List desktop windows (background)")}</span>
            </Button>
            {probeResult ? (
              <span style={{ fontSize: 11, color: "var(--os-muted)" }}>
                {probeResult.tool} · {probeResult.durationMs}ms
              </span>
            ) : null}
          </div>
          {probeError ? (
            <div style={{ fontSize: 11.5, color: "var(--ui-danger, #b91c1c)" }}>{probeError}</div>
          ) : null}
          {probeResult ? (
            <pre style={{ ...codeBlockStyle, maxHeight: 160 }}>
              {JSON.stringify(probeResult.result, null, 2)}
            </pre>
          ) : null}
        </div>

        <div
          style={{
            borderTop: "1px solid var(--ui-border)",
            paddingTop: 10,
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          <strong style={{ fontSize: 12 }}>
            {t("Gemini + Cua 后台桌面任务", "Gemini + Cua Background Desktop Task")}
          </strong>
          <label style={{ display: "grid", gap: 4, fontSize: 11.5, minWidth: 0 }}>
            <span>{t("任务目标", "Task goal")}</span>
            <input
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              placeholder={t("例如：读取 Safari 当前打开页面的标题与摘要，不抢占前台焦点", "e.g. Read the active browser window title without stealing focus")}
              style={inputStyle}
            />
          </label>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 8 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 11.5, minWidth: 0 }}>
              <span>{t("目标应用 / 窗口过滤（可选）", "Target app filter (optional)")}</span>
              <input
                value={targetApp}
                onChange={(e) => setTargetApp(e.target.value)}
                placeholder="Safari / Chrome / Finder"
                style={inputStyle}
              />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 11.5, minWidth: 0 }}>
              <span>{t("Gemini 模型", "Gemini model")}</span>
              <input
                value={geminiModel}
                onChange={(e) => setGeminiModel(e.target.value)}
                style={inputStyle}
              />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 11.5, minWidth: 0 }}>
              <span>{t("Gemini API Key（可选，优先读取本地配置）", "Gemini API Key (optional, pre-filled from local config)")}</span>
              <input
                type="password"
                value={geminiApiKey}
                onChange={(e) => {
                  apiKeyEditedRef.current = true;
                  setGeminiApiKey(e.target.value);
                }}
                placeholder={t("已配置则自动预填，或使用服务端环境变量", "Pre-filled if configured, or uses server env")}
                style={inputStyle}
              />
            </label>
          </div>

          <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 11.5, cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
            />
            <span>{t("我同意授权 BetterMe 在后台操作目标桌面窗口", "I consent to BetterMe operating target desktop windows in the background")}</span>
          </label>

          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <Button
              variant="primary"
              size="xs"
              onClick={() => void handleRunGeminiTask()}
              disabled={runLoading || !consent || !goal.trim()}
            >
              <Play size={12} aria-hidden="true" />
              <span>{runLoading ? t("执行中...", "Running...") : t("执行后台任务", "Run Background Task")}</span>
            </Button>
          </div>

          {runError ? (
            <div style={{ fontSize: 11.5, color: "var(--ui-danger, #b91c1c)" }}>{runError}</div>
          ) : null}

          {runResult ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {runResult.steps.length > 0 ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  {runResult.steps.map((step) => (
                    <div
                      key={`${step.step}-${step.tool}`}
                      style={{
                        padding: "6px 9px",
                        borderRadius: 7,
                        border: "1px solid var(--ui-border)",
                        background: "var(--ui-surface-soft)",
                        fontSize: 11,
                        display: "flex",
                        flexDirection: "column",
                        gap: 2,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                        <strong style={{ fontFamily: "ui-monospace, monospace" }}>
                          #{step.step} {step.tool}
                        </strong>
                        <span style={{ color: "var(--os-muted)" }}>
                          {step.ok ? "ok" : "error"} · {step.durationMs}ms
                        </span>
                      </div>
                      <span style={{ color: "var(--os-muted)" }}>{step.summary}</span>
                    </div>
                  ))}
                </div>
              ) : null}
              <pre style={{ ...codeBlockStyle, whiteSpace: "pre-wrap" }}>
                {runResult.finalAnswer}
              </pre>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
