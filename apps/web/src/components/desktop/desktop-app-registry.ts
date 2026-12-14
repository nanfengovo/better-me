export type DesktopPage =
  | "home"
  | "resume"
  | "agent"
  | "opportunities"
  | "growth"
  | "resources"
  | "atlas"
  | "autopilot";

export type DesktopUtilityAppId = "mirror" | "settings";
export type DesktopAppId = DesktopPage | DesktopUtilityAppId;

export const desktopIcons = {
  home: new URL("./assets/icon-home.png", import.meta.url).href,
  atlas: new URL("./assets/icon-atlas.png", import.meta.url).href,
  resume: new URL("./assets/icon-resume.png", import.meta.url).href,
  agent: new URL("./assets/icon-agent.png", import.meta.url).href,
  opportunities: new URL("./assets/icon-opportunities.png", import.meta.url).href,
  growth: new URL("./assets/icon-growth.png", import.meta.url).href,
  resources: new URL("./assets/icon-files.png", import.meta.url).href,
  autopilot: new URL("./assets/icon-autopilot.png", import.meta.url).href,
  mirror: new URL("./assets/icon-mirror.png", import.meta.url).href,
  microapp: new URL("./assets/icon-microapp.png", import.meta.url).href,
  settings: new URL("./assets/icon-settings.png", import.meta.url).href,
} as const;

export interface BilingualLabel {
  readonly zh: string;
  readonly en: string;
}

export interface DesktopAppManifest {
  readonly id: DesktopAppId;
  readonly kind: "page" | "mirror" | "settings";
  readonly page?: DesktopPage;
  readonly iconSrc: string;
  readonly dockLabel: BilingualLabel;
  readonly windowTitle: BilingualLabel;
  readonly appMenuLabel?: BilingualLabel;
  readonly goMenuLabel?: BilingualLabel;
  readonly launchpadLabel: BilingualLabel;
  readonly paletteLabel?: BilingualLabel;
  readonly shortcut?: string;
  readonly keywords: readonly string[];
  readonly dockOrder?: number;
  readonly appMenuOrder?: number;
  readonly goMenuOrder?: number;
}

