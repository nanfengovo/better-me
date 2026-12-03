import { useEffect, useState, type ReactNode } from "react";
import { AgentSettingsPanel } from "../AgentSidebar";
import { Accessibility, ArrowUpRight, ChevronLeft, FlaskConical, Globe, Keyboard, Link2, Monitor, Palette, Plug, Search, SlidersHorizontal } from "lucide-react";
import { isAgentPetAccessory, isAgentPetId, useUiPreferences } from "../../lib/ui-preferences";
import { AGENT_PET_ACCESSORY_CATALOG, AGENT_PET_CATALOG } from "../AgentPetLauncher";
import { WORKSPACE_THEMES } from "../../themes/workspace-theme";
import { DesktopWallpaperSettings } from "./DesktopWallpaperSettings";
import { DesktopShortcutSettings } from "./DesktopShortcutSettings";
import { DesktopMcpSettings } from "./DesktopMcpSettings";
import { DesktopEvalSettings } from "./DesktopEvalSettings";
import { DesktopSourcesSettings } from "./DesktopSourcesSettings";
import { ProductMark } from "../ProductMark";
import { SelectMenu } from "../../design-system";
import { useBetterMeAgent } from "../../lib/betterme-agent/react";
import { useMinimizeEffect, type MinimizeEffectKind } from "../../lib/desktop-minimize-effect";
import { ChatGptAgentControls } from "../ChatGptAgentControls";
import { KeepAliveSlot } from "../../app-shell/KeepAliveSlot";

