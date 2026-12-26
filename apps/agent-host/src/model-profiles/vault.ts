import { createHash } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { LlmConfigSchema, type LlmConfig } from "@better-me/core";
import type { CredentialEncryption } from "@better-me/agent-contracts";
import { createOsCredentialEncryption } from "../chatgpt/credential-encryption.js";
import { readPrivateJson, writePrivateJson } from "../identity/private-json.js";

export const ModelProfileConfigSchema = LlmConfigSchema.extend({
  baseUrl: z.string().url().max(1000), model: z.string().trim().min(1).max(300),
  apiKey: z.string().max(8192),
}).strict().superRefine((config,ctx)=>{
  let url:URL;try{url=new URL(config.baseUrl);}catch{return;}
  const loopback=["localhost","127.0.0.1","[::1]"].includes(url.hostname);
  if(url.username||url.password||url.search||url.hash||!(url.protocol==="https:"||url.protocol==="http:"&&loopback)||/[\r\n\0]/.test(config.apiKey))
    ctx.addIssue({code:"custom",message:"Invalid connection endpoint or credential.",path:["baseUrl"]});
});
export const ModelProfileIdSchema=z.string().regex(/^mp_[a-f0-9]{32}$/);
const SummarySchema=z.object({id:ModelProfileIdSchema,provider:LlmConfigSchema.shape.provider,
  baseUrl:z.string().url(), model:z.string().min(1), hasKey:z.boolean(),
  updatedAt:z.string(), encryptionBackend:z.string()}).strict();
