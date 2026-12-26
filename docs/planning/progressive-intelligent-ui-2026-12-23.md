# BetterMe Intelligent UI：渐进式与可塑工作台路线（2026-12-23）

## 结论与边界
不以模板数量衡量智能界面。目标是让 Agent 根据目标与数据选择表达形式，让已验证的局部可以先使用，后续通过对话与控件持续修改同一份持久任务数据。**生成作品、可见执行、真实业务操作三者分离。** 用户同意先做渐进式 UI，再推进多轮演化、作品复用及标准外部工具 UI。本文是工程建议，不代表后续能力已交付。

## 一手资料与可迁移价值
| 资料 | 值得借鉴 | 不能直接推断 |
|---|---|---|
| [Google Generative UI](https://arxiv.org/html/2604.09577v1) / [项目](https://generativeui.github.io/) | 生成页面、工具资源、明确设计指令、确定性后处理；流式可提前呈现 | 82.8% 是该比较评测对 Markdown 的偏好率，缓存评测不计实时等待；生成常需1–2分钟。 |
| [OpenAI Intelligent UI](https://openai.com/index/how-we-built-intelligent-ui/) | 未闭合结构的安全呈现、异步资源并行回填、差量更新与已编辑状态保持 | 不直接复制闭源运行时或让未校验的生成代码获得宿主权限。 |
| [Google A2UI](https://a2ui.org/quickstart/step-by-step/) | root-first、目录受控、组件与数据模型独立增量 | 不把所有问题限制为固定模板。 |
| [MCP Apps](https://modelcontextprotocol.org/extensions/apps/overview) / [MCP-UI](https://github.com/MCP-UI-Org/mcp-ui) | 工具资源 ui://、受限 iframe、双向 JSON-RPC 桥；复用外部完整微应用 | 外部 UI 不具有全量 Host 工具或凭据权限。 |
| [Workday 架构实践](https://medium.com/workday-engineering/the-lawful-experience-1462cab82667) | 关键业务受审组件目录、schema 数据、按 Agent/client/环境能力筛选 | 不是要求所有教学、创意都固定模板。 |
| [Claude Artifacts](https://claude.com/resources/articles/build-artifacts) | 对话中的成果可固定、独立编辑、保存版本，公开分享另行确认 | 不将全部对话自动生成一份开放代码。 |
| [Generative Interfaces](https://arxiv.org/html/2508.19227v3) | 用户交互轨迹/FSM、需求与布局分离、有限迭代验收 | 不给所有普通问答增加昂贵的候选生成流程。 |
| [UCSD Jelly](https://arxiv.org/html/2503.04084v1) | 实体关系 schema、依赖与 UI 映射，同一任务数据通过对话与直接编辑更新 | 研究原型不等于生产 API、权限、业务写入已经解决。 |
| [Gradual Generation](https://arxiv.org/html/2601.17975v1) | Categories / Layout / Content / Style 四层可定制，不只是 token 流式 | 该原型没有证明任意 UI 都可在某个延迟内完成。 |
| [Malleable Software](https://www.inkandswitch.com/essay/malleable-software/) / [Meridian](https://hci.ucsd.edu/papers/meridian.pdf) | 从参数微调到组合自定义工具；各视图共享数据绑定，岗位表/图/详情切换不丢选择 | 不用视觉差异代替真实数据状态变化。 |
| [ReGenUI-Bench](https://arxiv.org/html/2612.18589v1) / [EvoGenUI-Bench](https://arxiv.org/html/2608.29387v2) | 隐藏约束澄清、需求中途反转、五轮连续通过率及前轮功能回归 | 后者单轮最强74.9%，五轮全过37.3%，并非 BetterMe 成绩。 |
| [Personalization](https://arxiv.org/html/2604.09876v2) | 少量主动配对偏好采样、用户可清除偏好 | 小样本单页研究不能替代真实多轮个人偏好验证。 |
| [Hidden Technical Debt](https://arxiv.org/html/2604.16354v1) / [Design Theater](https://arxiv.org/html/2607.22928v2) | schema 迁移、最小权限、认知成本；把设计声明逐条绑定真实 DOM/操作/回执 | 前者观点论文，非量化实验证据；不读取或展示私有思考链。 |

## 设计层次
1. 意图与需求模型：目标、数据必要性、用户约束、验收条件与展示形式分别建模。自由对话和纯文本保留快速路径。
2. Harness：工具/跨边界读取/业务写入经过权限、幂等回执、预算与重试策略。
3. 可演化的数据模型：持久 JSON schema + entity ID + revision；直接控件编辑与自然语言修订共享任务实体。回看历史只读，不代表撤销真实业务操作。
4. 渐进表达协议：BlockDeclare → BlockValidated → InteractionReady → BlockCommitted/BlockError，按稳定身份与版本幂等；能够安全降级。未提交内容不为重连而偷偷落盘，回执仅存已允许的匿名事件元数据。
5. 渲染策略：可信受审原生组件适合业务；声明式/沙盒组合适合高度自由的解释性 UI；MCP Apps 专用于已授权外部工具提供的资源。
6. 交互与版本：用户已编辑的本地状态独立存储；兼容同一身份与数据模型时精确迁移，后续增量不得覆盖；失去授权后旧版本不可恢复特权。

## 第一轮验收矩阵
- 首字、首个可读块、首个可用控件、最终完成时间分别记录；不要把骨架当可交互。
- 生成中用户拖动滑块，后续数据 patch 不覆盖用户修改；局部错误独立失败。
- 未完成/未经独立校验的块不可交互；无副作用局部控件与审批/工具/写入隔离。
- 重连按 seq 去重，进程重启后不复活未提交私有原文；已提交文档仍可恢复。
- owner/session/task/run/block identity；不同账户同名 block 不能合并。
- 同一虚构水箱五轮：生成→编辑进水量→容量限制→增加出水与暂停/刷新→只读历史回看后继续当前版本。保留已有功能，不能出现凭空数据。
- 对照普通文本、表图、可播放动画、条件反转、工具真实回执；记录模型名/Agent/方式、Host 尝试次数、耗时、真实输出/缺陷、截图。
- 用真实生产入口和独立 QA 测试分别验证，不把合成测试冒充真实模型；每个验收条件必须有可观察证据（requirementId、预期、回执/DOM、结果、revision）。

## 推荐推进顺序
P0：现有 ReplyDocument 和 AG-UI 的逐块安全校验及局部交互，先 OSAgent 再统一 ACP/CLI。P1：通用数据模型/多轮演化、用户状态与版本生命周期。P2：可固定可复用的 artifacts 与隔离外部 MCP Apps。P3：多模型基准与个性化偏好，按结果优化成本和路由。
