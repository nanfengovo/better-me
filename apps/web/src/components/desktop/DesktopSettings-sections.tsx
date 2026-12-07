import {
  ArrowUpRight,
  FileSearch,
  Globe,
  Keyboard,
  Link2,
  Palette,
  Radar,
  Share2,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react";
import type { LlmConfig } from "@better-me/core";
import type { useBetterMeAgent } from "../../lib/betterme-agent/react";
import type { AgentState } from "../../lib/betterme-agent/storage";
import { ChatGptAgentControls } from "../ChatGptAgentControls";

type BetterMeAgentController = NonNullable<ReturnType<typeof useBetterMeAgent>["agent"]>;

export function DesktopSettingsAccessibilitySection({
  reduceMotion,
  liveWallpaperOn,
  perfLiteActive,
  t,
  onToggleReduceMotion,
  onTogglePauseLiveWallpaper,
  onTogglePerfLite,
  onActivateTab,
  ToggleComponent,
}: {
  reduceMotion: boolean;
  liveWallpaperOn: boolean;
  perfLiteActive: boolean;
  t: (zh: string, en: string) => string;
  onToggleReduceMotion: (value: boolean) => void;
  onTogglePauseLiveWallpaper: (paused: boolean) => void;
  onTogglePerfLite: (enable: boolean) => void;
  onActivateTab: (tab: string) => void;
  ToggleComponent: React.ComponentType<{ label: string; value: boolean; onChange: (value: boolean) => void }>;
}) {
  return (
    <>
      <h2>{t("动态与视觉舒适度", "Motion & visual comfort")}</h2>
      <div className="os-settings-card">
        <div className="os-setting-row">
          <div className="os-setting-row-copy">
            <span>{t("减少动态效果", "Reduce motion")}</span>
            <small>{t("关闭窗口过渡、神奇最小化形变与 Dock 悬浮放大；始终尊重系统级无障碍设置", "Disables window transitions, Genie warp, and Dock magnification; always honors OS reduced-motion")}</small>
          </div>
          <ToggleComponent label={t("减少动态效果", "Reduce motion")} value={reduceMotion} onChange={onToggleReduceMotion} />
        </div>
        <div className="os-setting-row">
          <div className="os-setting-row-copy">
            <span>{t("暂停动态视频壁纸", "Pause live video wallpaper")}</span>
            <small>{t("保持超清红杉静态首帧，消除背景持续运动与视频解码功耗", "Keeps a crisp static aerial poster frame with zero background motion or video decode")}</small>
          </div>
          <ToggleComponent
            label={t("暂停动态视频壁纸", "Pause live video wallpaper")}
            value={!liveWallpaperOn}
            onChange={onTogglePauseLiveWallpaper}
          />
        </div>
        <div className="os-setting-row">
          <div className="os-setting-row-copy">
            <span>{t("流畅降级与高可读模式 (Lite)", "Performance Lite & high-legibility mode")}</span>
            <small>{t("关闭多层实时毛玻璃透射、提高面板实色对比度并将 WebGL 像素比限制为 1×", "Replaces multi-layer glass blur with high-contrast solid surfaces and caps WebGL DPR at 1×")}</small>
          </div>
          <ToggleComponent
            label={t("开启流畅降级与高可读模式", "Enable Lite high-legibility mode")}
            value={perfLiteActive}
            onChange={onTogglePerfLite}
          />
        </div>
      </div>

      <h2>{t("键盘导航与显示捷径", "Keyboard navigation & display")}</h2>
      <div className="os-settings-card os-settings-links">
        <button type="button" onClick={() => onActivateTab("shortcuts")}>
          <span className="os-settings-link-icon shortcuts" aria-hidden="true"><Keyboard size={15} /></span>
          <span className="os-settings-link-copy">
            <strong>{t("自定义全局键盘快捷键", "Customize keyboard shortcuts")}</strong>
            <small>{t("支持全键盘切换工作台、唤起命令面板（⌘K）与 Esc 分层退出", "Navigate workspaces, open Command Palette (⌘K), and dismiss dialogs via Esc")}</small>
          </span>
          <ArrowUpRight size={15} className="os-settings-link-arrow" aria-hidden="true" />
        </button>
        <button type="button" onClick={() => onActivateTab("appearance")}>
          <span className="os-settings-link-icon appearance" aria-hidden="true"><Palette size={15} /></span>
          <span className="os-settings-link-copy">
            <strong>{t("切换深浅外观与高对比配色", "Switch Light / Dark theme & palette")}</strong>
            <small>{t("在浅色、深色与四套工作台语义色板间即时切换", "Switch instantly between Light, Dark, and four semantic workspace palettes")}</small>
          </span>
          <ArrowUpRight size={15} className="os-settings-link-arrow" aria-hidden="true" />
        </button>
      </div>
    </>
  );
}

export function DesktopSettingsConnectionsSection({
  savedLlm,
  activeLlmBadge,
  activeAgentSourceBadge,
  agent,
  selection,
  active,
  t,
  onAiConfig,
  onNetwork,
  onActivateTab,
}: {
  savedLlm: LlmConfig | undefined;
  activeLlmBadge: string;
  activeAgentSourceBadge: string;
  agent: BetterMeAgentController | null | undefined;
  selection: AgentState["selection"] | undefined;
  active: boolean;
  t: (zh: string, en: string) => string;
  onAiConfig: () => void;
  onNetwork: () => void;
  onActivateTab: (tab: string) => void;
}) {
  return (
    <>
      <div className="os-settings-card os-settings-links">
        <button type="button" aria-label={t("模型与 AI 配置", "Models & AI configuration")} onClick={onAiConfig}>
          <span className="os-settings-link-icon connections" aria-hidden="true"><SlidersHorizontal size={16} /></span>
          <span className="os-settings-link-copy">
            <strong>{t("模型与 AI 配置", "Models & AI configuration")}</strong>
            <small>{t("配置 Gemini / DeepSeek / OpenAI / 本地 Ollama 接口与 Key", "Manage Gemini, DeepSeek, OpenAI, or local Ollama endpoints & keys")}</small>
          </span>
          <span className={`os-settings-link-meta ${savedLlm?.model?.trim() ? "is-ready" : ""}`}>{activeLlmBadge}</span>
          <ArrowUpRight size={15} className="os-settings-link-arrow" aria-hidden="true" />
        </button>
        <button type="button" aria-label={t("选择 Agent 来源", "Choose Agent source")} onClick={() => onActivateTab("tools")}>
          <span className="os-settings-link-icon tools" aria-hidden="true"><ShieldCheck size={16} /></span>
          <span className="os-settings-link-copy">
            <strong>{t("选择 Agent 来源", "Choose Agent source")}</strong>
            <small>{t("切换统一 Agent 底座、模型路由与本机工具权限", "Configure unified Agent runtime routing & local tool permissions")}</small>
          </span>
          <span className="os-settings-link-meta">{activeAgentSourceBadge}</span>
          <ArrowUpRight size={15} className="os-settings-link-arrow" aria-hidden="true" />
        </button>
        <button type="button" aria-label={t("网络与代理", "Network & proxy")} onClick={onNetwork}>
          <span className="os-settings-link-icon research" aria-hidden="true"><Globe size={16} /></span>
          <span className="os-settings-link-copy">
            <strong>{t("网络与代理", "Network & proxy")}</strong>
            <small>{t("设置本机代理地址与外部接口连通性", "Configure local HTTP/SOCKS proxy & API reachability")}</small>
          </span>
          <ArrowUpRight size={15} className="os-settings-link-arrow" aria-hidden="true" />
        </button>
      </div>
      {agent && selection && (
        <>
          <h2>{t("ChatGPT 订阅账号", "ChatGPT Subscription")}</h2>
          <ChatGptAgentControls
            context="setup"
            active={active}
            value={selection.kind === "chatgpt" ? selection : { profileId: "", model: "" }}
            onChange={(choice) => {
              if (choice.profileId || choice.model || selection.kind === "chatgpt") {
                agent.setSelection({ kind: "chatgpt", ...choice });
              }
            }}
            onReady={(ready) => {
              if (selection.kind === "chatgpt") agent.setChatGptReady(ready);
            }}
          />
        </>
      )}
    </>
  );
}

export function DesktopSettingsResearchSection({
  t,
  onNetwork,
  onActivateTab,
}: {
  t: (zh: string, en: string) => string;
  onNetwork: () => void;
  onActivateTab: (tab: string) => void;
}) {
  return (
    <>
      <h2>{t("检索与跨端协作边界", "Retrieval & handoff boundaries")}</h2>
      <div className="os-settings-card">
        <div className="os-capability-row">
          <div className="os-capability-left">
            <span className="os-capability-icon" aria-hidden="true"><FileSearch size={15} /></span>
            <div className="os-capability-copy">
              <strong>{t("岗位网页读取", "Job page extraction")}</strong>
              <small>{t("通过本机受控抓取服务解析单页公开 JD，不携带浏览器登录态", "Extracts public JD pages locally without reusing browser cookies")}</small>
            </div>
          </div>
          <span className="os-capability-pill" data-tone="active">{t("使用现有读取服务", "Existing extraction service")}</span>
        </div>
        <div className="os-capability-row">
          <div className="os-capability-left">
            <span className="os-capability-icon" aria-hidden="true"><Radar size={15} /></span>
            <div className="os-capability-copy">
              <strong>{t("实时搜索 API", "Live search API")}</strong>
              <small>{t("默认不静默联网检索外部搜索引擎，防止简历片段意外外泄", "Disabled by default so resume fragments never leak to external search queries")}</small>
            </div>
          </div>
          <span className="os-capability-pill">{t("尚未接入", "Not connected")}</span>
        </div>
        <div className="os-capability-row">
          <div className="os-capability-left">
            <span className="os-capability-icon" aria-hidden="true"><Share2 size={15} /></span>
            <div className="os-capability-copy">
              <strong>{t("网页模型协作", "Web model handoff")}</strong>
              <small>{t("在 AI 顾问预览脱敏任务包后由你本人复制分享，回填结果逐条核验", "Preview redacted task packages in AI Advisor before manual sharing")}</small>
            </div>
          </div>
          <span className="os-capability-pill" data-tone="review">{t("手动任务包 · 本人确认", "Manual, reviewed task package")}</span>
        </div>
      </div>

      <h2>{t("连接与凭据配置", "Connectivity & credentials")}</h2>
      <div className="os-settings-card os-settings-links">
        <button type="button" aria-label={t("网络与代理", "Network & proxy")} onClick={onNetwork}>
          <span className="os-settings-link-icon research" aria-hidden="true"><Globe size={16} /></span>
          <span className="os-settings-link-copy">
            <strong>{t("网络与代理", "Network & proxy")}</strong>
            <small>{t("检查代理链路与外部接口连通性", "Check proxy routing & outbound connectivity")}</small>
          </span>
          <ArrowUpRight size={15} className="os-settings-link-arrow" aria-hidden="true" />
        </button>
        <button type="button" onClick={() => onActivateTab("sources")}>
          <span className="os-settings-link-icon sources" aria-hidden="true"><Link2 size={15} /></span>
          <span className="os-settings-link-copy">
            <strong>{t("外部代码库与只读凭据", "Remote repositories & read-only tokens")}</strong>
            <small>{t("管理 GitHub / GitLab 只读 PAT 与受信企业内网实例", "Manage encrypted GitHub / GitLab PATs and trusted intranet origins")}</small>
          </span>
          <ArrowUpRight size={15} className="os-settings-link-arrow" aria-hidden="true" />
        </button>
      </div>
      <p className="os-setting-note">{t("GPT / Claude / Gemini / DeepSeek 网页账号不等于 API 权限；外部带回的分析结论需经事实核对后才可写入简历主档。", "Web chat accounts do not grant API access; externally returned outputs are verified before touching FactBase.")}</p>
    </>
  );
}
