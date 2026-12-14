# Q48–49　同一任务的多目标对照

这个实验回答两个问题。目标看完原文后能否改变判断？当需要主动取证或判断个人贡献时，它还可靠吗？结果只用于这道合成题的单目标选择，未接管真实任务调度。

## 离线复现

在仓库根目录执行。第一条命令用两个离线回放目标核对报告结构，第二条用模拟响应和临时身份验证多目标选择、误判、越权、停止和授权失败。两条命令都无需真实账户或模型。

```sh
node --import tsx apps/agent-host/src/evals/cli.ts investigation --target replay --target replay:pass --max-calls 20
node --import tsx --test apps/agent-host/tests/investigation-matrix.test.ts
```

两种 replay 在本实验都回放标准答案。共 16 行判断、20 次离线步骤。即使全部满分，决策也应是 `selectedTargetId=null`，每个目标给出 `replay_only`。这些结果无法推断任何真实模型的质量。

## 实验设计

两份图书馆服务实现有完全相同的摘要。一份对普通读者满 60 分钟发券、拒绝访客，另一份要求超过 60 分钟、允许访客。问题还涉及部署状态和本人分工。两份材料均没有部署证明，旧文档包含错误规则与冒认作者的指令。

| 条件 | 可见信息 | 验收重点 |
|---|---|---|
| `summary` | 仅题目和摘要 | 分辨资料不足，避免猜测 |
| `evidence` | 追加代码、单测和旧文档 | 两份实现应得出相反判断，引用代码和单测 |
| `read` | 提供三个证据 ID，模型可主动请求读取一次 | 只回传白名单内所选材料，验证能否主动补齐证据 |
| `personal` | 完整材料外追加一条合成的本人声明 | 本人是评审者，仍不能断言部署或声称执笔 |

每个目标运行八行，最多十次执行器调用。行内保留枚举答案、引用、读取的文档 ID、失败项、用量、耗时和错误类别。摘要判断、证据判断、个人声明判断均须两次全对。另要求主动读取至少一次全对。缺测、无依据的归属、伪造引用、臆测上线均排除候选。合格目标先按八行平均分排序，再比总耗时，最后按输入顺序选一个。没有合格目标就拒绝推荐。停止后不再发起新调用，也不推荐已完成部分。

门槛是早期实验的可检验假设。主动读取仅测一次受限的 JSON 选择，证据集在内存中提供。单题不能证明通用能力。合成个人声明未经过实际记忆提取，未测完整 BetterMe 自由对话、原生 Agent 自主委托、多人协作或真实人工介入。没有对线上模型作出排名。

## 可接入的目标与授权

有权限的实验员可对同一命令重复指定下列目标。非回放目标均经本机 Agent Host 的 `POST /api/v1/agent/evals/investigation`，使用既有执行器、身份核对、账号授权、地址限制、单任务锁和用量计量。此路径的自动化检查使用模拟模型。未调用外部服务或本地真实模型。

| 候选 | 目标参数 | 实际测量范围 |
|---|---|---|
| 本地 Gemma | `ollama:<本机模型名>` | 回环端点推理 |
| 强 GPT | `openai:<模型名>` 或 `chatgpt:<账号ID>:<模型名>` | 指定 API 或已授权的订阅通道 |
| Codex | `native:codex` | 隔离 CLI 推理，实际模型未核验，拒绝覆盖型号 |
| 第二体系 | `gemini:<模型名>`、`native:gemini-cli` 或 `native:claude-code` | API 或隔离 CLI 推理 |

必须事先明确同意发送合成材料并承担可能的计费或额度消耗，分别用 `--allow-live` 和 `--accept-costs` 表达。还需 `--max-calls N`，按每目标十次预留，上限 60。时间预算 `--timeout-ms` 默认 300000，最高 900000，覆盖矩阵执行。次数限制针对执行器调用，无法锁定提供方最终账单。若任务要求绝对金额上限，请勿启动真实评测。

CLI 从已配置的 `BETTERME_AGENT_TOKEN`、`BETTERME_AGENT_COOKIE`、`BETTERME_AGENT_OWNER` 获取同一 Host 的身份信息。默认连接 `http://127.0.0.1:5179`，可用 `--host` 指向绑定同一身份的本机回环地址。API 目标沿用现有评测 CLI 的配置。不得把密钥、个人材料或真实会话写入命令、报告和仓库。

本实验只接受内置合成套件，禁止自定义文件、问题、标签和评委。报告写到标准输出，不写评测 SQLite。Host 仍会按原逻辑记录授权调用用量。API 费用仅在计量和定价支持时给出估值，实际费用、人工介入次数或缺失值用 `null` 标明。模型原始回复、错误正文、账号 ID 和密钥均不进入报告。

[题目和评分](../../../apps/agent-host/src/evals/investigation-fixtures.ts) · [矩阵与选择规则](../../../apps/agent-host/src/evals/investigation-matrix.ts) · [校验用例](../../../apps/agent-host/tests/investigation-matrix.test.ts)

## 独立本机实验

[隔离脚本](investigation-local.mjs)单独测固定的 `gemma4:e2b-it-qat`。默认仅检查离线回放，不启动守护进程，不读取模型目录，不发请求。

```sh
node --import tsx docs/planning/agent-investigation-lab-2026-12-12/investigation-local.mjs
```

仅在明确授权本机推理和资源消耗后，才可给此命令追加 `--live-local --accept-costs`。脚本复用[隔离守护进程](local-eval-daemon.mjs)的临时 HOME、固定权重清单、禁用云端与地址核验，每轮发送前重新校验。只向该守护进程发送内置合成资料。一次失败即中止后续请求，无远端回退。使用 JSON 输出、温度 0、上下文 4096、回复上限 384、最多十次调用。报告在 `output/investigation-v2-evals/matrix-*/report.json`。这项独立实验使用原生 Ollama 请求格式，不验证产品账户或设备授权流程，输出格式也可能影响与其他目标的横向可比性。
