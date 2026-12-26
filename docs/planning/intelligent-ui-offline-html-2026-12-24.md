# Intelligent UI L2：离线 HTML 微应用的静态准入首片

2026-12-24。不是自由脚本执行器，也不是 Gemini 页面或某领域模板的复刻。L1/A2UI 和 L1.5/QuickJS 不变；现有 reviewed-builtin-v2 固定内置微应用的 hash/registry/sandbox build 和权限边界不变。MCP Apps 仍是独立的未来受权连接路径。

## 实际实现

- `packages/agent-contracts/src/offline-html-app.ts`：版本 `offline-html-app-v1`。Model draft 仅 kind/version/title/html，一个有界文档（48KiB）；模型不能签 scope、权限、receipt、preview。私有 artifact 绑定 Host 赋予的 owner/task/turn/attempt/revision/artifactId、原文和完整静态投影，SHA256 digest；receipt 的 `status:static_checked`、`preview:static_admitted` 和 **`execution:blocked_pending_isolation`** 非常不同。
- `apps/agent-host/src/sandbox/offline-html-admission.ts`：复用已直接依赖的成熟 Saxes XML parser，要求 well-formed HTML/XHTML 结构、严格标签/属性/命名空间；仅 plain html doctype 禁 DTD、处理指令、外部资源、meta refresh、iframe、object、href/src、事件属性、任意 SVG 外部链接/foreignObject。有限节点、层级、文本、canvas/SVG和CSS尺寸。脚本只作为私有封存源，完全不执行/编译，也不进入静态树；不得声称其动态语义安全、正确或性能可测。
- 样式预览是受限 CSS 小语法（单标签、单类、单 id 和逗号；安全 property/value grammar、基本 specificity；inline declarations 优先），拒绝超出范围的复杂 selectors、@规则、转义、动态 CSS、URL 及导入；不是宣称完整 CSS 安全 parser。原 stylesheet 不可透传，只保留可核对的有限声明值。SVG允许基础无链接绘图，Canvas仅静态边框/空画布，控件禁用；无真实动态交互，不虚报动画或执行通过。
- 公共投影 `OfflineHtmlAppPreviewBlockSchema` 与私有 `OfflineHtmlAppBlockSchema` 完全分开；Host `createOfflineHtmlAppPreview(privateBlock, {expectedScope, assertCurrent})` 下发时移除原 HTML/CSS/JS，保留 typed safe tree、sourceHash、私有 codeHash、公有 previewHash 和 exact scope。Hash 不是权限签名，前端仍须核对来自可信 Host 的身份/lease/attempt/revision、当前已登录账号与显式 dev opt-in。
- `serializeOfflineHtmlStaticPreview` 独立再次验证公共投影树（所有标签、属性、样式、节点引用、尺寸/资源预算），从可信 serializer 生成独立 doc，注入严格 CSP（default-src none, script-src none, 无网络/外部资源），前端仅允许 `sandbox=""`（无任何 allow 权限）、无 postMessage/桥接。原文从未作为 iframe srcDoc。此轮尚无实际浏览器执行/渲染安全验证。

## 受限作者示例（示意语法，非产品模板)

```xml
<!DOCTYPE html>
<html lang="en">
<head>
  <style>
    .surface { padding: 12px; background-color: #ffffff; }
    h1 { color: #225588; }
  </style>
</head>
<body>
  <section class="surface">
    <h1>Independent experiment</h1>
    <svg viewBox="0 0 100 100"><circle cx="30" cy="40" r="8" fill="#00aa77"/></svg>
    <button>Advance</button>
  </section>
  <script><![CDATA[
    // Any classic script here is private source only; never activated.
  ]]></script>
</body>
</html>
```

XHTML 要成对闭合，void tag 例如 input/br/meta 必须 `/>`；脚本中 <、& 等使用 CDATA（或 XML 转义）。CSS只允许明确已实现的受限语法，不等同任意 HTML/CSS/JS 格式。静态预览可能远不及动态最终画面的表达力。这是有意独立的首片，不应强制所有任务迁移，更不能将复杂 CSS 拒绝/模型失败误判为运行时 bug。

## Host 接入约定（尚未接正常对话路由）

```ts
const sealed = admitOfflineHtmlAppForTask(modelDraft, originalTask, {
  localDevOptIn: trustedLocalDevFlag,
  attemptId: exactCurrentAttempt,
  blockIndex,
  assertCurrent: assertLiveHostLease
});
const publicPreview = createOfflineHtmlAppPreview(sealed, {
  expectedScope: exactHostReadScope, assertCurrent: assertLiveHostLease
});
// Return only publicPreview from an independently authorized owner/task/
// attempt/revision read. Do NOT log sealed.html or expose sealed in AG-UI.
```