function SettingRow({ label, children }: { label: string; children: ReactNode }) {
  return <div className="os-setting-row"><span>{label}</span><div>{children}</div></div>;
}
function Toggle({ label, value, onChange }: { label: string; value: boolean; onChange: (value: boolean) => void }) {
  return <button className="os-switch" type="button" role="switch" aria-label={label} aria-checked={value} onClick={() => onChange(!value)}><span /></button>;
}
export function DesktopSettings({ onAiConfig, onNetwork, request }: { onAiConfig: () => void; onNetwork: () => void; request?: { section: string; id: number } }) {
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
    agentPetId = "mochi-cat",
    agentPetAccessory = "none",
    setDesktopPreferences,
    persistenceError,
  } = useUiPreferences();
  const { agent, snapshot } = useBetterMeAgent();
  const [minimizeEffect, setMinimizeEffect] = useMinimizeEffect();
  const [tab, setTab] = useState("appearance");
  const [visitedTabs, setVisitedTabs] = useState<Record<string, boolean>>({ appearance: true });
  const [query, setQuery] = useState("");
  const [mobileDetail, setMobileDetail] = useState(false);
  const activateTab = (nextTab: string, openMobileDetail = false) => {
    setVisitedTabs(prev => (prev[nextTab] ? prev : { ...prev, [nextTab]: true }));
    setTab(nextTab);
    if (openMobileDetail) setMobileDetail(true);
  };
  useEffect(() => {
    if (request) { activateTab(request.section, true); }
  }, [request]);
  const tabs = [
    { id: "appearance", name: t("外观", "Appearance"), keywords: "深色 浅色 主题 语言 萌宠 配色 dark light theme locale pet", icon: Palette },
    { id: "desktop", name: t("桌面与 Dock", "Desktop & Dock"), keywords: "壁纸 dock 透明度 菜单栏 最小化 神奇 缩放 wallpaper opacity blur minimize genie scale", icon: Monitor },
    { id: "shortcuts", name: t("快捷键", "Keyboard shortcuts"), keywords: "hotkey keybinding 快捷键 组合键", icon: Keyboard },
    { id: "mcp", name: t("MCP 本地连接", "MCP Connector"), keywords: "mcp server stdio ide claude cursor 本地连接", icon: Plug },
    { id: "accessibility", name: t("辅助功能", "Accessibility"), keywords: "motion contrast 动效 减弱 无障碍", icon: Accessibility },
    { id: "connections", name: t("模型与推理", "Models & inference"), keywords: "ai key api 模型 chatgpt openai claude gemini 推理", icon: SlidersHorizontal },
    { id: "tools", name: t("工具与授权", "Tools & permissions"), keywords: "agent tools permission 授权 路由", icon: Accessibility },
    { id: "sources", name: t("外部来源与凭据", "Remote sources & tokens"), keywords: "github gitlab token 凭据 来源", icon: Link2 },
    { id: "evals", name: t("领域基准评测", "Domain Evals"), keywords: "benchmark eval 评测 基准", icon: FlaskConical },
    { id: "research", name: t("联网与外部协作", "Research & handoff"), keywords: "网络 代理 联网 协作 高德 proxy network amap", icon: Globe },
  ];
  const normalizedQuery = query.trim().toLowerCase();
  const filteredTabs = normalizedQuery
    ? tabs.filter(item => item.name.toLowerCase().includes(normalizedQuery) || item.keywords.toLowerCase().includes(normalizedQuery))
    : tabs;
  const title = tabs.find(item => item.id === tab)!.name;
  return <div className="os-settings" data-detail={mobileDetail}>
    <aside className="os-settings-sidebar">
      <div className="os-settings-identity"><ProductMark size={38} /><div><strong>BetterMe</strong><small>{t("你的职业工作空间", "Your career workspace")}</small></div></div>
      <label className="os-settings-search"><Search size={14} /><input value={query} onChange={e => setQuery(e.target.value)} aria-label={t("搜索设置分类", "Search settings categories")} placeholder={t("搜索分类名称", "Search category names")} /></label>
      <nav aria-label={t("设置分类", "Settings categories")}>{filteredTabs.map(item => <button key={item.id} type="button" aria-current={tab === item.id ? "page" : undefined} onClick={() => activateTab(item.id, true)}><span className={`os-category-icon ${item.id}`}><item.icon size={15} /></span>{item.name}</button>)}</nav>
      {normalizedQuery && filteredTabs.length === 0 && <p className="os-setting-note">{t("没有匹配的设置分类", "No matching settings")}</p>}
    </aside>
    <div className="os-settings-content">
      <button type="button" className="os-settings-back" onClick={() => setMobileDetail(false)}><ChevronLeft size={17} />{t("设置", "Settings")}</button>
      <h1>{title}</h1>
      {tab === "appearance" && <>
        <p className="os-setting-intro">{t("让工作空间，成为你喜欢的样子。", "Make this space feel like yours.")}</p>
        <div className="os-settings-card os-appearance-options" role="group" aria-label={t("界面主题", "Workspace theme")}>
          {(["light", "dark"] as const).map(mode => <button key={mode} type="button" aria-pressed={theme === mode} onClick={() => setTheme(mode)}><span className={`os-appearance-preview ${mode}`}><i /><b /></span><span>{mode === "light" ? t("浅色", "Light") : t("深色", "Dark")}</span></button>)}
        </div>
        <h2>{t("个性化", "Personalization")}</h2>
        <div className="os-settings-card" style={{ overflow: "visible" }}>
          <SettingRow label={t("工作台配色", "Workspace palette")}>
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
          <SettingRow label={t("Agent 3D 桌面萌宠", "Agent 3D desktop pet")}>
            <SelectMenu
              align="right"
              ariaLabel={t("Agent 3D 桌面萌宠", "Agent 3D desktop pet")}
              value={agentPetId}
              options={AGENT_PET_CATALOG.map(item => ({ value: item.id, label: item.name[locale] }))}
              onChange={(nextPet) => {
                if (isAgentPetId(nextPet)) setDesktopPreferences({ agentPetId: nextPet });
              }}
            />
          </SettingRow>
          <SettingRow label={t("萌宠配饰", "Pet accessory")}>
            <SelectMenu
              align="right"
              ariaLabel={t("萌宠配饰", "Pet accessory")}
              value={agentPetAccessory}
              options={AGENT_PET_ACCESSORY_CATALOG.map(item => ({ value: item.id, label: item.name[locale] }))}
              onChange={(nextAcc) => {
                if (isAgentPetAccessory(nextAcc)) setDesktopPreferences({ agentPetAccessory: nextAcc });
              }}
            />
          </SettingRow>
        </div>
        <p className="os-setting-note">{t("仅改变工作空间外观，简历纸张与导出保持不变。", "Resume paper and exports keep their own design.")}</p>
      </>}
      {(visitedTabs.desktop || tab === "desktop") && <KeepAliveSlot active={tab === "desktop"}>
        <p className="os-setting-intro">{t("留出空间，专注眼前。", "More space for what matters.")}</p>
        <h2>{t("桌面壁纸", "Wallpaper")}</h2>
        <DesktopWallpaperSettings />
        <h2>Dock</h2>
        <div className="os-settings-card" style={{ overflow: "visible" }}>
          {/* 1. 屏幕上的位置 (Position on screen) */}
          <div className="os-setting-row">
            <div>
              <span style={{ fontWeight: 600 }}>{t("屏幕上的位置", "Position on screen")}</span>
              <small style={{ display: "block", color: "var(--os-muted)", fontSize: 11, marginTop: 2 }}>
                {t("选择 Dock 栏停靠在屏幕的哪个边缘", "Choose which screen edge to pin the Dock")}
              </small>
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

          {/* 2. Dock 大小 (Icon Size) */}
          <div className="os-setting-row">
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontWeight: 600 }}>{t("大小", "Size")}</span>
                <b style={{ fontVariantNumeric: "tabular-nums", fontSize: 11 }}>{dockSize}px</b>
              </div>
              <small style={{ display: "block", color: "var(--os-muted)", fontSize: 11, marginTop: 2 }}>
                {t("调整 Dock 栏和图标的显示尺寸", "Adjust the icon and Dock size")}
              </small>
            </div>
            <div className="os-setting-slider-group">
              <span style={{ fontSize: 10, color: "var(--os-muted)" }}>{t("小", "Small")}</span>
              <input
                type="range"
                min="36"
                max="68"
                step="2"
                value={dockSize}
                onChange={(e) => setDesktopPreferences({ dockSize: parseInt(e.target.value, 10) })}
                className="os-effect-slider"
                aria-label={t("Dock 大小", "Dock size")} aria-valuetext={`${dockSize} px`}
              />
              <span style={{ fontSize: 10, color: "var(--os-muted)" }}>{t("大", "Large")}</span>
            </div>
          </div>

          {/* 3. 悬浮放大效果 (Magnification) */}
          <SettingRow label={t("放大效果", "Magnification")}>
            <Toggle
              label={t("开启 Dock 悬浮放大", "Enable Dock magnification")}
              value={dockMagnification}
              onChange={(value) => setDesktopPreferences({ dockMagnification: value })}
            />
          </SettingRow>

          {/* 放大倍率微调 */}
          {dockMagnification && (
            <div className="os-setting-row" style={{ paddingLeft: 16, background: "rgba(255, 255, 255, 0.03)" }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <span style={{ fontSize: 11.5 }}>{t("放大倍率", "Magnification scale")}</span>
                <small style={{ display: "block", color: "var(--os-muted)", fontSize: 10, marginTop: 1 }}>
                  {t("鼠标悬停在图标上方时的缩放幅度", "Scale factor when pointer hovers over an icon")}
                </small>
              </div>
              <div className="os-setting-slider-group" style={{ gap: 8 }}>
                <input
                  type="range"
                  min="1.1"
                  max="1.8"
                  step="0.05"
                  value={dockMagScale}
                  onChange={(e) => setDesktopPreferences({ dockMagScale: parseFloat(e.target.value) })}
                  className="os-effect-slider"
                  aria-label={t("Dock 放大倍率", "Dock magnification")} aria-valuetext={t(`${dockMagScale} 倍`, `${dockMagScale} times`)}
                />
                <span style={{ fontSize: 11, fontWeight: 700, minWidth: 32, textAlign: "right" }}>
                  {dockMagScale.toFixed(2)}x
                </span>
              </div>
            </div>
          )}

          {/* 4. Dock 不透明度 (Opacity) */}
          <div className="os-setting-row">
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontWeight: 600 }}>{t("Dock 不透明度", "Dock Opacity")}</span>
                <b style={{ fontVariantNumeric: "tabular-nums", fontSize: 11 }}>{Math.round(dockOpacity * 100)}%</b>
              </div>
              <small style={{ display: "block", color: "var(--os-muted)", fontSize: 11, marginTop: 2 }}>
                {t("调节底座透光度，展现 8K 壁纸与晶莹亚克力质感", "Adjust transparency to reveal the 8K wallpaper")}
              </small>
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
                aria-label={t("Dock 不透明度", "Dock opacity")} aria-valuetext={`${Math.round(dockOpacity * 100)}%`}
              />
            </div>
          </div>

          {/* Dock 透明度预设挡位 */}
          <div className="os-opacity-presets" role="group" aria-label={t("Dock 透明度预设", "Dock opacity presets")} style={{ padding: "0 15px 12px", marginTop: -4 }}>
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

          {/* 5. Dock 毛玻璃景深虚化 (Blur) */}
          <div className="os-setting-row">
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontWeight: 600 }}>{t("Dock 毛玻璃景深虚化", "Dock Glass Blur")}</span>
                <b style={{ fontVariantNumeric: "tabular-nums", fontSize: 11 }}>{dockBlur}px</b>
              </div>
              <small style={{ display: "block", color: "var(--os-muted)", fontSize: 11, marginTop: 2 }}>
                {t("底座后方壁纸的光学弥散半径", "Optical dispersion radius behind the Dock")}
              </small>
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
                aria-label={t("Dock 虚化度", "Dock blur")} aria-valuetext={`${dockBlur} px`}
              />
              <span style={{ fontSize: 11, fontWeight: 700, minWidth: 32, textAlign: "right" }}>{dockBlur}px</span>
            </div>
          </div>

          <div className="os-setting-row">
            <div style={{ flex: 1 }}>
              <span style={{ fontWeight: 600 }}>{t("最小化窗口时使用", "Minimize windows using")}</span>
              <small style={{ display: "block", color: "var(--os-muted)", fontSize: 11, marginTop: 2 }}>
                {t("Shift + 点击最小化或 Dock 图标可触发 3.2× 慢动作", "Shift + click Minimize or Dock icon for 3.2× slow motion")}
              </small>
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
          {/* 6. 自动隐藏与显示 Dock */}
          <SettingRow label={t("自动隐藏与显示 Dock", "Automatically hide Dock")}>
            <Toggle
              label={t("自动隐藏 Dock", "Auto-hide Dock")}
              value={dockAutoHide}
              onChange={(value) => setDesktopPreferences({ dockAutoHide: value })}
            />
          </SettingRow>
        </div>
        <p className="os-setting-note">{t("菜单栏隐藏后，鼠标移到顶部或按 F10 唤出；也可右击菜单栏切换。触屏和窄屏保持常显。", "Reveal the hidden menu bar at the top edge or press F10. Right-click it to toggle. It stays visible on touch and narrow screens.")}</p>
        <p className="os-setting-note">
          {dockPosition === "left"
            ? t("鼠标靠近屏幕左边缘时唤出。支持毛玻璃质感、悬浮放大和图标大小任意调节。", "Hover near left screen edge to reveal. Supports acrylic glass, magnification, and sizing.")
            : dockPosition === "right"
            ? t("鼠标靠近屏幕右边缘时唤出。支持毛玻璃质感、悬浮放大和图标大小任意调节。", "Hover near right screen edge to reveal. Supports acrylic glass, magnification, and sizing.")
            : t("鼠标靠近屏幕底部中央时唤出。支持毛玻璃质感、悬浮放大和图标大小任意调节。", "Hover near bottom edge to reveal. Supports acrylic glass, magnification, and sizing.")}
        </p>
      </KeepAliveSlot>}
      {(visitedTabs.shortcuts || tab === "shortcuts") && (
        <KeepAliveSlot active={tab === "shortcuts"}>
          <DesktopShortcutSettings />
        </KeepAliveSlot>
      )}
      {(visitedTabs.mcp || tab === "mcp") && (
        <KeepAliveSlot active={tab === "mcp"}>
          <DesktopMcpSettings />
        </KeepAliveSlot>
      )}
      {tab === "accessibility" && <>
        <p className="os-setting-intro">{t("按你的节奏使用。", "Move at your own pace.")}</p>
        <div className="os-settings-card"><SettingRow label={t("减少动态效果", "Reduce motion")}><Toggle label={t("减少动态效果", "Reduce motion")} value={reduceMotion} onChange={value => setDesktopPreferences({ reduceMotion: value })} /></SettingRow></div>
        <p className="os-setting-note">{t("关闭窗口过渡、Dock 放大与回弹；始终尊重设备的减少动态设置。", "Disables window transitions and Dock magnification. Your device’s reduced-motion preference is always respected.")}</p>
      </>}
      {tab === "connections" && <>
        <p className="os-setting-intro">{t("填写服务地址和 Key，请打开「模型与 AI 配置」，或直接登录 ChatGPT 使用你的订阅套餐。", "Open Models & AI configuration to enter an endpoint and key, or sign in with ChatGPT to use your ChatGPT plan.")}</p>
        <div className="os-settings-card os-settings-links"><button type="button" onClick={onAiConfig}><SlidersHorizontal size={18} /><span>{t("模型与 AI 配置", "Models & AI configuration")}</span><ArrowUpRight size={16} /></button><button type="button" onClick={()=>activateTab("tools", true)}><Accessibility size={18}/><span>{t("选择 Agent 来源","Choose Agent source")}</span><ArrowUpRight size={16}/></button><button type="button" onClick={onNetwork}><Globe size={18} /><span>{t("网络与代理", "Network & proxy")}</span><ArrowUpRight size={16} /></button></div>
        {agent && snapshot && <>
          <h2>{t("使用 ChatGPT 套餐", "Sign in with ChatGPT")}</h2>
          <ChatGptAgentControls
            context="setup"
            active={tab === "connections"}
            value={snapshot.data.selection.kind === "chatgpt" ? snapshot.data.selection : { profileId: "", model: "" }}
            onChange={choice => {
              if (choice.profileId || choice.model || snapshot.data.selection.kind === "chatgpt") {
                agent.setSelection({ kind: "chatgpt", ...choice });
              }
            }}
            onReady={ready => {
              if (snapshot.data.selection.kind === "chatgpt") agent.setChatGptReady(ready);
            }}
          />
        </>}
      </>}
      <section className="os-agent-settings" hidden={tab !== "tools"}><p className="os-setting-intro">{t("选择任务执行方式与推理模型。资料按每轮授权使用。", "Choose an execution source and model. Material access is granted per turn.")}</p><AgentSettingsPanel active={tab === "tools"} /></section>
      {(visitedTabs.sources || tab === "sources") && (
        <KeepAliveSlot active={tab === "sources"}>
          <DesktopSourcesSettings />
        </KeepAliveSlot>
      )}
      {(visitedTabs.evals || tab === "evals") && (
        <KeepAliveSlot active={tab === "evals"}>
          <DesktopEvalSettings onAiConfig={onAiConfig} />
        </KeepAliveSlot>
      )}
      {tab === "research" && <>
        <p className="os-setting-intro">{t("推理不等于检索，来源与时效需要单独核对。", "Inference is not retrieval. Verify sources and freshness separately.")}</p>
        <div className="os-settings-card">
          <SettingRow label={t("岗位网页读取", "Job page extraction")}><span>{t("使用现有读取服务", "Existing extraction service")}</span></SettingRow>
          <SettingRow label={t("实时搜索 API", "Live search API")}><span>{t("尚未接入", "Not connected")}</span></SettingRow>
          <SettingRow label={t("网页模型协作", "Web model handoff")}><span>{t("手动任务包 · 本人确认", "Manual, reviewed task package")}</span></SettingRow>
        </div>
        <p className="os-setting-note">{t("GPT / Claude / Gemini / DeepSeek 网页账号不等于 API 权限。在顾问工作区预览任务包后手动分享，结果带回后仍需核对。", "Web accounts do not grant API access. Review a task package before sharing and verify returned results.")}</p>
        <div className="os-settings-card os-settings-links"><button type="button" onClick={onNetwork}><Globe size={18} /><span>{t("网络与代理", "Network & proxy")}</span><ArrowUpRight size={16} /></button></div>
      </>}
      {persistenceError && <p role="status" className="os-preference-error">{t("本次设置已生效，但浏览器未能保存偏好。", "Applied for this session, but preferences could not be saved.")}</p>}
    </div>
  </div>;
}
