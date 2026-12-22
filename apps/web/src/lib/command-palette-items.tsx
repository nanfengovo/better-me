import {
  BookOpenCheck,
  Bot,
  Box,
  Brain,
  Check,
  Compass,
  Database,
  Download,
  FileSearch,
  FileText,
  GitBranch,
  Globe,
  GraduationCap,
  Keyboard,
  Layout,
  LayoutDashboard,
  Maximize2,
  Plug,
  Radar,
  Redo2,
  Search,
  SlidersHorizontal,
  Undo2,
  Upload,
  Zap,
} from "lucide-react";
import type { CommandItem } from "../design-system";
import { formatShortcutTokens, type ShortcutMap } from "./shortcuts";
import { openSystemSettings } from "./settings-navigation";
import { emitShellEvent } from "./shell-bus";
import { inspectAgent } from "../components/agent-runs/RunLauncher";
import type { WorkspacePage, WorkspaceTab } from "./workspace-navigation";

const QUICK_TEMPLATES = [
  { id: "zh-classic", zh: "经典正式", en: "Classic", keywords: "classic 经典 正式" },
  { id: "en-ats", zh: "极简单栏 · ATS", en: "Minimal ATS", keywords: "ats plain minimal 极简 单栏" },
  { id: "clean-modern", zh: "现代专业", en: "Modern professional", keywords: "modern 现代 技术" },
  { id: "editorial", zh: "编辑部", en: "Editorial", keywords: "editorial 编辑 衬线" },
  { id: "swiss-grid", zh: "瑞士网格", en: "Swiss grid", keywords: "swiss grid 瑞士 网格 特色 海报" },
  { id: "bauhaus-poster", zh: "包豪斯", en: "Bauhaus", keywords: "bauhaus 包豪斯 几何 特色 创意" },
  { id: "bento-studio", zh: "便当格", en: "Bento grid", keywords: "bento card 便当格 卡片 模块 特色" },
  { id: "neo-brutalist", zh: "新粗野派", en: "Neo-brutalist", keywords: "brutal neo-brutalist 新粗野 先锋 特色" },
  { id: "blueprint-spec", zh: "工程蓝图", en: "Blueprint", keywords: "blueprint cad 工程 蓝图 架构 特色" },
  { id: "editorial-monograph", zh: "杂志专刊", en: "Monograph", keywords: "monograph magazine 杂志 专刊 刊物 特色" },
  { id: "vermilion-seal", zh: "朱砂印", en: "Vermilion seal", keywords: "seal vermilion 朱砂 印章 宣纸 东方 国风 特色" },
  { id: "industrial-rams", zh: "工业极简", en: "Industrial minimal", keywords: "rams braun industrial 工业 极简 博朗 特色" },
  { id: "tufte-margin", zh: "学术边注", en: "Margin notes", keywords: "tufte margin academic 学术 边注 科研 数据 特色" },
  { id: "olympic-spectrum", zh: "奥运色谱", en: "Spectrum grid", keywords: "olympic spectrum aicher 奥运 色谱 彩色 运营 特色" },
  { id: "ivory-executive", zh: "象牙行政", en: "Ivory executive", keywords: "ivory executive finance 象牙 行政 高管 金融 咨询 特色" },
  { id: "instrument-panel", zh: "仪表面板", en: "Instrument panel", keywords: "instrument console synth 仪表 面板 硬件 键帽 特色" },
  { id: "rendercv-engineeringresumes", zh: "RenderCV · Engineering", en: "RenderCV · Engineering", keywords: "rendercv engineering 工程师" },
] as const;

export interface WorkspaceCommandItemsParams {
  open: boolean;
  t: (zh: string, en: string) => string;
  shortcuts: ShortcutMap;
  mac: boolean;
  workspaceTab: WorkspaceTab;
  focused: boolean;
  canUndo: boolean;
  canRedo: boolean;
  setPage: (page: WorkspacePage) => void;
  setWorkspaceTab: (tab: WorkspaceTab | ((prev: WorkspaceTab) => WorkspaceTab)) => void;
  setFocused: (next: (prev: boolean) => boolean) => void;
  openResumeDiscovery: () => void;
  flush: () => Promise<unknown>;
  undoCurrent: () => boolean;
  redoCurrent: () => boolean;
  openHistory: () => void;
  openInventory: () => void;
  openImportModal: () => void;
  openSkillAtlas: () => void;
  exportInteractivePortfolio: () => void | Promise<void>;
  exportJsonResume: () => void;
  openAtsDiagnostics: () => void;
  setTemplate: (templateId: string) => void;
  extraItems?: CommandItem[];
}