export const ModelProfileRevisionSchema=z.string().regex(/^[a-f0-9]{64}$/);
export const ModelProfileReferenceSchema=z.object({id:ModelProfileIdSchema,revision:ModelProfileRevisionSchema}).strict();
export type ModelProfileReference=z.infer<typeof ModelProfileReferenceSchema>;
type NativeTarget={id:"codex"|"opencode"|"gemini-cli"|"claude-code";endpoint:string};
export type ModelProfileSummary=z.infer<typeof SummarySchema>&{revision:string;nativeTargets:NativeTarget[]};
/** Only confirmed vendor/adapter protocols, never infer a protocol from the model name alone. */
function nativeTargets(profile:z.infer<typeof SummarySchema>):NativeTarget[]{
  if(!profile.hasKey||! /^[A-Za-z0-9_.:/-]{1,120}$/.test(profile.model))return [];
  const url=new URL(profile.baseUrl), route=url.pathname.replace(/\/+$/,"")||"/";
  if(url.protocol!=="https:"||url.username||url.password||url.search||url.hash||url.port&&url.port!=="443")return [];
  if(profile.provider==="openai-compatible"&&url.origin==="https://api.openai.com"&&route==="/v1")return [{id:"codex",endpoint:url.origin+route},{id:"opencode",endpoint:url.origin+route},{id:"claude-code",endpoint:url.origin+route}];
  if(profile.provider==="openai-compatible"&&url.origin==="https://api.deepseek.com"&&["/","/v1","/beta"].includes(route)){
    const targets:NativeTarget[]=[{id:"opencode",endpoint:url.origin+(route==="/"?"":route)}];
    // Official DeepSeek Messages compatibility uses the same account API
    // key, but a distinct base path. Do not translate arbitrary models,
    // experimental subpaths, or non-DeepSeek endpoints.
    if(["/","/v1"].includes(route)&&["deepseek-v4-pro","deepseek-flash"].includes(profile.model))
      targets.push({id:"claude-code",endpoint:url.origin+"/anthropic"});
    return targets;
  }
  if(profile.provider==="custom"&&url.origin==="https://api.anthropic.com"&&["/","/v1"].includes(route)&&/^claude-/.test(profile.model))return [{id:"claude-code",endpoint:url.origin}];
  if(["gemini","openai-compatible"].includes(profile.provider)&&url.origin==="https://generativelanguage.googleapis.com"&&route==="/v1beta/openai"&&/^gemini-/.test(profile.model))return [{id:"gemini-cli",endpoint:url.origin},{id:"opencode",endpoint:url.origin+route+"/"},{id:"claude-code",endpoint:url.origin+route+"/"}];
  return [];
}
const EnvelopeSchema=SummarySchema.extend({ciphertext:z.string().min(1)}).strict();
const DefaultRecordSchema=z.object({profileId:ModelProfileIdSchema.nullable(),revision:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER-1)}).strict();
const RegistrySchema=z.object({version:z.literal(1),ownerId:z.string(),profiles:z.array(EnvelopeSchema).max(64),accountDefault:DefaultRecordSchema.optional()}).strict();
export const AccountDefaultInputSchema=z.object({profileId:ModelProfileIdSchema.nullable(),expectedRevision:DefaultRecordSchema.shape.revision}).strict();
function eligibleDefault(profile:z.infer<typeof EnvelopeSchema>){
  // Only explicit official supported cloud routes; never custom URLs, local services or native credentials.
  return ["openai-compatible","gemini"].includes(profile.provider)&&nativeTargets(profile).length>0;
}
type Registry=z.infer<typeof RegistrySchema>;
function connectionId(config: Pick<LlmConfig,"provider"|"baseUrl"|"model">){
  const url=new URL(config.baseUrl);url.pathname=url.pathname.replace(/\/+$/,"")||"/";
  return "mp_"+createHash("sha256").update(JSON.stringify([config.provider,url.href,config.model])).digest("hex").slice(0,32);
}
function summary(profile:z.infer<typeof EnvelopeSchema>):ModelProfileSummary {
  const {ciphertext,...rest}=profile;return {...rest,revision:createHash("sha256").update(ciphertext).digest("hex"),nativeTargets:nativeTargets(rest)};
}
export class ModelProfileError extends Error {
  constructor(readonly code:string,readonly status:number){super(code);}
}
/** The registry never exposes credentials through catalog responses. Explicit resolve is owner scoped. */
export class ModelProfileVault {
  private readonly file:string;
  private readonly encryption:CredentialEncryption;
  private queue:Promise<unknown>=Promise.resolve();
  constructor(private readonly options:{ownerId:string;directory:string;encryption?:CredentialEncryption}){
    this.file=path.join(options.directory,"model-profiles-v1.json");
    this.encryption=options.encryption??createOsCredentialEncryption("betterme-model-profiles:"+options.ownerId);
  }
  private serial<T>(fn:()=>Promise<T>){const result=this.queue.then(fn,fn);this.queue=result.catch(()=>{});return result;}
  private async read():Promise<Registry>{
    const raw=await readPrivateJson(this.file);
    if(raw===undefined)return {version:1,ownerId:this.options.ownerId,profiles:[]};
    const parsed=RegistrySchema.safeParse(raw);
    if(!parsed.success||parsed.data.ownerId!==this.options.ownerId)throw new ModelProfileError("model_profiles_invalid",403);
    return parsed.data;
  }
  async available(){
    if(/basic_text|plaintext/i.test(this.encryption.id))return false;
    return Promise.resolve(this.encryption.isAvailable()).catch(()=>false);
  }
  async list(){return this.serial(async()=>({available:await this.available(),profiles:(await this.read()).profiles.map(summary)}));}
  async accountDefault(){
    return this.serial(async()=>{
      const registry=await this.read(),record=registry.accountDefault??{profileId:null,revision:0};
      const profile=registry.profiles.find(p=>p.id===record.profileId);
      return {...record,status:record.profileId===null?"unset" as const:profile&&eligibleDefault(profile)&&await this.available()?"ready" as const:"unavailable" as const};
    });
  }
  async setAccountDefault(raw:unknown,authorized:()=>Promise<boolean>){
    const input=AccountDefaultInputSchema.parse(raw);
    return this.serial(async()=>{
      const registry=await this.read(),prior=registry.accountDefault??{profileId:null,revision:0};
      if(prior.revision!==input.expectedRevision)throw new ModelProfileError("model_default_revision_conflict",409);
      if(input.profileId!==null){
        const profile=registry.profiles.find(p=>p.id===input.profileId);
        if(!profile)throw new ModelProfileError("model_profile_not_found",404);
        if(!eligibleDefault(profile))throw new ModelProfileError("model_default_ineligible",400);
        if(!await this.available())throw new ModelProfileError("model_profile_encryption_unavailable",503);
        await this.decode(profile); // Validate encrypted owner/connection binding before publishing pointer.
      }
      if(!await authorized())throw new ModelProfileError("identity_changed",403);
      if(prior.profileId===input.profileId)return {...prior,status:prior.profileId===null?"unset" as const:"ready" as const};
      if(prior.revision>=Number.MAX_SAFE_INTEGER-2)throw new ModelProfileError("model_default_revision_limit",409);
      const record={profileId:input.profileId,revision:prior.revision+1};
      registry.accountDefault=record;
      await writePrivateJson(this.file,registry);
      return {...record,status:record.profileId===null?"unset" as const:"ready" as const};
    });
  }
  async save(raw:unknown,options:{migration?:boolean;authorized?:()=>Promise<boolean>}={}){
    const config=ModelProfileConfigSchema.parse(raw);
    return this.serial(async()=>{
      if(options.authorized&&!await options.authorized())throw new ModelProfileError("identity_changed",403);
      if(!await this.available())throw new ModelProfileError("model_profile_encryption_unavailable",503);
      const registry=await this.read(), id=connectionId(config);
      const existing=registry.profiles.find(p=>p.id===id);
      // Migration is idempotent and never replaces a credential already saved
      // by a different browser or by a concurrent explicit save.
      if(existing){
        const previous=await this.decode(existing);
        if(JSON.stringify(previous)===JSON.stringify(config))return summary(existing);
        if(options.migration)throw new ModelProfileError("model_profile_migration_conflict",409);
      }
      if(!config.apiKey && registry.profiles.some(p=>p.id===id&&p.hasKey))throw new ModelProfileError("model_profile_key_required",409);
      if(registry.profiles.length>=64&&!registry.profiles.some(p=>p.id===id))throw new ModelProfileError("model_profile_limit",409);
      const ciphertext=await this.encryption.encrypt(JSON.stringify({ownerId:this.options.ownerId,id,config}));
      const profile={id,provider:config.provider,baseUrl:config.baseUrl,model:config.model,hasKey:Boolean(config.apiKey),
        updatedAt:new Date().toISOString(),encryptionBackend:this.encryption.id,ciphertext:Buffer.from(ciphertext).toString("base64")};
      registry.profiles=[profile,...registry.profiles.filter(p=>p.id!==id)];
      // An OS encryption prompt can outlive the session that initiated this save or migration.
      if(options.authorized&&!await options.authorized())throw new ModelProfileError("identity_changed",403);
      await writePrivateJson(this.file,registry);
      return summary(profile);
    });
  }
  async resolve(id:string):Promise<LlmConfig>{
    ModelProfileIdSchema.parse(id);
    return this.serial(async()=>{
      if(!await this.available())throw new ModelProfileError("model_profile_encryption_unavailable",503);
      const profile=(await this.read()).profiles.find(p=>p.id===id);
      if(!profile)throw new ModelProfileError("model_profile_not_found",404);
      return this.decode(profile);
    });
  }

