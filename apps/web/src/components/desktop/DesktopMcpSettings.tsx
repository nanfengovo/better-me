/** @jsxRuntime automatic */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  BriefcaseBusiness, ChevronRight, CircleHelp, FileJson, FolderClosed, FolderPen,
  Monitor, ShieldCheck, SlidersHorizontal, type LucideIcon,
} from "lucide-react";
import { Button, SegmentedControl } from "../../design-system";
import { useUiPreferences } from "../../lib/ui-preferences";
import { defaultCuaClient, type CuaClient, type CuaStatusResponse } from "../../services/cua-client";
import { DesktopMcpDriver } from "./DesktopMcpDriver";
import { McpConfigPreview } from "./McpConfigPreview";

type McpClientKind = "claude" | "cursor" | "antigravity";
const destinations = {
  claude: "claude_desktop_config.json",
  cursor: ".cursor/mcp.json",
  antigravity: "Antigravity · mcpServers",
};
const examples = {
  repo: "/path/to/betterme",
  resume: "/path/to/resume-backup.json",
  opportunities: "/path/to/opportunities.json",
  drafts: "/path/to/drafts",
};
type Paths = Record<keyof typeof examples, string>;

function invalidPath(value: string) {
  const path = value.trim();
  return !!path && !/^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(path);
}

function makeConfig(paths: Paths, driver?: string) {
  const valid = (value: string) => invalidPath(value) ? "" : value.trim();
  const repo = valid(paths.repo) || examples.repo;
  const resume = valid(paths.resume) || examples.resume;
  const opportunities = valid(paths.opportunities);
  const drafts = valid(paths.drafts);
  const args = [repo.replace(/[\\/]+$/, "") + "/apps/agent-host/scripts/local-mcp.mjs"];
  args.push("--resume", resume);
  if (opportunities) args.push("--opportunities", opportunities);
  if (drafts) args.push("--drafts-dir", drafts);
  return JSON.stringify({
    mcpServers: {
      betterme: { command: "node", args },
      ...(driver && { "cua-driver": { command: driver, args: ["mcp"] } }),
    },
  }, null, 2);
}

function McpTools() {
  const { t } = useUiPreferences();
  const tools = [
    ["get_fact_base_summary", t("读取事实库摘要", "Read résumé summary")],
    ["list_verified_claims", t("列出已核实经历", "List verified claims")],
    ["list_opportunities", t("查询机会库", "Browse opportunities")],
    ["check_rewrite_grounding", t("检查改写依据", "Check rewrite evidence")],
    ["score_resume_against_jd", t("评估岗位匹配度", "Score a job match")],
    ["save_tailored_draft", t("保存独立草稿", "Save an isolated draft")],
    ["search_available_tools", t("搜索可用工具", "Search available tools")],
  ];
  return (
    <details className="os-settings-card mcp-access">
      <summary className="mcp-bar">
        <span className="mcp-title">
          <span className="mcp-symbol"><ShieldCheck size={17} aria-hidden="true" /></span>
          <span>
            <strong>{t("BetterMe 工具与权限", "BetterMe tools and permissions")}</strong>
            <small>{t("主档只读，默认隐藏联系方式，不会自动投递。", "Read-only originals. Contacts hidden by default. No auto-apply.")}</small>
          </span>
        </span>
        <span className="mcp-aside">{t(tools.length + " 项工具", tools.length + " tools")}<ChevronRight size={15} aria-hidden="true" /></span>
      </summary>
      <div className="mcp-tool-list">
        {tools.map(([name, label]) => <div key={name}><span>{label}</span><code>{name}</code></div>)}
        <p>{t("未核实的指标会被过滤。只有指定草稿目录后，才能保存独立草稿。", "Unverified metrics are withheld. Specify a drafts folder to enable saving separate drafts.")}</p>
      </div>
    </details>
  );
}

