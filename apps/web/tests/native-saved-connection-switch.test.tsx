import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import type { NativeAccountProfile } from "@better-me/agent-contracts";
import type { NativeApiKeyAuthorizationInput } from "../src/services/native-accounts-client";

// Owner-scoped synthetic picker: no credential values, no network, no slot creation.
test("an authorized native slot can explicitly switch saved connection without creating another slot", async () => {
  const dom = new Window({url:"http://localhost:5173"});
  const React = await import("react");
  const originals = new Map<string,PropertyDescriptor|undefined>();
  const ownerId="aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa", id="mp_"+"a".repeat(32), revision="b".repeat(64);
  let requests=0;
  for(const [key,value] of Object.entries({window:dom,document:dom.document,navigator:dom.navigator,localStorage:dom.localStorage,HTMLElement:dom.HTMLElement,HTMLInputElement:dom.HTMLInputElement,Element:dom.Element,Node:dom.Node,React,IS_REACT_ACT_ENVIRONMENT:true,fetch:async(url:RequestInfo|URL,init?:RequestInit)=>{
    requests++; assert.match(String(url),/\/api\/v1\/agent\/model-profiles$/); assert.equal(init?.method,"GET"); assert.equal(new Headers(init?.headers).get("X-BetterMe-Owner"),ownerId);
    return Response.json({ownerId,available:true,profiles:[{id,revision,provider:"openai-compatible",baseUrl:"https://api.openai.com/v1",model:"synthetic-sol",hasKey:true,updatedAt:"2026-12-25",encryptionBackend:"fixture",nativeTargets:[{id:"claude-code",endpoint:"https://api.openai.com/v1"}]}]});
  }})){originals.set(key,Object.getOwnPropertyDescriptor(globalThis,key));Object.defineProperty(globalThis,key,{configurable:true,writable:true,value});}
  const {activatePrincipal}=await import("../src/lib/identity");
  const {createRoot}=await import("react-dom/client");
  const {NativeCliAccountAuthDeck}=await import("../src/components/composer/NativeCliAccountAuthDeck");
  activatePrincipal({id:ownerId,username:"fixture",displayName:"Fixture"});
  const container=dom.document.createElement("main");dom.document.body.append(container);const root=createRoot(container as unknown as Element);
  const slot:NativeAccountProfile={id:"default",providerId:"claude-code",label:"Default",isDefault:true,authorized:true,authorizationMode:"api-key",status:"ready",model:"deepseek-v4-pro",createdAt:"2026-12-25"};
  const saved:NativeApiKeyAuthorizationInput[]=[];let created=0;
  const noop=()=>{};const asyncNoop=async()=>{};const flush=async(fn:()=>void=noop)=>React.act(async()=>{fn();await new Promise(resolve=>setTimeout(resolve,0));});
  const button=(label:string)=>{const value=Array.from(container.querySelectorAll("button")).find(b=>b.textContent?.includes(label));assert.ok(value,label);return value;};
  function Fixture(){const [show,setShow]=React.useState<string|null>(null);return React.createElement(NativeCliAccountAuthDeck,{providerId:"claude-code",activeNativeProviderState:{providerId:"claude-code",installed:true,supported:true,activeProfileId:"default",profiles:[slot]},activeNativeSlot:slot,nativeLoading:false,nativeError:"",nativeLoginByProvider:{},addingAccountFor:null,newAccountLabel:"",claudeCodeInput:"",showApiKeyFallbackFor:show,apiKeyDraft:"",busy:false,t:(_zh:string,en:string)=>en,onSetAddingAccountFor:noop,onSetNewAccountLabel:noop,onSetClaudeCodeInput:noop,onSetShowApiKeyFallbackFor:setShow,onSetApiKeyDraft:noop,onRefreshNativeProviders:noop,onSelectNativeProfile:asyncNoop,onCreateNativeProfile:async()=>{created++;},onDeleteNativeProfile:asyncNoop,onStartNativeLogin:asyncNoop,onSubmitClaudeAuthCode:asyncNoop,onCancelNativeLogin:asyncNoop,onAuthorizeNativeApiKey:async(provider,input)=>{assert.equal(provider,"claude-code");saved.push(input);},onOpenExternalUrl:noop});}
  try{
    await flush(()=>root.render(React.createElement(Fixture)));assert.equal(requests,0);assert.equal(saved.length,0);
    await flush(()=>button("Switch saved model connection").click());assert.equal(requests,1);
    const select=container.querySelector("select");assert.ok(select);await flush(()=>{select.value=id;select.dispatchEvent(new dom.Event("change",{bubbles:true}));});
    assert.equal(button("Confirm model connection switch").disabled,true);assert.equal(saved.length,0);
    const consent=container.querySelector('input[type="checkbox"]');assert.ok(consent);await flush(()=>consent.click());
    assert.equal(button("Confirm model connection switch").disabled,false);await flush(()=>button("Confirm model connection switch").click());
    assert.deepEqual(saved,[{profileId:"default",modelProfileId:id,expectedRevision:revision}]);assert.equal(created,0);assert.equal(container.querySelector("select"),null);
  }finally{await React.act(async()=>root.unmount());activatePrincipal(undefined);dom.happyDOM.abort();for(const [key,value] of originals){if(value)Object.defineProperty(globalThis,key,value);else Reflect.deleteProperty(globalThis,key);}}
});