  async describePinned(reference:ModelProfileReference):Promise<ModelProfileSummary>{
    return this.serial(async()=>{
      if(!await this.available())throw new ModelProfileError("model_profile_encryption_unavailable",503);
      const profile=(await this.read()).profiles.find(p=>p.id===reference.id);
      if(!profile)throw new ModelProfileError("model_profile_not_found",404);
      const metadata=summary(profile);
      if(metadata.revision!==reference.revision)throw new ModelProfileError("model_profile_changed",409);
      return metadata;
    });
  }
  async resolvePinned(reference:ModelProfileReference):Promise<LlmConfig>{
    return this.serial(async()=>{
      if(!await this.available())throw new ModelProfileError("model_profile_encryption_unavailable",503);
      const profile=(await this.read()).profiles.find(p=>p.id===reference.id);
      if(!profile)throw new ModelProfileError("model_profile_not_found",404);
      if(summary(profile).revision!==reference.revision)throw new ModelProfileError("model_profile_changed",409);
      return this.decode(profile);
    });
  }

  private async decode(profile:z.infer<typeof EnvelopeSchema>):Promise<LlmConfig>{
    const decoded=z.object({ownerId:z.string(),id:ModelProfileIdSchema,config:ModelProfileConfigSchema}).strict().parse(
      JSON.parse(await this.encryption.decrypt(Buffer.from(profile.ciphertext,"base64"))));
    if(decoded.ownerId!==this.options.ownerId||decoded.id!==profile.id||connectionId(decoded.config)!==profile.id||
      decoded.config.baseUrl!==profile.baseUrl||decoded.config.model!==profile.model||decoded.config.provider!==profile.provider)
      throw new ModelProfileError("model_profile_binding_invalid",403);
    return decoded.config;
  }
}
