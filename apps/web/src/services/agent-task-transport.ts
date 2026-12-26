import { z } from "zod";
import type { AgentTask } from "@better-me/agent-contracts";
import { agentOrigin, captureIdentityLease, IdentityBoundaryError, ownedFetch } from "../lib/identity";
import { isPetTaskRunOperation, recordPetTaskActivity } from "../lib/pet-task-activity";
import { readRuntimeConnection } from "../lib/runtime-connection";

export class AgentTaskClientError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly taskId?: string,
  ) {
    super(message);
    this.name = "AgentTaskClientError";
  }
}

export const taskIssueText: Record<string, string> = {
  grant_path_required: "请填写完整的本机项目目录或源码文件绝对路径。",
  grant_path_denied: "这个路径不存在、不可访问、经过符号链接，或不是允许授权的源码文件。请核对实际路径。",
  grant_too_broad: "授权范围过大或包含受限制目录，请选择具体项目目录或源码文件。",
  private_store_denied: "BetterMe 的账号、记忆、任务与凭据目录不能作为项目资料授权。",
  grant_unavailable: "该授权记录已不可用，请核对当前项目授权列表。",
  project_checkpoint_changed: "保存的断点或本轮输入已变化，请刷新后核对；未重新提交资料。",
  project_model_outcome_unknown: "上次模型调用的提交结果尚未确认。可以明确选择仅整理已取得证据，不会自动重发上一次调用。",
  tool_call_budget: "工具额度不足以执行下一步或完成来源核验。已有证据与用量保留，请在共识与进度调整根额度后恢复。",
  model_call_budget: "这个工作区的模型调用额度已用尽。可点击下方「+ 新建对话」开启独立干净会话（草稿保留），或在「共识与进度 → 任务 → 工作区共享额度」扩容后继续。",
  active_time_budget: "当前会话的主动运行时长已达单会话护栏。可点下方「+ 新建对话」切换干净会话，或直接一键扩容后继续；输入已保留，没有自动重发。",
  active_time_budget_estimate: "当前会话剩余主动运行时长不足以完成下一次模型推理。可点「+ 新建对话」开启新会话，或打开「共识与进度 → 任务 → 工作区共享额度」扩容后继续；输入保留，没有自动重发。",
  account_model_budget_exhausted: "当前 BetterMe 账号的模型调用总预算已达上限。可在「系统设置」查看并调整账号预算上限；输入保留，没有自动重发。",
  account_tool_budget_exhausted: "当前 BetterMe 账号的工具调用总预算已达上限。可在「系统设置」查看并调整账号预算上限；输入保留，没有自动重发。",
  root_runtime_binding_changed: "当前本机 Agent Host 仍使用旧版工作区模型锁定规则。更新服务后可在保留共享额度的情况下使用其他模型。未发送模型请求。",
  root_scope_changed: "父任务与工作区根账不一致，未继续或迁移旧授权。",
  root_scope_ambiguous: "工作区存在不唯一的根账，已停止派送；历史和用量保留。",
  root_scope_occupied: "当前工作区已有另一根账。未合并历史、免除旧用量或恢复授权，请核对两份记录。",
  scope_association_preview_changed: "旧任务或工作区状态已变化，请重新读取并核对整组记录；没有自动关联。",
  pause_before_scope_association: "旧任务组仍在运行。请先明确停止整组，再读取并核对关联。",
  task_scope_already_associated: "这份旧根账已经关联，不能覆盖到另一工作区；请刷新根账核对。",
  legacy_root_scope_required: "只能关联尚无工作区归属的原根任务，未改动历史。",
  invalid_task_scope_associations: "本机历史关联记录无法安全核对，已停止操作；原记录和用量保留。",
  child_budget_must_inherit_root: "子任务必须继承工作区根额度；请核对根任务预算，未自动扩额。",
  root_task_revoked: "工作区根任务已撤权，不能从其他入口继续发送。",
  pause_before_adjusting_budget: "请先停止整组运行，再核对根上限；没有自动中止或调额。",
  budget_below_usage: "根上限不能小于整组已经发生的用量；没有清零历史或修改额度。",
  task_revision_conflict: "任务状态已变化，请先读取现有结果；没有自动重发。",
  invalid_task_request: "本轮提交格式未通过任务校验，尚未发送模型。输入及交互选项保留，请核对当前对话后手动重试；没有自动重发。",
  replay_node_unavailable: "所选节点的输入或授权已变化，请刷新记录并核对可恢复的节点。",
  committee_wording_changed: "复核资料、报告或已批准措辞发生变化。请重新核对后再采用。",
  studio_source_changed: "引用的项目资料已变化。请重新复核后再采用。",
  studio_source_check_timeout: "引用的项目资料未在时限内完成核对。请确认资料仍可读取后再采用。",
  runtime_binding_changed: "此任务已固定使用原模型；请选回原模型继续，或明确创建新任务。工作区累计用量和原记录保留。",
  task_memory_invalidated: "训练复盘的授权、关联复测或来源版本已变化。请重新选择有效的记录。",
  task_memory_field_required: "请在本次写作的简历要点中选中这条面试追问关联的原文，然后重新授权。",
  runtime_authorization_changed_new_task_required: "模型端点或账号授权已变化，本任务未继续。",
  root_runtime_authorization_changed: "此工作区原先使用的模型连接或账号授权已变化，本次没有发送。请在「共识与进度 → 任务 → 工作区共享额度」查看原模型，再到「系统设置 → 工具与授权」核对来源。重新保存 Key 不会改绑旧任务。",
  task_images_not_supported: "所选底座不支持图片；图片完整保留，未丢弃或换用其他通道。",
  local_chat_context_limit: "本轮必需材料超过本地模型的上下文计划，草稿已保留。",
  local_chat_format_rejected: "本地模型或服务端拒绝当前结构化回复协议。该次没有有效生成，输入保留，未自动重发。",
  local_chat_thinking_unsupported: "本地模型不支持本轮要求的推理模式。该次没有有效生成，输入保留，未自动重发。",
  local_chat_option_rejected: "本地模型服务拒绝本轮请求选项。该次没有有效生成，输入保留，未自动重发。",
  invalid_local_decision_completion: "本地模型的决策回执不完整。请检查轨迹中的输入与输出用量，再从该节点重跑。",
  model_output_incomplete: "模型报告输出未完成；原始输出已保存，未自动续答或标记为完整。",
  decision_output_budget: "输出超过任务解析额度，完整原文已另存到本任务，没有裁短或自动重试。",
  project_context_changed: "项目共识或来源已变化，本轮已停止；请重新核对完整项目理解，没有自动采用候选或重置额度。",
  private_source_egress_denied: "私有来源受「仅本机处理」或指定云模型交集策略保护，已在发送前拦截（云端收到 0 个请求）。请切换至已开启 OLLAMA_NO_CLOUD=1 且具备本地权重的 Ollama 运行时，或重建不含私有来源的公开上下文继续。",
  local_runtime_changed: "本机推理运行时的模型权重、Modelfile 或禁云状态在执行期间发生变化，本次结果未采用。",
  pinned_commit_unavailable: "该锁定版本的检索未完成：无法从远端获取锁定提交，未对新提交执行检索。",
  platform_access_restricted: "目标平台受登录墙或人机验证限制，BetterMe 不会绕过验证码或读取浏览器 Cookie；请先导出到本地目录再授权读取。",
  ssrf_blocked_host: "目标主机属于内网或保留地址，未登记受信内网实例前已拒绝访问。",
  ssrf_blocked_private_ip: "目标地址解析到私有或保留 IP，已被安全边界拦截。",
  credential_origin_mismatch: "平台凭据绑定实例与目标地址不一致，已拒绝发送凭据。",
  credential_encryption_unavailable: "本机 OS 安全加密后端不可用，已拒绝明文保存凭据。",
  remote_auth_required: "目标私有来源需要有效的只读平台凭据，请在「设置 → 外部来源与凭据」中配置。",
  no_private_sources_to_strip: "当前会话没有需要剥离的私有来源。",
  operation_failed: "模型调用失败，服务商拒绝了此次请求或返回了异常。常见原因：所选模型不支持当前对话接口、无调用权限、API Key/配额受限，或网络代理异常。建议在上方切换为「推荐可用」的对话模型后重试。",
  native_provider_error: "CLI 推理请求失败，服务商未提供可安全识别的错误码。草稿保留，未自动重发。",
  model_provider_400_unsupported_parameter: "服务商确认错误类别 unsupported_parameter（HTTP 400），具体不兼容字段未确认。草稿保留，未自动重发。",
  model_provider_400_unknown_parameter: "服务商确认错误类别 unknown_parameter（HTTP 400），具体不兼容字段未确认。草稿保留，未自动重发。",
  model_provider_400_unsupported_value: "服务商确认错误类别 unsupported_value（HTTP 400），具体不兼容字段未确认。草稿保留，未自动重发。",
  model_provider_400_missing_required_parameter: "服务商确认错误类别 missing_required_parameter（HTTP 400），具体不兼容字段未确认。草稿保留，未自动重发。",
  model_provider_400_invalid_value: "服务商确认错误类别 invalid_value（HTTP 400），具体不兼容字段未确认。草稿保留，未自动重发。",
  model_provider_400_invalid_request_error: "服务商确认错误类别 invalid_request_error（HTTP 400），具体不兼容字段未确认。草稿保留，未自动重发。",
  model_provider_400_max_tokens: "服务商拒绝 max_tokens 参数（HTTP 400）。草稿保留，未自动重发。",
  model_provider_400_temperature: "服务商拒绝 temperature 参数（HTTP 400）。草稿保留，未自动重发。",
  model_provider_400_max_completion_tokens: "服务商拒绝 max_completion_tokens 参数（HTTP 400）。草稿保留，未自动重发。",
  model_provider_400_max_output_tokens: "服务商拒绝 max_output_tokens 参数（HTTP 400）。草稿保留，未自动重发。",
  model_provider_400_input: "服务商拒绝 input 参数（HTTP 400）。草稿保留，未自动重发。",
  model_provider_400_tools: "服务商拒绝 tools 参数（HTTP 400）。草稿保留，未自动重发。",
  model_provider_400_tool_choice: "服务商拒绝 tool_choice 参数（HTTP 400）。草稿保留，未自动重发。",
  model_provider_400_parallel_tool_calls: "服务商拒绝 parallel_tool_calls 参数（HTTP 400）。草稿保留，未自动重发。",
  model_provider_400_reasoning: "服务商拒绝 reasoning 参数（HTTP 400）。草稿保留，未自动重发。",
  model_provider_400_text: "服务商拒绝 text 参数（HTTP 400）。草稿保留，未自动重发。",
  model_provider_400_include: "服务商拒绝 include 参数（HTTP 400）。草稿保留，未自动重发。",
  model_provider_400_store: "服务商拒绝 store 参数（HTTP 400）。草稿保留，未自动重发。",
  model_provider_400_prompt_cache_key: "服务商拒绝 prompt_cache_key 参数（HTTP 400）。草稿保留，未自动重发。",
  model_provider_400_client_metadata: "服务商拒绝 client_metadata 参数（HTTP 400）。草稿保留，未自动重发。",
  model_provider_400_model: "服务商拒绝 model 参数（HTTP 400）。草稿保留，未自动重发。",
  model_provider_400: "服务商拒绝了请求参数（HTTP 400）。该模型可能不支持当前对话格式或结构化输出，建议换用常规对话模型（如 flash / pro）。",
  model_provider_401: "身份认证失败（HTTP 401）。请检查 API Key 是否正确、是否过期或包含多余空格。",
  model_provider_402: "服务商账户余额不足或尚未开通计费（HTTP 402）。请检查账户余额后再试。",
  model_provider_403: "无权访问该模型或所在地区受限（HTTP 403）。请核对 API Key 权限、代理地区，或切换其他可用模型。",
  model_provider_404: "当前 API 地址下找不到该模型（HTTP 404）。模型名称可能已下线、仅限内测或拼写有误，请点击「刷新列表」并选择「推荐可用」模型。",
  model_provider_408: "模型服务商响应超时（HTTP 408）。请稍后重试或检查网络与代理设置。",
  model_provider_422: "请求内容无法被该模型处理（HTTP 422）。建议更换其他对话模型重试。",
  model_provider_429: "当前模型请求过于频繁，或免费/付费额度已用尽（HTTP 429）。输入保留，没有自动重发；可切换其他可用账号/模型后重试。",
  antigravity_quota_exceeded: "当前 Antigravity 账号额度已用尽或触发限流（HTTP 429）。输入保留，没有自动重发；可切换其他 Antigravity 账号或已授权通道后重试。",
  rate_limited: "当前 CLI 账号触发限流或额度已用尽（HTTP 429）。输入保留，没有自动重发；可切换其他账号槽位或已授权通道后重试。",
  subscription_sharing_usage_limit_exceeded: "当前 ChatGPT 套餐账号额度已用尽（HTTP 429）。输入保留，没有自动重发；可切换其他账号或已授权通道后重试。",
  model_provider_500: "模型服务商服务器内部错误（HTTP 500），并非你的配置问题，请稍后重试。",
  model_provider_502: "模型服务商网关异常（HTTP 502），请稍后重试或检查代理链路。",
  model_provider_503: "模型服务商当前过载或暂时不可用（HTTP 503），请稍后重试或切换其他模型。",
  model_provider_504: "模型服务商网关超时（HTTP 504），请稍后重试或检查网络代理。",
  native_cli_codex_request_400: "Codex CLI 请求被服务商拒绝（HTTP 400），具体不兼容字段未确认。此通道与直连聊天协议可能不同；草稿已保留，没有自动重发。",
  native_cli_codex_relay_unverified: "Codex 官方接口适配通道未收到与所选模型一致的完整终态。草稿已保留，未自动重发；请先同步原任务记录。",
  native_cli_claude_relay_unverified: "Claude Code 接口适配通道未收到与所选模型一致的完整终态。草稿已保留，未自动重发；请先同步原任务记录。",
  native_cli_no_progress_timeout: "本机 CLI 在等待窗口内没有有效进度，已停止本地等待。草稿保留，没有自动重发；远端结果未确认，请先同步原任务记录。",
  native_cli_hard_timeout: "本机 CLI 达到本地执行时限，已停止本地等待。草稿保留，没有自动重发；远端结果未确认，请先同步原任务记录。",
  native_cli_timeout_unconfirmed: "本机 CLI 等待超时，具体停止阶段未确认。草稿保留，没有自动重发；远端结果未确认，请先同步原任务记录。",
  native_cli_proxy_blocked: "本机 CLI 代理明确拦截了非公开网络地址。草稿保留，没有自动重发；远端结果未确认，请先核对代理和原任务记录。",
  model_provider_timeout: "连接模型服务商超时。请检查本机网络与代理设置，或确认目标 API 地址可访问。",
  model_provider_network: "无法连接到模型服务商接口。请检查 API Base URL、代理设置（若使用本地 Ollama，请先确认本地服务已启动）。",
  antigravity_auth_required: "Antigravity CLI（agy acp）尚未完成一次性 Google 浏览器登录授权（它与 BetterMe 账号登录、Antigravity 桌面端或 Gemini CLI 凭据互不共用）。输入草稿已保留，未自动重试；请点击下方「使用 Google 账号登录」完成授权后即可继续发送。",
  antigravity_not_installed: "未检测到本机 Antigravity CLI（agy），请先安装 Antigravity 应用或 CLI，或切换其他可用模型。",
  antigravity_runtime_unavailable: "当前本机 Agent Host 未启用 Antigravity ACP 服务，请重启本地服务或切换其他可用模型。",
  antigravity_acp_timeout: "Antigravity ACP 本地等待超时。输入已保留，未自动重发。新版会对已开始的会话尽力取消，旧记录可能未发取消请求；远端是否结束仍未确认。请先核对原任务状态；如切换模型并主动发送，将发起一次新调用。",
  antigravity_config_unconfirmed: "Antigravity 未确认所选模型、推理强度或权限配置，已停止且未发送模型请求。输入已保留，请核对模型设置。",
  antigravity_effort_unsupported: "当前模型不支持所选推理强度，已停止，未自动切换档位或发送请求。",
  antigravity_acp_error: "Antigravity ACP 服务未能完成当前请求，输入草稿已保留；请检查登录状态、网络代理或稍后重试。",
  antigravity_process_exited: "Antigravity ACP 子进程意外退出，输入草稿已保留，未自动重试；请重试或切换其他模型。",
  antigravity_spawn_failed: "无法启动本机 Antigravity ACP 进程，请检查 agy CLI 是否可正常执行，或切换其他模型。",
  acp_method_unsupported: "当前本机 Antigravity CLI 版本不支持该 ACP 协议方法，请升级 agy CLI 后重试。",
  acp_invalid_session: "Antigravity ACP 未能返回有效会话标识，输入草稿已保留；请重试或重新授权。",
  acp_invalid_initialize: "Antigravity ACP 初始化响应无效，请检查 agy CLI 状态后重试。",
  acp_stdin_closed: "Antigravity ACP 标准输入通道已关闭，输入草稿已保留；请重试。",
  acp_frame_too_large: "Antigravity ACP 单帧数据超出安全上限，请缩短单次输入后重试。",
  acp_client_closed: "Antigravity ACP 连接已关闭，请重试。",
  acp_service_closed: "Antigravity 服务已关闭，请刷新或重启本地 Agent 服务后重试。",
  invalid_free_chat_reply: "模型未能按结构化协议返回完整答复，输入草稿已保留，未自动重试；请再试一次或开启新对话。",
  invalid_plain_chat_reply: "模型回复未通过校验，系统未自动重试。使用智能交互时，可修改问题后在原对话继续发送。",
  decision_repair_exhausted: "多次尝试后，回复仍未通过校验。可从原任务继续，或调整要求后重试。",
  chat_delivery_retry_exhausted: "修正后的内容仍未通过校验，本轮已停止。可以修改问题后接着聊。",
};

