# BetterMe Agent 交互调研

调研日期 2026-12-08。外部案例以产品官方帮助文档、开发者文档和公告为依据。

## 一、BetterMe 属于哪一类

BetterMe 是**本地优先的个人职业工作台，内嵌受控执行的个人职业 Agent**。职业工作台管理经历证据、简历版本、岗位、投递与面试记录。Agent 在授权范围内调查、调用工具、准备和核验候选结果，工作台接收本人批准的变更。当前产品优先求职冲刺，长期成长从目标岗位暴露出的差距延伸。 [领域定义](../../CONTEXT.md#L9) · [求职北极星](../planning/north-star-2026-11-28.md#L7)

AYDesign 的七项是可以组合的交互模式。按文章 FAQ 的区分，BetterMe 属于能执行多步工作的 Agent，并且适合嵌入用户正在使用的业务页面。复杂任务以 **#1 可见计划**为起点，求职主链路优先兑现 **#4 差异审阅与恢复**和 **#5 证据及不确定性**。按 Anthropic 的区分，授权范围内的探索由 Agent 决定下一步，保存版本和记录真实阶段由工作台按确定规则处理。 [AYDesign 原文](https://www.aydesign.ai/blog/ai-agent-ux-design-patterns-2026) · [Anthropic《Building effective agents》](https://www.anthropic.com/research/building-effective-agents)

## 二、七种模式如何用于 BetterMe

| 原文模式 | 现有基础与建议 |
|---|---|
| **#1 可见计划** | 对话寻岗已有可编辑、可恢复的条件版本。复杂任务先展示目标、所用资料、预期产物和待确认节点。简单、可撤销的单步任务提供就地操作。 [寻岗条件](../../apps/web/src/components/JobSearchConversation.tsx#L578) |
| **#2 流式过程与工具调用** | 已有执行可视化。求职主界面显示实际动作、结果与来源，例如「已读取官网 JD」「找到两段履历证据」「待核对差旅」，技术细节按需展开。 [执行可视化](../../apps/web/src/components/agent-visualizer/AgentExecutionVisualizer.tsx#L237) |
| **#3 权限关卡** | 定制任务可查看及撤销资料授权，长期事实单独批准。国内投递卡已有核对、本人前往官方平台和记录真实结果的流程。继续用清楚的操作名、资料范围和版本说明呈现关键决定。 [任务授权](../../apps/web/src/components/CareerTaskPanel.tsx#L739) · [事实确认](../../apps/web/src/components/CareerTaskPanel.tsx#L795) · [人工交接](../../apps/web/src/components/DomesticDeliveryPanel.tsx#L88) |
| **#4 差异与恢复** | 定制任务已有逐条原文、建议、依据、批准和另存版本。把现有审阅能力接到岗位详情及对应简历段落，允许检查旧版和恢复已保存的历史。 [逐条审阅及保存](../../apps/web/src/components/CareerTaskPanel.tsx#L760) · [岗位版前后对照](../../apps/web/src/components/ResumeReplacementEditor.tsx#L179) |
| **#5 证据与不确定性** | 寻岗结果已有观察时间、条件证据与待核实提示。岗位决策继续显示 JD 原句与最后核验时间，区分来源未说明、个人材料缺证据和已知不符合。材料匹配程度仅用于解释文本与证据。 [寻岗证据](../../apps/web/src/components/JobSearchConversation.tsx#L598) · [岗位来源与记录](../../apps/web/src/components/OpportunityWorkspace.tsx#L744) |
| **#6 可中断及改向** | 持续寻岗可暂停和继续，对话寻岗执行时提供停止，编辑范围控件在忙时禁用。长任务可以补上修改剩余工作、保留带旧范围标签的可用结果及明确的停止回执。本建议需要逐入口验证恢复和改向行为。 [后台控制](../../apps/web/src/components/BackgroundJobWatch.tsx#L379) · [对话寻岗控制](../../apps/web/src/components/JobSearchConversation.tsx#L569) |
| **#7 持久记忆与可审计** | 工作台已有长期事实确认、版本和任务记录。优先让用户从本次任务看到用了哪个简历版本、哪些事实和求职条件，以及如何修正偏好或限制为本次使用。 [长期事实与执行记录](../../apps/web/src/components/CareerTaskPanel.tsx#L795) · [条件历史](../../apps/web/src/components/JobSearchConversation.tsx#L586) |

## 三、外部交互案例

| 产品 | 官方文档显示的交互 | 对 BetterMe 的启示 |
|---|---|---|
| LinkedIn 求职搜索 | 用户用自然语言描述岗位，仍可在结果页用发布时间、公司、工作形式等筛选条件缩小范围。搜索栏下也会根据搜索内容显示建议筛选项。职位匹配摘要会解释简历或资料与岗位必选和优选资格的对照。 [AI 求职搜索](https://www.linkedin.com/help/linkedin/answer/a6889044) · [职位匹配摘要](https://www.linkedin.com/help/linkedin/answer/a7120158) | 在岗位搜索输入中接受自然语言，把解析后的地点、技能、差旅等条件显示为可编辑项。在岗位详情中逐条呈现 JD 要求和本人证据，标明尚未查实的条件。 |
| Teal 与 Huntr 求职记录 | Teal 每条岗位可保存 JD、申请阶段、笔记、联系人、跟进日期及使用的简历版本，并按阶段展示下一步建议。Huntr 的岗位卡可登记投递、面试、Offer 和相关文档。 [Teal Job Tracker](https://help.tealhq.com/en/articles/14435727-how-to-track-your-job-applications) · [Huntr Job Card](https://help.huntr.co/en/articles/12640406-understanding-the-job-card) | 在现有机会详情中关联 JD 快照、定向简历版本、本人确认的业务阶段和下一步。跨天回来时可以从这条机会继续。 |
| Linear Agent | 原生 Agent 同时提供全局对话和工作区对象中的就地入口。委派问题时，云端编码会话绑定到该问题，用户可进入该会话补充要求，需输入时会收到通知，成果差异在 Reviews 检查。开发者文档还定义了运行中、等待输入和错误等可见会话状态，以及停止信号与停止回执。会话计划 API 处于技术预览。 [Linear Agent](https://linear.app/docs/linear-agent) · [Linear 云端编码 Agent](https://linear.app/docs/linear-cloud-coding-agent) · [Agent Session](https://linear.app/developers/agent-interaction) · [停止信号](https://linear.app/developers/agent-signals) | 全局对话受理跨岗位的模糊目标，岗位详情接收就地委派并显示同一任务的状态、待补充问题和结果。长任务可以更新剩余步骤，收到停止请求后给出明确回执。 |
| Microsoft Word Copilot | 写作建议可针对选中文字，用户可逐条挑选要应用的建议，再决定将生成内容保留在原文下方、替换原文、重新生成或丢弃。 [Word 写作建议](https://support.microsoft.com/en-us/word/use-writing-suggestions-to-review-content-in-word) | 将简历建议放回编辑器对应段落，显示改前、改后、对应的 JD 条款及事实依据。采纳时保存岗位版本，并沿用版本历史做恢复。 |
| ChatGPT | Deep Research 可在开始前调整计划，运行时查看进展、打断并调整焦点和来源，结束后保留带引用的产出。ChatGPT 的记忆功能提供查看来源和修正记忆的控制。 [Deep Research](https://help.openai.com/en/articles/10500283-deep-research-in-chatgpt) · [ChatGPT 记忆](https://help.openai.com/en/articles/8590148-memory-in-chatgpt) | 将可改计划和执行进度用在跨来源寻岗与复杂准备任务。将求职偏好的来源与修正入口放到使用它的地方。 |

Microsoft HAX 建议让用户能快速修改、细化或从 AI 的错误中恢复。Google PAIR 建议提供可编辑的偏好、可控的自动化和手动完成路径。具体到 BetterMe，用户可以直接调整搜索条件、纠正证据与逐条决定采用内容，关键外部操作由本人完成。 [Microsoft HAX 修正规则](https://www.microsoft.com/en-us/haxtoolkit/guideline/support-efficient-correction/) · [Google PAIR 反馈与控制](https://pair.withgoogle.com/guidebook-v2/chapter/feedback-controls/)

## 四、推荐交互与首个验证场景

**以岗位详情承接求职任务，以简历现场完成差异审阅，以今日中枢承接跨日续办。** Atlas 和自然语言搜索用于发现。已收藏的机会串起 JD 版本、准备任务、生成的岗位简历和真实跟进。Agent 对话处理模糊目标、跨岗位比较和补充要求，能从对话打开对应岗位、任务或简历。现有机会页已经有「分析 JD」「创建岗位简历」，分析会切到 Agent 工作区。今日中枢已汇合待处理任务、岗位和复测，部分任务按钮目前仅打开简历或 Agent 页面。首个改动可以复用这些入口，把路径收敛到同一条机会和具体待审内容。 [机会详情](../../apps/web/src/components/OpportunityWorkspace.tsx#L744) · [分析跳转](../../apps/web/src/app-shell/useAppNavigationAndShortcuts.ts#L301) · [今日任务入口](../../apps/web/src/components/ContinuityHomeWorkspace.tsx#L912)

1. 在已有岗位详情选择「准备英文简历」。任务卡先显示这条岗位、对应 JD 版本、所用简历和预期交付物，按需要更换使用的材料与约束。
2. Agent 核对 JD 原文和候选履历。岗位卡展示来源与观察时间，区分已有材料支持的要求、简历没写出来的已有经验，以及仍待核实的事实。例如 JD 没交代出差频率时，可保留一条待问招聘方的问题。
3. 返回同一岗位的待审稿。用户可看原句、建议、JD 对应要求和来源，逐项采纳。工作台把确认内容另存为独立岗位版本，并在岗位中露出对应版本和打开入口。
4. 岗位材料就绪后由用户前往官方渠道。材料准备、外部交接、本人确认的真实结果各有状态。结果不明时保留待核实及核实入口，今日中枢直接回到该条记录。

建议用一条合成岗位、两个简历版本和一次未知外部结果验证。用户离开再回来，应能从今日中枢打开同一待审稿，找到原 JD 与用过的版本，继续采纳并核对交接状态。可以记录从岗位详情到保存定向版所需时间、需要手动寻找资料的次数，以及回来后能否准确找到下一步。本报告核对当前本地源码和公开文档，交互建议尚未通过真实用户任务测试。
