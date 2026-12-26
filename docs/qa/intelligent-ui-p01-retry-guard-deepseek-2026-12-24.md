# P01 Harness retry guard — actual DeepSeek side browser

2026-12-24 18:46 CST, real BetterMe local side browser, pre-launch 45/45 task journals read-only aggregate: 0 running, 7 paused, 6 ready; new Vite PID 97925 and Host PID 97957, Web 200, unauthenticated Host health 401. Same source candidate and same P01 synthetic prompt; no resumé sharing or tools, independent new chat. Full candidate manifest SHA256 50660484869543bf1d06088ab5645c5cce28b5cdc9f2c8374579e4a3717c25cc; source-only partition excludes apps/web/public, manifest 66eb0f2b1c65fe4850fd7e7dbb554c3ce2cf853dc8159e08ee1bf5d2e50cfb51. Remote both transfer attempts failed before Library receipt (300s blob timeout, 135MB and 22MB), no remote validation.

- Actual task `ct_f253a1792fd641ae0019fd4983876eee`: 18:46:19.214 created, 18:46:19.438 model call, 18:46:34.705 first received, 18:46:34.725 first rejected, 18:46:34.726 targeted repair dispatch, 18:46:52.351 repair received, 18:46:52.369 rejected, 18:46:52.388 terminal.
- Host activeMs 33073, two model calls, zero tools, awaiting_answer, completeness partial, zero blocks. Actual side browser displayed DeepSeek V4 Pro, partial delivery, 33.1s. No third request.
- Safe journal initial: invalid_reply_document_semantics, slot 0, `blocks[0].nodes[5].relations: declared relation must match actual visible projected geometry and valid shape references`.
- Safe journal patch: repair_validation_failed, validationCode invalid_reply_document_semantics, same field/feedback, index 0. Error diagnostics genuinely persisted from first and patch; no successful UI. Neither first model quality nor a valid interactive component can be inferred.
- Root-cause follow-up: inspect generic scene relation verification and guidance; make feedback actionable with specific relation/operand failure and allowed repair/omit only unsupported optional relation, retain actual intended behavior and semantic verification. Do not weaken schema, replace with fixed demo or blindly issue paid model requests.

Previous 17:34 DeepSeek 38.226 s / two calls / zero blocks; no exact rejection reason. Current 33.073 s not enough samples to claim speed improvement. 28/28 synthetic core tests verify stop-loss admission, not a hard first-call time limit; real long Neon retry guard still not revalidated. No commit/push/installed desktop update.

## 精确复查（仅该虚构任务）
- 首候选 scene node 5 声明 pointOnSegment(circle,path)、insideViewBox(path)，两项均为不支持的操作数类型。
- 补齐候选 scene node 5 又声明两项 pointOnSegment(circle,path)，其余两项 circle,line 结构上允许（未推断几何正确）。
- 现有 pointOnSegment 只允许 circle center 对有限直线 segment，insideViewBox 只支持 rect/circle/line/polygon，path/text 不能作为此类关系操作数。现有首轮及重试提示遗漏此关键约束。

## 第二候选 — 几何指导修正后（18:51–18:53）

- Host-only关系诊断、首轮作者及修复指导完善，22/22 定向通过，最终修正再16/16，ESLint0/diff-check。共享语义验证器未放宽；真实旧候选重放仍拒绝。
- 45/45 journal 无运行任务，正常SIGTERM旧Host，Vite管理器启动新Host PID4788（18:51:06，最后model-protocol改动18:51:01）。Web保持200；Host unauth 401。源文件manifest SHA256 63b9ad3382f72589e366d23fe2d93a4b627288ab81cc24f44ddb9b5c11a133d9；6 个源/测试文件与上一候选不同。
- 真实侧边新会话，DeepSeek V4 Pro同一P01。任务 ct_310190a4032bf5c26317b791f15c4d8e。18:52:39.404→18:53:16.037；36.740s active、2模型0工具、0 blocks、awaiting_answer partial；实际界面显示36.7s。没有第三次调用。
- 初轮精确拒绝：`nodes[7].relations[0]: pointOnSegment geometry_failed: circle center must lie on the finite line segment, not just its infinite extension; use one coordinate mapping`; `relations[1]: insideViewBox invalid operand: shape must be rect, circle, line or polygon (observed path); path/text are unsupported`。模型纠正了上次作为segment的path类型，但仍几何错误及另一项path不支持。
- 第二轮局部修复此次未到几何验收：`invalid_repair_patch`，`repairId: use the exact Host-issued repair ID.`。不是重复同一失败；随机ID复述是可以由Harness承担的机械协议任务。应保留可信回执/严格scope，模型只输出待替换块；拒绝未授权的变化及错误外部ID。
- 不继续盲调付费模型。需做修复ID职责归位的隔离Kernel/SDK回归；未推送或安装。远端仍因上传网络失败未测。

## 第三候选（18:59，代码及机制收尾；不再付费调用）

- 确认第二次补丁确实返回格式合格但值错误的64字符小写十六进制ID。专用本轮修复模型只返回 replacements；不再输入/输出 repairId。Host 在 writer lease 内检查当前账号、任务、turn、generation、source、runtime、调用计数及 abort 后以可信ID绑定；旧外部修复协议仍严格核对 ID，错误/多余字段与过期scope拒绝，已接受兄弟块不可变。
- 精确旧补丁隔离反事实回放：旧协议 identity 拒绝；新严格schema拒绝旧ID为额外字段；仅在离线测试剔除旧ID后仍因 path.d 及组合场景公式结构失败，无发布，无假称原补丁隐含成功。
- 37/37 隔离回归；Host完整源码 noEmit 初始发现12个真实错误，修复 ES2022 lastMatching、可选trace及类型收窄后1500级MiB预算(1536)实际 exit0；最后35/35相关运行时回归、ESLint0、diff-check通过。未降低配置。未运行全Web/Electron构建、Mac桌面安装与完整远端验证。
- 45/45 journal 0 running，正常重启Host13115（18:59:58），Web 200 / Host unauth 401；未发新模型请求。最终源码清单SHA256 28cd8e086be1f2fcd1de90a9b3adc7bf3097186c940e22f6b6f6caf97e573bde。未推送、未覆盖安装版，侧边页面保留实际partial对照结果。
