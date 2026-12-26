import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Bot, Check, ChevronDown, Cpu, Play, RefreshCw, Square, Terminal } from "lucide-react";
import { createNativeLocalClient, type NativeLocalState } from "../../services/native-local-client";
import type { NativeLocalSelection, NativeLocalExecutorId } from "../../lib/betterme-agent/kernel";
import { formatNativeLocalExecutorName } from "../../lib/agent-task-runtime";
import {
  ChatGptBlossomMark,
  ClaudeSparkMark,
  GeminiSparkleMark,
} from "./ProviderBrandMarks";

const providers:NativeLocalExecutorId[]=["os-agent","codex","claude-code","opencode","gemini-cli"];
const defaultClient=createNativeLocalClient();

interface DropdownOption {
  value: string;
  label: string;
  subtitle?: string;
  badge?: string;
  mono?: boolean;
  icon: ReactNode;
}

function renderExecutorIcon(id: NativeLocalExecutorId | "", active = false): ReactNode {
  switch (id) {
    case "os-agent":
      return <Bot size={14} aria-hidden="true" />;
    case "codex":
      return <ChatGptBlossomMark size={14} />;
    case "claude-code":
      return <ClaudeSparkMark size={14} active={active} />;
    case "opencode":
      return <Terminal size={13} aria-hidden="true" />;
    case "gemini-cli":
      return <GeminiSparkleMark size={14} active={active} />;
    default:
      return <Bot size={14} aria-hidden="true" />;
  }
}

function executorSubtitle(id: NativeLocalExecutorId, t: (zh: string, en: string) => string): string {
  switch (id) {
    case "os-agent":
      return t("本地原生底座", "Local native runtime");
    case "codex":
      return "OpenAI CLI";
    case "claude-code":
      return "Anthropic CLI";
    case "opencode":
      return "OpenCode CLI";
    case "gemini-cli":
      return "Google CLI";
  }
}