export function DesktopMcpSettings({ client: cuaClient = defaultCuaClient, active = true }: {
  client?: CuaClient;
  active?: boolean;
} = {}) {
  const { t } = useUiPreferences();
  const id = useId();
  const [client, setClient] = useState<McpClientKind>("claude");
  const [paths, setPaths] = useState<Paths>({ repo: "", resume: "", opportunities: "", drafts: "" });
  const [showHelp, setShowHelp] = useState(false);
  const [includeDriver, setIncludeDriver] = useState(true);
  const [status, setStatus] = useState<CuaStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [statusError, setStatusError] = useState("");
  const abort = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    abort.current?.abort();
    const current = new AbortController();
    abort.current = current;
    setLoading(true);
    setStatusError("");
    try {
      const timeout = AbortSignal.timeout(7_000);
      const next = await cuaClient.getStatus(AbortSignal.any([current.signal, timeout]));
      if (typeof next?.installed !== "boolean" || typeof next.mcpReady !== "boolean" || !Array.isArray(next.tools) ||
          next.tools.some(tool => typeof tool?.name !== "string")) {
        throw new Error(t("无法识别驱动状态，请重新检测。", "Invalid driver response. Check again."));
      }
      if (!current.signal.aborted) setStatus(next);
    } catch (error) {
      if (!current.signal.aborted) {
        setStatus(null);
        setStatusError(error instanceof DOMException && error.name === "TimeoutError"
          ? t("检测超时，请确认本机 Agent 服务已启动，再重新检测。", "Driver check timed out. Start the local Agent service and retry.")
          : error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (!current.signal.aborted) setLoading(false);
    }
  }, [cuaClient, t]);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    // Skip the discarded StrictMode mount and never start a hidden probe.
    queueMicrotask(() => { if (!cancelled) void refresh(); });
    return () => { cancelled = true; abort.current?.abort(); };
  }, [active, refresh]);

  const driver = client === "antigravity" && includeDriver ? status?.binaryPath || "cua-driver" : undefined;
  const unconfirmed = !!driver && (loading || !status?.installed || !status.binaryPath || !status.mcpReady);
  const template = !paths.repo.trim() || !paths.resume.trim() || unconfirmed;
  const optionalError = invalidPath(paths.opportunities) || invalidPath(paths.drafts);
  const missing = paths.repo.trim() && !paths.resume.trim() ? t("还需填写简历备份路径", "Add the résumé backup path")
    : paths.resume.trim() && !paths.repo.trim() ? t("还需填写仓库路径", "Add the repository path") : "";
  const field = (name: keyof Paths, label: string, Icon: LucideIcon) => {
    const invalid = invalidPath(paths[name]);
    return (
      <label className="mcp-field">
        <span className="mcp-label"><Icon size={15} aria-hidden="true" />{label}</span>
          <input name={`betterme-mcp-path-${name}`} autoCapitalize="off" autoComplete="off" autoCorrect="off" spellCheck={false}
            aria-required={name === "repo" || name === "resume"}
          value={paths[name]} placeholder={examples[name]} title={paths[name].trim() || examples[name]}
          aria-invalid={invalid} aria-describedby={invalid ? id + name : undefined}
          onChange={event => setPaths({ ...paths, [name]: event.target.value })} />
        {invalid && <small id={id + name} className="mcp-error">{t("请填写绝对路径，例如 /Users/me/…", "Enter an absolute path such as /Users/me/…")}</small>}
      </label>
    );
  };
  const help = t("如何填写路径", "Where to find these paths");
  return (
    <div className="mcp-settings">
      <div className="mcp-setup">
        <section className="os-settings-card mcp-form" aria-label={t("客户端配置", "Client configuration")}>
          <div className="mcp-field">
            <div className="mcp-label">
              <Monitor size={15} aria-hidden="true" />
              {t("客户端", "Client")}
              <Button variant="ghost" size="xs" className="mcp-help" title={help} aria-label={help}
                aria-expanded={showHelp} aria-controls={id + "help"} onClick={() => setShowHelp(value => !value)}>
                <CircleHelp size={14} aria-hidden="true" />
              </Button>
            </div>
            <SegmentedControl<McpClientKind>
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
          <div id={id + "help"} hidden={!showHelp} className="mcp-guide">
            <p>{t("填写 BetterMe 源码仓库的绝对路径。请先安装依赖并构建项目，客户端需要能运行 Node.js。", "Enter the absolute path to the BetterMe checkout. Install dependencies, build the project and make Node.js available to the client.")}</p>
            <p>{t("在「简历工作室」的更多菜单下载 JSON 备份。机会库文件可在「机会空间」点击「备份」导出。", "Download a JSON backup in Resume Studio’s More menu. Export jobs with Back up in Opportunities.")}</p>
            <p>{t("已有 MCP 配置时，只合并 mcpServers 里的新增条目。", "If the client already has a configuration, merge only the new mcpServers entries.")}</p>
          </div>
          {field("repo", t("BetterMe 仓库", "Repository"), FolderClosed)}
          {field("resume", t("简历备份", "Résumé JSON"), FileJson)}
          <details className="mcp-optional">
            <summary className="mcp-bar">
              <span className="mcp-label"><SlidersHorizontal size={15} aria-hidden="true" />{t("可选路径", "Optional paths")}</span>
              <span className="mcp-aside">
                <span className={optionalError ? "mcp-error" : undefined}>
                  {optionalError ? t("请检查路径", "Check paths") : [
                    paths.opportunities.trim() ? t("已选机会库", "Jobs included") : t("机会库备份", "Jobs backup"),
                    paths.drafts.trim() ? t("已选草稿目录", "Drafts included") : t("草稿目录", "Drafts folder"),
                  ].join(" · ")}
                </span>
                <ChevronRight size={15} aria-hidden="true" />
              </span>
            </summary>
            {field("opportunities", t("机会库备份", "Jobs JSON"), BriefcaseBusiness)}
            {field("drafts", t("独立草稿目录", "Drafts folder"), FolderPen)}
          </details>
          {client === "antigravity" && (
            <label className="mcp-check">
              <input type="checkbox" checked={includeDriver} onChange={e => setIncludeDriver(e.target.checked)} />
              <span>
                {t("在配置中加入 Cua Driver 桌面控制服务", "Include Cua Driver desktop control in this configuration")}
                {unconfirmed && <small>{t("尚未确认驱动可用。取消勾选即可只配置 BetterMe。", "Driver availability is unconfirmed. Uncheck for a BetterMe-only configuration.")}</small>}
              </span>
            </label>
          )}
        </section>
        <McpConfigPreview json={makeConfig(paths, driver)} destination={destinations[client]}
          template={template} invalid={Object.values(paths).some(invalidPath)} missing={missing} active={active} />
      </div>
      <McpTools />
      <DesktopMcpDriver client={cuaClient} active={active} status={status} loading={loading} error={statusError} refresh={refresh} />
    </div>
  );
}
