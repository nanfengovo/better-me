import { LlmConfigSchema, type LlmConfig } from "@better-me/core";
import { z } from "zod";
import { captureIdentityLease, identityGenerationSnapshot, privateStorage, subscribeIdentityChange } from "./identity";
import { emitShellEvent } from "./shell-bus";
import { migrateModelProfile, readAccountModelDefault, resolveModelProfile, saveModelProfile } from "../services/model-profiles-client";

export const LLM_CONFIG_KEY = "better-me:llm-config";
export const DEFAULT_GEMINI_MODEL = "gemini-3.1-flash-lite";

export const DEFAULT_LLM_CONFIG: LlmConfig = {
  provider: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
  apiKey: "", model: DEFAULT_GEMINI_MODEL, temperature: 0.3,
};
export function upgradeGeminiDefault(config: LlmConfig): LlmConfig {
  if (config.provider === "gemini" && config.model === "gemini-1.5-flash") {
    try { if (new URL(config.baseUrl).origin === "https://generativelanguage.googleapis.com") return { ...config, model: DEFAULT_GEMINI_MODEL }; }
    catch { return config; }
  }
  return config;
}
const ActiveProfile=z.object({version:z.literal(1),profileId:z.string().regex(/^mp_[a-f0-9]{32}$/),config:LlmConfigSchema}).strict();
let cached:{identity:string;raw:string;config:LlmConfig}|undefined;
let lastLoad:{identity:string;raw:string;pending:Promise<LlmConfig|undefined>}|undefined;
let defaultLoad:{identity:string;pending:Promise<LlmConfig|undefined>}|undefined;
let migrationAttempt:{identity:string;raw:string;startedAt:number;pending:Promise<void>|undefined}|undefined;
subscribeIdentityChange(()=>{cached=undefined;lastLoad=undefined;defaultLoad=undefined;migrationAttempt=undefined;});
function stored(){
  if(typeof window==="undefined")return undefined;
  try{
    const raw=privateStorage.getItem(LLM_CONFIG_KEY);if(!raw)return undefined;
    const value:unknown=JSON.parse(raw);
    const profile=ActiveProfile.safeParse(value);
    if(profile.success)return {raw,profile:profile.data};
    if(value&&typeof value==="object"&&"version" in value)return undefined;
    const legacy=LlmConfigSchema.safeParse(value);return legacy.success?{raw,legacy:upgradeGeminiDefault(legacy.data)}:undefined;
  }catch{return undefined;}
}
/** Synchronous consumers see only the active owner and exact stored pointer. */
export function readSavedLlmConfig():LlmConfig|undefined{
  const entry=stored();if(!entry)return undefined;
  if(entry.legacy)return !captureIdentityLease().ownerId&&entry.legacy.apiKey?undefined:entry.legacy;
  if(cached?.identity===identityGenerationSnapshot()&&cached.raw===entry.raw)return cached.config;
  return undefined;
}
export function pendingLlmConfig():LlmConfig|undefined{
  const profile=stored()?.profile;
  return profile?{...profile.config,model:"",apiKey:""}:captureIdentityLease().ownerId?{...DEFAULT_LLM_CONFIG,model:"",apiKey:""}:undefined;
}
export async function hydrateSavedLlmConfig():Promise<LlmConfig|undefined>{
  const entry=stored();
  if(!entry){
    const lease=captureIdentityLease(),identity=identityGenerationSnapshot();
    // Never claim or replace an invalid/legacy/unreadable owner key; no automatic migration.
    if(!lease.ownerId||typeof window==="undefined"||privateStorage.getItem(LLM_CONFIG_KEY)!==null)return undefined;
    if(defaultLoad?.identity===identity)return defaultLoad.pending;
    const pending=(async()=>{
      const selected=await readAccountModelDefault(lease.signal);
      lease.assert();
      if(selected.status==="unset")return undefined;
      if(selected.status!=="ready"||!selected.profileId)throw new Error("账号默认模型连接不可用，请显式选择连接。");
      const config=await resolveModelProfile(selected.profileId,lease.signal);
      const latest=await readAccountModelDefault(lease.signal);
      lease.assert();
      if(latest.status!=="ready"||latest.revision!==selected.revision||latest.profileId!==selected.profileId)
        throw new Error("账号默认连接在读取期间已修改，请刷新后重新选择。");
      if(privateStorage.getItem(LLM_CONFIG_KEY)!==null)return readSavedLlmConfig();
      const raw=JSON.stringify({version:1,profileId:selected.profileId,config:{...config,apiKey:""}});
      privateStorage.setItem(LLM_CONFIG_KEY,raw);
      cached={identity,raw,config};
      emitShellEvent("betterme:llm-config-changed");
      return config;
    })();
    defaultLoad={identity,pending};
    try{return await pending;}finally{if(defaultLoad?.pending===pending)defaultLoad=undefined;}
  }
  if(!entry.profile)return readSavedLlmConfig();
  const prior=readSavedLlmConfig();if(prior)return prior;
  const profile=entry.profile,identity=identityGenerationSnapshot(), lease=captureIdentityLease();
  if(!lease.ownerId)return undefined;
  if(lastLoad?.identity===identity&&lastLoad.raw===entry.raw)return lastLoad.pending;
  const pending=(async()=>{
    const config=await resolveModelProfile(profile.profileId,lease.signal);
    lease.assert();
    if(stored()?.raw!==entry.raw)return undefined;
    // A mismatched response may never be used to send a credential to another endpoint.
    if(config.provider!==profile.config.provider||config.baseUrl!==profile.config.baseUrl||config.model!==profile.config.model)
      throw new Error("模型凭据与当前选择不一致，请重新选择。");
    cached={identity,raw:entry.raw,config};
    emitShellEvent("betterme:llm-config-changed");
    return config;
  })();
  lastLoad={identity,raw:entry.raw,pending};
  try{return await pending;}finally{if(lastLoad?.pending===pending)lastLoad=undefined;}
}
/** Upgrade ONLY an existing owner-scoped active key. No provider call, no unscoped import.
 * The legacy value is retained until secure save and pointer commit have both succeeded. */
