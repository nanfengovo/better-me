import type http from "node:http";
import { z } from "zod";
import { ModelProfileError, ModelProfileIdSchema, type ModelProfileVault } from "./vault.js";
import type { NativeLease } from "../native-tools/service.js";

export function createModelProfilesHandler(deps:{ownerId:string; vault:ModelProfileVault; local:boolean; readBody:(req:http.IncomingMessage)=>Promise<unknown>;sendJson:(res:http.ServerResponse,status:number,payload:unknown)=>void}){
  const prefix="/api/v1/agent/model-profiles";
  return async(req:http.IncomingMessage,res:http.ServerResponse,pathname:string,lease:NativeLease)=>{
    if(pathname!==prefix&&pathname!==prefix+"/resolve"&&pathname!==prefix+"/migrate"&&pathname!==prefix+"/default")return false;
    res.setHeader("Cache-Control","no-store");
    const assertOwner=async()=>{if(!await lease.valid())throw new ModelProfileError("identity_changed",403);};
    try{
      if(!deps.local)throw new ModelProfileError("model_profiles_local_only",403);
      await assertOwner();
      let result:unknown;
      if(pathname===prefix&&req.method==="GET")result=await deps.vault.list();
      else if(pathname===prefix+"/default"&&req.method==="GET")result={accountDefault:await deps.vault.accountDefault()};
      else if(pathname===prefix+"/default"&&req.method==="POST"){
        const body=await deps.readBody(req);await assertOwner();
        result={accountDefault:await deps.vault.setAccountDefault(body,()=>lease.valid())};
      }
      else if((pathname===prefix||pathname===prefix+"/migrate")&&req.method==="POST"){
        const body=await deps.readBody(req);await assertOwner();
        result={profile:await deps.vault.save(body,{migration:pathname.endsWith("/migrate"),authorized:()=>lease.valid()})};
      } else if(pathname===prefix+"/resolve"&&req.method==="POST"){
        const {id}=z.object({id:ModelProfileIdSchema}).strict().parse(await deps.readBody(req));await assertOwner();
        result={config:await deps.vault.resolve(id)};
      } else throw new ModelProfileError("method_not_allowed",405);
      await assertOwner();
      deps.sendJson(res,200,{ownerId:deps.ownerId,...(result as object)});
    }catch(error){
      // Never serialize schema details, raw payload, exception messages or credentials.
      const status=error instanceof ModelProfileError?error.status:error instanceof z.ZodError?400:503;
      const code=error instanceof ModelProfileError?error.code:error instanceof z.ZodError?"invalid_model_profile":"model_profile_unavailable";
      deps.sendJson(res,status,{error:code});
    }
    return true;
  };
}
