import { canUseDesktopAgentCompanion } from "../../lib/agent-companion-bridge";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { LlmConfigSchema, type LlmConfig } from "@better-me/core";
import { AgentSettingsPanel } from "../AgentSidebar";
import {
  Accessibility,
  ChevronLeft,
  FlaskConical,
  Globe,
  Keyboard,
  Link2,
  Monitor,
  Palette,
  Plug,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { isAgentCompanionSurface, isAgentPetAccessory, isAgentPetId, useUiPreferences } from "../../lib/ui-preferences";
import { AGENT_PET_CHARACTERS, isAgentPetCharacter } from "../../lib/agent-pet-characters";
import { AGENT_PET_ACCESSORY_CATALOG, AGENT_PET_CATALOG } from "../AgentPetLauncher";
import { WORKSPACE_THEMES } from "../../themes/workspace-theme";
import { ProductMark } from "../ProductMark";
import { SelectMenu } from "../../design-system";
import { useBetterMeAgent } from "../../lib/betterme-agent/react";
import { agentBaseLabel, useAgentRouting } from "../../lib/agent-routing";
import { formatAntigravitySelectionLabel, formatNativeSelectionLabel } from "../../lib/agent-task-runtime";
import { useMinimizeEffect, type MinimizeEffectKind } from "../../lib/desktop-minimize-effect";
import { KeepAliveSlot } from "../../app-shell/KeepAliveSlot";
import { useDesktopWindowModule } from "../../app-shell/useDesktopWindowModule";
import {
  DesktopSettingsAccessibilitySection,
  DesktopSettingsConnectionsSection,
  DesktopSettingsResearchSection,
} from "./DesktopSettings-sections";
import { privateStorage } from "../../lib/identity";
import { upgradeGeminiDefault } from "../../lib/llm-config";
import {
  WALLPAPER_LIVE_CHANGED_EVENT,
  readWallpaperLivePlay,
  writeWallpaperLivePlay,
} from "../../lib/desktop-wallpaper";
import {
  PERF_LITE_CHANGED_EVENT,
  enablePerfLiteMode,
  getPerfRemediationState,
  restoreStandardPerfMode,
} from "../../lib/perf-remediation";
import "./desktop-settings-polish.css";
import "./desktop-settings-connections.css";
import "./desktop-settings-tools.css";
import "./desktop-settings-mcp.css";

const LLM_CONFIG_KEY = "better-me:llm-config";

const loadWallpaper = () => import("./DesktopWallpaperSettings").then(m => ({ default: m.DesktopWallpaperSettings }));
const loadShortcuts = () => import("./DesktopShortcutSettings").then(m => ({ default: m.DesktopShortcutSettings }));
const loadMcp = () => import("./DesktopMcpSettings").then(m => ({ default: m.DesktopMcpSettings }));
const loadSources = () => import("./DesktopSourcesSettings").then(m => ({ default: m.DesktopSourcesSettings }));
const loadEvals = () => import("./DesktopEvalSettings").then(m => ({ default: m.DesktopEvalSettings }));

function SettingsModule<P extends object>({ active, load, props }: {
  active: boolean;
  load: () => Promise<{ default: ComponentType<P> }>;
  props: P;
}) {
  const { t } = useUiPreferences();
  const { status, component: Panel, retry } = useDesktopWindowModule(active, load);
  if (Panel) return <Panel {...props} />;
  return (
    <div className="os-settings-section-pending" aria-busy={status === "loading"}>
      <span role="status">{status === "error" ? t("此设置暂时无法加载", "This panel could not load") : t("正在加载此设置…", "Loading this settings panel…")}</span>
      {status === "error" && <button type="button" className="os-toolbar-icon-btn" onClick={retry}>{t("重试", "Retry")}</button>}
    </div>
  );
}


function readSavedLlmSummary(): LlmConfig | undefined {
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

function SettingRow({ label, children }: { label: string; children: ReactNode }) {
  return <div className="os-setting-row"><span>{label}</span><div>{children}</div></div>;
}
function Toggle({ label, value, onChange }: { label: string; value: boolean; onChange: (value: boolean) => void }) {
  return <button className="os-switch" type="button" role="switch" aria-label={label} aria-checked={value} onClick={() => onChange(!value)}><span /></button>;
}
export function DesktopSettings({
  open = true,
  onAiConfig,
  onNetwork,
  request,
}: {
  open?: boolean;
  onAiConfig: () => void;
  onNetwork: () => void;
  request?: { section: string; id: number };
}) {
  const uiPrefs = useUiPreferences();
  const {
    t,
    locale,
    theme,
    setLocale,
    setTheme,
    workspaceThemeId,
    setWorkspaceThemeId,
    dockAutoHide = true,
    menuBarAutoHide = false,
    dockPosition = "bottom",
    dockSize = 48,
    dockMagnification = true,
    dockMagScale = 1.45,
    dockOpacity = 0.28,
    dockBlur = 24,
    reduceMotion = false,
    stageRailOpen = false,
    agentPetId = "pixar-corgi",
    agentPetDisplay = "follow-agent",
    agentCompanionSurface = canUseDesktopAgentCompanion() ? "desktop" : "window",
    agentPetAccessory = "none",
    setDesktopPreferences,
    persistenceError,
  } = uiPrefs;
  const { agent, snapshot } = useBetterMeAgent();
  const routing = useAgentRouting();
  const [minimizeEffect, setMinimizeEffect] = useMinimizeEffect();
  const [tab, setTab] = useState("appearance");
  const [visitedTabs, setVisitedTabs] = useState<Record<string, boolean>>({ appearance: true });
  const [query, setQuery] = useState("");
  const [mobileDetail, setMobileDetail] = useState(false);
  const [detailBesideList, setDetailBesideList] = useState(false);
  const detailPane = useRef<HTMLDivElement>(null);
  const previousDetail = useRef(false);
  const scrollByTab = useRef<Record<string, number>>({});
  const detailActive = open && (mobileDetail || detailBesideList);
  const quickTabs = useRef<HTMLDivElement>(null);
  const [savedLlm, setSavedLlm] = useState<LlmConfig | undefined>(() => readSavedLlmSummary());
  const [liveWallpaperOn, setLiveWallpaperOn] = useState(() => readWallpaperLivePlay(true));
  const [perfLiteActive, setPerfLiteActive] = useState(() => getPerfRemediationState().tier === "lite");

  useEffect(() => {
    const syncLlm = () => setSavedLlm(readSavedLlmSummary());
    const syncLive = () => setLiveWallpaperOn(readWallpaperLivePlay(true));
    const syncLite = () => setPerfLiteActive(getPerfRemediationState().tier === "lite");
    window.addEventListener("betterme:llm-config-changed", syncLlm);
    window.addEventListener(WALLPAPER_LIVE_CHANGED_EVENT, syncLive);
    window.addEventListener(PERF_LITE_CHANGED_EVENT, syncLite);
    return () => {
      window.removeEventListener("betterme:llm-config-changed", syncLlm);
      window.removeEventListener(WALLPAPER_LIVE_CHANGED_EVENT, syncLive);
      window.removeEventListener(PERF_LITE_CHANGED_EVENT, syncLite);
    };
  }, []);

  const activateTab = useCallback((nextTab: string, openMobileDetail = false) => {
    const panel = detailPane.current;
    if (nextTab !== tab && detailActive && panel) scrollByTab.current[tab] = panel.scrollTop;
    setVisitedTabs(prev => (prev[nextTab] ? prev : { ...prev, [nextTab]: true }));
    setTab(nextTab);
    if (openMobileDetail) setMobileDetail(true);
  }, [tab, detailActive]);
  const handledRequest = useRef<typeof request>(undefined);
  useEffect(() => {
    if (handledRequest.current === request) return;
    handledRequest.current = request;
    if (request) activateTab(request.section, true);
  }, [request, activateTab]);

  useLayoutEffect(() => {
    const panel = detailPane.current;
    if (open && panel) panel.scrollTop = scrollByTab.current[tab] ?? 0;
  }, [open, tab, mobileDetail, detailBesideList]);

  useLayoutEffect(() => {
    const panel = detailPane.current;
    const changed = previousDetail.current !== mobileDetail;
    previousDetail.current = mobileDetail;
    if (!open || !panel || !changed) return;
    if (mobileDetail) {
      const back = panel.querySelector<HTMLButtonElement>(".os-settings-back");
      if (back?.clientWidth) back.focus({ preventScroll: true });
    } else {
      const sidebar = panel.parentElement?.querySelector(".os-settings-sidebar");
      const selected = sidebar?.querySelector<HTMLButtonElement>('button[aria-current="page"]');
      (selected ?? sidebar?.querySelector("input"))?.focus({ preventScroll: true });
    }
  }, [open, mobileDetail]);
  useEffect(() => {
    // A desktop browser can also have a narrow snapped settings window.
    const panel = detailPane.current;
    if (!panel || !open || mobileDetail) return;
    const sync = () => setDetailBesideList(panel.clientWidth > 0);
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(sync);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [open, mobileDetail]);
  useEffect(() => {
    const strip = quickTabs.current;
    if (!strip || !open || !mobileDetail) return;
    // Only move the horizontal tab strip. scrollIntoView would also scroll the settings page.
    const revealTab = () => {
      const current = strip.querySelector<HTMLElement>('[aria-selected="true"]');
      if (!current || !strip.clientWidth) return;
      const bounds = strip.getBoundingClientRect();
      const item = current.getBoundingClientRect();
      if (item.left < bounds.left || item.right > bounds.right - 16) {
        strip.scrollLeft += item.left - bounds.left + (item.width - strip.clientWidth) / 2;
      }
    };
    revealTab();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(revealTab);
    observer.observe(strip);
    return () => observer.disconnect();
  }, [tab, open, mobileDetail, locale]);
  const tabs = [
    { id: "appearance", name: t("外观", "Appearance"), intro: t("让工作空间，成为你喜欢的样子。", "Make this space feel like yours."), keywords: "深色 浅色 主题 语言 萌宠 配色 dark light theme locale pet", icon: Palette, groupStart: false },
    { id: "desktop", name: t("桌面与 Dock", "Desktop & Dock"), intro: t("留出空间，专注眼前。", "More space for what matters."), keywords: "壁纸 dock 透明度 菜单栏 最小化 神奇 缩放 wallpaper opacity blur minimize genie scale", icon: Monitor, groupStart: false },
    { id: "shortcuts", name: t("快捷键", "Keyboard shortcuts"), intro: t("点击任意键帽即可重新录制，全局实时生效。", "Click any keycap to record a new combination globally."), keywords: "hotkey keybinding 快捷键 组合键", icon: Keyboard, groupStart: false },
    { id: "accessibility", name: t("辅助功能", "Accessibility"), intro: t("按你的节奏与视觉舒适度使用。", "Move at your own pace and visual comfort."), keywords: "motion contrast lite 动效 减弱 无障碍 降级", icon: Accessibility, groupStart: false },
    { id: "connections", name: t("模型与推理", "Models & inference"), intro: t("管理 API、本地模型与 ChatGPT 订阅，选择 Agent 的推理来源。", "Manage API connections, local models and your ChatGPT plan."), keywords: "ai key api 模型 chatgpt openai claude gemini 推理", icon: SlidersHorizontal, groupStart: true },
    { id: "tools", name: t("工具与授权", "Tools & permissions"), intro: t("选择 Agent 和推理模型，管理工具与资料授权。", "Choose an Agent and a model. Manage access to tools and shared context."), keywords: "agent tools permission 授权 路由", icon: ShieldCheck, groupStart: false },
    { id: "mcp", name: t("MCP 本地连接", "MCP Connector"), intro: t("填写本机路径，生成可粘贴到 AI 客户端的配置。", "Enter local paths to generate a configuration for your AI client."), keywords: "mcp server stdio ide claude cursor antigravity cua gemini 本地连接 桌面控制 后台任务", icon: Plug, groupStart: false },
    { id: "sources", name: t("外部来源与凭据", "Remote sources & tokens"), intro: t("只读凭据仅在本机系统钥匙串加密保存，绝不进入日志或模型上下文。", "Read-only tokens are encrypted in OS storage and never logged or sent to models."), keywords: "github gitlab token 凭据 来源", icon: Link2, groupStart: true },
    { id: "evals", name: t("领域基准评测", "Domain Evals"), intro: t("基于 100% 合成材料执行多通道评测与回归对比，零真实简历外发。", "Run multi-channel domain benchmarks on synthetic data with zero private PII exposure."), keywords: "benchmark eval 评测 基准", icon: FlaskConical, groupStart: false },
    { id: "research", name: t("联网与外部协作", "Research & handoff"), intro: t("推理不等于检索，来源与时效需要单独核对。", "Inference is not retrieval. Verify sources and freshness separately."), keywords: "网络 代理 联网 协作 高德 proxy network amap", icon: Globe, groupStart: false },
  ];
  const normalizedQuery = query.trim().toLowerCase();
  const filteredTabs = normalizedQuery
    ? tabs.filter(item => item.name.toLowerCase().includes(normalizedQuery) || item.keywords.toLowerCase().includes(normalizedQuery))
    : tabs;
  const activeTabItem = tabs.find(item => item.id === tab) ?? tabs[0]!;
  const title = activeTabItem.name;
  const ActiveIcon = activeTabItem.icon;

  const providerNames = {
    "openai-compatible": t("OpenAI 兼容", "OpenAI compatible"),
    gemini: "Gemini",
    ollama: "Ollama",
    custom: t("自定义", "Custom"),
  };
  const activeLlmBadge = savedLlm?.model?.trim()
    ? `${providerNames[savedLlm.provider]} · ${savedLlm.model.trim()}`
    : t("待配置", "Not set");
  const activeAgentSourceBadge = routing?.enabled
    ? agentBaseLabel(routing.policy, t)
    : snapshot?.data.selection.kind === "antigravity"
      ? formatAntigravitySelectionLabel(snapshot.data.selection.model, snapshot.data.selection.effort)
      : snapshot?.data.selection.kind === "native"
        ? formatNativeSelectionLabel(snapshot.data.selection)
        : snapshot?.data.selection.kind === "chatgpt"
          ? t("ChatGPT 套餐", "ChatGPT plan")
          : savedLlm?.model?.trim() || t("默认 API 模型", "Configured API");

  return <div className="os-settings" data-detail={mobileDetail}>
    <aside className="os-settings-sidebar">
      <div className="os-settings-identity"><ProductMark size={38} /><div><strong>BetterMe</strong><small>{t("你的职业工作空间", "Your career workspace")}</small></div></div>
      <label className="os-settings-search">
        <Search size={14} aria-hidden="true" />
        <input value={query} onChange={e => setQuery(e.target.value)} aria-label={t("搜索设置分类", "Search settings categories")} placeholder={t("搜索分类名称", "Search category names")} />
        {query && (
          <button
            type="button"
            className="os-settings-search-clear"
            aria-label={t("清空分类搜索", "Clear search")}
            onClick={() => setQuery("")}
          >
            <X size={10} aria-hidden="true" />
          </button>
        )}
      </label>
      <nav aria-label={t("设置分类", "Settings categories")}>
        {filteredTabs.map(item => (
          <button
            key={item.id}
            type="button"
            data-group-start={!normalizedQuery && item.groupStart ? "true" : undefined}
            aria-current={tab === item.id ? "page" : undefined}
            onClick={() => activateTab(item.id, true)}
          >
            <span className={`os-category-icon ${item.id}`}><item.icon size={14} /></span>
            {item.name}
          </button>
        ))}
      </nav>
      {normalizedQuery && filteredTabs.length === 0 && <p className="os-setting-note">{t("没有匹配的设置分类", "No matching settings")}</p>}
    </aside>
    <div ref={detailPane} className="os-settings-content" data-section={tab}>
      <div className="os-settings-narrow-nav">
        <button type="button" className="os-settings-back" onClick={() => {
          if (detailPane.current) scrollByTab.current[tab] = detailPane.current.scrollTop;
          setDetailBesideList(false);
          setMobileDetail(false);
        }}>
          <ChevronLeft size={16} aria-hidden="true" />
          <span>{t("全部设置", "Settings")}</span>
        </button>
        <div className="os-settings-quick-pills" ref={quickTabs} role="tablist" aria-label={t("快速切换设置分类", "Quick settings categories")}>
          {tabs.map((item, index) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              tabIndex={tab === item.id ? 0 : -1}
              onKeyDown={event => {
                if (event.metaKey || event.ctrlKey || event.altKey) return;
                const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
                  : event.key === "ArrowRight" ? (index + 1) % tabs.length
                  : event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length : undefined;
                if (next === undefined) return;
                event.preventDefault();
                quickTabs.current?.querySelectorAll("button")[next]?.focus({ preventScroll: true });
                activateTab(tabs[next]!.id, true);
              }}
              className={tab === item.id ? "is-active" : undefined}
              onClick={() => activateTab(item.id, true)}
            >
              {item.name}
            </button>
          ))}
        </div>
      </div>

      <header className="os-settings-page-head">
        <span className={`os-category-icon os-settings-page-badge ${activeTabItem.id}`} aria-hidden="true">
          <ActiveIcon size={18} />
        </span>
        <div className="os-settings-page-copy">
          <h1>{title}</h1>
          <p className="os-setting-intro">{activeTabItem.intro}</p>
        </div>
      </header>

      {tab === "appearance" && <>
        <div className="os-settings-card os-appearance-options" role="group" aria-label={t("界面主题", "Workspace theme")}>
          {(["light", "dark"] as const).map(mode => <button key={mode} type="button" aria-pressed={theme === mode} onClick={() => setTheme(mode)}><span className={`os-appearance-preview ${mode}`}><i /><b /></span><span>{mode === "light" ? t("浅色", "Light") : t("深色", "Dark")}</span></button>)}
        </div>
        <h2>{t("个性化", "Personalization")}</h2>
        <div className="os-settings-card" style={{ overflow: "visible" }}>
          <SettingRow label={t("工作台配色", "Workspace palette")}>
            <div className="os-palette-control">
              <div className="os-palette-swatches" role="group" aria-label={t("配色色板快速预览", "Quick palette swatches")}>
                {WORKSPACE_THEMES.map(item => (
                  <button
                    key={item.id}
                    type="button"
                    className="os-palette-dot"
                    data-palette={item.id}
                    aria-label={item.name[locale]}
                    title={item.name[locale]}
                    aria-pressed={workspaceThemeId === item.id}
                    onClick={() => setWorkspaceThemeId(item.id)}
                  />
                ))}
              </div>
              <SelectMenu
                align="right"
                ariaLabel={t("工作台配色", "Workspace palette")}
                value={workspaceThemeId}
                options={WORKSPACE_THEMES.map(item => ({ value: item.id, label: item.name[locale] }))}
                onChange={(nextId) => {
                  const item = WORKSPACE_THEMES.find(value => value.id === nextId);
                  if (item) setWorkspaceThemeId(item.id);
                }}
              />
            </div>
          </SettingRow>
          <SettingRow label={t("界面语言", "Interface language")}>
            <SelectMenu
              align="right"
              ariaLabel={t("界面语言", "Interface language")}
              value={locale}
              options={[
                { value: "zh", label: "简体中文" },
                { value: "en", label: "English" },
              ]}
              onChange={(nextLocale) => setLocale(nextLocale === "en" ? "en" : "zh")}
            />
          </SettingRow>
          <SettingRow label={t("桌面角色", "Desktop character")}>
            <SelectMenu
              align="right"
              ariaLabel={t("桌面角色", "Desktop character")}
              value={agentPetDisplay === "classic" ? agentPetId : agentPetDisplay}
              options={[
                { value: "follow-agent", label: t("自动跟随 Agent", "Follow Agent automatically") },
                ...AGENT_PET_CHARACTERS.map(item => ({ value: item.id, label: item.name[locale] })),
                ...AGENT_PET_CATALOG.map(item => ({ value: item.id, label: item.name[locale] })),
              ]}
              onChange={(nextPet) => {
                if (isAgentPetId(nextPet)) setDesktopPreferences({ agentPetDisplay: "classic", agentPetId: nextPet });
                else if (nextPet === "follow-agent" || isAgentPetCharacter(nextPet)) setDesktopPreferences({ agentPetDisplay: nextPet });
              }}
            />
          </SettingRow>
          <SettingRow label={t("Agent 悬浮位置", "Agent companion placement")}>
            <SelectMenu
              align="right"
              ariaLabel={t("Agent 悬浮位置", "Agent companion placement")}
              value={canUseDesktopAgentCompanion() ? agentCompanionSurface : agentCompanionSurface === "hidden" ? "hidden" : "window"}
              options={[
                ...(canUseDesktopAgentCompanion() ? [{ value: "desktop", label: t("系统置顶", "Always on top") }] : []),
                { value: "window", label: t("BetterMe 窗口内", "Inside BetterMe") },
                { value: "hidden", label: t("隐藏", "Hidden") },
              ]}
              onChange={(surface) => {
                if (isAgentCompanionSurface(surface)) setDesktopPreferences({ agentCompanionSurface: surface });
              }}
            />
          </SettingRow>
          {agentPetDisplay === "classic" && agentPetId === "cyber-bot" && <SettingRow label={t("萌宠配饰", "Pet accessory")}>
            <SelectMenu
              align="right"
              ariaLabel={t("萌宠配饰", "Pet accessory")}
              value={agentPetAccessory}
              options={AGENT_PET_ACCESSORY_CATALOG.map(item => ({ value: item.id, label: item.name[locale] }))}
              onChange={(nextAcc) => {
                if (isAgentPetAccessory(nextAcc)) setDesktopPreferences({ agentPetAccessory: nextAcc });
              }}
            />
          </SettingRow>}
        </div>
        <p className="os-setting-note">{t("仅改变工作空间外观，简历纸张版式与导出文件保持不变。", "Only changes workspace chrome; resume paper templates and exports keep their own design.")}</p>
      </>}
      {(visitedTabs.desktop || tab === "desktop") && <KeepAliveSlot active={tab === "desktop"}>
        <h2>{t("桌面壁纸", "Wallpaper")}</h2>
        <SettingsModule active={detailActive && tab === "desktop"} load={loadWallpaper} props={{ panelActive: detailActive && tab === "desktop" }} />
        <h2>Dock &amp; {t("菜单栏", "Menu Bar")}</h2>
        <div className="os-settings-card" style={{ overflow: "visible" }}>
          <div className="os-setting-row">
            <div className="os-setting-row-copy">
              <span>{t("屏幕上的位置", "Position on screen")}</span>
              <small>{t("选择 Dock 停靠边缘", "Choose which screen edge to pin the Dock")}</small>
            </div>
            <div className="os-dock-position-switch" role="radiogroup" aria-label={t("Dock 屏幕位置", "Dock position")}>
              {([
                { id: "left", label: t("左侧", "Left") },
                { id: "bottom", label: t("底部", "Bottom") },
                { id: "right", label: t("右侧", "Right") },
              ] as const).map((pos) => (
                <button
                  key={pos.id}
                  type="button"
                  role="radio"
                  aria-checked={dockPosition === pos.id}
                  tabIndex={dockPosition === pos.id ? 0 : -1}
                  onKeyDown={event => {
                    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
                    event.preventDefault();
                    const positions = ["left", "bottom", "right"] as const;
                    const current = positions.indexOf(dockPosition);
                    const next = event.key === "Home" ? 0 : event.key === "End" ? 2 : (current + (["ArrowLeft", "ArrowUp"].includes(event.key) ? 2 : 1)) % 3;
                    setDesktopPreferences({ dockPosition: positions[next] });
                    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>("[role=radio]")[next]?.focus();
                  }}
                  className={`os-dock-pos-btn ${dockPosition === pos.id ? "is-active" : ""}`}
                  onClick={() => setDesktopPreferences({ dockPosition: pos.id })}
                >
                  {pos.label}
                </button>
              ))}
            </div>
          </div>

          <div className="os-setting-row">
            <div className="os-setting-row-copy">
              <span>{t("图标大小", "Icon size")}</span>
              <small>{t("调整 Dock 栏与图标显示尺寸", "Adjust the icon and Dock bar size")}</small>
            </div>
            <div className="os-setting-slider-group">
              <input
                type="range"
                min="36"
                max="68"
                step="2"
                value={dockSize}
                onChange={(e) => setDesktopPreferences({ dockSize: parseInt(e.target.value, 10) })}
                className="os-effect-slider"
                aria-label={t("Dock 大小", "Dock size")}
                aria-valuetext={`${dockSize} px`}
              />
              <span className="os-slider-readout">{dockSize}px</span>
            </div>
          </div>

          <SettingRow label={t("悬浮放大效果", "Magnification")}>
            <Toggle
              label={t("开启 Dock 悬浮放大", "Enable Dock magnification")}
              value={dockMagnification}
              onChange={(value) => setDesktopPreferences({ dockMagnification: value })}
            />
          </SettingRow>

          {dockMagnification && (
            <div className="os-setting-row is-subrow">
              <div className="os-setting-row-copy">
                <span>{t("放大倍率", "Magnification scale")}</span>
                <small>{t("指针悬停在图标上时的缩放幅度", "Scale factor when pointer hovers over an icon")}</small>
              </div>
              <div className="os-setting-slider-group">
                <input
                  type="range"
                  min="1.1"
                  max="1.8"
                  step="0.05"
                  value={dockMagScale}
                  onChange={(e) => setDesktopPreferences({ dockMagScale: parseFloat(e.target.value) })}
                  className="os-effect-slider"
                  aria-label={t("Dock 放大倍率", "Dock magnification")}
                  aria-valuetext={t(`${dockMagScale} 倍`, `${dockMagScale} times`)}
                />
                <span className="os-slider-readout">{dockMagScale.toFixed(2)}×</span>
              </div>
            </div>
          )}

          <div className="os-setting-row">
            <div className="os-setting-row-copy">
              <span>{t("Dock 不透明度", "Dock opacity")}</span>
              <small>{t("调节底座亚克力透光质感", "Adjust translucent glass density")}</small>
            </div>
            <div className="os-setting-slider-group">
              <input
                type="range"
                min="0.1"
                max="1.0"
                step="0.02"
                value={dockOpacity}
                onChange={(e) => setDesktopPreferences({ dockOpacity: parseFloat(e.target.value) })}
                className="os-effect-slider"
                aria-label={t("Dock 不透明度", "Dock opacity")}
                aria-valuetext={`${Math.round(dockOpacity * 100)}%`}
              />
              <span className="os-slider-readout">{Math.round(dockOpacity * 100)}%</span>
            </div>
          </div>

          <div className="os-opacity-presets" role="group" aria-label={t("Dock 透明度预设", "Dock opacity presets")} style={{ padding: "0 15px 12px", marginTop: -2 }}>
            {[
              { val: 0.65, label: t("65% 深色", "65% Deep") },
              { val: 0.45, label: t("45% 毛玻璃", "45% Frosted") },
              { val: 0.28, label: t("28% 轻透", "28% Clear") },
              { val: 0.12, label: t("12% 极透", "12% Ghost") },
            ].map((p) => (
              <button
                key={p.val}
                type="button"
                className={`os-opacity-pill ${Math.abs(dockOpacity - p.val) < 0.03 ? "is-selected" : ""}`}
                aria-pressed={Math.abs(dockOpacity - p.val) < 0.03}
                onClick={() => setDesktopPreferences({ dockOpacity: p.val })}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="os-setting-row">
            <div className="os-setting-row-copy">
              <span>{t("Dock 毛玻璃景深虚化", "Dock glass blur")}</span>
              <small>{t("底座后方壁纸光学弥散半径", "Optical blur radius behind the Dock")}</small>
            </div>
            <div className="os-setting-slider-group">
              <input
                type="range"
                min="0"
                max="36"
                step="2"
                value={dockBlur}
                onChange={(e) => setDesktopPreferences({ dockBlur: parseInt(e.target.value, 10) })}
                className="os-effect-slider"
                aria-label={t("Dock 虚化度", "Dock blur")}
                aria-valuetext={`${dockBlur} px`}
              />
              <span className="os-slider-readout">{dockBlur}px</span>
            </div>
          </div>

          <div className="os-setting-row">
            <div className="os-setting-row-copy">
              <span>{t("最小化窗口时使用", "Minimize windows using")}</span>
              <small>{t("Shift + 点击最小化或 Dock 图标可触发 3.2× 慢动作", "Shift + click Minimize or Dock icon for 3.2× slow motion")}</small>
            </div>
            <div>
              <SelectMenu
                align="right"
                ariaLabel={t("最小化窗口时使用", "Minimize windows using")}
                value={minimizeEffect}
                options={[
                  { value: "genie", label: t("神奇效果 (Genie)", "Genie Effect") },
                  { value: "scale", label: t("缩放效果 (Scale)", "Scale Effect") },
                ]}
                onChange={(nextValue) => {
                  const next: MinimizeEffectKind = nextValue === "scale" ? "scale" : "genie";
                  setMinimizeEffect(next);
                }}
              />
            </div>
          </div>

          <SettingRow label={t("自动隐藏与显示菜单栏", "Automatically hide menu bar")}>
            <Toggle label={t("自动隐藏菜单栏", "Auto-hide menu bar")} value={menuBarAutoHide} onChange={value => setDesktopPreferences({ menuBarAutoHide: value })} />
          </SettingRow>
          <SettingRow label={t("台前调度工作区侧栏", "Stage Manager workspace rail")}>
            <Toggle label={t("开启台前调度侧栏", "Enable Stage Manager rail")} value={stageRailOpen} onChange={value => setDesktopPreferences({ stageRailOpen: value })} />
          </SettingRow>
          <SettingRow label={t("自动隐藏与显示 Dock", "Automatically hide Dock")}>
            <Toggle
              label={t("自动隐藏 Dock", "Auto-hide Dock")}
              value={dockAutoHide}
              onChange={(value) => setDesktopPreferences({ dockAutoHide: value })}
            />
          </SettingRow>
        </div>
        <p className="os-setting-note">
          {t("菜单栏隐藏后移至屏幕顶部或按 F10 唤出；触屏与窄屏默认常显。", "Move pointer to the top edge or press F10 to reveal the menu bar; touch and narrow screens keep it visible.")}
        </p>
      </KeepAliveSlot>}
      {(visitedTabs.shortcuts || tab === "shortcuts") && (
        <KeepAliveSlot active={tab === "shortcuts"}>
          <SettingsModule active={detailActive && tab === "shortcuts"} load={loadShortcuts} props={{ active: detailActive && tab === "shortcuts" }} />
        </KeepAliveSlot>
      )}
      {(visitedTabs.mcp || tab === "mcp") && (
        <KeepAliveSlot active={tab === "mcp"}>
          <SettingsModule active={detailActive && tab === "mcp"} load={loadMcp} props={{ active: detailActive && tab === "mcp" }} />
        </KeepAliveSlot>
      )}
      {tab === "accessibility" && (
        <DesktopSettingsAccessibilitySection
          reduceMotion={reduceMotion}
          liveWallpaperOn={liveWallpaperOn}
          perfLiteActive={perfLiteActive}
          t={t}
          ToggleComponent={Toggle}
          onToggleReduceMotion={(value) => setDesktopPreferences({ reduceMotion: value })}
          onTogglePauseLiveWallpaper={(paused) => {
            writeWallpaperLivePlay(!paused);
            setLiveWallpaperOn(!paused);
          }}
          onTogglePerfLite={(enable) => {
            if (enable) {
              enablePerfLiteMode({ currentPrefs: uiPrefs, applyDesktopPreferences: setDesktopPreferences });
            } else {
              restoreStandardPerfMode({ applyDesktopPreferences: setDesktopPreferences });
            }
            setPerfLiteActive(enable);
          }}
          onActivateTab={(next) => activateTab(next, true)}
        />
      )}
      {tab === "connections" && (
        <DesktopSettingsConnectionsSection
          activeLlmBadge={activeLlmBadge}
          activeAgentSourceBadge={activeAgentSourceBadge}
          agent={agent}
          selection={snapshot?.data.selection}
          active={detailActive && tab === "connections"}
          t={t}
          onAiConfig={onAiConfig}
          onNetwork={onNetwork}
          onActivateTab={(next) => activateTab(next, true)}
        />
      )}
      {(visitedTabs.tools || tab === "tools") && (
        <section className="os-agent-settings" hidden={tab !== "tools"}>
          <AgentSettingsPanel active={detailActive && tab === "tools"} />
        </section>
      )}
      {(visitedTabs.sources || tab === "sources") && (
        <KeepAliveSlot active={tab === "sources"}>
          <SettingsModule active={detailActive && tab === "sources"} load={loadSources} props={{ active: detailActive && tab === "sources" }} />
        </KeepAliveSlot>
      )}
      {(visitedTabs.evals || tab === "evals") && (
        <KeepAliveSlot active={tab === "evals"}>
          <SettingsModule active={detailActive && tab === "evals"} load={loadEvals} props={{ onAiConfig }} />
        </KeepAliveSlot>
      )}
      {tab === "research" && (
        <DesktopSettingsResearchSection
          t={t}
          onNetwork={onNetwork}
          onActivateTab={(next) => activateTab(next, true)}
        />
      )}
      {persistenceError && <p role="status" className="os-preference-error">{t("本次设置已生效，但浏览器未能保存偏好。", "Applied for this session, but preferences could not be saved.")}</p>}
    </div>
  </div>;
}