export async function migrateLegacyLlmConfig(options:{retry?:boolean}={}):Promise<void>{
  const entry=stored(),lease=captureIdentityLease(),identity=identityGenerationSnapshot();
  if(!lease.ownerId||!entry?.legacy?.apiKey)return;
  const prior=migrationAttempt;
  if(prior?.identity===identity&&prior.raw===entry.raw){
    if(prior.pending)return prior.pending;
    if(!options.retry&&Date.now()-prior.startedAt<30_000)return;
  }
  const attempt={identity,raw:entry.raw,startedAt:Date.now(),pending:undefined as Promise<void>|undefined};
  migrationAttempt=attempt;
  const config=entry.legacy;
  attempt.pending=(async()=>{
    const profile=await migrateModelProfile(config);
    lease.assert();
    if(stored()?.raw!==entry.raw)return;
    if(profile.provider!==config.provider||profile.baseUrl!==config.baseUrl||profile.model!==config.model)
      throw new Error("迁移的模型连接与原配置不一致，旧配置已保留。");
    const raw=JSON.stringify({version:1,profileId:profile.id,config:{...config,apiKey:""}});
    privateStorage.setItem(LLM_CONFIG_KEY,raw);
    cached={identity,raw,config};
    emitShellEvent("betterme:llm-config-changed");
  })();
  try{await attempt.pending;}finally{attempt.pending=undefined;}
}
/** Existing active legacy settings remain usable until explicitly saved into the OS vault. */
export async function saveActiveLlmConfig(config:LlmConfig):Promise<LlmConfig>{
  const lease=captureIdentityLease(),validated=LlmConfigSchema.parse(config);
  lease.assert();
  if(!lease.ownerId)throw new Error("请先登录 BetterMe。");
  const profile=await saveModelProfile(validated);
  lease.assert();
  if(profile.provider!==validated.provider||profile.baseUrl!==validated.baseUrl||profile.model!==validated.model)
    throw new Error("保存的连接与当前配置不一致。");
  const raw=JSON.stringify({version:1,profileId:profile.id,config:{...validated,apiKey:""}});
  // Preserve the old active record if encrypted save or browser persistence fails.
  privateStorage.setItem(LLM_CONFIG_KEY,raw);
  cached={identity:identityGenerationSnapshot(),raw,config:validated};
  emitShellEvent("betterme:llm-config-changed");
  return validated;
}
/** Legacy free-local picker needs only a synchronous, credential-free selection.
 * Never store a cloud credential in browser storage here. */
export function persistAndBroadcastLlmConfig(config: LlmConfig): LlmConfig {
  const validated = LlmConfigSchema.parse(config);
  if(validated.apiKey)throw new Error("带密钥的模型连接必须通过安全凭据库保存。");
  if(typeof window!=="undefined")privateStorage.setItem(LLM_CONFIG_KEY,JSON.stringify(validated));
  cached=undefined;
  emitShellEvent("betterme:llm-config-changed");
  return validated;
}