admitOfflineHtmlAppForTask 使用 original running free_chat task 的真实元数据及现有 isExplicitSourceFreeReply（不是投影后删掉敏感信息的副本），拒绝外部来源/私有上下文、终态任务或未 opt-in。低层 `admitOfflineHtmlApp` 接收 trusted authority，仅供 Host 内部与定向测试；不可把任意外界 JSON 当 trusted authority。caller 必须绑定读权限和任务/attempt/revision，授权丢失即停止。没有公开运行 route 或默认 prompt 展开，未接 ReplyDocument 全路径；可与前端独立 preview receiver 对接后再跑合成与真实模型（后者必须已授权）。

## 执行型 HTML 尚缺的真正安全条件

普通 opaque iframe 和 CSP 无法充分证明任意 JS 不会通过 iframe 自导航、WebRTC 或其他浏览器能力外连，也不保证独立进程 CPU、内存预算和可中止性。静态代码分析不能判定任意 JS 的所有动态行为。因此 **不能** 将静态 receipt 提升为 executable proof；未具备独立浏览器/OS 网络隔离、专用无cookie profile、资源/CPU/内存硬预算及可终止进程、无文件/环境变量/IPC/网络/密钥/Host bridge、真实恶意反例验收前保持 blocked。另一条路线是 QuickJS 纯逻辑 + 有界 Canvas/SVG/DOM 指令协议，只授权可验证的本地行为，复用已有运行时证明，而不是将任意模型代码交给宿主浏览器。

后续实际验证：恶意 doc / 导航、资源URL/CSS、伪造消息/错误来源、旧 task/attempt/owner、跨 revision/reconnect、挂起/内存/终止、控制台、Web/Electron exact candidate。动态模型输出及视觉/交互质量要用相同原题与独立 holdout 的真实模型对照，不能以本次静态预览或单元测试宣称达到 Gemini。

## 本轮验证状态

8/8定向 Host/共享 schema 测试首轮通过：两个非专用领域、静态 CSS 与 SVG、拒外部资源/CSS/属性/命名空间/DTD/超限；恶意 JS 即使在封存原文中也不进入 serializer；未授权/终态/外部资料/迟到 attempt 和 source/receipt/hash 篡改拒绝；公开 projection 无 html/任意脚本，不下发私有源。共享 contract strict tsc 与定向 lint 通过。Host定向 tsc 在384MiB内存上限下 OOM 停止（未提高上限，非类型正确性证明），待足够资源重跑。未启动浏览器、未调用商业模型、未改实际数据/重启服务/推送。

## 第二片：仅运行中的独立静态 GET（真实合成任务/HTTP复验通过）

不扩大普通聊天模型 protocol/prompt/ReplyDocument JSON，也不让普通 prose、provider tool、user code fence、AG-UI observation 自动进入 HTML 作者路径。专用 Host adapter 从真实运行、原始 source-free free_chat task 构造内部 Symbol 品牌的 mode：

```ts
const mode = createOfflineHtmlAuthorMode(originalRunningTask, {
  localDevOptIn: trustedLocalDevOptIn,
  runtimeCapability: "dedicated-static-preview"
});
if (!mode) return;
const recorder = executionStreams.beginTurn(task.id, {
  previewLease: authenticatedLocalSessionLease,
  offlineHtmlAuthor: mode
});
// 完整专有模型 JSON wire（不是普通回复流，Host限定 96KiB 在 JSON.parse 前）
await recorder.admitOfflineHtmlDraft(completePrivateAuthorWire);
```

Hub 启用需独立 Host process 配置：local filesystem host surface + 明确 dev surface + `BETTERME_OFFLINE_HTML_AUTHOR_DEV=1`，且 owner 与实际 task 匹配；服务端其他 runtime/普通商业模型目前无此 callback opt-in。每 attempt 一稿、48KiB HTML、同 owner 最多8个 live candidate、30秒TTL；任何失败不自动重试。只在内存中保存 public projection 和身份，私有原文在静态校验函数返回后不持久化、不进入聊天 reply、tool observation、公开 SSE 或 durable journal。终态、provider finish/error、切 attempt、会话撤权、TTL 立即废弃；不存在历史自动复活。这个首片不是正式回复 block，后续需另一个 explicit final manifest 与完整 durable safe public projection 路径才能保留历史。不能把当前原始 HTML 存入消息 history 或把真实 provider 普通 text delta 透传到该 callback。

两阶段 GET `/api/v1/agent/tasks/{taskId}/offline-html-preview?turn=N&revision=N`：

