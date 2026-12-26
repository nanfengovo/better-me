import { useUiPreferences } from "../lib/ui-preferences";
/** @jsxRuntime automatic */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { agentBaseLabel, useAgentRouting } from "../lib/agent-routing";
import { useBetterMeAgent } from "../lib/betterme-agent/react";
import { useAgentSidebar } from "./AgentSidebar";
import {
  testLlmConnection,
  isOfficialDeepSeek,
  isOfficialGeminiOpenAiEndpoint,
  supportsGeminiConfiguredThinking,
  geminiRequestReasoningEffort,
  DEEPSEEK_MODELS,
  LlmConfigSchema,
  type LlmConfig,
} from "@better-me/core";
import {
  Bot,
  Key,
  Globe,
  Cpu,
  X,
  Check,
  ShieldCheck,
  ExternalLink,
  Sparkles,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Edit3,
  List,
} from "lucide-react";
import {MODEL_CONFIGURATION_PROBE,OneOffAgentTask} from "./OneOffAgentTask";
import { listModelProfiles, resolveModelProfile, readAccountModelDefault, setAccountModelDefault, canSetAccountModelDefault, type AccountModelDefault, type ModelProfile } from "../services/model-profiles-client";
import { sha256Json } from "../services/agent-task-transport";
import { AiModelSelect } from "./AiModelSelect";
import type { ModelProbeOutcome } from "../lib/ai-model-usability";

export { DEFAULT_LLM_CONFIG } from "../lib/llm-config";
import { DEFAULT_GEMINI_MODEL, migrateLegacyLlmConfig } from "../lib/llm-config";



type Props = {
  isOpen: boolean;
  onClose: () => void;
  config: LlmConfig;
  onSave: (config: LlmConfig) => Promise<void> | void;
  onChooseAgentSource?: () => void;
  rootScopeKey: string;
  profilesEnabled?: boolean;
};