const taskIssueTextEn: Record<string, string> = {
  local_chat_format_rejected: "The local model or server rejected the structured reply format. No valid generation; input retained and not automatically resent.",
  local_chat_thinking_unsupported: "The local model does not support the requested reasoning mode. No valid generation; input retained and not automatically resent.",
  local_chat_option_rejected: "The local model server rejected the request options. No valid generation; input retained and not automatically resent.",
  replay_node_unavailable: "The input or authorization changed. Refresh the history and choose an available checkpoint.",
  committee_wording_changed: "The review input, report or approved wording has changed. Review the proposal again before applying it.",
  studio_source_changed: "The cited project source has changed. Run a new review before applying the wording.",
  studio_source_check_timeout: "The cited project source could not be checked in time. Confirm that the source is still available before applying the wording.",
  tool_call_budget: "This workspace has reached its tool-read budget limit. Open Shared Memory → Tasks → Shared workspace budget to review usage and raise the limit; your draft is preserved and was not resent automatically.",
  model_call_budget: "This session has reached its model-call limit. Start a new chat below for a fresh session with clean context (your draft is preserved), or expand the limit under Shared Memory → Tasks → Shared workspace budget.",
  active_time_budget: "This session reached its active runtime guard. Start a new chat below for a clean session, or expand the budget in 1 click; your draft is preserved and was not resent automatically.",
  active_time_budget_estimate: "Remaining active runtime in this session is too low for the next model call. Start a new chat or raise the limit under Shared Memory → Tasks → Shared workspace budget; your draft is preserved and was not resent automatically.",
  account_model_budget_exhausted: "Your BetterMe account model-call budget limit has been reached. Review or raise your account budget in System Settings; your draft is preserved and was not resent automatically.",
  account_tool_budget_exhausted: "Your BetterMe account tool-call budget limit has been reached. Review or raise your account budget in System Settings; your draft is preserved and was not resent automatically.",
  operation_failed: "The model request failed or was rejected by the provider. Common causes: the model does not support this chat endpoint, lacks access/quota, or network/proxy failed. Try switching to a recommended chat model above.",
  native_provider_error: "The CLI inference failed without a safely identifiable provider error code. Draft preserved; not automatically resent.",
  model_provider_400_unsupported_parameter: "Provider confirmed error category unsupported_parameter (HTTP 400); the incompatible field is unconfirmed. Draft preserved, not automatically resent.",
  model_provider_400_unknown_parameter: "Provider confirmed error category unknown_parameter (HTTP 400); the incompatible field is unconfirmed. Draft preserved, not automatically resent.",
  model_provider_400_unsupported_value: "Provider confirmed error category unsupported_value (HTTP 400); the incompatible field is unconfirmed. Draft preserved, not automatically resent.",
  model_provider_400_missing_required_parameter: "Provider confirmed error category missing_required_parameter (HTTP 400); the incompatible field is unconfirmed. Draft preserved, not automatically resent.",
  model_provider_400_invalid_value: "Provider confirmed error category invalid_value (HTTP 400); the incompatible field is unconfirmed. Draft preserved, not automatically resent.",
  model_provider_400_invalid_request_error: "Provider confirmed error category invalid_request_error (HTTP 400); the incompatible field is unconfirmed. Draft preserved, not automatically resent.",
  model_provider_400_max_tokens: "Provider rejected max_tokens (HTTP 400). Draft preserved; not automatically resent.",
  model_provider_400_temperature: "Provider rejected temperature (HTTP 400). Draft preserved; not automatically resent.",
  model_provider_400_max_completion_tokens: "Provider rejected max_completion_tokens (HTTP 400). Draft preserved; not automatically resent.",
  model_provider_400_max_output_tokens: "Provider rejected max_output_tokens (HTTP 400). Draft preserved; not automatically resent.",
  model_provider_400_input: "Provider rejected input (HTTP 400). Draft preserved; not automatically resent.",
  model_provider_400_tools: "Provider rejected tools (HTTP 400). Draft preserved; not automatically resent.",
  model_provider_400_tool_choice: "Provider rejected tool_choice (HTTP 400). Draft preserved; not automatically resent.",
  model_provider_400_parallel_tool_calls: "Provider rejected parallel_tool_calls (HTTP 400). Draft preserved; not automatically resent.",
  model_provider_400_reasoning: "Provider rejected reasoning (HTTP 400). Draft preserved; not automatically resent.",
  model_provider_400_text: "Provider rejected text (HTTP 400). Draft preserved; not automatically resent.",
  model_provider_400_include: "Provider rejected include (HTTP 400). Draft preserved; not automatically resent.",
  model_provider_400_store: "Provider rejected store (HTTP 400). Draft preserved; not automatically resent.",
  model_provider_400_prompt_cache_key: "Provider rejected prompt_cache_key (HTTP 400). Draft preserved; not automatically resent.",
  model_provider_400_client_metadata: "Provider rejected client_metadata (HTTP 400). Draft preserved; not automatically resent.",
  model_provider_400_model: "Provider rejected model (HTTP 400). Draft preserved; not automatically resent.",
  model_provider_400: "The provider rejected the request parameters (HTTP 400). This model may not support standard chat or structured output; try a standard chat model.",
  model_provider_401: "Authentication failed (HTTP 401). Check that your API key is valid and has no extra spaces.",
  model_provider_402: "Insufficient account balance or billing required (HTTP 402). Check your provider billing status.",
  model_provider_403: "Access denied or region restricted (HTTP 403). Check API key permissions, proxy region, or try another model.",
  model_provider_404: "Model not found at this API endpoint (HTTP 404). It may be retired or restricted; refresh the model list and choose a recommended model.",
  model_provider_408: "The model provider timed out (HTTP 408). Retry shortly or check your network/proxy.",
  model_provider_422: "The model could not process this request (HTTP 422). Try another chat model.",
  model_provider_429: "Rate limit exceeded or quota exhausted (HTTP 429). Your draft is preserved and was not resent automatically; switch to another account or model to retry.",
  antigravity_quota_exceeded: "Antigravity account quota exhausted or rate limited (HTTP 429). Your draft is preserved and was not resent automatically; switch to another Antigravity profile or authorized provider.",
  rate_limited: "CLI account rate limited or quota exhausted (HTTP 429). Your draft is preserved and was not resent automatically; switch to another account slot or authorized provider.",
  subscription_sharing_usage_limit_exceeded: "ChatGPT plan usage limit reached (HTTP 429). Your draft is preserved and was not resent automatically; switch to another account or authorized provider.",
  model_provider_500: "Provider server error (HTTP 500). This is on the provider side—try again shortly.",
  model_provider_502: "Provider bad gateway (HTTP 502). Retry shortly or check your proxy.",
  model_provider_503: "Provider temporarily overloaded or unavailable (HTTP 503). Retry shortly or try another model.",
  model_provider_504: "Provider gateway timed out (HTTP 504). Retry shortly or check your network.",
  native_cli_codex_request_400: "Provider rejected the Codex CLI request (HTTP 400). The incompatible field is unconfirmed. This channel may use a different wire contract than direct chat; draft preserved, not automatically resent.",
  native_cli_codex_relay_unverified: "The Codex public Responses relay did not verify a complete terminal result for the selected model. Draft preserved; not automatically resent. Sync the original task first.",
  native_cli_claude_relay_unverified: "The Claude Code public API relay did not verify a complete terminal result for the selected model. Draft preserved; not automatically resent. Sync the original task first.",
  native_cli_no_progress_timeout: "The local CLI made no observed progress within its wait window and local waiting stopped. Draft preserved, not automatically resent; remote outcome unconfirmed. Sync the original task first.",
  native_cli_hard_timeout: "The local CLI reached its execution deadline and local waiting stopped. Draft preserved, not automatically resent; remote outcome unconfirmed. Sync the original task first.",
  native_cli_timeout_unconfirmed: "The local CLI timed out with no confirmed stopping phase. Draft preserved, not automatically resent; remote outcome unconfirmed. Sync the original task first.",
  native_cli_proxy_blocked: "The local CLI proxy explicitly blocked a non-public network address. Draft preserved, not automatically resent; remote outcome unconfirmed. Check proxy settings and the original task first.",
  model_provider_timeout: "Connection to the model provider timed out. Check your network, proxy settings, or API Base URL.",
  model_provider_network: "Could not reach the model provider endpoint. Check the API Base URL, proxy settings, or local Ollama server.",
  antigravity_auth_required: "Antigravity CLI (agy acp) needs its own one-time Google browser sign-in (separate from BetterMe login, Antigravity Desktop IDE, or Gemini CLI). Your draft is preserved; click Sign in with Google below and retry.",
  antigravity_not_installed: "Antigravity CLI (agy) was not found on this machine. Install Antigravity CLI or switch to another model.",
  antigravity_runtime_unavailable: "Antigravity ACP service is unavailable on Agent Host. Restart the local server or switch models.",
  antigravity_acp_timeout: "Antigravity ACP local wait timed out. Your input is preserved and was not resent automatically. The new version requests best-effort cancellation of active sessions; older records may lack a cancellation request. Remote completion is unconfirmed. Check the original task first; manually sending with a different model starts a new call.",
  antigravity_config_unconfirmed: "Antigravity did not confirm the chosen model, effort or permission setting. No prompt was sent. Review the model settings.",
  antigravity_effort_unsupported: "The chosen model does not support this effort level. No prompt was sent and no effort was substituted.",
  antigravity_acp_error: "Antigravity ACP could not complete this request. Your draft is preserved; check sign-in status, proxy, or retry.",
  antigravity_process_exited: "Antigravity ACP process exited unexpectedly. Your draft is preserved and was not retried automatically; retry or switch models.",
  antigravity_spawn_failed: "Could not start the local Antigravity ACP process. Check your agy CLI installation or switch models.",
  acp_method_unsupported: "Your installed Antigravity CLI does not support this ACP method. Update agy CLI and try again.",
  acp_invalid_session: "Antigravity ACP did not return a valid session ID. Your draft is preserved; retry or re-authorize.",
  acp_invalid_initialize: "Antigravity ACP returned an invalid initialization response. Check agy CLI and retry.",
  acp_stdin_closed: "Antigravity ACP input stream closed unexpectedly. Your draft is preserved; please retry.",
  acp_frame_too_large: "Antigravity ACP message exceeded the safe frame limit. Shorten the input and try again.",
  acp_client_closed: "Antigravity ACP connection is closed. Please retry.",
  acp_service_closed: "Antigravity service is closed. Refresh or restart the local agent host and try again.",
  invalid_free_chat_reply: "The model did not return a valid structured reply. Your draft is preserved and was not retried; try again or start a new chat.",
  invalid_plain_chat_reply: "The reply failed validation and was not retried automatically. In interactive chat, edit your question and send it in the same conversation.",
  decision_repair_exhausted: "The reply still failed validation after retries. Resume the saved task or revise the request and try again.",
  chat_delivery_retry_exhausted: "The revised output still failed validation. This turn has stopped. Edit your request to continue.",
};

