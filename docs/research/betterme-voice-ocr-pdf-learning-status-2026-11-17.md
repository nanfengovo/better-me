# BetterMe 的语音、OCR、中译英 PDF 与长期学习：接入边界与当前进度

核对日期：2026-11-17。BetterMe 本地及远端 [`agent-os@ef83232`](https://github.com/nanfengovo/better-me/commit/ef832324876643c95290edb16b23301fd086e712) 一致。**四类文本模型的成功回复已能点播；三个被点名的上游中，只有 PDFMathTranslate 的 2.x 路线已实际接入。** OXR 没接，不等于没有截图 OCR；DeepTutor 没接，也不等于没有职业学习系统。分支、日常运行中的客户端和实际成品质量是三个不同判断；本次未操作登录后的应用或检查私人配置。

## 按用户可完成的事核算

| 需求 | 已接入和实际证据 | 尚未证明或尚未接入 |
| --- | --- | --- |
| 听模型回答 | Agent 伴侣、岗位助理对成功的最终正文提供“本机朗读”；成长区还可以点读获准选段和题目。历史隔离验收是四种**模拟文本来源** × 两个入口 × Web/原生 Electron，共 16 组系统语音启停。[原生验收](../reports/local-speech-windows-ci-2026-11-13.md#L49) · [资料朗读验收](../reports/learning-materials-retest-2026-11-14.md#L53) | 没有接入云音色、自动播新回答或可插话的语音聊天；16 组不等于四家语音 API 或 Windows 实机音质通过。 |
| 识别截图、扫描资料 | 岗位截图有独立 `jd_ocr` 任务及人工核对；[简历图片导入](../../apps/web/src/components/ResumeImportModal.tsx#L254)另有视觉模型分支。学习资料按页保存文字块和位置，把不足页标为“需识别”、可疑多栏标为“需校对”。[岗位 OCR 回执](../reports/jd-ocr-task-runtime-2026-11-12.md#L7) · [学习 PDF 解析](../../apps/agent-host/src/growth/learning-pdf.ts#L45) | [当前产品边界](../../apps/web/src/components/LearningPathWorkspace.tsx#L1548)明示 OXR 尚未接入。现有截图任务的机制测试不是对真实图片的 OCR 准确率测评。 |
| 中文 PDF → 英文/双语 PDF | [AI 顾问 → 资料与练习](../../apps/web/src/components/AgentTaskNavigation.tsx#L22) → [资料与隔时复测](../../apps/web/src/components/GrowthWorkspace.tsx#L34) → PDF 中译英。使用本机 Ollama 的同一原创三页讲义生成过 3 份真实候选；最后一份为 **3 页英文、6 页逐页双语**。可预览、下载、审阅；恢复不会重新派送。[作业及审阅账单](../reports/learning-translation-real-2026-11-14.md#L19) · [下载入口](../../apps/web/src/components/LearningTranslationPanel.tsx#L717) | **0/3 被接受**；最终版把公式中的数量名词误译成动词。DeepSeek Pro/Flash 有逐作业同意、上限与受控双端测试，但记录中**真云端 PDF 翻译为 0 次**。[云通道与固定回放](../reports/learning-translation-cloud-2026-11-14.md#L15) |
| 长期职业提升 | [已有职业教练](../../apps/web/src/components/AgentWorkspace.tsx#L1174)可作目标分析和计划；[资料练习](../reports/learning-materials-retest-2026-11-14.md#L31)保存每周投入、不可变资料和页段引用、首次原答、提示、到期换题、周复盘、计划版本和本人验收。原创演示记录了 4/4 → 2/4 → 4/4，失败没有被覆盖。 | 该资料练习的[题库是三个固定情境](../../apps/agent-host/src/growth/learning-path-state.ts#L3)；到期用可控时钟验证，并非真人等了一周。没有据此认证理解或掌握，也没有 DeepTutor 运行时调用。[复测实账](../reports/learning-materials-retest-2026-11-14.md#L55) |

## 语音兼容：让文本模型回答，让独立引擎朗读

在这个版本的主界面，登录后打开 **BetterMe Agent → 伴写对话 → 自由对话**，在已完成的回复旁点“本机朗读”。侧栏初始是“当前经历”，不是每个聊天页都有这个按钮。[侧栏上下文与实际挂载](../../apps/web/src/components/AgentSidebar.tsx#L210) · [按钮文案及启停](../../apps/web/src/components/AgentSpeechControl.tsx#L42)。另一入口是岗位顾问的“助理对话”，不要和侧栏的“岗位任务”混为一谈。入口为本次源码核对；以往 16 组原生启停是[两个真实组件在隔离环境中](../../apps/web/tests/ui-lab/local-speech.tsx#L63)的验收，不是本次登录主界面试听。

现在就能用的接法是 **任意现有文本提供方 → 已完成且可见的回复正文 → 共享的本机语音队列**。[伴侣回复](../../apps/web/src/components/AgentCompanion.tsx#L732)和[岗位聊天](../../apps/web/src/components/AgentWorkspace.tsx#L2214)把同一种消息交给[朗读控制器](../../apps/web/src/lib/local-speech.ts#L61)。无需为 DeepSeek、Ollama、OpenAI、Google 各申请一个语音接口。控制器排除推理、代码、纯工具 JSON、截断和错误；中英文分段只选择浏览器标成 [`localService`](https://webaudio.github.io/web-speech-api/#dom-speechsynthesisvoice-localservice) 的匹配音色。没有合适的声音就保留文字；停止、隐藏、切换时清队列，重开不自动播。[DeepSeek 聊天字段](https://api-docs.deepseek.com/api/create-chat-completion/)与 [Ollama 聊天消息](https://docs.ollama.com/api/chat)中的可见文本足以支持这种组合。

若需求只是“答完自动开口”，最小增量是让用户开启**仅本次会话自动朗读**：仍用现有本机队列，只播开启后新完成的回复，每个消息 ID 至多一次，支持立即停止；恢复历史或切换账号不自动续播，不需要云服务。

如果要更自然的声音，保留同一个按钮，在 Agent Host 后增加可选的语音提供方：播放请求绑定 `messageId + 可见正文 + 语言 + 音色 + 取消信号`，仅把本次选中的正文交给已确认的接收方；音频的播放/取消不再次触发原聊天模型。谁负责回答与谁负责出声分别选择，例如“DeepSeek 回答 + 本机读”与“Ollama 回答 + 经明确同意由 Google 读”。后者会把文本发出设备，两者不能混称为离线。云端密钥不交给播放器；发声提供方、AI 合成标识、费用和发送范围可见，失败只回文字、不暗换云。

[Google 官方 TTS](https://ai.google.dev/gemini-api/docs/speech-generation)区分照读文本的语音生成与用于双向对话的 Live。[OpenAI 官方语音指南](https://developers.openai.com/api/docs/guides/text-to-speech)记载旧 `tts-1`、`tts-1-hd`、`gpt-4o-mini-tts` 系列计划于 2027-01-06 关闭，新接入应走 Realtime 的 `gpt-realtime-2.1-mini` 路线，不是把新模型名填入旧 `/v1/audio/speech`；若用于准确照读，还要对数字、术语、否定词做听评。仅想听回复不需要麦克风。若以后做语音问答，按住说话 → 可改转写 → 用户确认后交原文本模型 → 朗读，是兼容面最广的下一层；免按键、可插话的实时会话单独设计。[履历盘点曾有本机 Vosk 普通话听写验收](../reports/career-inventory-dictation-2026-11-14.md#L25)，用的是真识别器和合成音，不是真人麦克风；在本次分支的主应用未找到 [CareerInventory 组件](../../apps/web/src/components/CareerInventory.tsx#L118)的挂载，不能说聊天已有输入入口。

## OXR：作为可选文档解析器，不是翻译器

[OXR](https://github.com/SoMarkAI/OXR/tree/b2ee4ac12ed220bf7fefa74951babf0d3b05e766) 可以把 PDF 和文档图片转成 Markdown 或带元素类型、框坐标及阅读顺序的 JSON，主要训练语言是中英文。它不是商用 SoMark 的包装层；不能照搬商用版的跨页表格合并，也不直接抽取任意业务字段。官方说明对手机实景拍摄不是重点，应自己测。[官方 FAQ](https://github.com/SoMarkAI/OXR/blob/b2ee4ac12ed220bf7fefa74951babf0d3b05e766/docs/FAQ.md)

- **自托管与托管服务要分开。** 1.3B 权重可下载，准备好环境后可以离线解析；官方部署示例使用 Linux、NVIDIA BF16、vLLM，低并发建议从单卡 24 GB 显存起步。这不是不可降低的硬门槛，但也不是 Mac 装了 Ollama 就能跑：官方未支持 Ollama，Mac 需要额外适配。免费 API 无稳定性保证，上游明确会用其在线数据改进模型；不要默认上传简历、合同或未公开课件。[部署与接口](https://github.com/SoMarkAI/OXR/tree/b2ee4ac12ed220bf7fefa74951babf0d3b05e766#quick-start) · [硬件、离线与数据用途](https://github.com/SoMarkAI/OXR/blob/b2ee4ac12ed220bf7fefa74951babf0d3b05e766/docs/FAQ.md)
- **代码与权重分别核对。** [代码许可](https://github.com/SoMarkAI/OXR/blob/b2ee4ac12ed220bf7fefa74951babf0d3b05e766/LICENSE)是加了规模门槛和署名要求的定制条款，不是标准 Apache-2.0：含关联方的累计融资或年度总收入任一超过 200 万美元时需另获书面商业许可，个人用途及非商业研究不受此规模条款限制；未另签而向第三方提供时有显著标识及链接要求。[NOTICE](https://github.com/SoMarkAI/OXR/blob/b2ee4ac12ed220bf7fefa74951babf0d3b05e766/NOTICE)明确权重不随代码授权；[OXR-1.0 权重许可 §3](https://huggingface.co/SoMarkAI/OXR-1.0/blob/c708407f9d2b4df658f2543d9132b62bb7221df4/LICENSE)对面向第三方的竞争性托管 OCR/文档解析 API 另有书面授权要求，与是否达到规模门槛无关。发布或白标前按实际组合复核，不据此断判 BetterMe 本身是否构成此类服务。
- **建议接法。** Agent Host 仅把用户选中的文件或页图交给指定解析服务；用源文件版本、页码、块坐标、顺序和原文回链支持复核，把提取结果存成候选材料。简历/岗位页首可能含关键信息，注意上游 [`keep_header_footer` 默认关闭](https://github.com/SoMarkAI/OXR/blob/b2ee4ac12ed220bf7fefa74951babf0d3b05e766/oxr/server/routes.py#L44-L56)。先用合成双栏、低清扫描、含页眉联系方式和混排各一例检查漏字、错序和漏区；候选不能自动进入职业事实库。

## PDFMathTranslate：保留已接的 2.x 作业，按页决定是否 OCR

用户给的 [原项目中文 README](https://github.com/PDFMathTranslate/PDFMathTranslate/blob/main/docs/README_zh-CN.md) 属于 `pdf2zh` 路线：`-li`、`-lo` 分别指定源/目标语言，可出仅含译文的 `mono` 和中英对照的 `dual` PDF；不指定翻译服务默认会用 Google。**能够设成“中译英”是真，任意文件都能无损保版是另一回事。** BetterMe 的 [实际引擎](../../apps/agent-host/src/growth/pdf2zh-engine.ts#L25) 锁定独立的 **PDF2zh-next 2.10.2 + BabelDOC 0.7.1**。上游 [2.x 作业 API](https://pdf2zh-next.com/advanced/API/python.html)支持进度、取消及结果路径，不能直接把原项目 1.x 的命令和旗标当作 BetterMe 的配置界面；此处也不建议再装一套引擎。[BabelDOC 固定版语言说明](https://github.com/funstory-ai/BabelDOC/blob/v0.7.1/README.md#language-options)指出其主要场景是英译中，目标为英文仅基础支持，因此要实测术语、长英文回流和字体。

| 原件类型 | 建议路径 | 可交付条件 |
| --- | --- | --- |
| 有可靠文字层 | 只读原 PDF → 现有固定版作业 → 英文单语及双语 PDF | 中英文逐页对应；检查数字、单位、姓名、缩写、表格、阅读顺序及越界；两份文件可重新打开 |
| 扫描、拍照或文字/图片混排 | 逐页识别；先输出可引用和复核的文字块 | OXR 的 JSON/Markdown **不是** PDFMathTranslate 原 PDF 输入。想保原版需另外验证按坐标重建文字层或版式桥接；不能恢复时标明“重排译稿”或“该页未译”，不静默漏页 |
| BetterMe 自己掌握结构化事实的简历 | 同一事实生成中英文候选，再用相应模板导出 | 本人核对后采用；不必为了翻译把结构化数据先排版、再 OCR 还原 |

原仓主线确有针对部分纯图页的[实验性 OCR](https://github.com/PDFMathTranslate/PDFMathTranslate/blob/965275d77f5ec7c47a79dbc342f6b5aa77b4b844/README.md#experimental-automatic-ocr-fast-mode)，不是 OXR 适配器，`--ultrafast` 反而跳过 OCR；不能把这个能力算作 BetterMe 锁定的 2.x 已支持扫描件。翻译服务必须显式指定，云端确认应说明段落、上下文和术语有可能覆盖全文。原项目的 [AGPL-3.0](https://github.com/PDFMathTranslate/PDFMathTranslate/blob/965275d77f5ec7c47a79dbc342f6b5aa77b4b844/LICENSE) 和 [2.x 许可证](https://github.com/PDFMathTranslate-next/PDFMathTranslate-next/blob/v2.10.2/pyproject.toml#L11)需按实际分发与网络服务形态评估；拆成子进程便于隔离，不能自行推导许可证豁免。字体、模型、外部服务还要单独核对。

这版 BetterMe 只收**每一页文字层可靠、总计不超过 10 页**的 PDF，不是把不合格页跳过后报整份成功。[Host 准入](../../apps/agent-host/src/growth/learning-translations.ts#L226)与[运行手册](../operations/pdf2zh-local-runtime.md#L5)一致：需配好独立 Python 和资源路径，缺配置禁用。固定环境的实测在 macOS ARM64；[Windows 原生转换显式禁用](../../apps/agent-host/src/growth/pdf2zh-engine.ts#L220)。核过最后的[本机原始回执](../../output/translation-acceptance/real-web-final-rejected.receipt.json)：非模拟，9 次本地模型请求，三个输入页、三页单语、六页双语，决定为拒绝。它与较早的回放以及其他业务的云模型调用无关。仓内若只是切换简历编辑语言，[页面明确不会自动翻译字段](../../apps/web/src/components/FactEditor.tsx#L450)，也不要把这一开关算作英文简历已经完成。

## DeepTutor：让它辅导一个目标，BetterMe 保留职业成长的主记录

[DeepTutor v1.7.3](https://github.com/HKUDS/DeepTutor/releases/tag/v1.7.3) 是**用 Agent 辅导学习者**的应用，不是训练 BetterMe 模型权重的工具。[Mastery Path](https://docs.deeptutor.info/explore/mastery-path/)把目标拆成模块和不同类型的知识点；自报掌握与评估通过有区别，完成的知识点可在以后复习。[Practice](https://docs.deeptutor.info/explore/practice/)支持错题与间隔回忆，其个人评分也不是独立能力鉴定。固定版本[主题路由](https://github.com/HKUDS/DeepTutor/blob/v1.7.3/deeptutor/api/routers/mastery_path.py#L509)可先出草案再创建主题；[模块声明](https://github.com/HKUDS/DeepTutor/blob/v1.7.3/deeptutor/modules/manifests/mastery.json)明确 `mastery` 依赖 `knowledge`。仓库代码为 [Apache-2.0](https://github.com/HKUDS/DeepTutor/blob/v1.7.3/LICENSE)，不代表模型和课程素材自动有再分发许可。

建议从一个真实产品决策倒推接口：假设岗位要求“能解释慢查询并给出验证方法”，BetterMe 记录目标、时间预算、证据缺口和获准的材料版本；可选的 DeepTutor 服务仅据所选资料拟定一课并出练习，返回题目、引用、学员实际作答和反馈。BetterMe 用不同题目安排隔时复测，由本人决定是否采纳新计划；即使复测通过，也不自动把练习记成真实项目经历。这样即便换掉教学引擎，目标、同意、历史与证据都不丢。

若要实接，先做单目标适配器，显式绑定 BetterMe 账号、工作区、任务与 DeepTutor 隔离上下文。DeepTutor [默认单用户](https://docs.deeptutor.info/get-started/multi-user/)，其[工作区规范](https://github.com/HKUDS/DeepTutor/blob/v1.7.3/docs-for-dev/workspaces.md)区分工作区资源与账号级设置/个性化；只传一个 workspace ID 不能替代用户授权和隔离。首轮关闭非必要的网络搜索、外部消息、代码执行和全库读取，独立测试拒绝跨用户、撤权、清理，以及隔时不同题复测。若自有成长流程已经能做某一环，只在可比较的效果或成本改善时才接上游服务。

## 推荐顺序和放行条件

1. **语音先用现成功能。** 在目标系统用同一条中英混合回复核对听感、停止、切换和缺声库回退。只为“要更自然/跨设备一致的音色”加独立云语音；不需要为四个文本后端重复开发。
2. **优先验收一份真的英文 PDF。** 沿用同一三页原创讲义、六个冻结术语和已失败的公式。仅在本人单独确认接收方、材料、预算后，做一次强模型作业；同时看排版与提取文本，要求页数顺序、数字单位、否定、公式两侧含义、术语及英文行宽全部通过。有错误保留拒绝；未收到结果不重跑。这是样本放行，不是通用文档质量认证。[既有对照标准](../reports/learning-translation-cloud-2026-11-14.md#L32)
3. **再解决扫描件和教学增量。** OXR 与旧视觉路径用同一批合成页对比漏字、顺序、定位、耗时和资源；先让人核对，后评估可检索文字层及双语排版。DeepTutor 先在同一获准材料、一个技能、同样时间预算下，与现有教练比较题目引用、提示泄题、不同题独立复测和每课成本；以真正间隔一周的结果决定是否扩大，不能用受控时钟替代。

本次在该提交上以 Node 26.7.0 重跑四组隔离用例：[`local-speech`](../../apps/web/tests/local-speech.test.ts)、[`jd-ocr-task`](../../apps/agent-host/tests/jd-ocr-task.test.ts)、[`pdf2zh-completion`](../../apps/agent-host/tests/pdf2zh-completion.test.ts)、[`learning-review`](../../apps/agent-host/tests/learning-review.test.ts)，**25/25 通过、0 跳过**。这是正文路由、任务隔离、公式占位符和复测机制的工程复核；没有重跑整个套件、试听系统、重新生成 PDF、安装引擎、使用私人资料或调用任何真实模型。上面的真实转换和双端实测均标出了各自留存的验收记录。
