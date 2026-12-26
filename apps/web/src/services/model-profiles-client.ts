import { z } from "zod";
import { LlmConfigSchema, type LlmConfig } from "@better-me/core";
import { agentOrigin, captureIdentityLease, IdentityBoundaryError, ownedFetch } from "../lib/identity";
import { readRuntimeConnection } from "../lib/runtime-connection";

const Id=z.string().regex(/^mp_[a-f0-9]{32}$/);
const Profile=z.object({id:Id,provider:LlmConfigSchema.shape.provider,baseUrl:z.string().url(),model:z.string(),hasKey:z.boolean(),updatedAt:z.string(),encryptionBackend:z.string(),revision:z.string().regex(/^[a-f0-9]{64}$/).optional(),nativeTargets:z.array(z.object({id:z.enum(["codex","opencode","gemini-cli","claude-code"]),endpoint:z.string().url()}).strict()).optional()}).strict();
export type ModelProfile=z.infer<typeof Profile>;
const AccountDefault=z.object({profileId:Id.nullable(),revision:z.number().int().nonnegative(),status:z.enum(["unset","ready","unavailable"])}).strict().superRefine((value,ctx)=>{
  if((value.status==="unset")!==(value.profileId===null))ctx.addIssue({code:"custom",message:"Invalid default connection status"});
});
export type AccountModelDefault=z.infer<typeof AccountDefault>;
export function canSetAccountModelDefault(profile:ModelProfile){
  return profile.hasKey&&["openai-compatible","gemini"].includes(profile.provider)&&Boolean(profile.nativeTargets?.length);
}
export function readAccountModelDefault(signal?:AbortSignal){
  return request("GET","/default",z.object({accountDefault:AccountDefault}),undefined,signal).then(result=>result.accountDefault);
}
export function setAccountModelDefault(profileId:string|null,expectedRevision:number,signal?:AbortSignal){
  return request("POST","/default",z.object({accountDefault:AccountDefault}),{profileId:profileId===null?null:Id.parse(profileId),expectedRevision:z.number().int().nonnegative().parse(expectedRevision)},signal).then(result=>result.accountDefault);
}
async function request<T extends z.ZodTypeAny>(method:"GET"|"POST",suffix:string,schema:T,body?:unknown,signal?:AbortSignal):Promise<z.output<T>>{
  const lease=captureIdentityLease();
  if(!lease.ownerId)throw new IdentityBoundaryError();
  const response=await ownedFetch(agentOrigin()+"/api/v1/agent/model-profiles"+suffix,{
    method,headers:{"Content-Type":"application/json",Authorization:"Bearer "+(readRuntimeConnection()?.agentToken??"better-me-agent-token")},
    ...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.any([lease.signal,AbortSignal.timeout(20000),...(signal?[signal]:[])]),
  });
  const payload:unknown=await response.json().catch(()=>undefined);lease.assert();
  if(response.status===409&&(payload as {error?:unknown}|null)?.error==="model_default_revision_conflict")throw new Error("另一客户端已修改账号默认连接，请刷新后再选择。");
  if(!response.ok)throw new Error((payload as {error?:unknown}|null)?.error==="model_profile_key_required"?"已保存的密钥不会被空值覆盖；请先载入已有连接。":response.status===503?"系统安全凭据库不可用，未保存明文 Key。":response.status===403?"当前账号或运行环境不支持安全模型凭据。":"模型凭据操作失败，请检查配置与 Agent 服务。");
  const parsed=z.object({ownerId:z.string(),data:z.unknown()}).safeParse({ownerId:(payload as {ownerId?:unknown}|null)?.ownerId,data:payload});
  if(!parsed.success||parsed.data.ownerId!==lease.ownerId)throw new IdentityBoundaryError();
  return schema.parse(payload);
}
export function listModelProfiles(signal?:AbortSignal){
  return request("GET","",z.object({available:z.boolean(),profiles:z.array(Profile)}),undefined,signal);
}
export function saveModelProfile(config:LlmConfig){
  return request("POST","",z.object({profile:Profile}),config).then(result=>result.profile);
}
export function migrateModelProfile(config:LlmConfig){
  return request("POST","/migrate",z.object({profile:Profile}),config).then(result=>result.profile);
}
export function resolveModelProfile(id:string,signal?:AbortSignal){
  return request("POST","/resolve",z.object({config:LlmConfigSchema}),{id:Id.parse(id)},signal).then(result=>result.config);
}
