/** @jsxRuntime automatic */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowUpRight, Check, ChevronDown, Download, FileCode, GitBranch, ListFilter, RotateCcw, Search } from "lucide-react";
import { captureIdentityLease, capturePrivateStorage } from "../../lib/identity";
import { useUiPreferences, type UiTranslator } from "../../lib/ui-preferences";
import type { LibraryManifest, LibrarySource, LibraryFile, SourceDraft } from "./library-source-model";
import {
  MAX_SOURCE_CHARS, buildSourceCandidate, canEditLibraryFile, createSourceDraft, parseLibraryManifest,
  parseSourceDraft, searchLibraryFiles, sourceDraftKey, sourceLineDifference,
} from "./library-source-model";
import bundledSources from "./library-sources.generated.json";

type LoadedEntry={draft:SourceDraft;initial:SourceDraft;baseline:string|null;storageIssue:boolean};
function loadEditableDrafts(manifest:LibraryManifest,storage:Storage):Record<string,LoadedEntry>{
  const entries:Record<string,LoadedEntry>={};
  for(const source of manifest.sources)for(const file of source.files){
    if(!canEditLibraryFile(source,file))continue;
    const key=sourceDraftKey(source,file);let raw:null|string=null;let storageIssue=false;
    try{raw=storage.getItem(key);}catch{storageIssue=true;}
    const stored=parseSourceDraft(raw,source,file);
    if(raw!==null&&!stored)storageIssue=true;
    const draft=stored??createSourceDraft(source,file);
    entries[key]={draft,initial:draft,baseline:raw,storageIssue};
  }
  return entries;
}
const catalogLabels:Record<string,readonly[string,string]>={components:["组件","Components"],ai:["AI 交互","AI interaction"],themes:["主题","Themes"],tools:["工具","Tools"],"generative-ui":["生成式 UI","Generative UI"]};
function categoryLabel(category:string,t:UiTranslator):string{
  const labels=catalogLabels[category];
  return labels?t(labels[0],labels[1]):category;
}
function sourceFileUrl(source:LibrarySource,file:LibraryFile){
  if(!source.commit)return null;
  return source.repository.replace(/\/$/,"")+"/blob/"+source.commit+"/"+file.path.split("/").map(encodeURIComponent).join("/");
}
function candidateDownload(payload:ReturnType<typeof buildSourceCandidate>){
  const url=URL.createObjectURL(new Blob([JSON.stringify(payload,null,2)],{type:"application/json"}));
  const a=document.createElement("a");a.href=url;a.download=(payload.upstream.path.split("/").at(-1)??"component")+".candidate.json";
  try{a.click();}finally{setTimeout(()=>URL.revokeObjectURL(url),1000);}
}

