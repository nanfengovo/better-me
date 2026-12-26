# P01 — DeepSeek 充值后真实候选回归（2026-12-24）

环境：本地真实 BetterMe 候选，agent-os base 05d5aac1，冻结输入 290 路径 SHA256 5fbb364dff0eb1b7dc44508800422c0778ea6ea8e1565268063b18c70f139351。用户确认充值后，在独立侧边验证会话同一虚构 P01 题目。未读简历/个人记忆、未调用外部工具、未自动发送额外任务。

| 项目 | 可核实回执 |
|---|---|
| 任务 | ct_47ed12755754b2defaf6a3a23cb02377 |
| 时间（北京时间） | 17:33:33.898 → 17:34:12.169；Host总耗时38.226秒 |
| 第一模型 | 20.824秒，15050/1653 tokens，首wire 4.752秒；document_candidate rejected 0.805ms |
| 第二模型 | 17.309秒，12336/1686 tokens；实际日志明确 `Declarative component rejected; repair only verified failed slots.` 与 `Declarative slot repair ...` |
| 终态 | awaiting_answer，meta.completeness=partial，0 blocks；模型2次、工具0次，没有第三次调模型 |

结论：计费恢复后 provider 已成功响应，但 **没有交付可用交互 UI**。第二次是本轮 L1 局部修复协议，而非完整问答重做，仍未成功。applyReplyBlockRepair 返回 ok:false；已有安全回执未保留第一失败精确字段/第二次失败原因，不能从老记录反推具体拒绝规则。下一版必须持久化受控字段/枚举诊断，并由 Harness 控制交互式重试预算；避免在首轮长耗时后继续无界等待。与充值前的 HTTP402 区分，不能归因于余额或宣称 UI 修复。

未测试：下一候选远端构建及真实商业模型、实际跨域、多轮可交互语义验收、Mac 桌面发布。未保留原始模型候选或敏感字段。