export function describeTaskIssue(code: string | undefined, t?: (zh: string, en: string) => string): string | undefined {
  if (!code) return undefined;
  const claudeStage=/^native_cli_claude_protocol_violation_(invalid_json|postterminal|invalid_session|startup_metadata|duplicate_init|init_tools|init_mcp|init_plugins|preinit_event|rate_limit_metadata|stream_event|stream_envelope|stream_payload|stream_replay|stream_sequence|stream_message_id|assistant_content|user_result|system_subtype|final_result|unknown_event|missing_initialization|missing_terminal|empty_answer)$/.exec(code)?.[1];
  if(claudeStage){
    const zh="Claude Code 在本机协议校验阶段（"+claudeStage+"）停止，草稿已保留，没有自动重发；请核对原任务与执行透视。";
    const en="Claude Code stopped at a local protocol validation stage ("+claudeStage+"). Draft preserved, not automatically resent; check the original task and execution trace.";
    return t?t(zh,en):zh;
  }
  const relayStage=/^native_cli_claude_relay_(invalid_request|upstream_network|upstream_sse|upstream_model|upstream_openai_frame|google_envelope|google_choice|google_delta|google_delta_role|google_delta_fields|google_delta_tool|google_delta_optional|google_finish|google_terminal|google_native_envelope|google_native_candidate|google_native_part|google_native_tool|google_native_finish|google_native_identity|google_native_usage|google_native_feedback|missing_terminal|output_mismatch)$/.exec(code)?.[1];
  if(relayStage){const zh="Claude Code 供应商协议转换阶段（"+relayStage+"）停止，没有自动重发；请核对原任务。";const en="Claude Code stopped at the provider relay stage ("+relayStage+"). Not automatically resent; check the original task.";return t?t(zh,en):zh;}
  if(code==="native_cli_claude_effort_unsupported"){const zh="此 Claude Code × Gemini 连接只支持供应商默认推理强度，请重新选择模型。";return t?t(zh,"This Claude Code × Gemini connection supports only provider-default effort. Reselect the model."):zh;}
  const zh = Object.hasOwn(taskIssueText, code) ? taskIssueText[code] : undefined;
  const en = Object.hasOwn(taskIssueTextEn, code) ? taskIssueTextEn[code] : undefined;
  if (zh) return t ? t(zh, en ?? zh) : zh;
  const httpMatch = /^model_provider_(\d{3})$/.exec(code);
  if (httpMatch) {
    const status = httpMatch[1]!;
    return t
      ? t(
          `模型服务商返回了异常状态（HTTP ${status}）。请检查模型权限、API Key 或切换其他可用模型重试。`,
          `The model provider returned HTTP ${status}. Check model access, API key, or try another model.`,
        )
      : `模型服务商返回了异常状态（HTTP ${status}）。请检查模型权限、API Key 或切换其他可用模型重试。`;
  }
  return undefined;
}

