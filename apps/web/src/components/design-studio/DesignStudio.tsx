/** @jsxRuntime automatic */
import { useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { ArrowLeft, Check, ChevronDown, Download, Layers, Moon, Palette, RotateCcw, Search, Sun } from "lucide-react";
import {
  BETTERME_UI_CATALOG_VERSION, type BetterMeUiCategory, type BetterMeUiComponentSpec,
} from "@better-me/agent-contracts";
import { captureIdentityLease, capturePrivateStorage, identityGenerationSnapshot, subscribeIdentityChange } from "../../lib/identity";
import { useUiPreferences, type UiTranslator } from "../../lib/ui-preferences";
import {
  getWorkspaceTheme, WORKSPACE_COLOR_KEYS, WORKSPACE_THEMES, type WorkspaceAppearance,
  type WorkspaceColorKey, type WorkspaceThemeId,
} from "../../themes/workspace-theme";
import { InteractiveUiFenceBlock, InteractiveUiReplyProvider } from "../agent-workspace/InteractiveUiCatalogRenderer";
import {
  createThemeDraft, changeDraftToken, resetDraftToken, exportThemeDraft, exportCatalogManifest, exportDesignMarkdown, effectivePalette,
  parseThemeDraft, filterCatalog, hasLiveStory, previewThemeVariables, studioStoryCode, tokenContrast,
  DESIGN_DRAFT_KEY, DESIGN_SOURCE_DOCUMENT, MAX_CANDIDATE_CHARS, MAX_DESIGN_MARKDOWN, type DesignThemeDraft,
} from "./design-studio-model";
import { DesignLibraryWorkspace } from "./DesignLibraryWorkspace";
import { AnimatedMetricCandidate, AnimatedMetricCandidateSpec } from "./AnimatedMetricCandidate";
import "./design-studio.css";

type DraftEntry={draft:DesignThemeDraft;baseline:string|null;initial:DesignThemeDraft;storageIssue:boolean};
type Drafts=Record<WorkspaceThemeId,DraftEntry>;
function loadDrafts(storage:Storage):Drafts {
  return Object.fromEntries(WORKSPACE_THEMES.map(theme=>{
    let raw:string|null=null;
    let storageIssue=false;
    try { raw=storage.getItem(DESIGN_DRAFT_KEY+":"+theme.id); }catch{storageIssue=true;}
    const parsed=parseThemeDraft(raw);
    const valid=parsed?.baseTheme===theme.id;
    if(raw!==null&&!valid)storageIssue=true;
    const draft=valid?parsed:createThemeDraft(theme.id);
    return [theme.id,{draft,baseline:raw,initial:draft,storageIssue}];
  })) as Drafts;
}
function download(text:string,name:string,format:string){
  const url=URL.createObjectURL(new Blob([text],{type:format}));
  const a=document.createElement("a"); a.href=url;a.download=name;
  try{a.click();}finally{setTimeout(()=>URL.revokeObjectURL(url),1000);}
}
const categoryLabels:Record<BetterMeUiCategory| "all",readonly[string,string]>={
  all:["全部","All"],layout:["布局","Layout"],display:["展示","Display"],input:["交互","Input"],graphics:["图形","Graphics"],
};
const CORE_KEYS:WorkspaceColorKey[]=["surface","surfaceRaised","surfaceSoft","text","textSecondary","textMuted","accent","accentSoft","action","actionHover","onAction","border","focus"];
function ColorField({token,value,edited,onChange,onReset,t}:{token:WorkspaceColorKey;value:string;edited:boolean;onChange:(v:string)=>void;onReset:()=>void;t:UiTranslator}){
  return <div className="ds-token-field">
    <label className="ds-swatch-input"><input type="color" aria-label={token} value={value.slice(0,7)} onChange={e=>onChange(e.currentTarget.value)}/><span>{token}</span></label>
    <input className="ds-hex-input" key={value} aria-label={token+" hex"} maxLength={9} defaultValue={value}
      onBlur={event=>{const next=event.currentTarget.value.trim();if(/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(next)){if(next.toLowerCase()!==value.toLowerCase())onChange(next);}else event.currentTarget.value=value;}}
      onKeyDown={event=>{if(event.key==="Enter")event.currentTarget.blur();}}/>
    {edited&&<button className="ds-icon" onClick={onReset} title={t("恢复基础色值","Reset to base")} aria-label={t("恢复","Reset")+" "+token}><RotateCcw size={13}/></button>}
  </div>;
}
function CatalogPreview({spec,story,appearance,active,revision}:{spec:BetterMeUiComponentSpec;story:string;appearance:WorkspaceAppearance;active:boolean;revision:number}){
  const key=spec.name+":"+story+":"+revision;
  const code=studioStoryCode(spec,story);
  const blocks=useMemo(()=>[{blockIndex:0,code,closed:true}],[code]);
  return active?<InteractiveUiReplyProvider key={key} replyKey={"design-studio:"+key} storageKey="" blocks={blocks} isDark={appearance==="dark"}>
    <InteractiveUiFenceBlock blockIndex={0} isDark={appearance==="dark"} closed/>
  </InteractiveUiReplyProvider>:null;
}

export function DesignStudio({onClose,active=true}:{onClose:()=>void;active?:boolean}){
  const generation=useSyncExternalStore(subscribeIdentityChange,identityGenerationSnapshot,identityGenerationSnapshot);
  return <OwnedDesignStudio key={generation} onClose={onClose} active={active}/>;
}
function OwnedDesignStudio({onClose,active}:{onClose:()=>void;active:boolean}){
  const {t,locale,workspaceThemeId,theme}=useUiPreferences();
  const lease=useRef(captureIdentityLease()).current;
  const storage=useRef(capturePrivateStorage()).current;
  const [drafts,setDrafts]=useState(()=>loadDrafts(storage));
  const [selectedTheme,setSelectedTheme]=useState(workspaceThemeId);
  const [appearance,setAppearance]=useState<WorkspaceAppearance>(theme);
  const [query,setQuery]=useState("");
  const [category,setCategory]=useState<BetterMeUiCategory|"all">("all");
  const [componentName,setComponentName]=useState<BetterMeUiComponentSpec["name"]>("Radio");
  const [metricCandidate,setMetricCandidate]=useState(false);
  const [storyId,setStoryId]=useState("live");
  const [previewWidth,setPreviewWidth]=useState<number>(640);
  const [revision,setRevision]=useState(0);
  const [candidate,setCandidate]=useState("");
  const [panel,setPanel]=useState<"tokens"|"design"|"candidate">("tokens");
  const [notice,setNotice]=useState("");
  const [confirmLeave,setConfirmLeave]=useState(false);
  const [libraryOpen,setLibraryOpen]=useState(false);
  const [libraryMounted,setLibraryMounted]=useState(false);
  const [libraryDirty,setLibraryDirty]=useState(false);
  const entry=drafts[selectedTheme],draft=entry.draft,palette=effectivePalette(draft,appearance);
  const catalog=filterCatalog(query,category);
  const spec=catalog.find(item=>item.name===componentName)??catalog[0];
  const effectiveStory=spec&&(storyId==="live"&&hasLiveStory(spec)||spec.stories.some(s=>s.id===storyId))?storyId:spec&&hasLiveStory(spec)?"live":spec?.stories[0]?.id??"";
  const dirty=Object.values(drafts).some(e=>JSON.stringify(e.draft)!==JSON.stringify(e.initial));
  const setDraft=(next:DesignThemeDraft)=>{setNotice("");setDrafts(current=>({...current,[selectedTheme]:{...current[selectedTheme],draft:next}}));};
  const save=()=>{
    const payload=JSON.stringify(draft);
    if(!parseThemeDraft(payload)){setNotice(t("请先输入有效的主题名称和设计规范。","Enter a valid name and design specification first."));return;}
    try{
      lease.assert();
      const key=DESIGN_DRAFT_KEY+":"+selectedTheme;
      if(entry.storageIssue||storage.getItem(key)!==entry.baseline){setNotice(t("原记录无法安全覆盖。先导出当前草稿，再重新打开工作室。","Saved record changed or is invalid. Export your draft, then reopen Studio."));return;}
      storage.setItem(key,payload);
      setDrafts(current=>({...current,[selectedTheme]:{draft,baseline:payload,initial:draft,storageIssue:false}}));
      setNotice(t("草稿已保存，仅在设计工作室中生效。","Draft saved. It remains local to Design Studio."));
    }catch{setNotice(t("未能保存草稿，请先导出。","Draft was not saved. Export it to keep your changes."));}
  };
  const exportDraft=()=>{
    try{lease.assert();download(JSON.stringify(exportThemeDraft(draft),null,2),"betterme-theme-"+selectedTheme+".json","application/json");setNotice(t("已导出主题草稿，未注册或应用到主界面。","Draft exported. It has not been registered or applied."));}
    catch{setNotice(t("导出失败，请重试。","Export failed. Try again."));}
  };
  const exportCatalog=()=>{
    try{lease.assert();download(JSON.stringify(exportCatalogManifest(),null,2),"betterme-ui-catalog.json","application/json");setNotice(t("已导出已注册组件规范，不包含未审核候选。","Registered component manifest exported; unreviewed candidates are excluded."));}
    catch{setNotice(t("导出失败，请重试。","Export failed. Try again."));}
  };
  const exportMarkdown=()=>{
    try{lease.assert();download(exportDesignMarkdown(draft,selectedTheme,appearance,locale),"DESIGN.md","text/markdown;charset=utf-8");setNotice(t("已导出结构化规范草稿，未应用或注册。","Structured design draft exported; not applied or registered."));}
    catch{setNotice(t("导出失败，请重试。","Export failed. Try again."));}
  };
  const exportCandidate=()=>{
    try{lease.assert();download("# Unreviewed component candidate\n\n"+candidate,"component-candidate.md","text/markdown;charset=utf-8");}
    catch{setNotice(t("导出失败，请重试。","Export failed. Try again."));}
  };
  const contrastPairs=[["text","surface"],["textSecondary","surface"],["onAction","action"]] as const;
  const dirtyCurrent=JSON.stringify(entry.initial)!==JSON.stringify(draft);
  return <div className="ds-workspace" aria-label={t("设计工作室","Design Studio")}>
    <header className="ds-header">
      <div className="ds-heading">
        <button type="button" className="ds-icon ds-back" aria-label={t("返回 Autopilot","Back to Autopilot")} onClick={()=>dirty||candidate.trim()||libraryDirty?setConfirmLeave(true):onClose()}><ArrowLeft size={18}/></button>
        <div className="ds-mark"><Palette size={23}/></div>
        <div><h1>Design Studio</h1><p>{t("组件与主题工作室","Component and theme workbench")}</p></div>
      </div>
      {!libraryOpen&&<div className="ds-actions">
        <button className="ds-button" type="button" onClick={exportDraft}><Download size={15}/>{t("导出主题","Export theme")}</button>
        <button className="ds-button ds-primary" type="button" data-testid="design-save-draft" onClick={save}><Check size={15}/>{t("保存草稿","Save draft")}</button>
      </div>}
    </header>
    {confirmLeave&&<div className="ds-notice" role="alert">{t("离开会丢失未保存的主题、源码改动和组件候选文本。","Leaving discards unsaved theme and source edits and component candidate text.")}
      <button className="ds-button" onClick={()=>setConfirmLeave(false)}>{t("继续编辑","Keep editing")}</button>
      <button className="ds-button" onClick={onClose}>{t("放弃未保存内容并返回","Discard and return")}</button>
    </div>}
    <nav className="ds-workspace-tabs" aria-label={t("设计工作室视图","Design Studio views")}>
      <button type="button" aria-pressed={!libraryOpen} onClick={()=>setLibraryOpen(false)}>{t("原生组件与主题","Native components & themes")}</button>
      <button type="button" data-testid="design-library-tab" aria-pressed={libraryOpen} onClick={()=>{setLibraryMounted(true);setLibraryOpen(true);}}>{t("外部组件库","External libraries")}{libraryDirty&&<span className="ds-tab-dirty" aria-label={t("未保存改动","Unsaved changes")}/>}</button>
    </nav>
    {libraryMounted&&<div className="ds-library-slot" hidden={!libraryOpen} style={!libraryOpen?{display:"none"}:undefined}><DesignLibraryWorkspace onDirtyChange={setLibraryDirty}/></div>}
    {!libraryOpen&&<>
    <section className="ds-themes" aria-label={t("基础主题","Base themes")}>
      <div className="ds-theme-heading"><span>{t("主题风格","Theme styles")}</span><small>{t("仅应用于预览","Preview only")}</small></div>
      <div className="ds-theme-list">
        {WORKSPACE_THEMES.map(base=>{
          const themePalette=effectivePalette(drafts[base.id].draft,appearance);
          return <button type="button" key={base.id} data-design-theme={base.id} aria-pressed={selectedTheme===base.id} className="ds-theme-card" onClick={()=>{setSelectedTheme(base.id);setNotice("");}}>
            <span className="ds-theme-palette" aria-hidden="true">{[themePalette.surface,themePalette.surfaceRaised,themePalette.action,themePalette.text].map((c,i)=><i key={i} style={{background:c}}/>)}</span>
            <span>{base.name[locale]}</span>{selectedTheme===base.id&&<Check size={14}/>}
          </button>;
        })}
      </div>
    </section>
    <div className="ds-main">
      <aside className="ds-catalog" aria-label={t("组件目录","Component catalog")}>
        <div className="ds-section-title"><Layers size={15}/><h2>{t("组件目录","Component catalog")}</h2><small>v{BETTERME_UI_CATALOG_VERSION}</small><button type="button" className="ds-icon" title={t("导出已注册组件规范","Export registered manifest")} aria-label={t("导出已注册组件规范","Export registered manifest")} onClick={exportCatalog}><Download size={13}/></button></div>
        <label className="ds-search"><Search size={15}/><input aria-label={t("搜索组件","Search components")} value={query} onChange={e=>setQuery(e.currentTarget.value)} placeholder={t("搜索组件…","Search components…")}/></label>
        <div className="ds-filters">{(Object.keys(categoryLabels) as (keyof typeof categoryLabels)[]).map(name=><button key={name} aria-pressed={category===name} onClick={()=>setCategory(name)}>{t(...categoryLabels[name])}</button>)}</div>
        <div className="ds-catalog-list">
          {catalog.map(item=><button key={item.name} aria-pressed={!metricCandidate&&spec?.name===item.name} data-design-component={item.name} onClick={()=>{setMetricCandidate(false);setComponentName(item.name);setStoryId(hasLiveStory(item)?"live":item.stories[0]?.id??"");}}><span>{item.name}</span><small>{t(...categoryLabels[item.category])}</small></button>)}
          {!catalog.length&&<p>{t("没有匹配组件","No matching components")}</p>}
        </div>
        <div className="ds-native-candidate">
          <small>{t("独立库 · 未注册候选","Independent library · unregistered candidate")}</small>
          <button type="button" className="ds-button" aria-pressed={metricCandidate} data-testid="design-animated-metric-candidate" onClick={()=>setMetricCandidate(true)}><span>AnimatedMetric</span><small>{t("动效","Motion")}</small></button>
        </div>
      </aside>
      <section className="ds-stage" aria-label={t("组件真实预览","Live component preview")}>
        <div className="ds-stage-header"><div><h2>{metricCandidate?"AnimatedMetric":spec?.name??t("组件预览","Component preview")}</h2><p>{metricCandidate?t("已提交数值的独立库动效对照","Accepted-value motion comparison from the independent library"):spec?.summary}</p></div><div className="ds-segment"><button data-design-appearance="light" aria-label={t("浅色预览","Light preview")} aria-pressed={appearance==="light"} onClick={()=>setAppearance("light")}><Sun size={15}/></button><button data-design-appearance="dark" aria-label={t("深色预览","Dark preview")} aria-pressed={appearance==="dark"} onClick={()=>setAppearance("dark")}><Moon size={15}/></button></div></div>
        {(spec||metricCandidate)&&<>
          <div className="ds-preview-tools">
            {metricCandidate?<small>{t("可信 React 候选 · 仅预览","Trusted React candidate · preview only")}</small>:spec&&<label>{t("示例","Story")}<select value={effectiveStory} onChange={e=>setStoryId(e.currentTarget.value)}>
              {hasLiveStory(spec)&&<option value="live">{t("交互演示","Interactive demo")}</option>}
              {spec.stories.map(s=><option key={s.id} value={s.id}>{s.title}</option>)}
            </select></label>}
            <div className="ds-segment" aria-label={t("预览尺寸","Preview width")}>{[320,480,640,960].map(width=><button key={width} aria-pressed={previewWidth===width} onClick={()=>setPreviewWidth(width)}>{width}</button>)}</div>
            <button type="button" className="ds-icon" title={t("重置示例状态","Reset demo state")} aria-label={t("重置示例状态","Reset demo state")} onClick={()=>setRevision(n=>n+1)}><RotateCcw size={15}/></button>
          </div>
          <div className="ds-preview-canvas">
            <div data-design-preview data-preview-appearance={appearance} className={metricCandidate?"ds-preview ds-metric-candidate-frame":"ds-preview"} style={{...previewThemeVariables(draft,appearance),width:previewWidth} as CSSProperties}>
              {metricCandidate?(active&&!libraryOpen?<AnimatedMetricCandidate key={revision} t={t} locale={locale}/>:null):spec&&<CatalogPreview spec={spec} story={effectiveStory} appearance={appearance} revision={revision} active={active&&!libraryOpen}/>}
            </div>
          </div>
          {metricCandidate?<AnimatedMetricCandidateSpec t={t}/>:spec&&<div className="ds-spec"><h3>{t("组件规范","Component specification")}</h3><code>{spec.promptUsage}</code><ul>{spec.designRules.map(rule=><li key={rule}>{rule}</li>)}</ul><div className="ds-binding-list">{spec.tokenBindings.map(token=><span key={token}>{token}</span>)}</div>
            <details><summary>{t("查看可信示例源码","View trusted example source")}<ChevronDown size={15}/></summary><pre>{studioStoryCode(spec,effectiveStory)}</pre></details>
          </div>}
        </>}
      </section>
      <aside className="ds-inspector" aria-label={t("设计编辑器","Design editor")}>
        <div className="ds-inspector-tabs">{([["tokens","令牌","Tokens"],["design","规范","Design"],["candidate","候选","Candidates"]] as const).map(([id,zh,en])=><button key={id} data-design-inspector={id} aria-pressed={panel===id} onClick={()=>setPanel(id)}>{t(zh,en)}</button>)}</div>
        {panel==="tokens"&&<>
          <label className="ds-field">{t("草稿名称","Draft name")}<input value={draft.name} maxLength={80} onChange={e=>setDraft({...draft,name:e.currentTarget.value})}/></label>
          <div className="ds-inspector-subtitle"><h3>{t("颜色令牌","Color tokens")}</h3><small>{appearance==="dark"?t("深色","Dark"):t("浅色","Light")}</small></div>
          {CORE_KEYS.map(key=><ColorField key={key} token={key} t={t} value={palette[key]} edited={draft[appearance][key]!==undefined} onChange={v=>setDraft(changeDraftToken(draft,appearance,key,v))} onReset={()=>setDraft(resetDraftToken(draft,appearance,key))}/>)}
          <details className="ds-more-tokens"><summary>{t("更多令牌","More tokens")}</summary>{WORKSPACE_COLOR_KEYS.filter(key=>!CORE_KEYS.includes(key)).map(key=><ColorField key={key} token={key} t={t} value={palette[key]} edited={draft[appearance][key]!==undefined} onChange={v=>setDraft(changeDraftToken(draft,appearance,key,v))} onReset={()=>setDraft(resetDraftToken(draft,appearance,key))}/>)}</details>
          <div className="ds-contrast"><h3>{t("文本对比度","Text contrast")}</h3>{contrastPairs.map(([a,b])=>{const ratio=tokenContrast(palette[a],palette[b]);return <div key={a}><span>{a} / {b}</span><strong data-pass={ratio!==null&&ratio>=4.5}>{ratio===null?t("未测量","Not measured"):ratio.toFixed(2)+":1"}</strong></div>;})}<small>{t("目标 ≥ 4.5:1，非完整无障碍审计。","Target ≥ 4.5:1; not a complete accessibility audit.")}</small></div>
        </>}
        {panel==="design"&&<div className="ds-document">
          <h3>DESIGN.md</h3><p>{t("导出实际令牌和已注册组件规则。自由设计笔记可随主题 JSON 导出，不会成为规范指令。","Export actual tokens and registered component rules. Free-form design notes remain in the theme JSON and are not treated as specification instructions.")}</p><code>{DESIGN_SOURCE_DOCUMENT}</code>
          <textarea aria-label="design.md" maxLength={MAX_DESIGN_MARKDOWN} value={draft.designMarkdown} onChange={e=>setDraft({...draft,designMarkdown:e.currentTarget.value})}/><button className="ds-button" data-testid="design-export-markdown" onClick={exportMarkdown}><Download size={14}/>{t("导出 DESIGN.md","Export DESIGN.md")}</button>
        </div>}
        {panel==="candidate"&&<div className="ds-document">
          <h3>{t("组件候选请求","Component candidate")}</h3>
          <p>{t("在此保存待审阅的设计说明或模型候选源码（仅本轮临时文本）。不会执行、注册或修改组件目录。","Paste a design brief or model candidate source for review (temporary text only). It is never executed or registered.")}</p>
          <textarea aria-label={t("待审阅候选文本","Candidate text for review")} value={candidate} maxLength={MAX_CANDIDATE_CHARS} onChange={e=>setCandidate(e.currentTarget.value)} placeholder={t("描述新组件的目标、交互和设计约束…","Describe the new component, interactions and constraints…")}/>
          <button className="ds-button" disabled={!candidate.trim()} onClick={exportCandidate}><Download size={14}/>{t("导出待审阅候选","Export unreviewed candidate")}</button>
        </div>}
      </aside>
    </div>
    <footer className="ds-footer"><span>{notice|| (dirtyCurrent?t("当前主题有未保存改动","Unsaved edits to current theme"):t("仅本地可信组件预览 · 不更改应用主题","Trusted local preview · app theme unchanged"))}</span><span>{t(`${getWorkspaceTheme(selectedTheme).name.zh} · 草稿`,`${getWorkspaceTheme(selectedTheme).name.en} · Draft`)}</span></footer>
    </>}
  </div>;
}
