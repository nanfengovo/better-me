# Intelligent UI 渐进式局部接收（2026-12-23）

## 首期边界
- 同一自由对话模型真实输出增量经 Host 现有 privacy gate，按 root-level reply blocks 拆分，发 declared / ready / degraded / awaiting_commit。仅独立 calculator / simulation 且契约、语义、风险等级都通过的局部块提前开放本地交互。模型生成 blockId 不作为身份。
- `reply_block_progress` 的实时 execution 观察流含经检查的纯本地声明；AG-UI 和 durable journal 只记录任务/尝试/序号/状态，不落盘未提交的模型内容。重连仍在同一 Host 活进程可回放；Host 重启后没有安全的实时内容则退回占位，不能假装恢复。
- Preview identity 使用 Host attempt UUID + block ordinal，状态按 owner/scope 隔离，在内存暂存；失败、取消、重试或身份变化清理。最终确认同任务、同块序号、同规范化完整声明才移交用户交互状态；已有最终状态优先。
- 保留全文交付校验与 Harness 工具授权。不开放提前导出、继续对话、审批、文件读取或其他外部操作。旧 bm-ui 和跨块引用继续等待全文提交。
- 原生适配使用实际已接受的消息帧；不得伪造 token 粒度。只能终态取得文本的协议走终态真实观察，不称为实时逐字生成。

## 验收口径
- 合成接收流：未闭合只有占位；合法块闭合后，不依赖后续块完成即可本地交互；非法/外部操作保持不可用；同 receipt 重放不重复，取消和二次尝试旧块不可操作。
- AG-UI / journal 不包含预提交块原文，owner lease 撤销不继续公开；身份切换不得恢复前账号 draft。
- 用户实际操作同一输入控件后，后续增量不重置（或最终发生更改时明确不迁移），全文提交后仅同声明保留状态。
- 分别记录首文字、首局部可交互、全文提交时间；真实商业模型输出质量和协议能力分开评价。单元/合成传输测试与真实产品入口验收分开。

## 暂缓
用户优先验证 Agent × 模型自由组合的真实调用。此轮不进一步扩展组件目录、生成代码沙盒或可塑数据模型，不重启正在使用的正式 Host。

## 传输接续
- OSAgent 合规自由回答使用原有 provider stream delta；私有文件、附件、受 pin 保护的模型路径继续等待最终回执。
- ACP 直接调用及统一 native-slot 均接收真实受许可 user-visible message chunk；统一槽独立复核 lease 与授权 generation，终态仅结算，不重复输出。
- Native API-key Codex 按已完成 agent message，OpenCode/Gemini CLI 按已接受的文本帧，Claude Code 与未知刷新凭据的 OAuth 模式按真正终态。不同粒度不伪造成逐字流。
- 隔离 Electron QA 新增显式 test-only background 开关；只允许非生产 loopback 端口、全新私有临时 profile，且不会显示激活窗口、注册全局快捷键或附加悬浮伴侣。正常安装版配置不变。
