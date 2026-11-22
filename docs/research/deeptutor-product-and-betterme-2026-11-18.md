# 从 DeepTutor 到 BetterMe，一次面试失误怎样变成下一次练习

2026 年 11 月 18 日。DeepTutor 按 GitHub 默认分支 `main@4c1e000`（v1.7.3）分析。BetterMe 的访客体验按默认分支 `main@03c8e55` 分析，产品能力按已提交、与远端一致的 `agent-os@04c99ad` 和 v1.2.0 发布说明分析。本次拉取并阅读源码、核对历史版本与作者论文，未运行服务或调用模型。[DeepTutor 固定版本](https://github.com/HKUDS/DeepTutor/tree/4c1e000d8563c5ac3b231baaaf149dc4dc4d2406) · [BetterMe 默认首页](https://github.com/nanfengovo/better-me/blob/03c8e55b72e68a6075cd1303342795df4f2cd56c/README.md) · [BetterMe v1.2.0](https://github.com/nanfengovo/better-me/releases/tag/v1.2.0)

**BetterMe 最值得借鉴的是 DeepTutor 怎样决定“下一步教什么”。** 用户在一轮面试中答错了哪一句、岗位原文要求什么、下一道题怎样检验这个弱点，应当能连在一起。BetterMe 已有面试原答引用、按需训练工坊和隔天换题；第一项投资应当是打通这三个入口，并让第一次来 GitHub 的人也能看见这件事。[面试回执](https://github.com/nanfengovo/better-me/blob/04c99adf0056130404064798fb58caf84e389b1d/apps/agent-host/src/kernel/mock-interview.ts#L35-L60) · [训练工坊实测](https://github.com/nanfengovo/better-me/blob/04c99adf0056130404064798fb58caf84e389b1d/docs/reports/personal-training-workshop-2026-11-17.md#L5-L32)

## DeepTutor 核心功能

| 用户能做什么 | 源码里值得学的设计 |
| --- | --- |
| 导入课程资料，在原文旁阅读、提问、解题，或把一个复杂问题做成带出处的研究报告 | 知识库有版本。在绑定 PDF 的学习路径里，已发出的题记住它引用的具体原页。同库新增无关文件后，原页内容相同，题目仍可判分。如果引用页已经改变，系统会要求重备题目。局部资料可以支持局部讲解，整项目标的考核另需足够的依据。[材料校验](https://github.com/HKUDS/DeepTutor/blob/4c1e000d8563c5ac3b231baaaf149dc4dc4d2406/deeptutor/learning/lesson_evidence.py#L352-L434) · [研究报告流程](https://github.com/HKUDS/DeepTutor/blob/4c1e000d8563c5ac3b231baaaf149dc4dc4d2406/deeptutor/agents/research/pipeline.py#L4-L29) |
| 围绕一个知识点练习，遇到困难后换一种题再学 | 出题先查资料，同时参考已有练习暴露的弱点，再规划每题的主题、难度和题型，逐题生成。学习路径记录原答、知识点和提示使用，有条件时更新复习队列。掌握度是公开的产品规则，最近最多五次作答按新近程度加权，仅一次最高 0.5、两次最高 0.8。[出题流程](https://github.com/HKUDS/DeepTutor/blob/4c1e000d8563c5ac3b231baaaf149dc4dc4d2406/deeptutor/agents/question/pipeline.py#L1-L23) · [作答与排期](https://github.com/HKUDS/DeepTutor/blob/4c1e000d8563c5ac3b231baaaf149dc4dc4d2406/deeptutor/learning/service.py#L610-L671) · [掌握度规则](https://github.com/HKUDS/DeepTutor/blob/4c1e000d8563c5ac3b231baaaf149dc4dc4d2406/deeptutor/learning/mastery.py#L15-L37) |
| 把材料变成互动书，回到答错的原页继续学 | 一次作答挂在具体的书、页和题块上。针对某个薄弱点，原页可追加易错提示、例解和更简单的题。同页同主题已有补讲时可以复用。学习者重开页面仍能回到上次卡住的位置。[互动书引擎](https://github.com/HKUDS/DeepTutor/blob/4c1e000d8563c5ac3b231baaaf149dc4dc4d2406/deeptutor/book/engine.py#L2309-L2405) |
| 跨会话继续学习，并查看导师记住了什么 | 系统保留活动轨迹、按活动归纳的记录，以及跨活动综合。用户可以编辑或删除归纳记录，查阅它依据的材料。聊天、研究、可视化、阅读、笔记和持久导师 Partners 提供多种入口，教学上下文可以在相关任务间复用。[记忆读写](https://github.com/HKUDS/DeepTutor/blob/4c1e000d8563c5ac3b231baaaf149dc4dc4d2406/deeptutor/services/memory/store.py#L75-L174) · [工作区与扩展能力](https://github.com/HKUDS/DeepTutor/blob/4c1e000d8563c5ac3b231baaaf149dc4dc4d2406/README.md#L241-L250) |

论文提供了一个评价尺度。作者把“能否讲清”与“接下来出的题是否针对眼前这名学习者”一起评估。在覆盖五个领域的 TutorBench 上，相对基础导师，综合分从 3.53 到 3.91（满分 5），相对提升约 10.8%。测量采用模拟学生、评分量表，并用人类偏好作对照。作者明确把真人长期保持、参与度和伙伴提醒的影响列为尚待研究的问题，同时指出多阶段推理增加成本。[论文实验表 2](https://arxiv.org/html/2604.26962v3#S5) · [作者列出的局限](https://arxiv.org/html/2604.26962v3#S7)

## 为什么能积累约六万 Star

北京时间 2026 年 11 月 18 日 16:37，GitHub API 返回 **60,233 Star、7,295 Fork**。历史公告记载，2025 年 12 月 29 日公开，2026 年 2 月 6 日达到 1 万，4 月 19 日达到 2 万。第一次破万发生在 4 月架构重写、论文发布和 11 月桌面预览之前。GitHub 统计度量收藏和关注，缺少逐次 Star 的动机与渠道数据，以下解释是根据当时已经可见的产品所作的判断。[GitHub 仓库数据](https://api.github.com/repos/HKUDS/DeepTutor) · [固定历史公告](https://github.com/HKUDS/DeepTutor/blob/v1.4.0/README.md#L124-L138) · [桌面预览发布时间](https://github.com/HKUDS/DeepTutor/blob/4c1e000d8563c5ac3b231baaaf149dc4dc4d2406/README.md#L46-L57)

1. **早期首页直接回答了“我的教材能做什么”。** v0.2.0 用动图演示带出处解题、逐步可视化讲解、按知识点出题、照样卷风格出题。读者看到的输入和结果都熟悉，转发给同学也容易说明用途。[v0.2.0 功能演示](https://github.com/HKUDS/DeepTutor/blob/v0.2.0/README.md#L60-L113)
2. **想试的人已经有材料。** 早期仓库列出两套可下载的示例知识库，一套含实验室 5 篇论文，另一套是 8 章、296 页的教材。这省去了寻找资料、决定第一个主题的步骤。它也让研究者和开发者能围绕同一份输入讨论结果。[早期示例与要求](https://github.com/HKUDS/DeepTutor/blob/v0.2.0/README.md#L279-L292)
3. **后续版本给了不同人群继续关注的理由。** 学习者可以试桌面版，开发者可通过 Docker、CLI 或模块化包使用，研究者可查论文和评测，教学内容贡献者有 EduHub 与讨论入口。这些是可观察到的参与途径。各途径对增长的实际贡献，公开材料无法拆分。[安装与模块](https://github.com/HKUDS/DeepTutor/blob/4c1e000d8563c5ac3b231baaaf149dc4dc4d2406/README.md#L254-L305) · [官网与 EduHub](https://deeptutor.info/) · [研究论文](https://arxiv.org/abs/2604.26962v3)

## BetterMe 最值得先做的三件事

### 1. 从一句面试原答生成一次有来由的练习

现有面试回执已校验引用是否来自用户原答，并保存待改进之处；现有工坊的开始请求接收目标、困难文本、同意及引擎。两端各有充分信息，当前工坊输入缺少能指回某场面试、某一句原答和某条岗位要求的结构化引用。另一个“资料与练习”入口已有不可变页段、复习计划与版本历史，但它的已提交学习路径聚焦特定技能。开放式工坊和固定的资料练习应分别看待。[面试原答校验](https://github.com/nanfengovo/better-me/blob/04c99adf0056130404064798fb58caf84e389b1d/apps/agent-host/src/kernel/mock-interview.ts#L35-L60) · [工坊输入](https://github.com/nanfengovo/better-me/blob/04c99adf0056130404064798fb58caf84e389b1d/packages/agent-contracts/src/training-kit.ts#L15-L31) · [资料学习路径](https://github.com/nanfengovo/better-me/blob/04c99adf0056130404064798fb58caf84e389b1d/packages/agent-contracts/src/learning-path.ts#L215-L221)

**建议用项目排期做第一个样例。** 假设岗位要求“能识别关键路径”，用户在面试中答“任何子任务晚一天，项目就晚一天”。用户点“用这条回答练一次”，核对岗位要求与自己的原话。导师给出一个反例：A、B 同时开始，分别需要 5 天、2 天，两者完成即可交付。B 晚 1 天，仍在第 5 天交付。用户先自己预测，再看图验证。24 小时后换一张依赖图，沿用工坊已有的独立计算和提示记录。下一次打开同一岗位时，能同时回看当时的误解和这次独立作答。练习结果保存在学习记录中，简历上的项目经历沿用本人核实流程。[可复用的排期模拟与复测](https://github.com/nanfengovo/better-me/blob/04c99adf0056130404064798fb58caf84e389b1d/docs/reports/personal-training-workshop-2026-11-17.md#L5-L27) · [BetterMe 事实与版本职责](https://github.com/nanfengovo/better-me/blob/04c99adf0056130404064798fb58caf84e389b1d/README.md#L46-L53)

### 2. 让公开首页的访客亲手完成上面的例子

默认分支首页主要展示简历排版、模板和地图。开发分支已经有多工作区实机动图、完整录屏和工坊说明。两者之间有一个可直接改善的问题：朋友打开仓库默认链接时，要经过几步才能看到你刚发布的职业训练体验。建议把一个合成案例的入口放在默认首页首屏，旁边链接当前桌面版本。静态页可以让访客改一次数值或选一个答案，立即看到工期变化；第二天复测使用明确标示的样例回放。访客不需上传自己的履历，实机入口再指向桌面版。[默认首页](https://github.com/nanfengovo/better-me/blob/03c8e55b72e68a6075cd1303342795df4f2cd56c/README.md#L5-L23) · [已有录屏](https://github.com/nanfengovo/better-me/blob/04c99adf0056130404064798fb58caf84e389b1d/README.md#L23-L41) · [静态预览范围](https://github.com/nanfengovo/better-me/blob/04c99adf0056130404064798fb58caf84e389b1d/README.md#L170-L188)

### 3. 用同一组题来决定是否接入 DeepTutor

第一轮用现有工坊搭建上述案例。第二轮才考虑把 DeepTutor 作为可替换的出题与补讲服务，给两条路径相同的岗位片段、原答与资料，并使用相同的模型、预算上限与独立评分标准。输入只取用户选中的片段，输出收敛为引用、错因假设、讲解、首练和异题。账号、事实、材料版本、复测结果和简历采纳继续由 BetterMe 管理。这样可以单独比较教学增益，保留停用外部引擎的余地。上游已有分模块发布的方式，完整 Web 应用还涉及 Python、Node 与模型配置。[DeepTutor 模块清单](https://github.com/HKUDS/DeepTutor/tree/4c1e000d8563c5ac3b231baaaf149dc4dc4d2406/deeptutor/modules/manifests) · [完整应用的运行依赖](https://github.com/HKUDS/DeepTutor/blob/4c1e000d8563c5ac3b231baaaf149dc4dc4d2406/README.md#L289-L305)

| 要回答的问题 | 建议观察的结果 |
| --- | --- |
| 首次访客能理解 BetterMe 的用途吗？ | 记录开始演示的人数、完成首题的人数及用时。结束后请访客用一句话说出系统为什么选了这道题。 |
| 把面试原答带进来有帮助吗？ | 比较看到合适面试回执的人中有多少完成首练。抽查练习能否回到原句，讲解是否针对那句话暴露的问题。 |
| 哪套教学让用户学会迁移？ | 对真实参与者分别报告首练人数、24 小时后回访人数、独立完成同难度新题的人数与答对人数。区分先看提示和独立作答，使用统一规则或盲评，同时记录模型调用、等待时间和费用。 |

若外部导师只提高首题完成率，而次日独立答对的比例相近，优先继续改进现有工坊。若在可接受的等待和推理成本内，更多人能独立解出新题，再扩大到第二种岗位技能。
