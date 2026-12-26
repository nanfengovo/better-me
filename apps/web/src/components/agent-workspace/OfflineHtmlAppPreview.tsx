/** @jsxRuntime automatic */
import {useMemo,useRef,useSyncExternalStore} from "react";
import {
  OfflineHtmlAppPreviewBlockSchema,
  serializeOfflineHtmlStaticPreview,
  type OfflineHtmlAppPreviewBlock,
} from "@better-me/agent-contracts";
import {captureIdentityLease,currentPrincipal,identityGenerationSnapshot,subscribeIdentityChange} from "../../lib/identity";

type AppArtifact=OfflineHtmlAppPreviewBlock["artifact"];
const authorityKeys=["ownerId","taskId","turn","attemptId","artifactId","revision","codeHash","previewHash"] as const;

/** This must be constructed by the authenticated task/receipt consumer, NOT
 * copied from an untrusted model block. Until such a consumer admits an exact
 * source-free task, the preview remains disabled. */
export type OfflineHtmlAppPreviewAuthority=Pick<AppArtifact,(typeof authorityKeys)[number]>&{
  scopeKey:string;
  sourceFree:boolean;
};

type PreviewProps={block:unknown;authority:OfflineHtmlAppPreviewAuthority;active:boolean};
const permissions="camera 'none'; microphone 'none'; geolocation 'none'; payment 'none'; clipboard-read 'none'; clipboard-write 'none'; display-capture 'none'; fullscreen 'none'; usb 'none'; serial 'none'; hid 'none'; publickey-credentials-get 'none'; web-share 'none'";

function bindingKey(authority:OfflineHtmlAppPreviewAuthority){
  return JSON.stringify([...authorityKeys.map(key=>authority[key]),authority.scopeKey]);
}

/** The browser accepts only the distinct public projection contract. A
 * private Host block (including any raw HTML field) is rejected; only the
 * bounded typed tree may produce a static document and fixed deny-all CSP. */
function admitStaticPreview(block:unknown,authority:OfflineHtmlAppPreviewAuthority){
  if(authority.sourceFree!==true||typeof authority.scopeKey!=="string"||!authority.scopeKey||authority.scopeKey.length>512)return null;
  const parsed=OfflineHtmlAppPreviewBlockSchema.safeParse(block);
  if(!parsed.success)return null;
  const {artifact,receipt}=parsed.data;
  if(authorityKeys.some(key=>authority[key]!==artifact[key]||authority[key]!==receipt[key])||
     receipt.preview!=="static_admitted"||receipt.status!=="static_checked"||receipt.execution!=="blocked_pending_isolation")return null;
  // The strict public block schema recomputes previewHash over every public
  // field (including sourceHash and private codeHash). Both receipt hashes
  // must also equal independent authority; no private source was transferred.
  try{
    return {document:serializeOfflineHtmlStaticPreview(artifact.staticPreview),title:artifact.title};
  }catch{return null;}
}

function UnavailablePreview(){return <p className="bm-offline-html-preview-status" role="status">开放微应用未获得当前会话的静态预览许可。</p>;}

/** The production render path stays disabled. This explicit dev-only switch
 * permits only the static admitted representation, never the active bundle.
 * Existing reviewed built-in apps are not routed through this component. */
export function OfflineHtmlAppPreview(props:PreviewProps){
  const devEnabled=import.meta.env?.DEV===true&&typeof window!=="undefined"&&new URLSearchParams(window.location.search).get("offlineHtmlPreview")==="static";
  return <OfflineHtmlAppPreviewSurface {...props} devEnabled={devEnabled}/>;
}

/** Internal surface exported for deterministic identity/admission tests. */
export function OfflineHtmlAppPreviewSurface({block,authority,active,devEnabled}:PreviewProps&{devEnabled:boolean}){
  const epoch=useSyncExternalStore(subscribeIdentityChange,identityGenerationSnapshot,identityGenerationSnapshot);
  const boundEpoch=useRef(epoch).current;
  const initialLease=useRef(captureIdentityLease()).current;
  const bound=useRef(bindingKey(authority)).current;
  const identityCurrent=epoch===boundEpoch&&!initialLease.signal.aborted&&initialLease.ownerId===authority.ownerId&&currentPrincipal()?.id===authority.ownerId;
  const revoked=useRef(false);
  // Revocation is terminal for this mounted surface. Going back to a stale
  // route/authority value cannot implicitly re-grant an old artifact.
  if(!devEnabled||!active||!identityCurrent||authority.sourceFree!==true||bound!==bindingKey(authority))revoked.current=true;
  const authorized=!revoked.current;
  const admitted=useMemo(()=>authorized?admitStaticPreview(block,authority):null,[authorized,block,authority]);
  if(!admitted)return <UnavailablePreview/>;
  return <section data-offline-html-preview="static-admitted" data-offline-html-execution="blocked-pending-isolation"
    style={{display:"grid",gap:8,minWidth:0}}>
    <div style={{display:"flex",gap:8,alignItems:"baseline",justifyContent:"space-between",flexWrap:"wrap"}}>
      <strong style={{fontSize:13}}>{admitted.title}</strong>
      <span style={{fontSize:11,color:"var(--ui-text-secondary,#646464)"}}>静态预览</span>
    </div>
    <iframe key={bound} title={`静态预览 · ${admitted.title}`} data-testid="offline-html-static-preview"
      sandbox="" allow={permissions} referrerPolicy="no-referrer" srcDoc={admitted.document}
      style={{width:"100%",height:"clamp(180px, 52vh, 480px)",border:"1px solid var(--ui-border,#ddd)",borderRadius:8,display:"block",minWidth:0}}/>
    <p className="bm-offline-html-preview-status" style={{fontSize:11,color:"var(--ui-text-secondary,#646464)",margin:0}}>
      仅展示已验证的静态内容。未运行模型脚本，未连接工具；动态交互仍需完成独立浏览器的网络和资源隔离验收。
    </p>
  </section>;
}