export const DESKTOP_APP_MANIFESTS: readonly DesktopAppManifest[] = [
  {
    id: "home",
    kind: "page",
    page: "home",
    iconSrc: desktopIcons.home,
    dockLabel: { zh: "今日", en: "Today" },
    windowTitle: { zh: "今日与目标", en: "Today & goals" },
    appMenuLabel: { zh: "今日与目标", en: "Today & goals" },
    goMenuLabel: { zh: "今日与目标", en: "Today & Goals" },
    launchpadLabel: { zh: "今日中枢", en: "Today Hub" },
    paletteLabel: { zh: "今日与目标中枢", en: "Today & Continuity Home" },
    shortcut: "⌘1",
    keywords: ["jrzx", "jr", "jrymb", "jinri", "today", "home", "dashboard"],
    dockOrder: 1,
    appMenuOrder: 5,
    goMenuOrder: 1,
  },
  {
    id: "resume",
    kind: "page",
    page: "resume",
    iconSrc: desktopIcons.resume,
    dockLabel: { zh: "简历", en: "Resume" },
    windowTitle: { zh: "简历工作室", en: "Resume studio" },
    appMenuLabel: { zh: "简历工作室", en: "Resume studio" },
    goMenuLabel: { zh: "简历工作室", en: "Resume Studio" },
    launchpadLabel: { zh: "简历工作室", en: "Resume Studio" },
    paletteLabel: { zh: "简历工作室", en: "Resume Studio" },
    shortcut: "⌘2",
    keywords: ["jlgzs", "jl", "jianli", "resume", "cv", "studio"],
    dockOrder: 2,
    appMenuOrder: 1,
    goMenuOrder: 2,
  },
  {
    id: "agent",
    kind: "page",
    page: "agent",
    iconSrc: desktopIcons.agent,
    dockLabel: { zh: "Agent", en: "Agent" },
    windowTitle: { zh: "AI 顾问", en: "AI workspace" },
    appMenuLabel: { zh: "AI 顾问", en: "AI workspace" },
    goMenuLabel: { zh: "AI 职业顾问", en: "AI Career Coach" },
    launchpadLabel: { zh: "AI 顾问", en: "AI Coach" },
    paletteLabel: { zh: "AI 职业顾问", en: "AI Career Workspace" },
    shortcut: "⌘3",
    keywords: ["aigw", "gw", "guwen", "ai", "agent", "coach", "chatgpt", "deepseek", "3d", "cove", "roundtable", "gongwei", "yuanzhuo"],
    dockOrder: 3,
    appMenuOrder: 2,
    goMenuOrder: 3,
  },
  {
    id: "opportunities",
    kind: "page",
    page: "opportunities",
    iconSrc: desktopIcons.opportunities,
    dockLabel: { zh: "岗位", en: "Jobs" },
    windowTitle: { zh: "机会与投递", en: "Opportunities" },
    appMenuLabel: { zh: "岗位与投递", en: "Jobs & applications" },
    goMenuLabel: { zh: "机会与投递", en: "Opportunities" },
    launchpadLabel: { zh: "机会与投递", en: "Opportunities" },
    paletteLabel: { zh: "机会与投递", en: "Opportunities" },
    shortcut: "⌘4",
    keywords: ["jhytd", "jh", "td", "jihui", "toudi", "gangwei", "jobs", "opportunities"],
    dockOrder: 4,
    appMenuOrder: 3,
    goMenuOrder: 4,
  },
  {
    id: "atlas",
    kind: "page",
    page: "atlas",
    iconSrc: desktopIcons.atlas,
    dockLabel: { zh: "岗位地图", en: "Atlas" },
    windowTitle: { zh: "岗位地图", en: "Opportunity atlas" },
    appMenuLabel: { zh: "岗位地图", en: "Opportunity atlas" },
    goMenuLabel: { zh: "岗位地图", en: "Opportunity Atlas" },
    launchpadLabel: { zh: "岗位地图", en: "Job Atlas" },
    paletteLabel: { zh: "岗位地图", en: "Opportunity Atlas" },
    shortcut: "⌘5",
    keywords: ["gwdt", "dt", "ditu", "atlas", "map", "globe"],
    dockOrder: 5,
    appMenuOrder: 4,
    goMenuOrder: 5,
  },
  {
    id: "growth",
    kind: "page",
    page: "growth",
    iconSrc: desktopIcons.growth,
    dockLabel: { zh: "成长", en: "Growth" },
    windowTitle: { zh: "成长工坊", en: "Growth studio" },
    appMenuLabel: { zh: "成长工坊", en: "Growth studio" },
    goMenuLabel: { zh: "成长工坊", en: "Growth Studio" },
    launchpadLabel: { zh: "成长工坊", en: "Growth Studio" },
    paletteLabel: { zh: "成长与复测工坊", en: "Growth & Retest Studio" },
    shortcut: "⌘6",
    keywords: ["czgf", "cz", "chengzhang", "shuati", "mianshi", "growth"],
    dockOrder: 6,
    appMenuOrder: 6,
    goMenuOrder: 6,
  },
  {
    id: "resources",
    kind: "page",
    page: "resources",
    iconSrc: desktopIcons.resources,
    dockLabel: { zh: "资料", en: "Resources" },
    windowTitle: { zh: "资料库", en: "Resources" },
    appMenuLabel: { zh: "知识与资料库", en: "Knowledge & resources" },
    goMenuLabel: { zh: "知识与资料库", en: "Knowledge & Sources" },
    launchpadLabel: { zh: "资料取证", en: "Knowledge Hub" },
    paletteLabel: { zh: "知识与取证中心", en: "Knowledge & Evidence Hub" },
    shortcut: "⌘7",
    keywords: ["zlqz", "zl", "zlk", "ziliao", "quzheng", "resources", "knowledge", "docs", "memory", "nebula", "jiyi", "xingyun"],
    dockOrder: 7,
    appMenuOrder: 7,
    goMenuOrder: 7,
  },
  {
    id: "autopilot",
    kind: "page",
    page: "autopilot",
    iconSrc: desktopIcons.autopilot,
    dockLabel: { zh: "自动化", en: "Autopilot" },
    windowTitle: { zh: "自动化工坊", en: "Autopilot studio" },
    appMenuLabel: { zh: "自动化工坊", en: "Autopilot studio" },
    goMenuLabel: { zh: "自动化工坊", en: "Autopilot Studio" },
    launchpadLabel: { zh: "自动化工坊", en: "Autopilot" },
    paletteLabel: { zh: "Autopilot 工坊", en: "Autopilot Studio" },
    shortcut: "⌘8",
    keywords: ["zdhgf", "zdh", "zidonghua", "xunhang", "autopilot", "workflow"],
    dockOrder: 8,
    appMenuOrder: 8,
    goMenuOrder: 8,
  },
  {
    id: "mirror",
    kind: "mirror",
    iconSrc: desktopIcons.mirror,
    dockLabel: { zh: "iPhone 镜像", en: "iPhone Mirror" },
    windowTitle: { zh: "iPhone 镜像", en: "iPhone Mirror" },
    launchpadLabel: { zh: "iPhone 镜像", en: "iPhone Mirror" },
    shortcut: "F8",
    keywords: ["iphonejx", "ip", "jx", "jingxiang", "shouji", "iphone", "mirror", "airplay"],
  },
  {
    id: "settings",
    kind: "settings",
    iconSrc: desktopIcons.settings,
    dockLabel: { zh: "系统设置", en: "System settings" },
    windowTitle: { zh: "系统设置", en: "System settings" },
    launchpadLabel: { zh: "系统设置", en: "System Settings" },
    shortcut: "⌘,",
    keywords: ["xtsz", "sz", "xitong", "shezhi", "settings", "preferences", "config"],
    dockOrder: 9,
  },
] as const;

