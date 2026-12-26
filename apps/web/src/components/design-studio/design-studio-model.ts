import {
  BETTERME_UI_CATALOG_SPECS, BETTERME_UI_CATALOG_VERSION,
  type BetterMeUiCategory, type BetterMeUiComponentSpec,
} from "@better-me/agent-contracts";
import {
  getWorkspaceTheme, isWorkspaceThemeId, WORKSPACE_COLOR_KEYS,
  type WorkspaceAppearance, type WorkspaceColorKey, type WorkspacePalette, type WorkspaceThemeId,
} from "../../themes/workspace-theme";

export const DESIGN_SOURCE_DOCUMENT = "docs/design/intelligent-ui-design-language.md";
export const DESIGN_DRAFT_KEY = "betterme:design-studio:drafts:v1";
export const MAX_DESIGN_MARKDOWN = 20_000;
export const MAX_CANDIDATE_CHARS = 16_000;
const HEX = /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i;
type ColorOverrides = Partial<Record<WorkspaceColorKey, string>>;
type CatalogFilter = BetterMeUiCategory | "all";
export interface DesignThemeDraft {
  schemaVersion: 1;
  baseTheme: WorkspaceThemeId;
  name: string;
  light: ColorOverrides;
  dark: ColorOverrides;
  designMarkdown: string;
}
function record(x: unknown): x is Record<string,unknown> {
  return !!x && typeof x==="object" && !Array.isArray(x);
}
function isColorOverrides(x: unknown): x is ColorOverrides {
  return record(x) && Object.entries(x).every(([key,value]) => WORKSPACE_COLOR_KEYS.some(k=>k===key) && typeof value==="string" && HEX.test(value));
}
export function createThemeDraft(baseTheme: WorkspaceThemeId): DesignThemeDraft {
  return {
    schemaVersion:1,baseTheme,name:getWorkspaceTheme(baseTheme).name.en,light:{},dark:{},
    designMarkdown: "# Design language\n\nReference: " + DESIGN_SOURCE_DOCUMENT + "\n\n## Visual intent\n\n## Component and motion rules\n",
  };
}
export function parseThemeDraft(raw: string|null): DesignThemeDraft|null {
  if(!raw || raw.length>MAX_DESIGN_MARKDOWN*3+20_000) return null;
  try {
    const x:unknown=JSON.parse(raw);
    if(!record(x)||Object.keys(x).length!==6||x.schemaVersion!==1||!isWorkspaceThemeId(x.baseTheme)
      ||typeof x.name!=="string"||x.name.trim().length<1||x.name.length>80||!isColorOverrides(x.light)
      ||!isColorOverrides(x.dark)||typeof x.designMarkdown!=="string"||x.designMarkdown.length>MAX_DESIGN_MARKDOWN) return null;
    return {schemaVersion:1,baseTheme:x.baseTheme,name:x.name,light:x.light,dark:x.dark,designMarkdown:x.designMarkdown};
  } catch {return null;}
}
export function changeDraftToken(draft:DesignThemeDraft, appearance:WorkspaceAppearance,key:WorkspaceColorKey,value:string):DesignThemeDraft {
  if(!HEX.test(value)||!WORKSPACE_COLOR_KEYS.includes(key)) return draft;
  return {...draft,[appearance]:{...draft[appearance],[key]:value.toLowerCase()}};
}
export function resetDraftToken(draft:DesignThemeDraft,appearance:WorkspaceAppearance,key:WorkspaceColorKey):DesignThemeDraft{
  const next={...draft[appearance]};
  delete next[key]; return {...draft,[appearance]:next};
}
export function effectivePalette(draft:DesignThemeDraft,appearance:WorkspaceAppearance):WorkspacePalette {
  return {...getWorkspaceTheme(draft.baseTheme)[appearance],...draft[appearance]};
}
export function previewThemeVariables(draft:DesignThemeDraft,appearance:WorkspaceAppearance):Record<string,string> {
  const palette=effectivePalette(draft,appearance), vars:Record<string,string>={};
  for(const key of WORKSPACE_COLOR_KEYS){
    const cssName=key.replace(/[A-Z]/g,c=>"-"+c.toLowerCase());
    vars["--workspace-"+cssName]=palette[key];
    vars["--ui-"+cssName]=palette[key];
  }
  vars["--ui-shadow"]="0 3px 8px "+palette.shadowSoft;
  return vars;
}
export function exportThemeDraft(draft:DesignThemeDraft) {
  return {
    schemaVersion:1 as const,status:"draft" as const,
    catalogVersion:BETTERME_UI_CATALOG_VERSION,
    designSource:DESIGN_SOURCE_DOCUMENT,
    theme:{name:draft.name,baseTheme:draft.baseTheme,light:effectivePalette(draft,"light"),dark:effectivePalette(draft,"dark")},
    designMarkdown:draft.designMarkdown,
  };
}
// A portable DESIGN.md subset. Base literals mirror the exact CSS variable declarations;
// a contract test compares them to tokens.css to prevent silently exporting stale values.
const DESIGN_LANGUAGE_BASE = Object.freeze({
  typography: {
    page: {fontSize: "22px"},
    section: {fontSize: "15px"},
    body: {fontSize: "13.5px",lineHeight: 1.65},
    control: {fontSize: "12.5px"},
    caption: {fontSize: "11.5px"},
  },
  spacing: {gapSm: "6px",gapMd: "10px",gapLg: "16px",section: "18px"},
  rounded: {card: "12px",control: "9px",pill: "9999px"},
});
const DESIGN_MOTION = Object.freeze({
  "--bm-dur-press": "120ms",
  "--bm-dur-hover": "150ms",
  "--bm-dur-panel": "180ms",
  "--bm-dur-crystallize": "220ms",
  "--bm-dur-island": "260ms",
  "--bm-ease-out": "cubic-bezier(0.23, 1, 0.32, 1)",
  "--bm-spring-morph": "cubic-bezier(0.22, 1, 0.36, 1)",
});
export const DESIGN_DOCUMENT_EXPORT_VERSION = 1;
export function exportDesignMarkdown(rawDraft:unknown, expectedTheme:WorkspaceThemeId, appearance:WorkspaceAppearance, locale:"zh"|"en"):string {
  // The export boundary deliberately reuses saved draft validation and fails on a
  // selected-theme mismatch. Never place arbitrary user-authored prose into this spec.
  const draft=parseThemeDraft(JSON.stringify(rawDraft)??null);
  if(!draft||draft.baseTheme!==expectedTheme||(appearance!=="light"&&appearance!=="dark")||(locale!=="zh"&&locale!=="en")) {
    throw new Error("Invalid design draft or preview context");
  }
  const palette=(mode:WorkspaceAppearance)=> {
    const effective=effectivePalette(draft,mode);
    return Object.fromEntries(WORKSPACE_COLOR_KEYS.map(key=>[key,effective[key]]));
  };
  const frontMatter={
    name:draft.name,
    description:"BetterMe design draft; not adopted, registered or authorized.",
    colors:{light:palette("light"),dark:palette("dark")},
    ...DESIGN_LANGUAGE_BASE,
  };
  // JSON is a YAML 1.2 subset: deterministic quoted scalars prevent newlines,
  // delimiter injection and HTML interpolation in the generated front matter.
  const yaml=JSON.stringify(frontMatter,null,2)
    .replace(/[<>&\u2028\u2029]/g,character=>"\\u"+character.charCodeAt(0).toString(16).padStart(4,"0"));
  const t=(zh:string,en:string)=>locale==="zh"?zh:en;
  const lines=[
    "---",yaml,"---","",
    "# BetterMe DESIGN.md","",
    t("未采纳的设计草稿。仅用于本地预览/明确导出；不赋予运行、调用或注册权限。","Unadopted design draft. Local preview / explicit export only; no execution, invocation or registration authority."),
    t("导出契约版本","Export contract version")+": "+DESIGN_DOCUMENT_EXPORT_VERSION,
    t("基础主题","Base theme")+": "+draft.baseTheme,
    t("当前预览："+(appearance==="dark"?"深色":"浅色"),"Selected appearance: "+appearance),
    t("注册目录版本","Registered catalog version")+": "+BETTERME_UI_CATALOG_VERSION,
    t("颜色包含浅色与深色。字体、间距、圆角及下列动效取自宿主的基础令牌（非实测样式）。自由设计笔记保留在独立主题 JSON 草稿，不进入本规范。","Colors include light and dark. Typography, spacing, radii and motion below describe host base tokens, not measured styles. Free-form design notes remain in the separate theme JSON draft and are not included here."),"",
    "## "+t("来源","Sources"),"",
    "- `"+DESIGN_SOURCE_DOCUMENT+"`",
    "- `apps/web/src/themes/workspace-theme.ts` / `workspace-theme.json`",
    "- `apps/web/src/design-system/tokens.css` / `apps/web/src/index.css`",
    "- `packages/agent-contracts/src/ui-catalog-registry.ts`","",
    "## "+t("Typography 与布局","Typography and layout"),"",
    t("字体跟随宿主 `--bm-font-ui`（`--font-sans`），保留中文 fallback。控制与结果靠近，相关动作组合，自适应容器，不截断数值或标签。","Use host `--bm-font-ui` (`--font-sans`) with Chinese fallback. Keep controls near results and group related actions; adapt to the container without clipping labels or numbers."),"",
    "## "+t("动效","Motion"),"",
    ...Object.entries(DESIGN_MOTION).map(([name,value])=>"- `"+name+" = "+value+"`"),
    t("动效不可伪造状态或拖慢连续输入；尊重 reduced-motion。","Motion must not fabricate state or delay continuous input; respect reduced-motion."),"",
    "## "+t("已注册组件规则","Registered component rules"),"",
    t("以下仅列出现有宿主 Catalog 中的组件规则，不含候选源码或未批准组件，也不声明其他适配器可用。","Only the existing host catalog is listed below; no candidate source, unapproved component or compatibility claim for other adapters."),"",
    ...BETTERME_UI_CATALOG_SPECS.map(spec=>"- **"+spec.name+"** ("+spec.version+"): "+spec.designRules.join(" ")),
    "",
  ];
  return lines.join("\n");
}
export function exportCatalogManifest() {
  return {
    schemaVersion:1 as const,
    version:BETTERME_UI_CATALOG_VERSION,
    source:"packages/agent-contracts/src/ui-catalog-registry.ts",
    components:BETTERME_UI_CATALOG_SPECS,
  };
}
export function filterCatalog(query:string,category:CatalogFilter):readonly BetterMeUiComponentSpec[] {
  const q=query.trim().toLowerCase();
  return BETTERME_UI_CATALOG_SPECS.filter(spec=>(category==="all"||spec.category===category)&&(!q||[spec.name,...(spec.aliases??[])].some(x=>x.toLowerCase().includes(q))||spec.summary.toLowerCase().includes(q)));
}
// Developer-owned examples only. No user/model supplied code is accepted here.
const LIVE_STORIES: Partial<Record<BetterMeUiComponentSpec["name"],string>> = {
  Button:'const [n,setN]=useState(0); return <Row><Button label="Increment" onClick={()=>setN(n+1)}/><Metric label="Count" value={String(n)}/><Button label="Reset" variant="ghost" onClick={()=>setN(0)}/></Row>',
  Radio:'const [v,setV]=useState("a"); return <Stack><Radio label="Select one" options={[{value:"a",label:"Option A"},{value:"b",label:"Option B"},{value:"c",label:"Option C"}]} value={v} onChange={setV}/><Text text={"Selected: "+v}/></Stack>',
  Tabs:'const [v,setV]=useState("a"); return <Stack><Tabs options={[{value:"a",label:"Overview"},{value:"b",label:"Details"}]} value={v} onChange={setV}/><Text text={v==="a"?"Overview panel":"Detail panel"}/></Stack>',
  Checkbox:'const [v,setV]=useState(false); return <Stack><Checkbox label="Enable option" checked={v} onChange={setV}/><Badge label={v?"Enabled":"Disabled"} tone={v?"good":"neutral"}/></Stack>',
  Switch:'const [v,setV]=useState(false); return <Stack><Switch label="Show explanation" checked={v} onChange={setV}/><Text text={v?"Details shown":"Details hidden"}/></Stack>',
  Slider:'const [v,setV]=useState(5); return <Stack><Slider label="Guests" min={1} max={12} value={v} step={1} unit="people" onChange={setV}/><Progress label="Capacity" value={v} max={12}/></Stack>',
  Input:'const [v,setV]=useState(""); return <Stack><Input label="Keyword" value={v} onChange={setV} placeholder="Type a phrase…"/><Text text={v||"Text appears here"}/></Stack>',
  Textarea:'const [v,setV]=useState(""); return <Stack><Textarea label="Your draft" rows={4} value={v} onChange={setV}/><Text variant="caption" text={String(v.length)+" characters"}/></Stack>',
  Select:'const [v,setV]=useState("en"); return <Stack><Select label="Language" options={[{value:"zh",label:"中文"},{value:"en",label:"English"}]} value={v} onChange={setV}/><Text text={v==="zh"?"中文界面":"English interface"}/></Stack>',
  Timeline:'const [ms,seek]=useState(0); const [play,setPlay]=useState(false); return <Stack><Timeline label="Preview timeline" durationMs={3000} positionMs={ms} playing={play} onSeek={seek} onTogglePlay={setPlay}/><Progress label="Time" value={ms} max={3000}/></Stack>',
};
export function studioStoryCode(spec:BetterMeUiComponentSpec,storyId:string):string{
  return storyId==="live"&&LIVE_STORIES[spec.name] ? LIVE_STORIES[spec.name]! : (spec.stories.find(s=>s.id===storyId)??spec.stories[0])?.code??"";
}
export function hasLiveStory(spec:BetterMeUiComponentSpec):boolean {return Boolean(LIVE_STORIES[spec.name]);}
export function tokenContrast(a:string,b:string):number|null {
  function luminance(x:string) {
    if(!/^#[0-9a-f]{6}$/i.test(x))return null;
    const rgb=[1,3,5].map(i=>parseInt(x.slice(i,i+2),16)/255)
      .map(v=>v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4);
    return 0.2126*rgb[0]!+0.7152*rgb[1]!+0.0722*rgb[2]!;
  }
  const x=luminance(a), y=luminance(b);
  return x===null||y===null?null:(Math.max(x,y)+0.05)/(Math.min(x,y)+0.05);
}