export function AiConfigModal({ isOpen, onClose, config, onSave, onChooseAgentSource, rootScopeKey, profilesEnabled = false }: Props) {
  const { t } = useUiPreferences();
  const routing = useAgentRouting(), {snapshot} = useBetterMeAgent();
  const sidebar = useAgentSidebar();
  const source = routing?.blocked ? t("尚未确认", "Not yet confirmed") : routing?.enabled && routing.policy ? agentBaseLabel(routing.policy, t)
    : snapshot?.data.selection.kind === "chatgpt" ? `ChatGPT · ${snapshot.data.selection.model || t("未选模型","No model selected")}`
    : snapshot?.ready ? t(`已保存的 API 模型 · ${config.model || "未配置"}`,`Saved API model · ${config.model || "not set"}`) : undefined;

const PRESETS = [
  {
    name: "Google Gemini / AI Studio",
    provider: "gemini" as const,
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
    defaultModel: DEFAULT_GEMINI_MODEL,
    fallbackModels: [DEFAULT_GEMINI_MODEL],
    keyDocUrl: "https://aistudio.google.com/app/apikey",
    keyDocLabel: t("前往 Google AI Studio 获取 Key", "Get a key from Google AI Studio"),
  },
  {
    name: "DeepSeek",
    provider: "openai-compatible" as const,
    baseUrl: "https://api.deepseek.com",
    defaultModel: DEEPSEEK_MODELS[0],
    fallbackModels: [...DEEPSEEK_MODELS],
    keyDocUrl: "https://platform.deepseek.com/api_keys",
    keyDocLabel: t("前往 DeepSeek 平台获取 Key", "Get a key from DeepSeek"),
  },
  {
    name: t("OpenAI 官方", "OpenAI"),
    provider: "openai-compatible" as const,
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4o-mini",
    fallbackModels: ["gpt-4o-mini", "gpt-4o", "gpt-3.5-turbo"],
    keyDocUrl: "https://platform.openai.com/api-keys",
    keyDocLabel: t("前往 OpenAI 控制台获取 Key", "Get a key from OpenAI"),
  },
  {
    name: t("Ollama（本地服务）", "Ollama (local server)"),
    provider: "ollama" as const,
    baseUrl: "http://localhost:11434/v1",
    defaultModel: "qwen2.5:latest",
    fallbackModels: ["qwen2.5:latest", "llama3:latest", "deepseek-r1:latest"],
  },
];

  const [formData, setFormData] = useState<LlmConfig>(config);
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testKind, setTestKind] = useState<"models" | "generation">("models");
  const [testResult, setTestResult] = useState<{
    success: boolean;
    message: string;
    kind: "models" | "generation";
  } | null>(null);
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [probeOutcomes, setProbeOutcomes] = useState<Record<string, ModelProbeOutcome>>({});
  const [customModelMode, setCustomModelMode] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedModel,setSavedModel] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null), doneRef = useRef<HTMLButtonElement>(null);
  const modelTriggerRef = useRef<HTMLButtonElement>(null);
  const session = useRef(0);
  const handleProbeStatus = useCallback((status: { model: string; state: "verified" | "failed"; reason?: string }) => {
    if (!status.model) return;
    setProbeOutcomes((prev) => {
      const existing = prev[status.model];
      if (existing?.state === status.state && existing.reason === status.reason) return prev;
      return { ...prev, [status.model]: { state: status.state, reason: status.reason } };
    });
    setTesting(false);
    setTestResult({
      success: status.state === "verified",
      kind: "generation",
      message:
        status.state === "verified"
          ? t(`模型 ${status.model} 已完成文本生成测试。`, `Text generation verified for ${status.model}.`)
          : status.reason || t("文本生成测试未通过，请检查配置或权限后重试。", "Text generation check did not pass."),
    });
  }, [t]);
  useLayoutEffect(() => {
    if (!isOpen) { setSavedModel(null); return; }
    const dialog = dialogRef.current;
    if (!dialog) return;
    const opened = session.current;
    if (!dialog.open) dialog.showModal();
    return () => { session.current=opened+1; if (dialog.open) dialog.close(); };
  }, [isOpen]);
  useLayoutEffect(() => { if (savedModel) doneRef.current?.focus(); }, [savedModel]);
  const [probeConfig,setProbeConfig] = useState<LlmConfig>();
  const [probeWorkspace,setProbeWorkspace]=useState("");
  const [profiles,setProfiles]=useState<ModelProfile[]>([]);
  const [profileError,setProfileError]=useState("");
  const [accountDefault,setAccountDefault]=useState<AccountModelDefault>();
  const [accountDefaultNotice,setAccountDefaultNotice]=useState("");
  const [profileBusy,setProfileBusy]=useState(false);
  const [profileRefresh,setProfileRefresh]=useState(0);
  const profileController=useRef<AbortController|null>(null);
  useEffect(()=>{
    if(!isOpen||!profilesEnabled)return;
    const controller=new AbortController();profileController.current=controller;
    setProfileBusy(true);setProfileError("");setProfiles([]);setAccountDefault(undefined);setAccountDefaultNotice("");
    void (async()=>{
      // Opening Settings is an explicit opportunity to retry the current owner’s
      // legacy migration after a Host restart; never read another browser or owner.
      try{await migrateLegacyLlmConfig({retry:true});}catch{if(!controller.signal.aborted)setProfileError(t("旧版当前连接尚未完成安全迁移，原配置已保留。可刷新连接或保存当前配置重试。","The legacy connection has not been migrated. Its current settings are preserved; refresh or save to retry."));}
      return Promise.all([listModelProfiles(controller.signal),readAccountModelDefault(controller.signal).catch(()=>undefined)]);
    })().then(([result,defaultRecord])=>{
      if(controller.signal.aborted)return;
      setProfiles(result.profiles);setAccountDefault(defaultRecord);
      if(!defaultRecord)setAccountDefaultNotice(t("账号默认连接暂不可读，请刷新。","Account default unavailable. Refresh to retry."));
      if(!result.available)setProfileError(t("系统加密存储当前不可用，不能保存新凭据。","Secure credential storage is unavailable."));
    }).catch(()=>{if(!controller.signal.aborted)setProfileError(t("无法读取已保存连接，请检查 Agent 服务。","Could not load saved connections."));}).finally(()=>{if(!controller.signal.aborted)setProfileBusy(false);});
    return()=>{controller.abort();profileController.current?.abort();profileController.current=null;};
  },[isOpen,profilesEnabled,profileRefresh,t]);
  const selectProfile=async(profile:ModelProfile)=>{
    const controller=new AbortController();profileController.current?.abort();profileController.current=controller;
    setProfileBusy(true);setProfileError("");setProbeConfig(undefined);setTesting(false);
    requestVersion.current+=1;requestController.current?.abort();
    try{
      const selected=await resolveModelProfile(profile.id,controller.signal);
      if(controller.signal.aborted)return;
      if(selected.provider!==profile.provider||selected.model!==profile.model||selected.baseUrl!==profile.baseUrl)throw new Error("Profile mismatch");
      setFormData(selected);setShowKey(false);setAvailableModels([]);setProbeOutcomes({});
      setTestResult(null);setSaveError(null);setCustomModelMode(false);
    }catch{if(!controller.signal.aborted)setProfileError(t("无法读取该连接的凭据，未切换。","Could not read this connection. No change applied."));}
    finally{if(!controller.signal.aborted)setProfileBusy(false);}
  };
  const changeAccountDefault=async(profileId:string|null)=>{
    if(!accountDefault||profileBusy)return;
    const controller=new AbortController();profileController.current?.abort();profileController.current=controller;
    setProfileBusy(true);setAccountDefaultNotice("");
    try{
      const next=await setAccountModelDefault(profileId,accountDefault.revision,controller.signal);
      if(controller.signal.aborted)return;
      setAccountDefault(next);
      setAccountDefaultNotice(t("账号默认已保存。当前客户端连接及已绑定任务未改变。","Account default saved. This client's selection and bound tasks are unchanged."));
    }catch(err){if(!controller.signal.aborted)setAccountDefaultNotice(err instanceof Error?err.message:t("账号默认保存失败，请刷新后重试。","Account default save failed. Refresh to retry."));}
    finally{if(!controller.signal.aborted)setProfileBusy(false);}
  };
  const requestVersion = useRef(0);
  const requestController = useRef<AbortController | null>(null);

  useEffect(() => {
    requestVersion.current += 1;
    requestController.current?.abort();
    requestController.current = null;
    if (isOpen) {
      setFormData({ ...config });
      setShowKey(false);
      setTesting(false);
      setSaving(false);
      setTestResult(null);
      setSaveError(null);
      setAvailableModels([]);
      setProbeOutcomes({});
      setCustomModelMode(false);
      setProbeConfig(undefined);
    }
    return () => {
      requestVersion.current += 1;
      requestController.current?.abort();
      requestController.current = null;
    };
  }, [isOpen, config]);

  if (!isOpen) return null;

  const isDeepSeek = isOfficialDeepSeek(formData);
  const looksLikeDeepSeekTrackingId = isDeepSeek && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(formData.apiKey?.trim() ?? "");
  const trackingIdMessage = t(
    "当前内容是 UUID 格式，疑似误填了 Tracking ID（追踪编号），不是 API Key。请使用创建密钥时显示的完整 Key，不要复制 Tracking ID 列。",
    "This UUID-shaped value looks like a Tracking ID, not an API key. Use the full key shown when it was created, not the Tracking ID column.",
  );
  const currentPreset = PRESETS.find((p) =>
    (p.name === "DeepSeek" && isDeepSeek) || formData.baseUrl.trim().replace(/\/+$/, "") === p.baseUrl.replace(/\/+$/, ""),
  );

  const updateDraft = (changes: Partial<LlmConfig>) => {
    setProbeConfig(undefined);
    if (testKind === "generation") setTesting(false);
    setFormData((prev) => {
      const changedEndpoint=(changes.baseUrl!==undefined&&changes.baseUrl!==prev.baseUrl)||(changes.provider!==undefined&&changes.provider!==prev.provider);
      return {...prev,...changes,...(changedEndpoint?{apiKey:""}:{})};
    });
    setSaveError(null);
    setTestResult(null);
    if ("reasoningEffort" in changes) setProbeOutcomes({});
    if ("baseUrl" in changes || "apiKey" in changes) {
      setTestResult(null);
      setAvailableModels([]);
      setProbeOutcomes({});
    }
  };

  const handleApplyPreset = (preset: (typeof PRESETS)[0]) => {
    setProbeConfig(undefined);
    if (testKind === "generation") setTesting(false);
    setFormData((prev) => ({
      ...prev,
      provider: preset.provider,
      baseUrl: preset.baseUrl,
      model: preset.defaultModel,
      // Do not carry a cloud credential to a different provider by accident.
      apiKey: currentPreset === preset ? prev.apiKey : "",
      thinkingMode: preset.name === "DeepSeek" ? "disabled" : undefined,
      reasoningEffort: preset.name === "DeepSeek" ? "high" : undefined,
      maxTokens: preset.name === "DeepSeek" ? 8192 : undefined,
    }));
    setTestResult(null);
    setAvailableModels([]);
    setProbeOutcomes({});
    setSaveError(null);
  };

  const validatedConfig = () => {
    if (looksLikeDeepSeekTrackingId) throw new Error(trackingIdMessage);
    const parsed = LlmConfigSchema.safeParse({
      ...formData,
      baseUrl: formData.baseUrl.trim(),
      apiKey: formData.apiKey?.trim() ?? "",
      model: formData.model.trim(),
    });
    if (!parsed.success) {
      const fields = [...new Set(parsed.error.issues.map((issue) => issue.path[0]))];
      const labels: Record<string, string> = {
        baseUrl: t("API Base URL（须为完整地址）", "API Base URL (full URL required)"), model: t("模型名称（不能为空）", "Model name (required)"),
        temperature: t("温度（0–2）", "Temperature (0–2)"), provider: t("服务商类型", "Provider type"), apiKey: "API Key",
      };
      throw new Error(t(`请检查配置：${fields.map((field) => labels[String(field)] ?? String(field)).join("、")}。`, `Check configuration: ${fields.map((field) => labels[String(field)] ?? String(field)).join(", ")}.`));
    }
    if (!["http:", "https:"].includes(new URL(parsed.data.baseUrl).protocol)) {
      throw new Error(t("API Base URL 必须使用 http 或 https 地址。", "API Base URL must use http or https."));
    }
    return parsed.data;
  };

  const handleTestConnection = async (kind: "models" | "generation" = "models") => {
    requestController.current?.abort();
    const controller = new AbortController();
    requestController.current = controller;
    const version = ++requestVersion.current;
    setTesting(true);
    setTestKind(kind);
    setTestResult(null);
    setAvailableModels([]);
    let handedOffToGenerationProbe = false;
    try {
      const checkedConfig=validatedConfig();
      if(kind==="generation"){
        geminiRequestReasoningEffort(checkedConfig);
        // Different effort settings must not reuse a prior generation probe.
        const id=await sha256Json([rootScopeKey,checkedConfig.provider,checkedConfig.baseUrl,checkedConfig.model,checkedConfig.reasoningEffort]);
        if(controller.signal.aborted||version!==requestVersion.current)return;
        handedOffToGenerationProbe = true;
        setProbeWorkspace("model-probe:"+id);setProbeConfig(checkedConfig);
        // A probe has its own guarded controls and must not sit inside a disabled fieldset.
        setTesting(false);
        return;
      }
      const res = await testLlmConnection(checkedConfig, { signal: controller.signal });
      if (controller.signal.aborted || version !== requestVersion.current) return;
      setTestResult({
        success: res.success,
        message: res.message,
        kind,
      });

      if (res.success && res.models && res.models.length > 0) {
        setAvailableModels(res.models);
      }
    } catch (err) {
      if (controller.signal.aborted || version !== requestVersion.current) return;
      setTestResult({
        success: false,
        kind,
        message: (err as Error).message || t("获取模型列表失败", "Could not retrieve the model list"),
      });
    } finally {
      if (version === requestVersion.current) {
        requestController.current = null;
        if (!handedOffToGenerationProbe) setTesting(false);
      }
    }
  };

  const handleClose = () => {
    requestVersion.current += 1;
    requestController.current?.abort();
    requestController.current = null;
    setTesting(false);
    setShowKey(false);
    onClose();
  };

  const handleSave = async () => {
    const opened=session.current;
    setSaveError(null);
    setSaving(true);
    try {
      const value=validatedConfig();
      geminiRequestReasoningEffort(value);
      await onSave(value);
      if(opened!==session.current)return;
      setShowKey(false);
      setSavedModel(value.model);
    } catch (error) {
      if(opened===session.current)setSaveError(error instanceof Error ? error.message : t("配置保存失败，请重试。", "Could not save the configuration. Please try again."));
    } finally {
      if(opened===session.current)setSaving(false);
    }
  };

  const isGemini =
    formData.provider === "gemini" ||
    formData.baseUrl.includes("generativelanguage.googleapis.com");
  const officialGemini = isOfficialGeminiOpenAiEndpoint(formData.baseUrl);
  const geminiThinking = supportsGeminiConfiguredThinking(formData);

  // Models to display: either fetched models, or preset fallbacks
  const displayModels =
    availableModels.length > 0
      ? availableModels
      : currentPreset?.fallbackModels ?? [];

  return createPortal(
      <dialog ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="ai-config-title" onCancel={event=>{event.preventDefault();if(!saving)handleClose();}} className="ai-config-modal w-full min-w-0 max-w-2xl rounded-3xl bg-white/95 p-4 shadow-2xl border border-white/70 space-y-5">
        {/* Header */}
        <div className="flex items-center justify-between gap-2 border-b border-slate-200/80 pb-4">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--color-accent-soft)] text-[var(--color-accent)]">
              <Bot className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 id="ai-config-title" className="text-base font-bold text-slate-900">
                {t("AI 模型接入配置", "AI model configuration")}
              </h2>
              <p className="text-xs text-slate-500">
                {source ? t(`Agent 当前来源：${source}。保存连接不会切换已绑定的任务。`,`Current Agent source: ${source}. Saving a connection does not switch existing tasks.`) : t("这里保存 API 连接，不会切换已绑定的任务。","Save an API connection here. This does not switch existing tasks.")}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            disabled={saving}
            aria-label={t("关闭 AI 配置", "Close AI configuration")}
            className="inline-flex min-h-[40px] min-w-[40px] shrink-0 items-center justify-center rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {savedModel!==null ? <>
          <section className="ai-config-receipt" role="status"><CheckCircle2 size={20} aria-hidden="true"/><div>
            <strong>{t(`已保存「${savedModel}」的连接配置`,`Saved the connection for “${savedModel}”`)}</strong>
            <p>{t("本次保存没有运行文本生成。若要让尚未绑定模型的工作区使用这份配置，在「工具与授权 → 统一 Agent 来源」选「当前明确配置模型」即可。已绑定的工作区仍用原模型。","Saving did not run a generation test. To use this connection in a workspace that has not bound a model, select the configured API model under Tools & permissions → Agent source. Bound workspaces keep their original model.")}</p>
          </div></section>
          <div className="ai-config-footer flex flex-wrap items-center justify-end gap-2">
            {profilesEnabled&&<button type="button" className="min-h-[40px] sm:min-h-0" onClick={()=>{setSavedModel(null);setProfileRefresh(v=>v+1);}}>{t("继续添加连接","Add another connection")}</button>}
            {onChooseAgentSource&&<button type="button" className="min-h-[40px] sm:min-h-0" onClick={()=>{handleClose();if(sidebar?.open)sidebar.hide();onChooseAgentSource();}}>{t("选择 Agent 来源","Choose Agent source")}</button>}
            <button ref={doneRef} type="button" className="ai-config-save min-h-[40px] sm:min-h-0" onClick={handleClose}>{t("完成","Done")}</button>
          </div>
        </> : <>
        <div className="ai-config-scroll" role="region" aria-label={t("模型配置表单", "Model configuration form")} tabIndex={0}>
        <fieldset disabled={saving || testing || profileBusy} className="ai-config-body">
          {profilesEnabled&&<section className="ai-config-section rounded-2xl border border-slate-200/80 p-3.5" aria-label={t("已保存连接","Saved connections")}>
            <div className="flex items-center justify-between gap-2"><strong>{t("已保存连接","Saved connections")}</strong><button type="button" disabled={profileBusy} onClick={()=>setProfileRefresh(value=>value+1)} aria-label={t("刷新已保存连接","Refresh saved connections")}><RefreshCw size={13}/></button></div>
            {profileBusy?<p role="status">{t("正在读取安全凭据库…","Loading saved connections…")}</p>:profiles.length===0?<p className="text-xs">{t("此账号暂无加密连接。在保存过旧配置的原浏览器打开此页可迁移当前连接；也可保存新的连接。","No encrypted connections for this account yet. Open this panel in the browser with the legacy configuration to migrate its current connection, or save a new connection.")}</p>:<div className="grid gap-2 mt-2 sm:grid-cols-2">
              {profiles.map(profile=><div key={profile.id} className="min-w-0 grid gap-1"><button type="button" className="min-w-0 rounded-xl border border-slate-200/80 bg-slate-50/60 p-2.5 text-left transition hover:border-slate-300/80 hover:bg-white" onClick={()=>void selectProfile(profile)} aria-label={t("载入 "+profile.model,"Load "+profile.model)} aria-pressed={profile.provider===formData.provider&&profile.baseUrl===formData.baseUrl&&profile.model===formData.model}><strong className="block truncate">{profile.model}{profile.provider===config.provider&&profile.baseUrl===config.baseUrl&&profile.model===config.model?" · "+t("当前","Current"):""}</strong><small className="block truncate">{new URL(profile.baseUrl).hostname} · {profile.hasKey?t("密钥已存","Key saved"):t("无密钥","No key")}{accountDefault?.profileId===profile.id?" · "+t("账号默认","Account default"):""}</small></button>
                {accountDefault&&canSetAccountModelDefault(profile)&&accountDefault.profileId!==profile.id&&<button className="text-xs text-left min-h-[32px]" type="button" onClick={()=>void changeAccountDefault(profile.id)}>{t("设为账号默认","Set as account default")}</button>}
                {accountDefault?.profileId===profile.id&&<button type="button" className="text-xs text-left min-h-[32px]" onClick={()=>void selectProfile(profile)}>{t("载入账号默认（保存后切换）","Load account default (save to switch)")}</button>}
              </div>)}
            </div>}
            {accountDefault?.status==="unavailable"&&<p role="alert" className="text-xs">{t("账号默认连接已不可用，请选择其他已保存连接。","Account default connection is unavailable. Choose another saved connection.")}</p>}
            {accountDefault?.profileId&&<button type="button" className="text-xs min-h-[32px]" onClick={()=>void changeAccountDefault(null)}>{t("清除账号默认","Clear account default")}</button>}
            {accountDefaultNotice&&<p role="status" className="text-xs">{accountDefaultNotice}</p>}
            {accountDefault&&<p className="text-xs">{t("账号默认仅供无本地选择的新客户端；已有选择不会自动覆盖。","The account default is used by new clients without a local selection. Existing selections are never overwritten automatically.")}</p>}
            {profileError&&<p role="alert" className="text-xs">{profileError}</p>}
            <p className="text-xs mt-2">{t("同账号在此本机服务中共享已保存连接。载入只填入表单，保存后才切换；不改动已绑定任务。","Saved connections are shared across browsers signed in to this account on this local Host. Loading fills the form only; save to switch. Bound tasks are unchanged.")}</p>
          </section>}
          <div className="ai-config-section rounded-2xl border border-slate-200/80 bg-slate-50/70 p-3.5 sm:p-4">
            <label className="mb-2 block text-xs font-semibold uppercase tracking-wide text-slate-500">
              {t("模型服务商预设", "Provider presets")}
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {PRESETS.map((p) => {
                const active = currentPreset === p;

                return (
                  <button
                    key={p.name}
                    type="button"
                    aria-pressed={active}
                    onClick={() => handleApplyPreset(p)}
                    className={`min-h-[40px] rounded-xl border p-2.5 text-left text-xs transition ${
                      active
                        ? "border-[var(--color-accent)] bg-[var(--color-accent-soft)]/40 font-semibold text-slate-900 shadow-2xs"
                        : "border-slate-200 bg-slate-50/60 font-medium text-slate-600 hover:border-slate-300 hover:bg-white"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="min-w-0">{p.name}</span>
                      {active && (
                        <Check className="h-3.5 w-3.5 shrink-0 text-[var(--color-accent)]" />
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Google Gemini Highlight Guide */}
          {isGemini && (
            <div className="rounded-xl border border-blue-200/90 bg-blue-50/70 p-3 text-xs text-blue-900 space-y-1.5">
              <div className="flex items-center gap-1.5 font-bold">
                <Sparkles className="h-4 w-4 text-blue-600" />
                <span>{t("Google AI Studio / Gemini 原生兼容支持", "Google AI Studio / native Gemini compatibility")}</span>
              </div>
              <p className="text-[11px] text-blue-800 leading-relaxed">
                {t("Google 官方原生开放了 OpenAI 规范的端点，你可以使用在", "Google provides an OpenAI compatible endpoint. Use a Gemini API key created in")}{" "}
                <strong>Google AI Studio</strong> {t("创建的 Gemini API Key 直接调用。模型名称、可用地区、配额与费用以服务商当前规则为准。", "to make requests directly. Model names, regions, quotas and pricing follow the provider's current policies.")}
              </p>
              {officialGemini && (geminiThinking || formData.reasoningEffort !== undefined) && (
                <label htmlFor="ai-gemini-reasoning-effort" className="block">
                  {t("思考强度", "Reasoning effort")}
                  <select id="ai-gemini-reasoning-effort" value={formData.reasoningEffort ?? ""}
                    onChange={e => updateDraft({ reasoningEffort: (e.target.value || undefined) as LlmConfig["reasoningEffort"] })}
                    className="mt-1 min-h-[40px] w-full rounded-lg border border-blue-200 bg-white px-2.5 py-1.5">
                    <option value="">{t("服务商默认", "Provider default")}</option>
                    {geminiThinking && <><option value="low">Low</option><option value="high">High</option></>}
                    {formData.reasoningEffort !== undefined && (!geminiThinking || formData.reasoningEffort === "max") &&
                      <option value={formData.reasoningEffort} disabled>{t("当前选择不受支持，请重新选择", "Unsupported selection; choose again")}</option>}
                  </select>
                  <span className="mt-1 block text-[11px]">{t("选择 High 将显式发送 high 思考强度；可用性以所选模型的实际服务商响应为准。", "High is sent explicitly; availability depends on the provider response for the selected model.")}</span>
                </label>
              )}
              <div className="pt-0.5">
                <a
                  href="https://aistudio.google.com/app/apikey"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700 hover:underline"
                >
                  <span>{t("前往 Google AI Studio 获取 API Key", "Get an API key from Google AI Studio")}</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            </div>
          )}

          {isDeepSeek && (
            <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-3 text-xs text-blue-900 space-y-2">
              <p>{t("Flash：日常伴写、对话与图片识别。Pro：复杂分析，仅文本。新预设默认快速回复，可按需开启思考。", "Flash: writing, chat and images. Pro: complex text analysis. New presets use fast replies; enable thinking when needed.")}</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <label htmlFor="ai-thinking-mode">{t("思考模式", "Thinking mode")}
                  <select id="ai-thinking-mode" value={formData.thinkingMode ?? "enabled"}
                    onChange={e => updateDraft({ thinkingMode: e.target.value as "enabled" | "disabled" })}
                    className="mt-1 min-h-[40px] w-full rounded-lg border border-blue-200 bg-white px-2.5 py-1.5">
                    <option value="disabled">{t("快速回复", "Fast reply")}</option>
                    <option value="enabled">{t("深度思考", "Thinking")}</option>
                  </select>
                </label>
                <label htmlFor="ai-reasoning-effort">{t("思考强度", "Reasoning effort")}
                  <select id="ai-reasoning-effort" value={formData.reasoningEffort ?? "high"} disabled={formData.thinkingMode === "disabled"}
                    onChange={e => updateDraft({ reasoningEffort: e.target.value as "low" | "high" | "max" })}
                    className="mt-1 min-h-[40px] w-full rounded-lg border border-blue-200 bg-white px-2.5 py-1.5 disabled:opacity-50">
                    <option value="low">{t("轻量", "Low")}</option><option value="high">{t("标准", "High")}</option><option value="max">{t("深入", "Max")}</option>
                  </select>
                </label>
              </div>
              <label htmlFor="ai-max-tokens" className="block">{t("单次输出上限（含思考 tokens）", "Output limit (including reasoning tokens)")}
                <input id="ai-max-tokens" type="number" min={1} max={393216} step={1} value={formData.maxTokens ?? (formData.thinkingMode === "disabled" ? 8192 : 16384)}
                  onChange={e => updateDraft({ maxTokens: Number(e.target.value) })} className="mt-1 min-h-[40px] w-full rounded-lg border border-blue-200 bg-white px-2.5 py-1.5" />
              </label>
              <p>{t("思考越深入可能越慢、消耗更多 tokens。只显示最终答复，不把思考过程当作简历内容。", "Deeper thinking may take longer and use more tokens. Only the final answer is used as resume content.")}</p>
              <a href="https://api-docs.deepseek.com/zh-cn/" target="_blank" rel="noreferrer" className="underline">{t("DeepSeek 官方接入文档", "DeepSeek API documentation")}</a>
            </div>
          )}

          {/* Form Inputs */}
          <div className="ai-config-section ai-config-connection-card min-w-0 space-y-4">
            <div className="ai-config-connection-head flex items-center gap-2">
              <div className="h-1.5 w-1.5 rounded-full bg-[var(--color-accent)]" />
              <span className="text-xs font-semibold uppercase tracking-wide">{t("连接参数", "Connection details")}</span>
            </div>
            {/* Base URL */}
            <div>
              <label htmlFor="ai-base-url" className="flex items-center gap-1.5 text-xs font-semibold">
                <Globe className="h-3.5 w-3.5" />
                API Base URL
              </label>
              <input
                id="ai-base-url"
                type="text"
                value={formData.baseUrl}
                onChange={(e) =>
                  updateDraft({ baseUrl: e.target.value })
                }
                className="ai-config-connection-control font-mono"
                placeholder="https://generativelanguage.googleapis.com/v1beta/openai/"
              />
            </div>

            {/* API Key */}
            <div>
              <div className="ai-config-field-head">
                <label htmlFor="ai-api-key" className="flex shrink-0 items-center gap-1.5 text-xs font-semibold">
                  <Key className="h-3.5 w-3.5" />
                  API Key
                </label>
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  {currentPreset?.keyDocUrl && (
                    <a
                      href={currentPreset.keyDocUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[11px] text-[var(--color-accent)] ai-config-key-link inline-flex items-center gap-0.5"
                    >
                      <span>{currentPreset.keyDocLabel}</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                  <button
                    type="button"
                    aria-controls="ai-api-key"
                    aria-pressed={showKey}
                    aria-label={showKey ? t("隐藏 API Key", "Hide API key") : t("显示 API Key", "Show API key")}
                    onClick={() => setShowKey(!showKey)}
                    className="ai-config-key-toggle shrink-0"
                  >
                    {showKey ? t("隐藏", "Hide") : t("显示", "Show")}
                  </button>
                </div>
              </div>
              <input
                id="ai-api-key"
                type={showKey ? "text" : "password"}
                autoComplete="off"
                spellCheck={false}
                aria-invalid={looksLikeDeepSeekTrackingId || undefined}
                aria-describedby={isDeepSeek ? "ai-deepseek-key-help" : undefined}
                value={formData.apiKey ?? ""}
                onChange={(e) =>
                  updateDraft({ apiKey: e.target.value })
                }
                className="ai-config-connection-control font-mono"
                placeholder={
                  isGemini
                    ? t("AIzaSy... (在 aistudio.google.com 创建的 Key)", "AIzaSy... (key created at aistudio.google.com)")
                    : t("sk-... (如果使用本地 Ollama 可留空)", "sk-... (optional for local Ollama)")
                }
              />
              {isDeepSeek && (
                <p id="ai-deepseek-key-help" role="note" className={`mt-1.5 text-[11px] leading-relaxed ${looksLikeDeepSeekTrackingId ? "text-[var(--ui-warning)]" : "text-[var(--ui-text-muted)]"}`}>
                  {looksLikeDeepSeekTrackingId ? trackingIdMessage : t(
                    "填写 Key 列对应的完整密钥，不是 Tracking ID（追踪编号）。完整 Key 仅在创建时可复制；旧 Key 已遮蔽时，需要使用之前保存的密钥或新建一把。",
                    "Use the complete secret for the Key column, not the Tracking ID. The full key can only be copied when created; use your saved secret or create a new one if the old key is masked.",
                  )}
                </p>
              )}
            </div>

            {/* Model Name & Dynamic Model Selector */}
            <div>
              <div className="ai-config-field-head">
                <label
                  htmlFor="ai-model"
                  onClick={(event) => {
                    if (!customModelMode) {
                      event.preventDefault();
                      modelTriggerRef.current?.focus();
                    }
                  }}
                  className="flex items-center gap-1.5 text-xs font-semibold"
                >
                  <Cpu className="h-3.5 w-3.5" />
                  {t("模型名称 (Model)", "Model name")}
                </label>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    data-active={customModelMode ? "true" : undefined}
                    onClick={() => setCustomModelMode(!customModelMode)}
                    className="ai-config-mode-pill shrink-0"
                  >
                    {customModelMode ? (
                      <>
                        <List className="h-3 w-3" />
                        <span>{t("下拉选择", "Select from list")}</span>
                      </>
                    ) : (
                      <>
                        <Edit3 className="h-3 w-3" />
                        <span>{t("手动输入", "Enter manually")}</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              {customModelMode ? (
                <input
                  id="ai-model"
                  aria-describedby="ai-model-help"
                  type="text"
                  value={formData.model}
                  onChange={(e) =>
                    updateDraft({ model: e.target.value })
                  }
                  className="ai-config-connection-control font-mono"
                  placeholder={t("例如：deepseek-flash, deepseek-v4-pro", "For example: deepseek-flash, deepseek-v4-pro")}
                />
              ) : (
                <div className="ai-config-model-row flex min-w-0 flex-col gap-2 sm:flex-row sm:flex-nowrap">
                  <AiModelSelect
                    id="ai-model"
                    ariaDescribedBy="ai-model-help"
                    value={formData.model}
                    displayModels={displayModels}
                    availableModels={availableModels}
                    provider={formData.provider}
                    probeOutcomes={probeOutcomes}
                    disabled={saving || profileBusy || testing}
                    portalContainerRef={dialogRef}
                    triggerRef={modelTriggerRef}
                    onChange={(model) => updateDraft({ model })}
                  />
                  <button
                    type="button"
                    onClick={() => void handleTestConnection()}
                    disabled={testing}
                    className="ai-config-refresh-btn inline-flex min-h-[40px] sm:min-h-0 shrink-0 items-center justify-center gap-1.5 disabled:opacity-50"
                    title={t("请求服务商的模型列表；不发送生成请求", "Request the provider's model list; no generation request is sent")}
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${testing ? "motion-safe:animate-spin" : ""}`}
                    />
                    <span>{t("刷新列表", "Refresh list")}</span>
                  </button>
                </div>
              )}

              {availableModels.length > 0 && (
                <p className="ai-config-model-status">
                  <CheckCircle2 className="h-3 w-3" />
                  <span>{t("已获取", "Retrieved")} {availableModels.length} {t("个模型标识；生成权限与文本/视觉能力尚未验证", "model identifiers; generation access and text/vision capabilities have not been verified")}</span>
                </p>
              )}
              {availableModels.length === 0 && (
                <p className="ai-config-model-help text-[11px] text-slate-500">
                  {t("预设名称仅作示例，可能已变更或停用。请获取列表或按服务商文档手动填写。", "Preset names are examples and may change or be retired. Retrieve the list or enter a name from the provider's documentation.")}
                </p>
              )}
              <p id="ai-model-help" className="ai-config-model-help text-[11px] text-slate-500">
                {availableModels.length>0 && !availableModels.includes(formData.model)
                  ? t(`服务商返回的列表中没有「${formData.model}」。已保留原选择；如要更换，请从上方列表选择服务商返回的名称。`,`The provider’s list does not include “${formData.model}”. Your selection was kept. To change it, choose a returned model above.`)
                  : t("获取列表只检查浏览器能否读取服务商的模型名称，不会测试生成或替你更换模型。","Retrieving the list checks model discovery in the browser. It does not test generation or change your model.")}
              </p>
            </div>

            {/* Test Connection Banner & Button */}
            <div className="ai-config-section ai-config-checks">
              <div className="ai-config-checks-head">
                <span className="text-xs font-semibold tracking-wide text-slate-700">{t("连接检查", "Connection checks")}</span>
                <span className="ai-config-checks-badge">{t("可选", "Optional")}</span>
              </div>
              <div className="ai-config-check-actions">
                <button
                  type="button"
                  onClick={() => void handleTestConnection()}
                  disabled={testing}
                  className="inline-flex items-center gap-1.5"
                >
                  {testing && testKind !== "generation" ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>{t("正在获取模型列表...", "Retrieving model list...")}</span>
                    </>
                  ) : (
                    <>
                      <List className="h-3.5 w-3.5" />
                      <span>{t("获取模型列表（不测试生成）", "Get model list (no generation test)")}</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => void handleTestConnection("generation")}
                  disabled={testing}
                  aria-busy={testing && testKind === "generation"}
                  className="inline-flex items-center gap-1.5"
                >
                  {testing && testKind === "generation" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                  <span>{t("测试文本生成（计入总额度）", "Test text generation (shared budget)")}</span>
                </button>
              </div>
              <p className="ai-config-checks-note">{t("测试不是保存的前提。打开测试只检查当前工作区；勾选授权并开始运行后，才会通过本机 Agent Host 尝试生成，可能产生费用。","Testing is optional. Opening the check only inspects this workspace. Generation through the local Agent Host starts only after you authorize and run it; charges may apply.")}</p>
              {probeConfig&&<OneOffAgentTask key={probeWorkspace} workspaceKey={probeWorkspace} rootScopeKey={rootScopeKey} config={probeConfig} prompt={MODEL_CONFIGURATION_PROBE} onPromptChange={()=>{}} onDiscoverModels={()=>void handleTestConnection("models")} onProbeStatus={handleProbeStatus} configurationProbe/>}

              {testResult && (
                <div
                  role={testResult.success ? "status" : "alert"}
                  className={`mt-2 min-w-0 rounded-lg p-2.5 text-xs flex items-start gap-2 ${
                    testResult.success
                      ? "bg-emerald-50 border border-emerald-200 text-emerald-800"
                      : "bg-rose-50 border border-rose-200 text-rose-800"
                  }`}
                >
                  {testResult.success ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" />
                  )}
                  <div className="min-w-0 break-words [overflow-wrap:anywhere] leading-relaxed">
                    <p className="font-semibold">
                      {testResult.kind === "generation"
                        ? (testResult.success ? t("文本生成已验证", "Text generation verified") : t("文本生成未通过", "Text generation not verified"))
                        : (testResult.success ? t("模型列表已获取", "Model list retrieved") : t("未获得模型列表", "Model list not retrieved"))}
                    </p>
                    <p className="text-[11px] mt-0.5">{testResult.message}</p>
                  </div>
                </div>
              )}
            </div>

            {/* Privacy Note */}
            <div className="ai-config-privacy rounded-xl bg-slate-100/80 border border-slate-200/80 p-3 flex items-start gap-2 text-[11px] leading-relaxed text-slate-600">
              <ShieldCheck className="h-4 w-4 text-slate-500 shrink-0 mt-0.5" />
              <span>
                {t("独立连接由本机 Agent Host 使用系统加密保存；旧配置仅在成功保存后切换。模型列表请求由浏览器携带 API Key，生成测试不把凭据写入任务档案。只有地址确实指向本机的 Ollama 才是本机推理。", "Connections are encrypted by the local Agent Host. Browser model-list requests include the API key; generation checks do not store credentials in task archives. Inference is local only when Ollama points to this computer.")}
              </span>
            </div>
          </div>
        </fieldset>

        </div>
        {/* Footer */}
        <div className="ai-config-footer flex flex-wrap items-center justify-end gap-2 pt-1">
          {saveError && <p role="alert" className="ai-config-save-error w-full">{saveError}</p>}
          <button
            type="button"
            onClick={handleClose}
            disabled={saving}
            className="min-h-[42px] sm:min-h-0 rounded-lg border border-slate-200 px-3.5 py-2 sm:py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 transition"
          >
            {t("取消", "Cancel")}
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving || profileBusy || testing}
            className="ai-config-save bm-pill-cta flex min-h-[42px] sm:min-h-0 items-center justify-center gap-1.5 px-4 py-2 sm:py-1.5 text-xs font-semibold transition-colors"
          >
            <Check className="h-3.5 w-3.5" />
            {saving ? t("正在保存...", "Saving...") : t("保存配置", "Save configuration")}
          </button>
        </div>
        </>}
      </dialog>,document.body
  );
}