export const DESKTOP_APP_BY_ID: Readonly<Record<DesktopAppId, DesktopAppManifest>> =
  Object.fromEntries(DESKTOP_APP_MANIFESTS.map((m) => [m.id, m])) as Record<DesktopAppId, DesktopAppManifest>;

export const DOCK_APP_MANIFESTS: readonly DesktopAppManifest[] = [...DESKTOP_APP_MANIFESTS]
  .filter((m) => typeof m.dockOrder === "number")
  .sort((a, b) => (a.dockOrder ?? 99) - (b.dockOrder ?? 99));

export const DOCK_APP_ORDER: readonly string[] = DOCK_APP_MANIFESTS.map((m) => m.id);

export const APP_MENU_MANIFESTS: ReadonlyArray<DesktopAppManifest & { page: DesktopPage; appMenuLabel: BilingualLabel }> =
  [...DESKTOP_APP_MANIFESTS]
    .filter((m): m is DesktopAppManifest & { page: DesktopPage; appMenuLabel: BilingualLabel } =>
      Boolean(m.page && m.appMenuLabel && typeof m.appMenuOrder === "number"),
    )
    .sort((a, b) => (a.appMenuOrder ?? 99) - (b.appMenuOrder ?? 99));

export const GO_MENU_MANIFESTS: ReadonlyArray<DesktopAppManifest & { page: DesktopPage; goMenuLabel: BilingualLabel; shortcut: string }> =
  [...DESKTOP_APP_MANIFESTS]
    .filter((m): m is DesktopAppManifest & { page: DesktopPage; goMenuLabel: BilingualLabel; shortcut: string } =>
      Boolean(m.page && m.goMenuLabel && m.shortcut && typeof m.goMenuOrder === "number"),
    )
    .sort((a, b) => (a.goMenuOrder ?? 99) - (b.goMenuOrder ?? 99));

export function getDesktopWindowTitles(t: (zh: string, en: string) => string): Record<DesktopPage, string> {
  return {
    home: t(DESKTOP_APP_BY_ID.home.windowTitle.zh, DESKTOP_APP_BY_ID.home.windowTitle.en),
    resume: t(DESKTOP_APP_BY_ID.resume.windowTitle.zh, DESKTOP_APP_BY_ID.resume.windowTitle.en),
    agent: t(DESKTOP_APP_BY_ID.agent.windowTitle.zh, DESKTOP_APP_BY_ID.agent.windowTitle.en),
    opportunities: t(DESKTOP_APP_BY_ID.opportunities.windowTitle.zh, DESKTOP_APP_BY_ID.opportunities.windowTitle.en),
    growth: t(DESKTOP_APP_BY_ID.growth.windowTitle.zh, DESKTOP_APP_BY_ID.growth.windowTitle.en),
    resources: t(DESKTOP_APP_BY_ID.resources.windowTitle.zh, DESKTOP_APP_BY_ID.resources.windowTitle.en),
    atlas: t(DESKTOP_APP_BY_ID.atlas.windowTitle.zh, DESKTOP_APP_BY_ID.atlas.windowTitle.en),
    autopilot: t(DESKTOP_APP_BY_ID.autopilot.windowTitle.zh, DESKTOP_APP_BY_ID.autopilot.windowTitle.en),
  };
}