export function describeTaskStatus(
  status: string,
  t: (zh: string, en: string) => string,
  options: { configurationProbe?: boolean } = {},
): string {
  switch (status) {
    case "awaiting_answer":
      return t("完整回复 · 待核对", "Full reply · review required");
    case "failed":
      return options.configurationProbe ? t("测试未通过", "Check failed") : t("执行失败", "Failed");
    case "running":
      return options.configurationProbe ? t("正在测试…", "Testing…") : t("执行中…", "Running…");
    case "ready":
      return t("待开始", "Ready");
    case "paused":
      return t("已暂停 (paused)", "Paused (paused)");
    case "interrupted":
      return t("执行已中断", "Interrupted");
    case "budget_exhausted":
      return t("工作区额度已用尽", "Workspace budget reached");
    default:
      return status;
  }
}

export async function sha256Text(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function sha256Json(value: unknown): Promise<string> {
  return sha256Text(JSON.stringify(value));
}

export type TaskClientOptions = { fetch?: typeof fetch; baseUrl?: string; pollMs?: number };

/** Authenticated transport only; never dispatches a model or retries an inference. */
export function createTaskTransport<T extends AgentTask>(schema: z.ZodType<T, unknown>, options: TaskClientOptions = {}) {
  async function requestResponse(path: string, body?: unknown, signal?: AbortSignal, stream = false) {
    const lease = captureIdentityLease();
    lease.assert();
    if (!lease.ownerId) {
      throw new AgentTaskClientError("请先登录 BetterMe 账号；未从浏览器直接调用其他模型。", "identity_required");
    }
    let response: Response;
    try {
      response = await ownedFetch(
        `${options.baseUrl ?? agentOrigin()}/api/v1/agent/tasks${path}`,
        {
          method: body === undefined ? "GET" : "POST",
          headers: {
            "Content-Type": "application/json",
            ...(stream ? { Accept: "text/event-stream" } : {}),
            Authorization: `Bearer ${readRuntimeConnection()?.agentToken ?? "better-me-agent-token"}`,
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
        },
        options.fetch ?? fetch,
      );
    } catch (error) {
      if (signal?.aborted || error instanceof IdentityBoundaryError) throw error;
      throw new AgentTaskClientError("未收到任务服务回执。结果尚未确认；请读取现有任务，没有自动重发或切换模型。", "outcome_unknown");
    }
    lease.assert();
    if (!response.ok) {
      const raw: unknown = await response.json().catch(() => undefined);
      lease.assert();
      const issue = z.object({ error: z.string() }).safeParse(raw);
      const code = issue.success ? issue.data.error : "task_request_failed";
      throw new AgentTaskClientError(
        taskIssueText[code] ?? `任务未接受本次操作（HTTP ${response.status}）；输入保留，没有自动重发。`,
        code,
      );
    }
    return { response, lease };
  }

  async function request(path: string, body?: unknown, signal?: AbortSignal) {
    const { response, lease } = await requestResponse(path, body, signal);
    const raw: unknown = await response.json().catch((error: unknown) => {
      if (error instanceof IdentityBoundaryError) throw error;
      return undefined;
    });
    lease.assert();
    return { raw, ownerId: lease.ownerId };
  }

  async function resolveInterrupt(id: string, body: unknown, signal?: AbortSignal) {
    const { response } = await requestResponse(`/${encodeURIComponent(id)}/ag-ui`, body, signal, true);
    // A successful stream header acknowledges dispatch. Read the authoritative
    // task and use the regular observation path, even after a lost connection.
    void response.body?.cancel().catch(() => undefined);
    return read(id, signal);
  }

  function listWorkspaceTasks(kind: NonNullable<T["kind"]>, workspaceKey: string, signal?: AbortSignal) {
    return request(`?${new URLSearchParams({ kind: String(kind), workspaceKey })}`, undefined, signal);
  }

  async function listOwnedTasks(params: {
    kind: T["kind"];
    workspaceKey: string;
    signal?: AbortSignal;
    queryFiltered?: boolean;
    includeReplay?: boolean;
    invalidMessage?: string;
  }): Promise<T[]> {
    const lease = captureIdentityLease();
    lease.assert();
    const result = params.queryFiltered && params.kind !== undefined
      ? await listWorkspaceTasks(params.kind, params.workspaceKey, params.signal)
      : await request("", undefined, params.signal);
    lease.assert();
    const rows = z.object({ tasks: z.array(z.object({ ownerId: z.string() }).passthrough()) }).safeParse(result.raw);
    if (!rows.success) {
      throw new AgentTaskClientError(params.invalidMessage ?? "任务列表无法核对，未新建或派送。", "invalid_response");
    }
    if (rows.data.tasks.some(row => row.ownerId !== result.ownerId || row.ownerId !== lease.ownerId)) {
      throw new IdentityBoundaryError();
    }
    return rows.data.tasks
      .filter(row => row.kind === params.kind && row.workspaceKey === params.workspaceKey)
      .map(row => schema.parse(row))
      // Single-operation clients reconcile their original request by scope.
      // A replay shares that scope but must be selected by its own task ID.
      .filter(row => params.includeReplay || !("replay" in row && row.replay));
  }

  async function read(id: string, signal?: AbortSignal, body?: unknown, suffix = "") {
    const result = await request(`/${encodeURIComponent(id)}${suffix}`, body, signal);
    const envelope = z.object({ task: z.unknown() }).safeParse(result.raw);
    const parsed = schema.safeParse(envelope.success ? envelope.data.task : undefined);
    if (!parsed.success || parsed.data.id !== id) {
      throw new AgentTaskClientError("任务回执不完整或标识不匹配，未采用。", "invalid_response", id);
    }
    if (parsed.data.ownerId !== result.ownerId) throw new IdentityBoundaryError();
    recordPetTaskActivity(parsed.data, body !== undefined && isPetTaskRunOperation(suffix));
    return parsed.data;
  }

  async function observeUntilSettled(
    initialTask: T,
    signal?: AbortSignal,
    onTask?: (task: T) => void,
    optionsOverride?: { pollDelayMs?: () => number; emitInitial?: boolean; throwOnFinalAbort?: boolean; onRegisterWake?: (wake: () => void) => void; reconcileReads?: boolean },
  ): Promise<T> {
    const lease = captureIdentityLease();
    lease.assert();
    let task = initialTask;
    recordPetTaskActivity(task, false);
    if (optionsOverride?.emitInitial) onTask?.(task);
    let lostReads = 0;
    while (task.status === "running") {
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const wake = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          signal?.removeEventListener("abort", abort);
          resolve();
        };
        const abort = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(signal?.reason ?? new DOMException("Observer stopped", "AbortError"));
        };
        const pollDelay = () => lostReads ? Math.max(options.pollMs ?? 0, Math.min(3000, 400 * 2 ** (lostReads - 1))) : options.pollMs ?? optionsOverride?.pollDelayMs?.() ?? 400;
        const firstDelay = pollDelay();
        // The initial snapshot can arrive while the fallback timer is armed.
        // Defer at most once so continued stream traffic cannot starve verification.
        let timer = setTimeout(() => {
          const remaining = pollDelay() - firstDelay;
          if (remaining > 0) timer = setTimeout(wake, remaining);
          else wake();
        }, firstDelay);
        optionsOverride?.onRegisterWake?.(wake);
        signal?.addEventListener("abort", abort, { once: true });
        if (signal?.aborted) abort();
      });
      optionsOverride?.onRegisterWake?.(() => {});
      lease.assert();
      try {
        const next = await read(task.id, signal);
        // Ignore stale observer snapshots, never treat them as new dispatches.
        if (next.revision < task.revision) continue;
        task = next;
        lostReads = 0;
        onTask?.(task);
      } catch (error) {
        if (!optionsOverride?.reconcileReads || signal?.aborted || !(error instanceof AgentTaskClientError) ||
          !["outcome_unknown","host_stopped"].includes(error.code)) throw error;
        lease.assert();
        if (++lostReads >= 3) throw new AgentTaskClientError(
          "暂时无法读取已提交任务的状态。原任务可能仍在后台运行；请同步或暂停原任务，未自动重发。", "task_observation_lost", task.id);
        // Only read again. Do not replay start/answer, and keep the same ID.
      }
    }
    lease.assert();
    if (optionsOverride?.throwOnFinalAbort !== false) signal?.throwIfAborted();
    return task;
  }

  async function pause(id: string) {
    const lease = captureIdentityLease();
    lease.assert();
    for (let attempt = 0; attempt < 2; attempt++) {
      lease.assert();
      const task = await read(id);
      lease.assert();
      if (!["running", "ready"].includes(task.status)) return task;
      try {
        return await read(id, undefined, { expectedRevision: task.revision }, "/pause");
      } catch (error) {
        if (!(error instanceof AgentTaskClientError) || error.code !== "task_revision_conflict" || attempt === 1) throw error;
      }
    }
    throw new AgentTaskClientError("停止结果尚未确认，请读取任务。", "outcome_unknown", id);
  }

  return { request, read, resolveInterrupt, pause, listWorkspaceTasks, listOwnedTasks, observeUntilSettled };
}
