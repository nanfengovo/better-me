# 账号级同步与设备级边界

## 目标与验收
同一 BetterMe 账号、同一 Host、同一业务 workspace 的 Chrome / IAB / Electron，应显示同一账号历史目录与真实任务运行状态；4/31 不再被误当成账号总量。已有本地历史从不同浏览器无损、幂等汇入；不可验证或受保护的历史只显示来源/限制，不自动变成可续发授权；后台任务原 ID/运行状态不变，GET 恢复绝不再发模型。并非跨独立 Host 云复制，后者需显式数据归属、搬迁与授权。

- P0 会话：Host owner+workspace/rootScope 权威目录、稳定 thread/lineage identity、分页和视图版本；历史消息按需取，客户端保留当前会话/本机草稿。既有 Host 任务 SQLite 作为运行/消息事实源，不重复拷贝整个任务日志。对未有 Host 绑定的旧纯文本完结历史做明确标记的幂等只读迁移；冲突保留两端，不做按时间覆盖。删除目录 tombstone，不能删除真实任务或让 stale 客户端复活记录。
- P0 默认模型：已保存模型凭据/连接本就 owner Host；浏览器保存的 active API profile pointer 无权威 default。新增 owner 级默认已保存远端 profile ID，严格校验存在及归属，不同步 API Key、明文 URL、本机地址。只作用于后续未绑定会话，当前会话显式选择或已运行/暂停任务保持精确原 runtime binding；冲突需要清晰区分默认/本地覆写，不静默换模型、重发或降级。
- P0 安全隔离发现：favorite-models.ts、ui-preferences.tsx 仍用未分 owner 的全局 localStorage；不得默认将旧全局偏好认领给当前账号。先独立 owner namespace，之后同步允许的偏好字段。主题/语言/工作空间主题、收藏等可同步用户偏好应紧凑 typed/CAS，收藏不能直接信任本机 baseUrl，设备模型需 capability 检测。
- P1 用户业务内容：正式简历/历史版本目前部分用 owner localStorage/IndexedDB；机会库及投递状态/笔记部分本地。先列权威域，复用已存在 Host job-service owner repository、learning/coach 记录，逐项版本/CAS与显式导入；不覆盖已确认简历或投递记录。
- P2 体验连续性：existing session-continuity 已同步 navigation/atlas/opportunities 部分状态，拆分账号搜索/业务偏好与设备相机/scroll/focus/dock/window/display；草稿、临时附件、未发送引导、授权路径与硬件、本机模型、本机代理不直接跨端复制。跨Host remote授权需要独立批准，不将同步账号等同于跨环境信任。

## 回归矩阵
同账号浏览器A/B各拥有不同历史→并集、重复同步无新增、同ID内容冲突保留/明确、冻结旧本地恢复不复活已删索引、切账号晚到请求无法更新新账户，运行中当前任务不会中止/重复发，重启只读恢复，受保护/截断历史不被误认为可继续推理。其他账号不能使用任何记录/默认模型；废弃凭据/不可用模型显式提示，禁止默认切换到付费或其他供应商。真实 Chrome/IAB/Electron 都要走实际入口；测试期间不迁移真实用户历史、不发模型或覆盖正在运行任务。合成测试不等于实际双浏览器验收。

## 当前阶段
10:14 用户确认执行。OpenCode 单轮快回复能力 P0 与当前任务独立，Host capability而非改数据位置。账号同步优先可靠目录/模型默认，其余域按风险逐项完成。现有 Mac swap 余量不足1GB；只轻量测试、不重启或推送，不宣称桌面/CI已完成。

## 10:25 实施检查点
- Host index `identity/conversation-index.ts` + owner domain route / owned-store 专用 namespace。稳定 canonical lineage ID、受保护/断链/冲突只读、summary分页total与viewRevision、CAS/tombstone、legacy plain message contentHash。7/7 隔离定向通过（包括稳定ID防复活、哈希一致性）。
- Web `account-conversation-index.ts` / `account-conversations.ts` / Companion 会话切换联动；Host total 独立，另计本机未同步。合并按同 owner、exact task/lineage ID，不按标题合并；Host详读确认后才恢复Rich UI且不发模型。去旧30项静默截断。旧纯文本显式导入（稳定hash、CAS、分批20、确认后复检、保留原本地；未确认/私源/附件/动作不导入），6/6组合测试含实际Host+OwnedStore CAS/hash合同 + 1/1主伴合成回归。取消引导旧notice已修。真实IAB在Host 13310重启后最初合并计数76、状态「同账号目录已核对 · 本机草稿独立」，Astra历史及原RFC草稿保留；随后前端改成Host权威计数与本机未同步数分开，最新真实侧边重复访问超时，尚未验证新计数实际值。无真实旧历史迁入/删除/数据写入；真实Chrome对照未跑。
- Host/Vault及 Web 账号默认API连接：专用 /default CAS 仅profileId/revision/status，现存同owner官方可信远端HTTPS配置、hasKey和解密绑定门禁，不同步密钥/本机路径/baseUrl。显式设置/清除/载入，fresh no-pointer 自动采用有效default；已有局部选择保留，失效/Host失败不静默填默认Gemini。隔离2+1定向通过。无实际用户凭据操作，独立Host尚非云同步。
- 旧Host空闲确认后 PID96959→13310正常监听，未覆盖安装包/推送。后续追加legacy contentHash的源改动尚未加载；等待本轮GenUI schema/renderer冻结一起重启。Mac swap约1GB，与现有大量未提交变更不宜做重型全量测试。

## 10:34 最终候选回执
- Host latest contentHash 及其他 P0/P1/P2 代码冻结后，确认 aggregate running=0，优雅重启 PID13310→43752，5179正常监听。实际 IAB q5 开自由对话：`账号会话 (74)`，弹层 `账号 74 条 · 另有本机未同步 2 条`，此前合并76与账号数分离。原 Astra 回复及模型选择保持、已完成1/3（33%）、独立草稿与原RFC待发送文本保留，未发模型、未迁移/删除真实历史、未切换用户Chrome。真实Chrome/桌面计数仍待对照，不声明已验证。
- 独立synthetic Chrome/IAB context各31同canonical IDs与account total，本机未同步1 vs 2；真实挂载hook及主伴测试延迟A目录/详情→切B→旧回包，无A闪现/selection/cache串入、无POST或模型。账户专项7/7、2/2 race、原Host CAS/hash检验与本机迁移门禁通过。用户须主动确认历史导入；未绑定旧历史仍独立可访问，不假称全量自动迁移。实际独立Host同步、简历资料/机会库/主题收藏后续域未实现。无推送、全仓typecheck/build/桌面安装或CI未验证。