export function DesignLibraryWorkspace({onDirtyChange}:{onDirtyChange:(dirty:boolean)=>void}){
  const {t}=useUiPreferences();
  const lease=useRef(captureIdentityLease()).current,storage=useRef(capturePrivateStorage()).current;
  const manifest=useMemo(()=>{
    try{return parseLibraryManifest(bundledSources);}catch{return null;}
  },[]);
  const [entries,setEntries]=useState(()=>manifest?loadEditableDrafts(manifest,storage):{});
  const [sourceId,setSourceId]=useState(()=>manifest?.sources.find(s=>s.id==="shadcn-ui")?.id??manifest?.sources[0]?.id??"");
  const [sourceQuery,setSourceQuery]=useState("");
  const [fileQuery,setFileQuery]=useState("");
  const [selectedPath,setSelectedPath]=useState("");
  const [mode,setMode]=useState<"editor"|"diff"|"upstream">("editor");
  const [notice,setNotice]=useState("");
  const [sourceListOpen,setSourceListOpen]=useState(false);
  const [fileListOpen,setFileListOpen]=useState(false);
  const sourcesListId=useId(),filesListId=useId();
  const unsaved=Object.values(entries).some(e=>e.draft.content!==e.initial.content);
  useEffect(()=>onDirtyChange(unsaved),[unsaved,onDirtyChange]);
  const q=sourceQuery.trim().toLowerCase();
  const sources=manifest?.sources.filter(s=>!q||[s.name,s.category,s.description,s.repository].some(value=>value.toLowerCase().includes(q)))??[];
  const selectedSource=sources.find(s=>s.id===sourceId)??sources[0];
  const files=selectedSource?searchLibraryFiles(selectedSource,fileQuery):[];
  const file=files.find(f=>f.path===selectedPath)??files.find(f=>selectedSource&&canEditLibraryFile(selectedSource,f))??files[0];
  const key=selectedSource&&file?sourceDraftKey(selectedSource,file):"";
  const entry=entries[key],editable=Boolean(selectedSource&&file&&canEditLibraryFile(selectedSource,file)&&entry);
  const changed=entry&&entry.draft.content!==entry.draft.original;
  const dirty=entry&&entry.draft.content!==entry.initial.content;
  const diff=useMemo(()=>entry&&mode==="diff"?sourceLineDifference(entry.draft.original,entry.draft.content):null,[entry,mode]);
  function update(content:string){
    if(!entry||content.length>MAX_SOURCE_CHARS)return;
    setNotice("");
    setEntries(previous=>({...previous,[key]:{...entry,draft:{...entry.draft,content}}}));
  }
  function save(){
    if(!entry||!selectedSource||!file||!editable)return;
    try{
      lease.assert();
      const payload=JSON.stringify(entry.draft);
      if(entry.storageIssue||storage.getItem(key)!==entry.baseline||!parseSourceDraft(payload,selectedSource,file)){
        setNotice(t("本地记录或上游版本已改变。请导出候选并重新打开工作室，未覆盖原记录。","Local record or upstream base changed. Export the candidate and reopen; saved data was not overwritten."));return;
      }
      storage.setItem(key,payload);
      setEntries(previous=>({...previous,[key]:{draft:entry.draft,initial:entry.draft,baseline:payload,storageIssue:false}}));
      setNotice(t("本地源码草稿已保存，未注册或发布。","Local source draft saved. Not registered or published."));
    }catch{setNotice(t("保存失败，请导出候选。","Save failed. Export your candidate to keep it."));}
  }
  function exportSource(){
    if(!entry||!selectedSource||!file||!editable)return;
    try{lease.assert();candidateDownload(buildSourceCandidate(selectedSource,file,entry.draft));setNotice(t("候选已导出，包含原始与修改后的完整内容、提交及许可。","Candidate exported with original and revised file, commit and license."));}
    catch{setNotice(t("导出失败，请重试。","Export failed. Try again."));}
  }
  if(!manifest)return <div role="status" className="ds-lib-message">{t("组件来源清单无法验证，未加载任何源文件。","The source manifest could not be validated. No source files loaded.")}</div>;
  return <section className="ds-library" aria-label={t("组件库来源","Library sources")}>
    <aside className="ds-lib-sources" data-expanded={sourceListOpen}>
      <button type="button" className="ds-lib-list-toggle" data-testid="design-source-list-toggle" aria-expanded={sourceListOpen} aria-controls={sourcesListId} onClick={()=>setSourceListOpen(open=>!open)}>
        <ListFilter size={16}/><span>{t("组件库","Library")}: <b>{selectedSource?.name??t("未选择","None selected")}</b></span><ChevronDown size={15}/>
      </button>
      <div id={sourcesListId} className="ds-lib-list-content">
      <div className="ds-section-title"><ListFilter size={16}/><h2>{t("组件库","Libraries")}</h2><small>{manifest.sources.length}</small></div>
      <label className="ds-search"><Search size={15}/><input value={sourceQuery} aria-label={t("检索组件库","Search libraries")} placeholder={t("搜索组件库…","Search libraries…")} onChange={e=>setSourceQuery(e.currentTarget.value)}/></label>
      <div className="ds-lib-list">
        {sources.map(source=><button key={source.id} data-source-id={source.id} aria-pressed={selectedSource?.id===source.id} onClick={()=>{setSourceId(source.id);setFileQuery("");setSelectedPath("");setMode("editor");setNotice("");setSourceListOpen(false);setFileListOpen(false);}}>
          <span><b>{source.name}</b><small>{categoryLabel(source.category,t)} · {source.license??t("许可待确认","License unverified")}</small></span>
          <i aria-label={source.status==="available"?t("已获取","Fetched"):t("不可用","Unavailable")} data-available={source.status==="available"}/>
        </button>)}
        {!sources.length&&<p>{t("没有匹配来源","No matching sources")}</p>}
      </div>
      <p className="ds-lib-note">{t("本地固定快照 · 不自动联网或安装依赖","Local pinned snapshots · no automatic network or installs")}</p>
      </div>
    </aside>
    {selectedSource?<div className="ds-lib-content">
      <header className="ds-lib-header">
        <div><h2>{selectedSource.name}</h2><p>{selectedSource.description}</p></div>
        <a href={selectedSource.repository} target="_blank" rel="noreferrer noopener">{t("上游仓库","Upstream")} <ArrowUpRight size={14}/></a>
      </header>
      <dl className="ds-lib-meta">
        <div><dt>{t("获取状态","Fetch status")}</dt><dd>{selectedSource.status==="available"?t("已获取快照","Snapshot fetched"):t("不可用","Unavailable")}</dd></div>
        <div><dt>{t("上游提交","Upstream commit")}</dt><dd><code title={selectedSource.commit??undefined}>{selectedSource.commit??t("未验证","Unverified")}</code></dd></div>
        <div><dt>{t("许可证","License")}</dt><dd>{selectedSource.license??t("待确认（不复制源码）","Unverified (source withheld)")}</dd></div>
      </dl>
      <div className="ds-lib-files-and-editor">
        <aside className="ds-lib-files" data-expanded={fileListOpen}>
          <button type="button" className="ds-lib-list-toggle" data-testid="design-file-list-toggle" aria-expanded={fileListOpen} aria-controls={filesListId} onClick={()=>setFileListOpen(open=>!open)}>
            <FileCode size={15}/><span>{t("来源文件","Source file")}: <b>{file?.path.split("/").at(-1)??t("未选择","None selected")}</b></span><ChevronDown size={15}/>
          </button>
          <div id={filesListId} className="ds-lib-list-content">
          <label className="ds-search"><Search size={15}/><input aria-label={t("检索来源文件","Search source files")} placeholder={t("搜索文件…","Search files…")} value={fileQuery} onChange={e=>setFileQuery(e.currentTarget.value)}/></label>
          <div className="ds-lib-file-list">
            {files.map(f=><button key={f.path} aria-pressed={f.path===file?.path} data-source-path={f.path} onClick={()=>{setSelectedPath(f.path);setMode("editor");setNotice("");setFileListOpen(false);}}><FileCode size={15}/><span><b>{f.path.split("/").at(-1)}</b><small>{f.path}</small></span></button>)}
            {!files.length&&<p>{t("未取得匹配文件","No matching fetched files")}</p>}
          </div>
          </div>
        </aside>
        <div className="ds-lib-editor">
          {file?<><div className="ds-lib-editor-heading"><div><b>{file.path.split("/").at(-1)}</b><small>{file.path}</small></div>{sourceFileUrl(selectedSource,file)&&<a href={sourceFileUrl(selectedSource,file)!} target="_blank" rel="noreferrer noopener" title={t("查看固定提交中的文件","View pinned source file")}><ArrowUpRight size={16}/></a>}</div>
            {editable&&entry?<><div className="ds-lib-editor-tabs">
              <div className="ds-segment"><button onClick={()=>setMode("editor")} aria-pressed={mode==="editor"}>{t("编辑草稿","Draft")}</button><button data-testid="design-source-diff" onClick={()=>setMode("diff")} aria-pressed={mode==="diff"}>{t("对比","Diff")}</button><button onClick={()=>setMode("upstream")} aria-pressed={mode==="upstream"}>{t("上游","Upstream")}</button></div>
              <span className="ds-lib-status">{dirty?t("未保存的改动","Unsaved changes"):changed?t("本地草稿 · 未注册","Local draft · unregistered"):t("与上游一致","Matches upstream")}</span>
            </div>
            {mode==="editor"&&<textarea data-testid="design-source-editor" aria-label={t("源码草稿编辑器","Source draft editor")} spellCheck={false} value={entry.draft.content} maxLength={MAX_SOURCE_CHARS} onChange={e=>update(e.currentTarget.value)}/>}
            {mode==="upstream"&&<pre className="ds-lib-code">{entry.draft.original}</pre>}
            {mode==="diff"&&diff&&<div className="ds-lib-diff" aria-label={t("源码变更","Source changes")}>
              <p>{changed?t("精确行范围替换，未变更的首尾已折叠。","Exact line-range replacement; unchanged prefix and suffix omitted."):t("暂无修改。","No changes.")}</p>
              {changed&&<><small>{diff.unchangedBefore} {t("行未变化","unchanged lines")}</small><div><pre className="ds-lib-removed">{diff.removed.map(line=>"- "+line).join("\n")}</pre><pre className="ds-lib-added">{diff.added.map(line=>"+ "+line).join("\n")}</pre></div><small>{diff.unchangedAfter} {t("行未变化","unchanged lines")}</small></>}
            </div>}
            <div className="ds-lib-editor-actions">
              <button className="ds-button" data-testid="design-source-reset" type="button" onClick={()=>{update(entry.draft.original);setMode("editor");}} disabled={!changed}><RotateCcw size={14}/>{t("恢复上游","Reset to upstream")}</button>
              <button className="ds-button" onClick={exportSource}><Download size={14}/>{t("导出候选","Export candidate")}</button>
              <button className="ds-button ds-primary" data-testid="design-source-save" type="button" onClick={save} disabled={!dirty}><Check size={14}/>{t("保存源码草稿","Save source draft")}</button>
            </div>
            <p className="ds-lib-note"><GitBranch size={14}/>{t("仅编辑与审阅。候选不执行、不加入原生目录、不创建 Git 分支或发布。","Edit and review only. No candidate execution, native registration, Git branch creation or publishing.")}</p>
            </>:typeof file.content==="string"?<><div className="ds-lib-status">{t("真实上游快照 · 只读","Upstream snapshot · read-only")}</div><pre className="ds-lib-code">{file.content}</pre></>:<div className="ds-lib-message">{t("仅有文件路径，未获取或未许可显示源码。","File path only. Source content was not fetched or is not licensed for display.")}</div>}
          </>:<div className="ds-lib-message">{t("选择已获取的文件查看来源。","Select a fetched file to inspect its source.")}</div>}
        </div>
      </div>
    </div>:<div className="ds-lib-message">{t("没有可选择的来源。","No source selected.")}</div>}
    <footer className="ds-lib-footer" role="status">{notice||t("外部库请先审阅与隔离验证，再决定是否纳入 A2UI 或原生目录。","Review and isolate external components before admitting them to A2UI or the native catalog.")}</footer>
  </section>;
}
