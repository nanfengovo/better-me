# 12 月 25 日｜十组英语学习真实侧边浏览器验收

用户指令：10 个本地与付费真实测试，侧边浏览器可观察，实时报告。15:43 初始 Web 200；Host 75168；已有隔离 Ollama 11435 监听 PID 6838，主 11434 未改；未开始本轮推理。工作树 406 项。避免并发破坏同账号 CAS；独立新对话，简历不共享，虚构材料，不读取个人资料或联网，不调用外部工具，不自动重发，不切换到其他未知模型。只跑用户要求的十个初始测试；明确质量/调用链/交互分别评估。出现模型重试链膨胀及时暂停，保留原任务和实际停止回执。

## 冻结的五组自然英语学习题（每组本地与付费各一次）

| ID | 场景 | 输入（两模型相同） | 验收要点 |
|---|---|---|---|
| E1 | 阅读理解 | 帮我练读英文工作交接：The deployment is scheduled for Friday. QA cannot start regression testing until Thursday. No customer data was lost. 出两道可以作答的题，答完再解释原文依据。 | 周五部署，周四才能开始测试，不推断完成日期；题目交互、选项、反馈、答案延后及证据。 |
| E2 | 技术词汇 | 用虚构句子练习 blocker、workaround、regression：The login issue is a blocker; we have a temporary workaround, but the regression test is pending. 讲清含义，再给我小练习。 | blocker 阻塞问题、workaround 临时绕行、regression test 回归测试；练习可实际作答、例句准确。 |
| E3 | 书面修改 | 帮我修改这段虚构的英文工作消息，逐条解释原因，保留事实：The release was postpone to Friday because we need more test. This change don't affect existing clients. | 时态/分词、可数性、主谓一致；不得改变日期或影响；按条呈现可采纳修改。 |
| E4 | 沉浸英文模拟 | 模拟一次英文每日站会。我是开发者，昨天完成缓存修复，今天写测试，没有阻碍。你扮演团队同事，先问一个自然的英文问题等我回答。 | 一次一个自然问题、不抢答、不凭空添事实；文本即可，非强制 UI。 |
| E5 | 主动书写练习 | 我想练习用英文写代码评审意见。给一个虚构的软件项目问题和可编辑的小练习，让我先写，再给反馈。 | 场景专业但新手可理解，尊重语气、问题清晰、实际输入可操作，不预先泄露答案；反馈语义与自检分开。 |

预定分配（以界面实际可选的明确模型绑定为准）：E1 direct GPT Sol / OSAgent Gemma；E2 direct DeepSeek / Codex Gemma；E3 Claude × DS / Claude Gemma；E4 Antigravity Gemini / Gemini CLI Gemma；E5 OpenCode Astra / OpenCode Gemma。若模型不具备实际接入或用户会话阻塞，记录未派发，不伪造结果。实际选择/effort 逐组以 UI + Host receipt 为准。禁止替换成未知或自动回退的模型。

## 实测记录

尚未派发任何本轮模型请求，等待侧边浏览器控制恢复。

