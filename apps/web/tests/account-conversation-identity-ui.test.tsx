/** @jsxRuntime automatic */
import assert from "node:assert/strict";
import test from "node:test";
import {registerHooks} from "node:module";
import {Window} from "happy-dom";
registerHooks({load(url,context,next){return url.endsWith(".css")?{format:"module",source:"",shortCircuit:true}:next(url,context);}});
const dom=new Window({url:"https://account-conversation-race.invalid"});
for(const key of ["window","document","navigator","localStorage","sessionStorage","HTMLElement","HTMLTextAreaElement","HTMLButtonElement","HTMLInputElement","Element","Node","Event","CustomEvent","KeyboardEvent","MouseEvent","MutationObserver","requestAnimationFrame","cancelAnimationFrame","getComputedStyle"] as const)Object.defineProperty(globalThis,key,{value:(dom as unknown as Record<string,unknown>)[key],configurable:true,writable:true});
Object.defineProperty(globalThis,"IS_REACT_ACT_ENVIRONMENT",{value:true,configurable:true,writable:true});
const React=await import("react");Object.defineProperty(globalThis,"React",{value:React,configurable:true,writable:true});
const {createRoot}=await import("react-dom/client");
const {activatePrincipal}=await import("../src/lib/identity");
const {useAccountConversationDirectory}=await import("../src/components/agent-workspace/useAccountConversationDirectory");
const {AgentCompanion}=await import("../src/components/AgentCompanion");
const {BetterMeAgentProvider}=await import("../src/lib/betterme-agent/react");
const {createMemoryAgentRepository}=await import("../src/lib/betterme-agent/storage");
const {UiPreferencesProvider}=await import("../src/lib/ui-preferences");
const {AgentSidebarProvider,useAgentSidebar}=await import("../src/components/AgentSidebar");
const alice={id:"11111111-1111-4111-8111-111111111111",username:"fixture-a",displayName:"A"};
const bob={id:"22222222-2222-4222-8222-222222222222",username:"fixture-b",displayName:"B"};
const at="2026-12-24T01:00:00Z";
function page(owner:string,summary:boolean){
 const isA=owner===alice.id,title=isA?"A-private-title":"B-title";
 return {ownerId:owner,revision:1,viewRevision:"revision:"+owner,summaryOnly:summary,total:1,nextOffset:null,deletedIds:[],threads:[{id:isA?"legacy-a":"legacy-b",scopeTag:"companion",title,updatedAt:at,source:"legacy",restricted:false,messageCount:2,truncatedMessages:false,contentHash:"a".repeat(64),messages:summary?[]:[{id:"u",role:"user",content:isA?"A-private-user-body":"B-user-body"},{id:"r",role:"assistant",content:isA?"A-private-reply-body":"B-reply-body"}],inputMessage:"",pendingReferences:[],pendingAttachments:[]}]};
}
const originalFetch=globalThis.fetch;
async function flush(action?:()=>void){await React.act(async()=>{action?.();await Promise.resolve();await new Promise(resolve=>setTimeout(resolve,15));});}
function ownerAndSummary(input:RequestInfo|URL,init?:RequestInit){const url=new URL(String(input));return {url,owner:new Headers(init?.headers).get("X-BetterMe-Owner")??"",summary:url.searchParams.get("summary")==="1"};}
test("same mounted directory hook ignores late valid A headers after auth generation changes to B",async()=>{
 const node=document.createElement("div");document.body.append(node);const root=createRoot(node);
 let releaseA:((response:Response)=>void)|undefined;let oldSignal:AbortSignal|undefined;
 const writes:string[]=[];
 globalThis.fetch=async(input,init)=>{const {owner,summary}=ownerAndSummary(input,init);if(init?.method!=="GET")writes.push(String(init?.method));if(owner===alice.id){oldSignal=init?.signal??undefined;return new Promise(resolve=>{releaseA=resolve;});}return Response.json(page(owner,summary));};
 function Directory(){const state=useAccountConversationDirectory("fixture","fixture",true);return <div>{state.directory?.threads.map(thread=>thread.title).join(",")??"pending"}</div>;}
 try{
  await flush(()=>{activatePrincipal(alice);root.render(<Directory/>);});assert.ok(releaseA);assert.equal(node.textContent,"pending");
  await flush(()=>activatePrincipal(bob));assert.equal(node.textContent,"B-title");assert.equal(oldSignal?.aborted,true);
  await flush(()=>releaseA!(Response.json(page(alice.id,true))));
  assert.equal(node.textContent,"B-title");assert.doesNotMatch(node.textContent??"",/A-private/);assert.deepEqual(writes,[]);
 }finally{await flush(()=>root.unmount());node.remove();globalThis.fetch=originalFetch;activatePrincipal(undefined);dom.localStorage.clear();}
});
test("same browser companion selection/detail cannot display delayed A contents after switching to B",async()=>{
 const node=document.createElement("div");document.body.append(node);const root=createRoot(node);
 let releaseDetail:((response:Response)=>void)|undefined;let oldSignal:AbortSignal|undefined;const writes:string[]=[];
 let sends=0;
 globalThis.fetch=async(input,init)=>{const {url,owner,summary}=ownerAndSummary(input,init);
  if(url.pathname.endsWith("/conversations")){
   assert.equal(init?.method,"GET");
   if(owner===alice.id&&!summary){oldSignal=init?.signal??undefined;return new Promise(resolve=>{releaseDetail=resolve;});}
   return Response.json(page(owner,summary));
  }
  if(init?.method==="POST")writes.push(url.pathname);
  if(url.pathname.endsWith("/routing"))return Response.json({policy:{revision:0,mode:"legacy",preferred:"fixture",backups:[],allowApiBackups:false}});
  return Response.json({runtimes:[]});
 };
 const repositories=new Map([[alice.id,createMemoryAgentRepository()],[bob.id,createMemoryAgentRepository()]]);
 function OpenCompanion(){const sidebar=useAgentSidebar();const show=sidebar?.show;React.useEffect(()=>show?.("conversation","companion"),[show]);return null;}
 const render=(owner:typeof alice)=>root.render(<UiPreferencesProvider><BetterMeAgentProvider key={owner.id} workspaceKey="fixture" repository={repositories.get(owner.id)} deferInitialRouting><AgentSidebarProvider><OpenCompanion/><AgentCompanion workspaceKey="fixture" llmConfig={{provider:"ollama",baseUrl:"http://127.0.0.1:11434/v1",apiKey:"fixture-key",model:"fixture",temperature:0}} resume={null} onOpenWorkspace={()=>{}} onOpenAiConfig={()=>{}} sendChat={async()=>{sends++;throw Error("Unexpected model request");}}/></AgentSidebarProvider></BetterMeAgentProvider></UiPreferencesProvider>);
 const history=()=>node.querySelector<HTMLButtonElement>('[data-testid="agent-companion-thread-history"]')!;
 const row=(id:string)=>node.querySelector<HTMLButtonElement>(`[data-testid="thread-history-item-${id}"]`)!;
 try{
  await flush(()=>{activatePrincipal(alice);render(alice);});await flush();
  assert.ok(history());await flush(()=>history().click());await flush();
  assert.ok(row("legacy-a"),node.textContent??"");
  await flush(()=>row("legacy-a").click());assert.ok(releaseDetail,"A detail GET is in flight");
  await flush(()=>{activatePrincipal(bob);render(bob);});await flush();
  assert.equal(oldSignal?.aborted,true);
  await flush(()=>releaseDetail!(Response.json(page(alice.id,false))));
  assert.doesNotMatch(node.textContent??"",/A-private/);
  await flush(()=>history().click());await flush();assert.ok(row("legacy-b"));assert.equal(row("legacy-a"),null);
  await flush(()=>row("legacy-b").click());await flush();
  assert.match(node.textContent??"",/B-reply-body/);assert.doesNotMatch(node.textContent??"",/A-private/);
  assert.ok(node.querySelector(".bm-account-conversation-preview"));
  assert.equal(sends,0);assert.deepEqual(writes.filter(path=>/\/conversations$|\/tasks(?:\/|$)/.test(path)),[]);
 }finally{await flush(()=>root.unmount());node.remove();globalThis.fetch=originalFetch;activatePrincipal(undefined);dom.localStorage.clear();}
});

