# BetterMe 的 A2UI 1.0 任务交互

2026-12-12。这份文档记录 Agent Host、Web 和 Electron 共同实现的任务传输与限制。协议版本依据 [A2UI 1.0 规范](https://github.com/a2ui-project/a2ui/blob/main/specification/v1_0/docs/a2ui_protocol.md)及[项目路线图](https://a2ui.org/roadmap/)。Web 使用官方 `@a2ui/web_core@0.18.0`，在首张卡片出现时才加载。Host 和共享契约没有 DOM 依赖。

## 消息和职责

| 方向 | 消息 | 处理 |
|---|---|---|
| Agent → 渲染端 | `createSurface`、`updateComponents`、`updateDataModel`、`deleteSurface` | 在当前回复中按序应用，维护每个界面的组件图与数据模型，支持先声明父节点再补子节点 |
| Agent → 渲染端 | `callRendererFunction`、`agentFunctionResponse` | SDK 校验调用权限。响应以 `functionCallId` 唤醒原会话的请求 |
| 渲染端 → Agent | `action`、`error`、`rendererFunctionResponse` | 经用户预览、确认后进入原任务的下一轮。动作需匹配原卡片、组件和事件名 |
| 渲染端 → Agent | `callAgentFunction` | 经用户确认后使用只读请求。在原页面回填结果，禁止启动模型、写简历或调度工具 |

支持官方 [Basic Catalog](https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json) 的 18 种组件及 SDK 提供的基础函数。BetterMe 任务目录 `urn:betterme:a2ui:task:1.0` 提供渲染端 `rendererVersion` 和 Agent 端 `taskTurn`，均无参数。版本 0.x、内联或远程自定义目录、外部 A2A/MCP 传输绑定不在此实现的兼容性承诺内。

## 传输

根路径为 `/api/v1/agent/tasks`。沿用已登录用户与当前任务的凭据和身份校验，响应禁用缓存。AG-UI 进度事件只承载运行状态。表单数据通过以下私有通道传递。

1. `GET /a2ui/capabilities` 声明版本、已安装目录和 `acceptsInlineCatalogs: false`。模型只在请求交互或延续交互时收到生成提示。
2. 回答中的 `actions` 至多含一张 `{"type":"a2ui","messages":[...]}` 卡片。单卡允许多界面。也可用 `GET /{taskId}/a2ui?replyId=…&revision=…` 读取当前等待答复的有序 NDJSON。响应是该轮检查点的重放，不承诺模型生成期间逐 token 更新。
3. 渲染端从同一个 SDK 实例取得能力和标明 `sendDataModel` 的所有活动界面当前值。预览和提交使用同一份快照。取消时清理待处理调用。远端图片、音频、视频需在解析动态绑定后确认 HTTPS 地址。文本按字面转义，打开链接需用户确认。
4. `POST /{taskId}/a2ui` 仅处理函数请求。对同批次内已经成功的调用，重试时按 ID 排除。交互动作通过 `POST /{taskId}/answer` 提交，消息内容固定为 `A2UI`，结构化数据放在 `message.a2ui`。原有版本、运行时、预算及审批规则仍有效。提交不能替用户授权新资料、切换模型或修改事实。
5. 后续增量只延续刚才确认的卡片。重建时排除已删除界面、旧调用和被明确替换的值。新回复使用新检查点。历史卡片只读，恢复时绑定当前身份、工作区、任务和回复。已提交的字段不会自动拼进下一条无关模型请求。撤权和过期检查仍由 Host 执行。

## 边界与测试

单批 128 条消息，校验后的消息或提交预算 128 KiB。每个活动会话最多 8 个并存界面，单界面最多 256 个组件，图深度最多 48，模板按保守上界限制为 2048 次组件展开。拒绝循环图、无效路径、未知目录、错配的回复和越权数据模型。过期或重复的请求可能收到 409，结构或范围不匹配会收到 422。保持原有独立的简历提案审批。

主要实现可从[共享契约](../../packages/agent-contracts/src/a2ui.ts)、[续接与函数](../../apps/agent-host/src/kernel/a2ui-session.ts)、[任务路由](../../apps/agent-host/src/tasks/http.ts)、[渲染器](../../apps/web/src/components/agent-workspace/a2ui-runtime.ts)及[确认组件](../../apps/web/src/components/agent-workspace/AgentA2ui.tsx)进入。

构建依赖后，在仓库根目录用合成数据执行定向回归。

```sh
node_modules/.bin/tsx --tsconfig apps/web/tsconfig.json --test --test-concurrency=1 \
  apps/agent-host/tests/a2ui.test.ts apps/agent-host/tests/free-chat-task.test.ts \
  apps/web/tests/a2ui-runtime.test.ts apps/web/tests/a2ui-chat.test.tsx
node apps/web/scripts/check-lazy-bundles.mjs apps/web/dist
```