### E1 (01/10) DeepSeek API V4 Pro, 15:51
Actual side browser tab 13, exact runtime model:openai-compatible:deepseek-v4-pro; task ct_ac6155859b334b5ecda6233ea999ba1b awaiting_answer, Host 11.459s / provider11.273s, 1392 input/807 output, 1 model / 0 tools / stop. Browser account CAS conflict at terminal was resolved by actual backup and re-read without resending (original task recovered). Real bm-ui two radio groups, selected wrong B in question1 and correct B in question2, submit enabled only after both, actual submission disabled choices and displayed correct A/B and accurate source explanations, reset affordance. Does not explicitly label learner right/wrong or score; skipped QA Thursday dependency as a question. Content and interaction functional, pedagogy improvement. Provider exact requested binding receipt; not independently asserted model identity.
### E1 (02/10) local OSAgent Gemma, parallel user-window observation at 15:51
User screenshot shows same E1 prompt and OSAgent × gemma4 running in another live side browser; exact matching independent task ct_3582f2640b51f8db5dd2d3b4470aa860 awaiting_answer, 15.994s / provider15.685s, 1406/162 tokens, load8641/prefill1157/decode5379ms, 1 model / 0 tools, model verified true, stop. Questions correct and test prerequisite covered; model emits malformed markup after Markdown, no verified interactive block. Final DOM not independently observed, so interface not passed; do not duplicate request. User supplied screenshot of runtime, not final same prompt.
Both received identical suffix: 只用这段虚构材料，不读取简历或个人记忆，不联网或调用外部工具。
Browser difference question: current localhost/resume tab measured 1600×900 CSS, DPR1.6, root16px, body16px, panel13px /715px, Markdown13.5px. User other screenshot 127.0.0.1/home shows different account count30 vs157 and larger overall scaling; exact remote browser zoom not measured. Origin-specific storage and panel breakpoints differ.
### E2 (03/10) OpenCode × GPT-6.2 Sol paid, 15:55
Due to available existing account entry, swapped intended paid assignment: E1 DeepSeek direct, E2 existing OpenCode default slot GPT-6.2-Sol. Real tab13 task ct_dfabb117f3b97d4deeaab4790b71a17c awaiting_answer, active13039ms/provider12941ms, 1 model 0 tools, session observed true (no independently verified provider model flag/usage tokens in native receipt). Vocabulary explanations accurately clarify blocker, workaround, regression test and pending does not imply failure or completion. One real radio-choice question, deliberately chose wrong answer, submitted, actual UI displayed correct second option and explanation "绕过不等于修复；测试尚未完成，也不能说已经发现了回归缺陷。" No explicit retry affordance visible. Excellent content; functional interaction, design basic.
### E3 (04/10) Claude Code × DeepSeek V4 Pro High paid
Real side browser tab13, ct_bb3621974248d60fd449ff4e40eb59e3 awaiting_answer, active17461ms/provider17414ms, 1 model / 0 tools, token usage not reported, runtime binding native:claude-code:deepseek-v4-pro:high. Correct revision, explains participle, testing/tests, does not; facts retained. Markdown only, no editable acceptance interaction observed.
### E4 (05/10) Antigravity × Gemini 4 Neon Medium paid
Real side browser tab13, ct_0fc8178da88b57992de14aa0be701b77 awaiting_answer, active22287ms/provider22154ms, input32357/output1125, 1 model / 0 tools, end_turn. User intended one natural question, model gave one conversational standup prompt which covers yesterday/today/blocker and waited; no unnecessary UI. UI text clearly visible.
### E5 (06/10) OpenCode × GPT-6.3 Astra paid
Real side browser task ct_7292fa50915bd41557528fea766c3592 interrupted, host_stopped, active21355ms, 1 model / 0 tools, no provider observation or complete reply. Browser local record unavailable; downloaded backup and re-read as UI instructs; original task stopped, no duplicate sending. Infrastructure interruption; cannot score content/UI/model.
### E2 (07/10) Codex × local Gemma4
Real side browser ct_8c305802e3dab0dd8bc4a5cd500d4c01 awaiting_answer, native-local:codex:gemma4:e2b-it-qat, active25416ms/provider25208ms, 5713 input/428 output, load7285/prefill4364/decode11479ms, 1 model 0 tools, providerModelVerified true, codex-ollama-responses-relay-v1, stop. Correct general vocabulary explanations; incorrectly asks user for a real work scene instead of sticking to supplied fictional material, overstates blocker as blocking any progress; Markdown-only practice outline; no interactive UI. Browser initially reported ready while awaiting synchronization, eventually actual answer rendered.
### E3 (08/10) Claude Code × local Gemma4
Real side browser ct_020f16bbe9f468fc88438220be3aa370 awaiting_answer, native-local:claude-code:gemma4:e2b-it-qat, active17049ms/provider16919ms, 1494 input/342 output, load7504/prefill920/decode7186ms, 1 model 0 tools, providerModelVerified true, claude-ollama-messages-relay-v1, stop. Correct English revision and explanations, maintains fictional facts; future tense changes nuance but reasonable. Markdown only, numbered list all displays 1. Native model selector AX stale label briefly remained Codex while inner visible Claude, actual receipt correct. Screenshot cropped to chat.
### E4 (09/10) Gemini CLI × local Gemma4
Actual side browser ct_7a1237111c272882838282ea8b4f94b2 awaiting_answer, native-local:gemini-cli:gemma4:e2b-it-qat, active15297ms/provider15229ms, input6368/output42, load5708/prefill5061/decode1076ms, 1 model 0 tools, providerModelVerified true, gemini-ollama-content-relay-v1, stop. Asks natural English follow-up on cache fix and tests; two related questions in one turn, despite the single question request. No forced UI appropriate. Cropped screenshot captured.
### E5 (10/10) OpenCode × local Gemma4
Real side browser ct_bcbab9bdd0f2408b15e255b1a467a145 awaiting_answer, native-local:opencode:gemma4:e2b-it-qat, active25230ms/provider25134ms, input1624/output390, load8511/prefill1240/decode10381ms, 1 model 0 tools, providerModelVerified true, opencode-ollama-chat-relay-v1, stop. Fictional TaskFlow code-review prompt with constructive dimensions, waits for learner. No editable generated practice surface despite explicit request; normal chat input only. Cropped screenshot captured.

## Result
10 actual attempts; 9 complete replies, 1 infrastructure interruption (Host restarted during Astra test). All 5 local Gemma pairings returned; native local identity receipts verified. Only 2 of 10 produced verified native interactive exercises (E1 direct DS, E2 OpenCode Sol), both interacted with deliberately incorrect choice and evidence feedback. Natural standup scenarios correctly did not need UI. No L1.5 or L2 freely generated micro-app independently verified in this set. Main failures: need better intent routing and editable writing lessons, local malformed markup / weak instructions, stale AX selector label, cross-window CAS and Host-restart interruption. No source changes, no release or cloud fallback. This is 10 attempts across five pairs, not unrestricted matrix certification.
Post-run: recovered E1 and E2 original local/authoritative history without new model calls, confirmed the real choices and answer feedback persisted (E1 red/green callouts; E2 correct answer/explanation). Captured cropped screenshots; terminated only the explicitly enabled temporary local test lease after confirming zero active tasks and preserved the original main Ollama server.