function LocalIconDropdown({
  label,
  ariaLabel,
  placeholder,
  placeholderIcon,
  value,
  options,
  disabled,
  countBadge,
  emptyText,
  onChange,
}: {
  label: string;
  ariaLabel: string;
  placeholder: string;
  placeholderIcon: ReactNode;
  value: string;
  options: readonly DropdownOption[];
  disabled: boolean;
  countBadge?: number;
  emptyText?: string;
  onChange: (next: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [openUp, setOpenUp] = useState(false);
  const [menuMaxHeight, setMenuMaxHeight] = useState(248);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listboxId = useId();
  const selectedOption = options.find((opt) => opt.value === value);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  const toggle = () => {
    if (disabled) return;
    if (!open && triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();
      let clipTop = 8;
      let clipBottom = window.innerHeight - 8;
      let ancestor: HTMLElement | null = triggerRef.current.parentElement;
      while (ancestor && ancestor !== document.body) {
        const overflowY = getComputedStyle(ancestor).overflowY;
        if (overflowY === "auto" || overflowY === "scroll" || overflowY === "hidden" || overflowY === "clip") {
          const bounds = ancestor.getBoundingClientRect();
          clipTop = Math.max(clipTop, bounds.top);
          clipBottom = Math.min(clipBottom, bounds.bottom);
        }
        ancestor = ancestor.parentElement;
      }
      const spaceBelow = Math.max(0, clipBottom - rect.bottom - 8);
      const spaceAbove = Math.max(0, rect.top - clipTop - 8);
      const estimatedMenuHeight = Math.min(256, Math.max(88, options.length * 46 + 14));
      const shouldOpenUp = spaceBelow < estimatedMenuHeight && spaceAbove > spaceBelow;
      setOpenUp(shouldOpenUp);
      const available = shouldOpenUp ? spaceAbove : spaceBelow;
      setMenuMaxHeight(Math.max(120, Math.min(256, Math.floor(available))));
    }
    setOpen((prev) => !prev);
  };

  return (
    <div ref={rootRef} className={`bm-local-dd${open ? " is-open" : ""}`}>
      <div className="bm-local-lane-label-row">
        <span className="bm-local-lane-label">{label}</span>
        {countBadge !== undefined && countBadge > 0 && (
          <span className="bm-local-lane-count">{countBadge}</span>
        )}
      </div>
      <button
        ref={triggerRef}
        type="button"
        className={`bm-local-dd-trigger${selectedOption ? " has-value" : ""}`}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        title={selectedOption?.label}
        disabled={disabled}
        onClick={toggle}
      >
        <span className={`bm-local-dd-icon${selectedOption ? " is-active" : ""}`} aria-hidden="true">
          {selectedOption ? selectedOption.icon : placeholderIcon}
        </span>
        <span className={`bm-local-dd-value${selectedOption?.mono ? " is-mono" : ""}`}>
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        {selectedOption?.badge && (
          <span className="bm-local-lane-running-pill">{selectedOption.badge}</span>
        )}
        <ChevronDown size={14} className="bm-local-dd-chevron" aria-hidden="true" />
      </button>

      {open && (
        <div
          id={listboxId}
          role="listbox"
          aria-label={ariaLabel}
          className={`bm-local-dd-menu${openUp ? " is-up" : ""}`}
          style={{ maxHeight: `${menuMaxHeight}px` }}
        >
          {options.length === 0 ? (
            <div className="bm-local-dd-empty">{emptyText ?? placeholder}</div>
          ) : (
            options.map((opt) => {
              const isSelected = opt.value === value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  title={opt.label}
                  className={`bm-local-dd-option${isSelected ? " is-selected" : ""}`}
                  onClick={() => {
                    onChange(opt.value);
                    setOpen(false);
                  }}
                >
                  <span className={`bm-local-dd-opt-icon${isSelected ? " is-selected" : ""}`} aria-hidden="true">
                    {opt.icon}
                  </span>
                  <span className="bm-local-dd-opt-copy">
                    <span className={`bm-local-dd-opt-label${opt.mono ? " is-mono" : ""}`}>
                      {opt.label}
                    </span>
                    {opt.subtitle && <span className="bm-local-dd-opt-sub">{opt.subtitle}</span>}
                  </span>
                  {opt.badge && <span className="bm-local-lane-running-pill">{opt.badge}</span>}
                  {isSelected && <Check size={14} className="bm-local-dd-opt-check" aria-hidden="true" />}
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}

export function NativeLocalLane({t,busy,selected,onSelect,onStop,client=defaultClient}:{
  t:(zh:string,en:string)=>string;busy:boolean;selected?:NativeLocalSelection;
  onSelect:(selection:NativeLocalSelection)=>void;onStop:(leaseId:string)=>void;
  client?:ReturnType<typeof createNativeLocalClient>;
}) {
 const [state,setState]=useState<NativeLocalState>();
 const [model,setModel]=useState("");
 const [executor,setExecutor]=useState<NativeLocalExecutorId|"">("");
 const [pending,setPending]=useState(false);
 const [error,setError]=useState("");
 const operation=useRef(false);
 const mounted=useRef(true);
 const load=async(signal?:AbortSignal)=>{
   const next=await client.state(signal);
   if(mounted.current&&!signal?.aborted)setState(next);
 };
 useEffect(()=>{
   mounted.current=true;const controller=new AbortController();
   void load(controller.signal).catch(err=>{if(!controller.signal.aborted&&mounted.current)setError(err instanceof Error?err.message:String(err));});
   return ()=>{mounted.current=false;controller.abort();};
   // The client is fixed for the lifetime of the pane.
   // eslint-disable-next-line react-hooks/exhaustive-deps
 },[client]);
 const descriptor=state?.models.find(item=>item.model===model);
 const ownerLease=state?.lease && state.lease.expiresAt>Date.now() ? state.lease : undefined;
 const active=Boolean(selected&&!selected.closed&&selected.expiresAt>Date.now()&&ownerLease?.id===selected.leaseId);
 // GET describes the existing owner session; it never confers selection or execution authority.
 const mustStopExisting=Boolean(ownerLease&&!active);
 const switchingModel=Boolean(active&&descriptor&&ownerLease&&descriptor.model!==ownerLease.model);
 const start=async()=>{
   if(operation.current||busy||mustStopExisting||switchingModel||!executor||!descriptor||!state?.available)return;
   operation.current=true;setPending(true);setError("");
   try{
     // Only an explicit Start click sends consent. Listing/staging never starts a session.
     const lease=await client.start({model:descriptor.model,expectedDigest:descriptor.digest,consent:true});
     if(!mounted.current)return;
     setState(old=>old?{...old,lease}:old);
     onSelect({executorId:executor,leaseId:lease.id,model:lease.model,expiresAt:lease.expiresAt});
   }catch(err){if(mounted.current)setError(err instanceof Error?err.message:String(err));}
   finally{operation.current=false;if(mounted.current)setPending(false);}
 };
 const stop=async()=>{
   if(operation.current||busy||!ownerLease)return;
   operation.current=true;setPending(true);setError("");
   try{await client.stop();if(mounted.current){setState(old=>old?{...old,lease:undefined}:old);onStop(selected?.leaseId??ownerLease.id);}}
   catch(err){if(mounted.current)setError(err instanceof Error?err.message:String(err));}
   finally{operation.current=false;if(mounted.current)setPending(false);}
 };
 const models=state?.models??[];
 const disablePick=busy||pending;
 const disableModels=disablePick||!state?.available;
 const agentOptions: DropdownOption[] = providers.map((id) => ({
   value: id,
   label: formatNativeLocalExecutorName(id),
   subtitle: executorSubtitle(id, t),
   icon: renderExecutorIcon(id, true),
 }));
 const modelOptions: DropdownOption[] = models.map((item) => ({
   value: item.model,
   label: item.model,
   mono: true,
   badge: ownerLease?.model === item.model ? t("运行中", "Running") : undefined,
   icon: <Cpu size={14} aria-hidden="true" />,
 }));

 return <section className="bm-local-lane" aria-label={t("本地 Agent × Ollama","Local Agent × Ollama")}>
   <div className="bm-local-lane-head">
     <div className="bm-local-lane-title-row">
       <span className="bm-local-lane-icon" aria-hidden="true"><Terminal size={12} /></span>
       <strong>{t("本地 Agent × Ollama","Local Agent × Ollama")}</strong>
       <span className="bm-local-lane-pill">{t("无账号槽","No account slot")}</span>
     </div>
     <div className="bm-local-lane-head-right">
       <span className={`bm-local-lane-state${active?" is-active":""}`}>
         <span className="bm-local-lane-dot" aria-hidden="true" />
         {active?t("已启用","Active"):t("未启用","Idle")}
       </span>
       <button
         type="button"
         className="bm-local-lane-refresh-btn"
         aria-label={t("刷新","Refresh")}
         title={t("刷新本地模型列表","Refresh installed models")}
         disabled={disablePick}
         onClick={()=>{setError("");void load().catch(err=>setError(err instanceof Error?err.message:String(err)));}}
       >
         <RefreshCw size={12} aria-hidden="true" />
       </button>
     </div>
   </div>

   <p className="bm-local-lane-desc">{t("本机已安装模型 · 无资料读取、无外部工具、无云端回退","Installed local models · no private sources, external tools, or cloud fallback")}</p>

   {selected&&<p role="status" className={`bm-local-lane-status${active?" is-active":""}`}>
     <span className="bm-local-lane-status-dot" aria-hidden="true" />
     <span>{formatNativeLocalExecutorName(selected.executorId)} · {selected.model} · {active?t("已启用","Active"):t("未确认或已停止；请重新启用","Unconfirmed or stopped; start again")}</span>
   </p>}
   {mustStopExisting&&<p role="status" className="bm-local-lane-notice is-warn">{t("检测到当前账号会话仍在运行：","Existing session for this account:")} {ownerLease!.model} · {t("尚未授权本页使用，请先手动停止再启用。","Not authorized for this page. Stop it explicitly before starting.")}</p>}
   {switchingModel&&<p role="status" className="bm-local-lane-notice">{t("切换本地模型前请先点击「停止本地会话」。","Stop the active local session before switching models.")}</p>}

   {/* Synchronized hidden selects preserve programmatic test/DOM parity without rendering native browser dropdowns */}
   <select className="bm-local-lane-sr-select" tabIndex={-1} aria-hidden="true" aria-label={t("本地 Agent","Local Agent")} value={executor} disabled={disablePick} onChange={e=>setExecutor(e.target.value as NativeLocalExecutorId|"")}>
     <option value="">{t("选择 Agent","Choose Agent")}</option>
     {providers.map(id=><option key={id} value={id}>{formatNativeLocalExecutorName(id)}</option>)}
   </select>
   <select className="bm-local-lane-sr-select" tabIndex={-1} aria-hidden="true" aria-label={t("本地 Ollama 模型","Local Ollama model")} value={model} disabled={disableModels} onChange={e=>setModel(e.target.value)}>
     <option value="">{t("选择已安装模型","Choose installed model")}</option>
     {models.map(item=><option value={item.model} key={item.model}>{item.model}</option>)}
   </select>

   <div className="bm-local-lane-dropdowns">
     <LocalIconDropdown
       label={t("执行 Agent", "Agent")}
       ariaLabel={t("选择执行 Agent", "Choose local Agent")}
       placeholder={t("选择 Agent", "Choose Agent")}
       placeholderIcon={<Bot size={14} aria-hidden="true" />}
       value={executor}
       options={agentOptions}
       disabled={disablePick}
       onChange={(next) => setExecutor(next as NativeLocalExecutorId)}
     />
     <LocalIconDropdown
       label={t("Ollama 模型", "Ollama model")}
       ariaLabel={t("选择已安装 Ollama 模型", "Choose installed Ollama model")}
       placeholder={state ? t("选择已安装模型", "Choose installed model") : t("正在探测本地模型…", "Detecting local models…")}
       placeholderIcon={<Cpu size={14} aria-hidden="true" />}
       value={model}
       options={modelOptions}
       disabled={disableModels}
       countBadge={models.length}
       emptyText={t("未发现已安装的 Ollama 模型", "No installed Ollama models found")}
       onChange={setModel}
     />
   </div>

   {state&&!state.available&&<p role="status" className="bm-local-lane-notice">{t("本机 Ollama 或隔离运行能力不可用。","Local Ollama or isolated execution is unavailable.")}</p>}
   {error&&<p role="alert" className="bm-local-lane-error">{error}</p>}

   <div className="bm-local-lane-actions">
     <button type="button" className="bm-local-lane-start-btn" disabled={busy||pending||mustStopExisting||switchingModel||!executor||!descriptor||!state?.available} onClick={()=>void start()}><Play size={11} aria-hidden="true" />{pending?t("处理中…","Working…"):t("明确启用本地会话","Start local session")}</button>
     <button type="button" className="bm-local-lane-stop-btn" disabled={busy||pending||!ownerLease} onClick={()=>void stop()}><Square size={10} aria-hidden="true" />{t("停止本地会话","Stop local session")}</button>
   </div>
 </section>;
}