const EMPTY_COMMAND_ITEMS: CommandItem[] = [];

export function buildWorkspaceCommandItems(params: WorkspaceCommandItemsParams): CommandItem[] {
  const {
    open,
    t,
    shortcuts,
    mac,
    workspaceTab,
    focused,
    canUndo,
    canRedo,
    setPage,
    setWorkspaceTab,
    setFocused,
    openResumeDiscovery,
    flush,
    undoCurrent,
    redoCurrent,
    openHistory,
    openInventory,
    openImportModal,
    openSkillAtlas,
    exportInteractivePortfolio,
    exportJsonResume,
    openAtsDiagnostics,
    setTemplate,
    extraItems = [],
  } = params;

  if (!open) return EMPTY_COMMAND_ITEMS;

  return [
    {
      id: "action-find-jobs",
      group: t("常用操作", "Actions"),
      label: t("按简历找岗位", "Find jobs with this resume"),
      keywords: "jobs search discovery 找岗位 招聘",
      icon: <Search size={14} />,
      shortcutTokens: formatShortcutTokens(shortcuts.findJobs, mac),
      onSelect: () => {
        setPage("resume");
        openResumeDiscovery();
      },
    },
    {
      id: "action-save",
      group: t("常用操作", "Actions"),
      label: t("立即保存当前简历", "Save resume now"),
      keywords: "save persist flush 保存",
      icon: <Check size={14} />,
      shortcutTokens: formatShortcutTokens(shortcuts.save, mac),
      onSelect: () => {
        void flush();
      },
    },
    {
      id: "action-undo",
      group: t("常用操作", "Actions"),
      label: t("撤销修改", "Undo edit"),
      keywords: "undo revert 撤销",
      icon: <Undo2 size={14} />,
      shortcutTokens: formatShortcutTokens(shortcuts.undo, mac),
      disabled: !canUndo,
      onSelect: () => {
        undoCurrent();
      },
    },
    {
      id: "action-redo",
      group: t("常用操作", "Actions"),
      label: t("重做修改", "Redo edit"),
      keywords: "redo 重做",
      icon: <Redo2 size={14} />,
      shortcutTokens: formatShortcutTokens(shortcuts.redo, mac),
      disabled: !canRedo,
      onSelect: () => {
        redoCurrent();
      },
    },
    {
      id: "action-history",
      group: t("常用操作", "Actions"),
      label: t("打开历史版本", "Open version history"),
      keywords: "history versions rollback 历史 版本",
      icon: <GitBranch size={14} />,
      shortcutTokens: formatShortcutTokens(shortcuts.history, mac),
      onSelect: () => {
        setPage("resume");
        openHistory();
      },
    },
    {
      id: "action-toggle-design",
      group: t("常用操作", "Actions"),
      label: workspaceTab === "content" ? t("切换到版式设计", "Switch to Design") : t("切换到内容编辑", "Switch to Content"),
      keywords: "design layout content 设计 版式 内容",
      icon: <SlidersHorizontal size={14} />,
      shortcutTokens: formatShortcutTokens(shortcuts.toggleDesign, mac),
      onSelect: () => {
        setPage("resume");
        setWorkspaceTab(tab => (tab === "content" ? "design" : "content"));
      },
    },
    {
      id: "action-focus-mode",
      group: t("常用操作", "Actions"),
      label: focused ? t("退出专注模式", "Exit focus mode") : t("进入专注模式", "Enter focus mode"),
      keywords: "focus zen maximize 专注 全屏",
      icon: <Maximize2 size={14} />,
      shortcutTokens: formatShortcutTokens(shortcuts.focusMode, mac),
      onSelect: () => {
        setPage("resume");
        setFocused(v => !v);
      },
    },
    {
      id: "action-inventory",
      group: t("常用操作", "Actions"),
      label: t("盘点履历与最近变化", "Career inventory"),
      keywords: "inventory career review 盘点 履历",
      icon: <BookOpenCheck size={14} />,
      onSelect: () => {
        setPage("resume");
        openInventory();
      },
    },
    {
      id: "action-import",
      group: t("常用操作", "Actions"),
      label: t("导入简历 (PDF / DOCX / Markdown)", "Import resume"),
      keywords: "import pdf docx markdown 导入",
      icon: <Upload size={14} />,
      onSelect: () => {
        setPage("resume");
        openImportModal();
      },
    },
    {
      id: "action-skill-atlas",
      group: t("常用操作", "Actions"),
      label: t("打开个人职业能力与证据图谱", "Open Career Skill & Evidence Atlas"),
      keywords: "skills keycaps atlas graph evidence 能力 图谱 技能 证据",
      icon: <Compass size={14} />,
      onSelect: () => {
        setPage("resume");
        openSkillAtlas();
      },
    },
    {
      id: "action-export-portfolio-html",
      group: t("常用操作", "Actions"),
      label: t("导出双模式交互式职业主页 (.html)", "Export Dual-Mode Interactive Portfolio (.html)"),
      keywords: "portfolio html export share interactive 交互 主页 导出",
      icon: <Globe size={14} />,
      onSelect: () => {
        void exportInteractivePortfolio();
      },
    },
    {
      id: "action-mcp-settings",
      group: t("常用操作", "Actions"),
      label: t("配置 MCP 本地连接 (Claude / Cursor / Antigravity)", "Configure Local MCP Connector (Claude / Cursor / Antigravity)"),
      keywords: "mcp claude cursor antigravity connector stdio 连接",
      icon: <Plug size={14} />,
      onSelect: () => openSystemSettings("mcp"),
    },
    {
      id: "action-export-jsonresume",
      group: t("常用操作", "Actions"),
      label: t("导出 JSON Resume (jsonresume.org 标准)", "Export JSON Resume (jsonresume.org)"),
      keywords: "jsonresume export standard json 导出",
      icon: <Download size={14} />,
      onSelect: exportJsonResume,
    },
    {
      id: "action-ats-diagnostics",
      group: t("常用操作", "Actions"),
      label: t("ATS 纯文本与 JD 深度诊断（本地零 LLM）", "ATS & JD Diagnostics (Local, Zero-LLM)"),
      keywords: "ats score diagnostic checker keywords writing quality 诊断 评分 体检",
      icon: <FileSearch size={14} />,
      onSelect: openAtsDiagnostics,
    },
    {
      id: "action-public-landing",
      group: t("常用操作", "Actions"),
      label: t("打开公开产品主页 (Landing Page)", "Open Public Landing Page"),
      keywords: "landing home showcase product tour 主页 官网 展示",
      icon: <Globe size={14} />,
      onSelect: () => emitShellEvent("betterme:open-public-view", "landing"),
    },
    {
      id: "action-system-settings",
      group: t("常用操作", "Actions"),
      label: t("打开系统设置", "Open System Settings"),
      keywords: "system settings preferences 系统设置 设置 外观 壁纸 dock",
      icon: <SlidersHorizontal size={14} />,
      onSelect: () => openSystemSettings("appearance"),
    },
    {
      id: "action-network-settings",
      group: t("常用操作", "Actions"),
      label: t("网络与代理设置", "Network & Proxy Settings"),
      keywords: "network proxy 网络 代理 联网",
      icon: <Globe size={14} />,
      onSelect: () => openSystemSettings("research"),
    },
    {
      id: "action-shortcuts",
      group: t("常用操作", "Actions"),
      label: t("自定义全局快捷键", "Customize keyboard shortcuts"),
      keywords: "settings shortcuts hotkeys keybindings 设置 快捷键",
      icon: <Keyboard size={14} />,
      shortcutTokens: formatShortcutTokens(shortcuts.openSettings, mac),
      onSelect: () => openSystemSettings("shortcuts"),
    },
    ...extraItems,
    {
      id: "nav-home",
      group: t("工作台", "Workspaces"),
      label: t("今日与目标中枢", "Today & Continuity Home"),
      keywords: "home today inbox continuity 今日 目标 中枢 待办 续接",
      icon: <LayoutDashboard size={14} />,
      onSelect: () => setPage("home"),
    },
    {
      id: "nav-resume",
      group: t("工作台", "Workspaces"),
      label: t("简历工作室", "Resume Studio"),
      keywords: "resume editor studio 简历",
      icon: <FileText size={14} />,
      shortcutTokens: formatShortcutTokens(shortcuts.switchResume, mac),
      onSelect: () => {
        setPage("resume");
        setWorkspaceTab("content");
      },
    },
    {
      id: "nav-opportunities",
      group: t("工作台", "Workspaces"),
      label: t("机会与投递", "Opportunities"),
      keywords: "opportunities jobs tracker 机会 投递",
      icon: <Radar size={14} />,
      shortcutTokens: formatShortcutTokens(shortcuts.switchOpportunities, mac),
      onSelect: () => setPage("opportunities"),
    },
    {
      id: "nav-atlas",
      group: t("工作台", "Workspaces"),
      label: t("岗位地图", "Opportunity Atlas"),
      keywords: "atlas map 岗位 地图",
      icon: <Compass size={14} />,
      shortcutTokens: formatShortcutTokens(shortcuts.switchAtlas, mac),
      onSelect: () => setPage("atlas"),
    },
    {
      id: "nav-agent",
      group: t("工作台", "Workspaces"),
      label: t("AI 职业顾问", "AI Career Workspace"),
      keywords: "agent advisor ai 职业顾问",
      icon: <Bot size={14} />,
      shortcutTokens: formatShortcutTokens(shortcuts.switchAgent, mac),
      onSelect: () => setPage("agent"),
    },
    {
      id: "nav-growth",
      group: t("工作台", "Workspaces"),
      label: t("成长与复测工坊", "Growth & Retest Studio"),
      keywords: "growth learning training retest 成长 学习 训练 复测 工坊",
      icon: <GraduationCap size={14} />,
      onSelect: () => setPage("growth"),
    },
    {
      id: "nav-resources",
      group: t("工作台", "Workspaces"),
      label: t("知识与取证中心", "Knowledge & Evidence Hub"),
      keywords: "knowledge sources resources evidence 知识 来源 资料 取证",
      icon: <Database size={14} />,
      onSelect: () => setPage("resources"),
    },
    {
      id: "open-agent-cove",
      group: t("工作台", "Workspaces"),
      label: t("3D 多 Agent 工位 · 本地圆桌", "3D Multi-Agent Cove & Local Roundtable"),
      keywords: "3d cove multi-agent roundtable office 多agent 工位 圆桌 串门 共屏 漫游",
      icon: <Box size={14} />,
      onSelect: () => inspectAgent({ coveMode: "roundtable" }),
    },
    {
      id: "open-memory-network",
      group: t("工作台", "Workspaces"),
      label: t("记忆星云 · 四臂召回与原文溯源", "Memory Nebula · 4-Arm Recall & Source Grounding"),
      keywords: "memory nebula network rrf forget recall pin source 记忆 星云 网络 四臂 召回 连回原文 遗忘 唤起 固定",
      icon: <Brain size={14} />,
      onSelect: () => emitShellEvent("betterme:open-memory-network"),
    },
    {
      id: "nav-autopilot",
      group: t("工作台", "Workspaces"),
      label: t("Autopilot 工坊", "Autopilot Studio"),
      keywords: "autopilot automation 自动 投递",
      icon: <Zap size={14} />,
      onSelect: () => setPage("autopilot"),
    },
    ...QUICK_TEMPLATES.map(tpl => ({
      id: `tpl-${tpl.id}`,
      group: t("版式快切", "Quick Templates"),
      label: t(`切换模板 · ${tpl.zh}`, `Template · ${tpl.en}`),
      keywords: `template theme ${tpl.keywords}`,
      icon: <Layout size={14} />,
      onSelect: () => {
        setPage("resume");
        setTemplate(tpl.id);
      },
    })),
  ];
}