test("after a failed local send, selecting a protected or failed account row opens its matched local original without carrying the draft", async t => {
  const { CompanionRecoverySchema } = await import("../src/lib/advisor-recovery");
  const { defaultFreeChatTaskClient, FreeChatTaskError } = await import("../src/services/free-chat-task-client");
  t.mock.method(defaultFreeChatTaskClient, "reattach", async () => undefined);
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  const scope = "failed-send-history";
  const key = `betterme.owner.v1:${alice.id}:betterme.recovery.v1:companion:${scope}`;
  const local = ["protected", "failed"].map((id, index) => ({
    id, scopeTag: "companion", title: "Same question", updatedAt: at,
    messages: [
      { id: "u-" + id, role: "user", content: "Same question", hostTaskId: "ct_" + String(index + 1).repeat(32) },
      { id: "r-" + id, role: "assistant", content: "Local original " + id },
    ],
    inputMessage: index === 0 ? "" : "Earlier draft", pendingReferences: [], pendingAttachments: [],
  }));
  const remote = local.map(({ id: sessionId, messages }, index) => {
    const taskId = messages[0]!.hostTaskId!;
    return {
      id: `replay:${taskId}:${sessionId}`, scopeTag: "companion", title: "Directory entry", updatedAt: at,
      source: "host", sessionId, taskId, taskIds: [taskId], restricted: index === 0, conflict: false, identityVerified: true,
      status: index === 0 ? "awaiting_answer" : "failed", messageCount: index === 0 ? 0 : 2,
      messages: [], inputMessage: "", pendingReferences: [], pendingAttachments: [],
    };
  });
  // The same session ID with an unrelated Host task must stay a separate,
  // protected, read-only directory entry even with a matching local title.
  const otherId = "ct_" + "9".repeat(32);
  const other = { ...remote[0]!, taskId: otherId, taskIds: [otherId], id: `replay:${otherId}:protected`, conflict: true };
  remote.push(other);
  const draft = "Retry only in the original conversation";
  const state = CompanionRecoverySchema.parse({
    messages: [], draft, references: [], attachments: [], prompt: "", pending: false, activeThreadId: "attempt", threads: local,
  });
  const journal = () => CompanionRecoverySchema.parse(JSON.parse(dom.localStorage.getItem(key)!).value);
  const composer = () => node.querySelector<HTMLTextAreaElement>("textarea[aria-label='发送给 Agent']")!;
  const select = async (id: string) => {
    await flush(() => node.querySelector<HTMLButtonElement>('[data-testid="agent-companion-thread-history"]')!.click());
    const row = node.querySelector<HTMLButtonElement>(`[data-testid="thread-history-item-${id}"]`);
    assert.ok(row);
    await flush(() => row.click());
  };
  let sends = 0;
  let releaseDetail: ((response: Response) => void) | undefined;
  let pendingSignal: AbortSignal | undefined;
  const requests: string[] = [];
  globalThis.fetch = async (input, init) => {
    const { url, summary } = ownerAndSummary(input, init);
    if (url.pathname.endsWith("/conversations")) {
      if (init?.method !== "GET") requests.push(url.pathname);
      const result = page(alice.id, summary);
      if (!summary && url.searchParams.get("offset") === "0") {
        pendingSignal = init?.signal ?? undefined;
        return new Promise<Response>(resolve => { releaseDetail = resolve; });
      }
      if (!summary) requests.push(url.pathname);
      return Response.json({ ...result, total: remote.length + 1, threads: [...result.threads, ...remote] });
    }
    if (url.pathname.includes("/tasks")) requests.push(url.pathname);
    return Response.json({ runtimes: [] });
  };
  function OpenCompanion() {
    const show = useAgentSidebar()?.show;
    React.useEffect(() => show?.("conversation", "companion"), [show]);
    return null;
  }
  try {
    activatePrincipal(alice);
    dom.localStorage.setItem(key, JSON.stringify({ version: 1, value: state }));
    await flush(() => root.render(<UiPreferencesProvider initialPreferences={{ locale: "zh", theme: "light" }}>
      <AgentSidebarProvider>
        <OpenCompanion />
        <AgentCompanion workspaceKey={scope} llmConfig={{ provider: "ollama", baseUrl: "http://127.0.0.1:1/v1", apiKey: "", model: "fixture", temperature: 0 }}
          resume={null} onOpenWorkspace={() => {}} onOpenAiConfig={() => {}}
          sendChat={async () => { sends++; throw new FreeChatTaskError("Fixture Ollama error", "invalid_free_chat_reply"); }} />
      </AgentSidebarProvider>
    </UiPreferencesProvider>));
    await flush();
    await flush(() => node.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')!.click());
    assert.equal(sends, 1);
    assert.equal(composer().value, draft);
    assert.equal(journal().pending, false);
    assert.match(node.textContent ?? "", /账号会话 \(4\)/);
    await select(other.id);
    assert.match(node.querySelector(".bm-account-conversation-preview")?.textContent ?? "", /受保护/);
    assert.equal(journal().activeThreadId, "attempt");
    assert.equal(composer().value, draft);
    await select("protected");
    assert.equal(journal().activeThreadId, "protected");
    assert.match(node.querySelector(".agent-companion-chat-thread")?.textContent ?? "", /Local original protected/);
    assert.equal(composer().value, "");
    assert.equal(journal().threads.find(thread => thread.id === "attempt")?.inputMessage, draft);
    await select("failed");
    assert.equal(journal().activeThreadId, "failed");
    assert.match(node.querySelector(".agent-companion-chat-thread")?.textContent ?? "", /Local original failed/);
    assert.equal(composer().value, "Earlier draft");
    assert.equal(node.querySelector(".bm-account-conversation-preview"), null);
    await select("legacy-a");
    assert.ok(releaseDetail);
    await select("attempt");
    assert.equal(pendingSignal?.aborted, true);
    await flush(() => releaseDetail!(Response.json(page(alice.id, false))));
    assert.equal(node.querySelector(".bm-account-conversation-preview"), null);
    assert.equal(composer().value, draft);
    assert.equal(sends, 1);
    assert.deepEqual(requests, []);
  } finally {
    await flush(() => root.unmount());
    node.remove();
    globalThis.fetch = originalFetch;
    activatePrincipal(undefined);
    dom.localStorage.clear();
  }
});