1. 前端仅开发 opt-in、已登录、当前真实 running task、exact owner/turn/rev/scope/latest request context 下读取。一阶段只返回 `{identity}`（ownerId, taskId, turn, revision, attemptId, artifactId, codeHash, previewHash, scopeKey, sourceFree:true, expiresAt=epoch ms）。
2. 用完全相同任务和四个附加字段 `attemptId,artifactId,codeHash,previewHash` 再读取一次，返回 `{block,authority}`；缺部分字段、重复 query keys、错 hash 等拒绝。各次都检查原始 task source-free + running + owner/rootScope/rev，独立重新读取 Host current task、请求 lease 和 provider origin lease，重验同 attempt/hash，短TTL、无持久化权限；响应 Cache-Control no-store + nosniff。
3. Vite 默认不 stamp，只有进程明确 flag + 原始同源 loopback Host、同 loopback peer、exact GET route、无 forwarded、同源 Origin或缺 Origin但 Sec-Fetch-Site=same-origin 才设置受控 dev stamp；先移除任意传入伪造 stamp。Host 另外要求 local/dev config、loopback peer、可信 proxy stamp、同 authenticated session；header 本身不是身份凭证。外网/转发/生产模式不启用。当前未实际启动 Vite，测试覆盖 origin normalizer 的独立逻辑和 Host 实际 loopback handler。

源码：`apps/agent-host/src/tasks/offline-html-author-attempt.ts`、`execution-stream.ts`、`http.ts`、`host/owner-container.ts`、`apps/web/server/offline-html-dev-origin.ts`（Vite仅最小调用）；公开 schema `OfflineHtmlPreviewReadIdentitySchema` / `DiscoverySchema` / `ReadResponseSchema` / `ReadKeySchema`。新增 `apps/agent-host/tests/offline-html-preview-route.test.ts` 实际 Node HTTP loopback + real kernel running task + 专用 synthetic author callback（fixture 提供隔离 synthetic auth leases，非完整生产 identity 服务），draft 源不暴露、两阶段、TTL、会话/错版本、终态、超限/未授权 brand/禁用 hub/撤销/旧 attempt；`apps/web/tests/offline-html-dev-origin.test.ts` 检查原始本机同源与伪造/forwarded拒绝。
实际结果（16:30 后串行 384MiB）：Host合并 **26/26**（静态admission8、L2专用adapter/真实HTTP2、旧BMUI5、旧ProgramUI route11）；Vite origin **1/1**，改动文件定向ESLint退出0。在真实 kernel running task 中实测启动 revision=2，预算/模型用量持久化把同一轮的当前 revision 推进至3；此前错误将二者等同而阻塞合法预览。现 prepareTurn 在原始任务上建立稳定 owner/turn/rootScope，内部 mode 必须匹配 generation、stable scope，当前 revision 不低于开始；GET 严格检查最新真实 task revision、同会话及已认证 exact attempt/hash。真实测试有效读回、旧start revision拒绝、旧attempt/不同turn拒绝、终态/TTL/无原始脚本及0工具均通过。真实 HTTP 服务是实际 Node loopback route，identity lease 为隔离 fixture；未启动生产身份服务或 Vite/browser。无真实商业 provider/真实浏览器/完整身份端到端/生产构建验收。


### P1 publication fence + volatile readiness (2026-12-24)

The final GET request lease can yield after the exact projection was cloned. The Host now synchronously fences the same current attempt, exact revision/hash, origin session and TTL *after* that last await. It serializes the bounded public result and directly sends an uncompressed response without deferring publication to the generic asynchronous compression helper. Terminal events synchronously clear L2 authority; retry, provider completion/error, session invalidation and expiry revoke it.

Only the dedicated admission emits `offline_html_preview` execution-stream metadata: `ready` with the independently validated identity for the matching origin session; `revoked` without identity. Other sessions see redacted metadata solely for cursor continuity. The event contains no static tree, raw HTML or script. Generic event producers cannot publish it; it is excluded from the durable execution journal and the public AG-UI reply projection. Revocation strips older ready identities before replay. The frontend must discard readiness when its current authenticated stream disconnects, changes scope or finishes; this does not mean all local processes are cryptographically unable to spoof the development proxy stamp. No production runtime or real provider is enabled by this contract.

Verification: 29/29 focused Host tests (static admission, real loopback route, BMUI, ProgramUI, execution journal), then 2/2 route tests with the actual SQLite journal assertion, focused ESLint and diff check all passed. The route fixture suspended the last request lease after the exact read and separately triggered retry, TTL expiry, and a genuinely completed synthetic kernel task; every delayed request returned 404. Same-origin-session real execution SSE returned the exact readiness identity; another authenticated synthetic session received no identity. The journal restored zero readiness events. These are isolated real HTTP/kernel tests using synthetic provider and identity leases, not production/browser/provider acceptance.
