# BetterMe 渐进式 GenUI 与分层沙箱路线

## 决策
保留 ReplyDocument/原生声明式 + 通用有表达力的语义组件为主路径，扩展受限本地 Program（状态机、可验证 View IR、动画与交互），开放式 HTML/JS/MCP Apps 另建隔离逃生舱。不要写死 ScenarioWritingLab 或为每个学科建立模板，不放开现有 pinned micro-app 白名单。具体模型推理强度尊重用户显式选择，快速/自动/深度必须由可配置能力/policy和真实A/B决定，而非暗调High。不添加额外模型规划来决定普通自包含回答。

## 官方事实与推断
- [Google Research 博客](https://research.google/blog/generative-ui-a-rich-custom-visual-interactive-user-experience-for-any-prompt/)与[论文方法和讨论](https://arxiv.org/html/2604.09577v1#S2)：研究原型生成完整网页、工具、指导及后处理；质量偏好试验不计生成速度，作者承认常需1–2分钟并指出streaming改善感知。不能推断所有 Gemini 产品的内部实现或耗时。
- [OpenAI 工程文章](https://openai.com/zh-Hans-CN/index/how-we-built-intelligent-ui/)：预制卡片与HTML探索的取舍，Markdown/组件/程序、服务端增量编译、客户端隔离运行时与原生渲染；局部控件在剩余回复流式生成时可操作、稳定组件状态；HTML例外。非AG-UI基础事实，也不推断其内部 sandbox引擎。
- [A2UI overview](https://a2ui.org/concepts/overview/) 与 [1.0](https://developers.googleblog.com/a2ui-10-build-delightful-fast-reliable-agentic-experiences/)：catalog、生成约束、编译校验、组件/数据补丁、transport独立、native renderer、actions。不是整个Agent Harness。
- [MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview)：工具关联UI资源，客户端隔离iframe与消息桥，不是SSR，也不同于每次模型动态写任意网页。
- [QuickJS](https://bellard.org/quickjs/quickjs.html) 提供嵌入运行时、内存/中断能力，隔离仍由宿主暴露面决定；[MDN iframe](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe) 约束同源与sandbox flags；CSP/iframe不能单独保证资源、self-navigation或所有平台进程隔离。 [gVisor](https://gvisor.dev/docs/architecture_guide/intro/) 是应用内核，[Firecracker生产指导](https://github.com/firecracker-microvm/firecracker/blob/main/docs/prod-host-setup.md) 需要KVM硬件虚拟化与额外生产屏障；两者不是同一实现，Mac不能假定有Linux KVM。
- [Gradual Generation](https://arxiv.org/abs/2601.17975) 逐层UI修改可发现/回退；[Task-driven Data Model](https://arxiv.org/abs/2503.04084) 数据和视图分离；[ReGenUI-Bench](https://arxiv.org/abs/2612.18589) 关注需求澄清及逆转一致性， [Design Theater](https://arxiv.org/abs/2607.22928) 设计声明与真实实现差异；[Hidden Technical Debt](https://arxiv.org/abs/2604.16354) workshop强调数据格式、安全协议、用户认知。对BetterMe迁移属于设计建议，不将论文数值直接当产品SLA。

## 四级执行隔离
1. declarative：Host严校验、安全公式、原生renderer；无任意JS。2. bounded language runtime：纯 reducer/state/view/draw，Host seal/probe，本地 worker 长寿命但每artifact/owner隔离，可中断、memory/CPU/output/队列/事件频率预算，默认无network/DOM/fs/host objects，不执行主页面或Node。3. open artifact：独立来源、iframe sandbox、最小CSP、权限桥source + capability + session/nonce（导航后失效）、禁秘密/外发，独立无网进程&资源预算、可终止，必须专门红队测试后开启；不直接放开 srcDoc 内置微应用。4. OS sandbox：任务租约/隔离文件快照、secret broker、无默认网络/白名单最小出口、拒绝内网/metadata、资源限额、停止回滚销毁，独立预览映射；不能给远端自动跨设备权限。Web/MCP 本地交互与真实业务调用仍经Host权限/回执。

## 当前源码事实
- `ReplyDocument`、Composition/Stepper，公式/状态/编辑本地。`packages/agent-contracts/src/progressive-reply.ts` 仅闭合验证的 local calculator/simulation early ready；`LiveStreamingReplyPreview.tsx` provisional/inert；`tasks/execution-stream.ts` 事件/attempt隔离及公开安全计量；`reply-block-state.ts` 同task/exact successful candidate才迁移本地状态。未独立持久块commit。P2已修旧失败状态继承和私有推理输出，局部ready≠正式提交。
- `capabilities/program-ui.ts` seal + pure JS fresh QuickJS wrapper，`capabilities/sandbox.ts` worker隔离、无宿主借用；`services/program-ui-client.ts` HTTP事件到Host，每个高频交互不应后端往返。上线前需要独立安全测试，旧版本catalog能力协商。
- `sandbox/build-service.ts` 只允许审核后固定完整manifest hashes的应用owned模板；`SandboxedAppHost` iframe sandbox仅允许scripts+CSP；非任意模型HTML。现有OS工具执行/授权不是通用不可信代码环境。

## 目标架构
Agent/Harness（身份、任务需求、权限、预算、真实回执） -> 模型文本/typed UI/程序流 -> 增量 compiler + dependency resolver + schema/authority/semantic verifier -> ReplyDocument/ViewIR versioned patches -> client sandbox/runtime（UI state及局部纯计算） -> native renderer。跨外部行为走 capability broker/明示审批/Host action receipt。每块 owner/session/task/turn/generation/attempt/blockId/revision/dependsOn/digest；declared→provisional→validated→ready→committed，rejected/superseded fail closed。ready只允许通过局部独立验证的安全交互；commit需durable journal、依赖完整、exact identity及权威回执；重新连接重播持久事件再订阅增量，去重并拒绝旧attempt。输入state与视图定义分离，用户交互变更独立记录，计算derived数据不将模型文字当状态，支持patch/事务/CAS/rebase/undo，保留未改变字段。禁止自动业务调用、秘密跨边界或将旧正文当授权。按实际需要决定不同渲染层；没有人为假定80/20比例。

## 实施里程碑和验收
P0 性能+质量：OpenCode多余plan已修但新同N06 OpenCode×DS V4 Pro `ct_3ce7df6776bb0845271d18955dcc8d8e` 120.219秒 timeout，1call,0tool,0retry,无首片/最终reply/validation；不是模型本身已测120秒速度。定位CLI provider/transport deadline与实际dispatch/observed片等证据，不能盲调超时；同题OSAgent/CLI、相同确认强度、首次输出/调用/验证/重试/质量分别评价。通用progress probe已有7/7，待可信用户需求绑定最终验收；字面自检非语义反馈，不靠关键词凑成功。P1 通用表达：已实现Stepper，新增通用上下文/代码Diff/参考样例/编辑动作、同目标check分组、stage说明展开预览、仅等价reset去重；不固定场景。P2 增量compiler/依赖图/持久block event & Resume、断流/乱序/重复/冲突/跨重启+用户状态保护。P3 客户端可终止纯状态程序worker，持续tick/reduced motion，真正局部更新/预算/安全red-team，拒绝host能力。P4 多轮可塑任务数据/局部更新+undo/5轮变更和需求逆转；明确承诺与真实状态。P5 开放式工件独立能力broker/MCP Apps/隔离preview; 先无网络合成资产，审核失败关闭，自导航/恶意消息/内网/CPU/泄密反例，后续独立sandbox后端编译和运行。

验收矩阵固定不同领域（PAGEN代表题+训练/求职/工程等holdout），不同模型及Agent，同题同明确effort；首次可见、可用、完整确认、校验、重试、模型耗时、交互、视觉和内容准确性分开。真实截图与合成区别，重复/恢复/跨账号/撤权/限制增长的至少5轮，预算与安全不能因更快降低。不承诺3–5s或15s；目标以真实统计和质量门禁决定。无实际素材/用户资料不填假事实。

## 10:38 检查点
最新 Host PID43752 已加载本轮源码；实际IAB account74+local2验收，随后测试账号75。OpenCode DS 120s超时如P0所述，未重试，原Astra模型选择恢复；旧RFC练习草稿随此前历史保留，当前发起测试失败页仍留回执，未验证切回旧上下文后的草稿恢复。当前无全量Typecheck/CI/桌面安装验证/推送；Mac资源限制明显，暂停新增付费请求。此轮为规划，不自动开放iframe/权限或安装沙箱工具。
