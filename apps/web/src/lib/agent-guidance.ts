import { AgentTaskClientError, describeTaskIssue } from "../services/agent-task-transport";

export type CompanionRecoveryAction =
  | "retry_send"
  | "open_sidebar_models"
  | "start_new_chat"
  | "sync_task"
  | "reattach_task"
  | "pause_task"
  | "resume_task"
  | "handoff_task"
  | "open_budget"
  | "open_settings";

export interface CompanionTaskGuidance {
  code: string;
  taskId?: string;
  title: string;
  detail: string;
  codeTag?: string;
  tone: "warning" | "danger";
  actions: CompanionRecoveryAction[];
  primaryAction?: CompanionRecoveryAction;
}

/** Unwrap BetterMeAgent.run's Error({ cause }) wrapper to inspect the original AgentTaskClientError. */
export function extractTaskClientError(error: unknown): AgentTaskClientError | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth++) {
    if (current instanceof AgentTaskClientError) return current;
    if (current instanceof Error && "cause" in current) {
      current = (current as Error & { cause?: unknown }).cause;
    } else {
      break;
    }
  }
  return undefined;
}

function inferProviderCodeFromMessage(rawMessage: string): string | undefined {
  if (/任务未接受本次操作（HTTP\s*409）/i.test(rawMessage)) return undefined;
  if (/antigravity_auth_required|Antigravity CLI（agy acp）尚未完成一次性 Google 浏览器登录授权/i.test(rawMessage)) {
    return "antigravity_auth_required";
  }
  if (/antigravity_not_installed|未检测到本机 Antigravity CLI/i.test(rawMessage)) return "antigravity_not_installed";
  if (/antigravity_runtime_unavailable/i.test(rawMessage)) return "antigravity_runtime_unavailable";
  const category=/(?:\bmodel_provider_400_|\bProvider confirmed error category |服务商确认错误类别 )(unsupported_parameter|unknown_parameter|unsupported_value|missing_required_parameter|invalid_value|invalid_request_error)\b/i.exec(rawMessage);
  if(category)return "model_provider_400_"+category[1]!.toLowerCase();
  const claudeStage=/\bnative_cli_claude_protocol_violation_(invalid_json|postterminal|invalid_session|startup_metadata|duplicate_init|init_tools|init_mcp|init_plugins|preinit_event|rate_limit_metadata|stream_event|stream_envelope|stream_payload|stream_replay|stream_sequence|stream_message_id|assistant_content|user_result|system_subtype|final_result|unknown_event|missing_initialization|missing_terminal|empty_answer)\b/.exec(rawMessage)?.[1];
  if(claudeStage)return "native_cli_claude_protocol_violation_"+claudeStage;
  const relayStage=/\bnative_cli_claude_relay_(invalid_request|upstream_network|upstream_sse|upstream_model|upstream_openai_frame|google_envelope|google_choice|google_delta|google_delta_role|google_delta_fields|google_delta_tool|google_delta_optional|google_finish|google_terminal|google_native_envelope|google_native_candidate|google_native_part|google_native_tool|google_native_finish|google_native_identity|google_native_usage|google_native_feedback|missing_terminal|output_mismatch)\b/.exec(rawMessage)?.[1];
  if(relayStage)return "native_cli_claude_relay_"+relayStage;
  if(/native_cli_claude_effort_unsupported/.test(rawMessage))return "native_cli_claude_effort_unsupported";
  if (/native_cli_codex_request_400|Codex CLI 请求被服务商拒绝|Provider rejected the Codex CLI request/i.test(rawMessage)) return "native_cli_codex_request_400";
  if (/native_cli_codex_relay_unverified|Codex 官方接口适配通道未收到|Codex public Responses relay did not verify/i.test(rawMessage)) return "native_cli_codex_relay_unverified";
  if (/native_cli_claude_relay_unverified|Claude Code 接口适配通道未收到|Claude Code public API relay did not verify/i.test(rawMessage)) return "native_cli_claude_relay_unverified";
  if (/native_cli_no_progress_timeout|本机 CLI 在等待窗口内没有有效进度|local CLI made no observed progress/i.test(rawMessage)) return "native_cli_no_progress_timeout";
  if (/native_cli_hard_timeout|本机 CLI 达到本地执行时限|local CLI reached its execution deadline/i.test(rawMessage)) return "native_cli_hard_timeout";
  if (/native_cli_timeout_unconfirmed|本机 CLI 等待超时，具体停止阶段未确认|local CLI timed out with no confirmed stopping phase/i.test(rawMessage)) return "native_cli_timeout_unconfirmed";
  if (/native_cli_proxy_blocked|本机 CLI 代理明确拦截|local CLI proxy explicitly blocked/i.test(rawMessage)) return "native_cli_proxy_blocked";
  if (/antigravity_acp_timeout|Antigravity ACP (?:本地等待超时|响应超时|(?:local wait|request) timed out)/i.test(rawMessage)) return "antigravity_acp_timeout";
  if (/antigravity_config_unconfirmed/i.test(rawMessage)) return "antigravity_config_unconfirmed";
  if (/antigravity_effort_unsupported/i.test(rawMessage)) return "antigravity_effort_unsupported";
  if (/antigravity_acp_error/i.test(rawMessage)) return "antigravity_acp_error";
  if (/antigravity_process_exited/i.test(rawMessage)) return "antigravity_process_exited";
  if (/antigravity_spawn_failed/i.test(rawMessage)) return "antigravity_spawn_failed";
  if (/invalid_free_chat_reply/i.test(rawMessage)) return "invalid_free_chat_reply";
  if (/invalid_plain_chat_reply/i.test(rawMessage)) return "invalid_plain_chat_reply";
  if (/decision_repair_exhausted/i.test(rawMessage)) return "decision_repair_exhausted";
  if (/antigravity_quota_exceeded/i.test(rawMessage)) return "antigravity_quota_exceeded";
  if (/subscription_sharing_usage_limit_exceeded/i.test(rawMessage)) return "subscription_sharing_usage_limit_exceeded";
  if (/\brate_limited\b/i.test(rawMessage)) return "rate_limited";
  const httpMatch = /\bHTTP\s*(\d{3})\b/i.exec(rawMessage);
  if (httpMatch) return `model_provider_${httpMatch[1]}`;
  if (/超时|timed?\s*out/i.test(rawMessage)) return "model_provider_timeout";
  if (/无法连接|ECONNREFUSED|Failed to fetch|network/i.test(rawMessage)) return "model_provider_network";
  return undefined;
}

function buildModelProviderGuidance(
  code: string,
  rawMessage: string,
  taskId: string | undefined,
  t: (zh: string, en: string) => string,
): CompanionTaskGuidance {
  if(/^native_cli_claude_protocol_violation_(invalid_json|postterminal|invalid_session|startup_metadata|duplicate_init|init_tools|init_mcp|init_plugins|preinit_event|rate_limit_metadata|stream_event|stream_envelope|stream_payload|stream_replay|stream_sequence|stream_message_id|assistant_content|user_result|system_subtype|final_result|unknown_event|missing_initialization|missing_terminal|empty_answer)$/.test(code)){
    return {code,taskId,tone:"warning",codeTag:t("Claude CLI 协议","Claude CLI protocol"),title:t("Claude Code 在本机协议校验阶段停止","Claude Code stopped during local protocol validation"),detail:describeTaskIssue(code,t)!,actions:taskId?["sync_task","open_sidebar_models","open_settings"]:["open_sidebar_models","open_settings"],primaryAction:taskId?"sync_task":"open_sidebar_models"};
  }
  if(/^native_cli_claude_relay_(invalid_request|upstream_network|upstream_sse|upstream_model|upstream_openai_frame|google_envelope|google_choice|google_delta|google_delta_role|google_delta_fields|google_delta_tool|google_delta_optional|google_finish|google_terminal|google_native_envelope|google_native_candidate|google_native_part|google_native_tool|google_native_finish|google_native_identity|google_native_usage|google_native_feedback|missing_terminal|output_mismatch)$/.test(code)){
    return {code,taskId,tone:"warning",codeTag:t("供应商协议","Provider relay"),title:t("Claude Code 供应商协议转换停止","Claude Code provider relay stopped"),detail:describeTaskIssue(code,t)!,actions:taskId?["sync_task","open_sidebar_models","open_settings"]:["open_sidebar_models","open_settings"],primaryAction:taskId?"sync_task":"open_sidebar_models"};
  }
  if(code==="native_cli_claude_effort_unsupported")return {code,taskId,tone:"warning",codeTag:t("默认推理强度","Provider-default effort"),title:t("该连接不支持设置推理强度","This connection uses default effort only"),detail:describeTaskIssue(code,t)!,actions:["open_sidebar_models"],primaryAction:"open_sidebar_models"};
  switch (code) {
    case "model_provider_503":
    case "model_provider_500":
    case "model_provider_502":
    case "model_provider_504": {
      const httpCode = code.slice("model_provider_".length);
      return {
        code,
        taskId,
        tone: "warning",
        codeTag: t(`服务波动 · ${httpCode}`, `Upstream ${httpCode}`),
        title: t("模型服务商暂时繁忙，稍等几秒再试", "Model service is temporarily busy"),
        detail: t(
          "这是模型服务商瞬时拥堵或维护导致的，不是你的配置问题。你刚才写的内容已安全留在输入框里：等 10～20 秒点「再试一次」，或在下方模型菜单临时换一个模型即可继续。",
          "The provider is experiencing brief congestion or maintenance—your configuration is fine and your draft is safely preserved. Wait a moment and click Try again, or switch to another model below.",
        ),
        actions: ["retry_send", "open_sidebar_models", "open_settings"],
        primaryAction: "retry_send",
      };
    }

    case "model_provider_429":
    case "antigravity_quota_exceeded":
    case "rate_limited":
    case "subscription_sharing_usage_limit_exceeded": {
      const title =
        code === "antigravity_quota_exceeded"
          ? t("当前 Antigravity 账号额度已用尽（429）", "Antigravity account quota exhausted (429)")
          : code === "rate_limited"
            ? t("当前 CLI 账号触发限流或额度已用尽（429）", "CLI account rate limited or quota exhausted (429)")
            : code === "subscription_sharing_usage_limit_exceeded"
              ? t("当前 ChatGPT 套餐账号额度已用尽（429）", "ChatGPT plan usage limit reached (429)")
              : t("当前模型请求过于频繁，或额度已用尽（429）", "Model rate limit or quota exhausted (429)");
      return {
        code,
        taskId,
        tone: "warning",
        codeTag: t("限流 / 额度 · 429", "Quota / Rate limit · 429"),
        title,
        detail: t(
          "当前账号额度已用尽或触发 429 限流。输入保留，没有自动重发；可直接在下方切换其他可用账号/通道，或稍后重试。",
          "Quota exhausted or HTTP 429 rate limit reached. Your draft is preserved and was not resent automatically; switch to another healthy account below or retry later.",
        ),
        actions: ["open_sidebar_models", "retry_send", "open_settings"],
        primaryAction: "open_sidebar_models",
      };
    }

    case "model_provider_401":
      return {
        code,
        taskId,
        tone: "danger",
        codeTag: t("密钥校验 · 401", "Auth · 401"),
        title: t("API Key 验证未通过", "API key could not be verified"),
        detail: t(
          "服务商未能识别当前密钥，可能是 Key 已过期、失效或粘贴时带了多余空格。草稿已保留，打开模型配置重新核对 Key 后再发送即可。",
          "The provider rejected the API key—it may be expired, invalid, or contain extra spaces. Your draft is saved; check your key in Model settings.",
        ),
        actions: ["open_settings", "open_sidebar_models"],
        primaryAction: "open_settings",
      };

    case "model_provider_402":
      return {
        code,
        taskId,
        tone: "warning",
        codeTag: t("余额 / 计费 · 402", "Billing · 402"),
        title: t("当前模型账号余额不足或未开通计费", "Provider account balance or billing required"),
        detail: t(
          "草稿已保留，本次未扣费。请到服务商后台核对余额，或点击「切换模型」改用其他已配置的模型继续。",
          "Your draft is saved. Check billing on your provider dashboard or switch to another configured model.",
        ),
        actions: ["open_sidebar_models", "open_settings"],
        primaryAction: "open_sidebar_models",
      };

    case "model_provider_403":
      return {
        code,
        taskId,
        tone: "warning",
        codeTag: t("访问受限 · 403", "Access · 403"),
        title: t("当前账号或网络地区暂不支持访问该模型", "Model access restricted for this key or region"),
        detail: t(
          "可能是该模型需要单独开通权限，或当前代理地区受限。草稿已保留：建议先切换其他可用模型，或检查代理与 Key 权限。",
          "This model may require separate access or be unavailable in your current network region. Switch models or check your proxy and API permissions.",
        ),
        actions: ["open_sidebar_models", "open_settings"],
        primaryAction: "open_sidebar_models",
      };

    case "model_provider_404":
      return {
        code,
        taskId,
        tone: "warning",
        codeTag: t("模型未找到 · 404", "Not found · 404"),
        title: t("当前服务地址下找不到这个模型", "Selected model was not found at this endpoint"),
        detail: t(
          "模型名称可能已更名、下线或仅限内测。草稿已保留，点击「切换模型」刷新列表并选择可用模型即可。",
          "This model may be renamed, retired, or gated. Your draft is safe—open Model settings to refresh the list and choose an available model.",
        ),
        actions: ["open_sidebar_models", "open_settings"],
        primaryAction: "open_sidebar_models",
      };

    case "model_provider_408":
    case "model_provider_timeout":
      return {
        code,
        taskId,
        tone: "warning",
        codeTag: code === "model_provider_408" ? t("响应超时 · 408", "Timeout · 408") : t("连接超时", "Timed out"),
        title: t("等待模型响应超时了", "Model response timed out"),
        detail: t(
          "刚才网络或代理链路响应较慢，未能及时收到回复。你的草稿已完整保留，建议直接点「再试一次」；如果连续超时，可切换轻量模型或检查网络代理。",
          "The network or proxy was too slow to finish the reply. Your draft is safe—try again, or switch to a faster model / check your proxy.",
        ),
        actions: ["retry_send", "open_sidebar_models", "open_settings"],
        primaryAction: "retry_send",
      };

    case "model_provider_network":
      return {
        code,
        taskId,
        tone: "warning",
        codeTag: t("网络连接异常", "Network error"),
        title: t("暂时连不上模型服务", "Could not reach the model service"),
        detail: t(
          "草稿已保留。若使用本地 Ollama，请确认本地服务正在运行；若使用云端 API，请核对接口地址与网络代理是否通畅。",
          "Your draft is saved. If using local Ollama, make sure the local server is running; for cloud APIs, check your endpoint URL and proxy.",
        ),
        actions: ["retry_send", "open_settings"],
        primaryAction: "retry_send",
      };

    case "native_cli_codex_request_400":
      return {code,taskId,tone:"warning",codeTag:t("Codex CLI 请求 · 400","Codex CLI request · 400"),title:t("Codex CLI 请求被拒绝，具体参数未确认","Codex CLI request rejected; incompatible field unconfirmed"),detail:describeTaskIssue(code,t)!,actions:["open_sidebar_models","open_settings"],primaryAction:"open_sidebar_models"};
    case "native_cli_codex_relay_unverified":
      return {code,taskId,tone:"warning",codeTag:t("Codex 接口校验","Codex relay validation"),title:t("Codex 模型终态未确认","Codex model completion unverified"),detail:describeTaskIssue(code,t)!,actions:taskId?["sync_task","open_sidebar_models","open_settings"]:["open_settings","open_sidebar_models"],primaryAction:taskId?"sync_task":"open_settings"};
    case "native_cli_claude_relay_unverified":
      return {code,taskId,tone:"warning",codeTag:t("Claude 接口校验","Claude relay validation"),title:t("Claude Code 模型终态未确认","Claude Code model completion unverified"),detail:describeTaskIssue(code,t)!,actions:taskId?["sync_task","open_sidebar_models","open_settings"]:["open_settings","open_sidebar_models"],primaryAction:taskId?"sync_task":"open_settings"};
    case "native_cli_no_progress_timeout":
    case "native_cli_hard_timeout":
    case "native_cli_timeout_unconfirmed":
    case "native_cli_proxy_blocked":
      return {code,taskId,tone:"warning",codeTag:t("CLI 本地停止","CLI stopped locally"),title:t("CLI 本地调用未完成，远端结果未确认","Local CLI call stopped; remote outcome unconfirmed"),detail:describeTaskIssue(code,t)!,actions:taskId?["sync_task","open_sidebar_models","open_settings"]:["open_settings","open_sidebar_models"],primaryAction:taskId?"sync_task":"open_settings"};
    case "native_provider_error":
      return {code,taskId,tone:"warning",codeTag:t("CLI 推理失败","CLI inference failed"),title:t("CLI 未返回完整可用的模型答案","CLI returned no complete answer"),detail:t("供应商未提供可安全识别的错误码；草稿已保留，没有自动重发。","No safely identifiable provider error code. Draft preserved; not automatically resent."),actions:["open_sidebar_models","open_settings"],primaryAction:"open_sidebar_models"};
    case "model_provider_400_unsupported_parameter":
    case "model_provider_400_unknown_parameter":
    case "model_provider_400_unsupported_value":
    case "model_provider_400_missing_required_parameter":
    case "model_provider_400_invalid_value":
    case "model_provider_400_invalid_request_error":
      return {code,taskId,tone:"warning",codeTag:t("服务商请求 · 400","Provider request · 400"),title:t("服务商确认请求错误类别，具体字段未确认","Provider confirmed request error category; field unconfirmed"),detail:describeTaskIssue(code,t)!,actions:["open_sidebar_models","open_settings"],primaryAction:"open_sidebar_models"};
    case "model_provider_400_max_tokens":
    case "model_provider_400_temperature":
    case "model_provider_400_max_completion_tokens":
    case "model_provider_400_max_output_tokens":
    case "model_provider_400_input":
    case "model_provider_400_tools":
    case "model_provider_400_tool_choice":
    case "model_provider_400_parallel_tool_calls":
    case "model_provider_400_reasoning":
    case "model_provider_400_text":
    case "model_provider_400_include":
    case "model_provider_400_store":
    case "model_provider_400_prompt_cache_key":
    case "model_provider_400_client_metadata":
    case "model_provider_400_model": {
      const parameter=code.slice("model_provider_400_".length);
      return {code,taskId,tone:"warning",codeTag:t("参数不兼容 · 400","Request · 400"),title:t(`服务商拒绝 ${parameter} 参数`,`Provider rejected ${parameter}`),detail:t("该次模型请求未产生完整答案，草稿已保留，未自动重发。","The request returned no complete answer. Draft preserved; not automatically resent."),actions:["open_sidebar_models","open_settings"],primaryAction:"open_sidebar_models"};
    }
    case "model_provider_400":
    case "model_provider_422": {
      const httpCode = code.slice("model_provider_".length);
      return {
        code,
        taskId,
        tone: "warning",
        codeTag: t(`参数不兼容 · ${httpCode}`, `Request · ${httpCode}`),
        title: t("所选模型暂不支持这次对话格式", "Selected model rejected this request format"),
        detail: t(
          "部分模型不支持当前结构化输出、较长上下文或图片附件。草稿已保留：建议点击「切换模型」改用常规主力对话模型重试。",
          "Some models do not support this structured format, context size, or image attachment. Switch to a standard chat model and try again.",
        ),
        actions: ["open_sidebar_models", "open_settings"],
        primaryAction: "open_sidebar_models",
      };
    }

    case "root_runtime_authorization_changed":
      return {
        code,
        taskId,
        tone: "warning",
        codeTag: t("授权通道变更", "Auth changed"),
        title: t("工作区原先绑定的模型授权已变化", "Previously bound model authorization changed"),
        detail: t(
          "为避免静默切换计费通道，本次暂未发送。请到「模型与工具」核对当前模型来源，或开启新对话用当前模型继续（草稿已保留）。",
          "Sending was paused to prevent silently switching billing channels. Check Models & tools or start a new chat with your preserved draft.",
        ),
        actions: ["open_sidebar_models", "start_new_chat"],
        primaryAction: "open_sidebar_models",
      };

    case "antigravity_auth_required":
      return {
        code,
        taskId,
        tone: "warning",
        codeTag: t("待 Google 授权 · ACP", "Google Sign-In · ACP"),
        title: t("Antigravity CLI 需要单独完成一次 Google 授权", "Antigravity CLI needs a one-time Google sign-in"),
        detail: t(
          "你已登录 BetterMe 账号（或桌面端 IDE / Gemini CLI），但本机 `agy acp` CLI 使用独立凭据，两者互不共用。输入草稿已完整保留：点击下方「使用 Google 账号登录」在浏览器完成授权后即可直接发送。",
          "Your BetterMe sign-in (and Antigravity Desktop IDE / Gemini CLI sessions) are separate from `agy acp` CLI credentials. Your draft is preserved: click Sign in with Google below, complete browser authorization, and resend.",
        ),
        actions: ["open_sidebar_models", "open_settings"],
      };

    case "antigravity_not_installed":
    case "antigravity_runtime_unavailable":
    case "antigravity_spawn_failed":
      return {
        code,
        taskId,
        tone: "danger",
        codeTag: t("Antigravity CLI 不可用", "ACP unavailable"),
        title: t("本机无法启动 Antigravity CLI（agy acp）", "Unable to start local Antigravity CLI (agy acp)"),
        detail: t(
          "未检测到可运行的 `agy` CLI 或 Agent Host 尚未启用 ACP 通道。草稿已保留：可先切换其他已授权模型，或在「系统设置 → 工具与授权」核对本机 CLI 状态。",
          "The local `agy` CLI could not be started or ACP is disabled on Agent Host. Your draft is preserved—switch to another model or check Tool authorization in Settings.",
        ),
        actions: ["open_sidebar_models", "open_settings"],
        primaryAction: "open_sidebar_models",
      };

    case "antigravity_config_unconfirmed":
    case "antigravity_effort_unsupported":
      return {
        code, taskId, tone:"warning",
        codeTag:t("所选配置未确认","Selected configuration not confirmed"),
        title:t("Antigravity 未发送模型请求","Antigravity did not send a model prompt"),
        detail:describeTaskIssue(code,t)!,
        actions:["open_sidebar_models","open_settings"],
        primaryAction:"open_sidebar_models",
      };

    case "antigravity_acp_timeout":
      return {
        code,
        taskId,
        tone: "warning",
        codeTag: t("ACP 本地等待超时", "ACP local wait timed out"),
        title: t("Antigravity 等待超时，远端结果未确认", "Antigravity timed out locally; remote outcome unconfirmed"),
        detail: describeTaskIssue(code, t)!,
        actions: taskId ? ["sync_task", "open_sidebar_models", "open_settings"] : ["open_settings", "open_sidebar_models"],
        primaryAction: taskId ? "sync_task" : "open_settings",
      };

    case "antigravity_process_exited":
    case "antigravity_acp_error":
    case "acp_invalid_session":
    case "acp_invalid_initialize":
    case "acp_method_unsupported":
    case "acp_stdin_closed":
    case "acp_frame_too_large":
    case "acp_client_closed":
    case "acp_service_closed":
      return {
        code,
        taskId,
        tone: "warning",
        codeTag: t("Antigravity ACP 异常", "ACP error"),
        title: t("Antigravity ACP 调用中断或响应异常", "Antigravity ACP request was interrupted"),
        detail: t(
          "你的输入草稿已安全保留，后台没有自动重试。可直接点「再试一次」；若反复出现，请在模型菜单重新核对 Antigravity 登录状态或切换其他模型。",
          "Your draft is safely preserved and was not retried automatically. Click Try again, or verify Antigravity sign-in status / switch models below.",
        ),
        actions: ["retry_send", "open_sidebar_models", "open_settings"],
        primaryAction: "retry_send",
      };

    case "decision_repair_exhausted":
      return {
        code,
        taskId,
        tone: "warning",
        title: t("多次尝试后，回复仍未通过校验", "The reply still failed validation after retries"),
        detail: taskId
          ? t("原任务已保留。点击「继续原对话」可按上次提交的要求再次尝试。", "Resume the saved thread to retry the original request.")
          : t("可以再次尝试，或调整要求后重新发送。", "Try again or revise the request before sending."),
        actions: taskId ? ["resume_task", "sync_task", "open_sidebar_models"] : ["retry_send", "start_new_chat", "open_sidebar_models"],
        primaryAction: taskId ? "resume_task" : "retry_send",
      };
    case "invalid_free_chat_reply":
      return {
        code,
        taskId,
        tone: "warning",
        codeTag: t("格式解析失败", "Format error"),
        title: t("模型回复未按结构化格式返回，未能采用", "Model output did not match the expected format"),
        detail: t("回复未通过校验，草稿已保留。可点击「再试一次」或切换模型。", "The reply failed validation. Your draft is preserved and you can try again or switch models."),
        actions: ["retry_send", "start_new_chat", "open_sidebar_models"],
        primaryAction: "retry_send",
      };

    default: {
      const httpMatch = /^model_provider_(\d{3})$/.exec(code);
      return {
        code,
        taskId,
        tone: "warning",
        codeTag: httpMatch ? t(`服务异常 · ${httpMatch[1]}`, `HTTP ${httpMatch[1]}`) : t("调用异常", "Request failed"),
        title: t("这次未能成功拿到模型回复", "Couldn’t complete the model request"),
        detail: t(
          "你的输入草稿已安全保留。常见原因是当前模型暂时不可用、配额受限或网络代理波动；可以先点「再试一次」，或切换其他可用模型。",
          rawMessage || "Your draft is preserved. Try again or switch to another available model.",
        ),
        actions: ["retry_send", "open_sidebar_models", "open_settings"],
        primaryAction: "retry_send",
      };
    }
  }
}

/**
 * Translate structured conversation/task errors into plain-language guidance
 * with concrete next-step buttons instead of opaque internal jargon.
 */
export function buildCompanionTaskGuidance(
  error: unknown,
  t: (zh: string, en: string) => string,
  sharedResume = false,
): CompanionTaskGuidance | undefined {
  const taskError = extractTaskClientError(error);
  const rawMessage = error instanceof Error ? error.message : String(error ?? "");
  const code = taskError?.code
    ?? (/任务历史不一致|对话记录未对齐/.test(rawMessage)
      ? "conversation_history_changed"
      : /共享范围或项目共识已变化|不能混用旧上下文/.test(rawMessage)
        ? "conversation_scope_changed"
        : /固定使用原模型/.test(rawMessage)
          ? "runtime_binding_changed"
          : inferProviderCodeFromMessage(rawMessage));

  if (!code) return undefined;
  const taskId = taskError?.taskId;

  switch (code) {
    case "conversation_history_changed":
      return {
        code,
        taskId,
        tone: "warning",
        title: t("当前对话记录与后台未对齐", "Conversation history is out of sync"),
        detail: t(
          "通常是切换窗口、重读记录或上一次发送失败导致的。你的输入草稿已保留：可先同步原对话记录，或直接开启新对话继续（旧记录仍保存在「共识与进度」）。",
          "This usually happens after syncing across tabs or a failed send. Your draft is safe: sync the saved thread or start a new chat (past messages stay in Shared Memory).",
        ),
        actions: taskId ? ["sync_task", "start_new_chat"] : ["start_new_chat"],
        primaryAction: taskId ? "sync_task" : "start_new_chat",
      };

    case "conversation_scope_changed":
      return {
        code,
        taskId,
        tone: "warning",
        title: t("简历授权或内容已变动，请开启新对话", "Sharing scope or resume changed — start a new chat"),
        detail: t(
          "你切换了「简历授权」、修改了简历字段或变更了共享共识。为保护隐私，旧对话不能混用新范围；点「开启新对话」即可带上当前草稿立即发送，旧记录不会丢失。",
          "You changed Resume sharing, edited resume fields, or updated shared context. Start a new chat to send your preserved draft under the new scope without losing history.",
        ),
        actions: ["start_new_chat"],
        primaryAction: "start_new_chat",
      };

    case "runtime_binding_changed":
    case "conversation_handoff_requires_model_change":
      return {
        code,
        taskId,
        tone: "warning",
        title: t("在当前对话接续", "Continue this conversation"),
        detail: t(
          "可以用已选的新模型发送当前草稿并带上已完成的对话文字，也可以选回原模型继续。会沿用本对话的累计额度。",
          "Send this draft with the completed chat text to the newly selected model, or reselect the original model. The existing budget still applies.",
        ),
        actions: taskId ? ["handoff_task", "open_sidebar_models"] : ["open_sidebar_models"],
        primaryAction: taskId ? "handoff_task" : "open_sidebar_models",
      };

    case "runtime_authorization_changed_new_task_required":
    case "root_runtime_authorization_changed":
      return {
        code, taskId, tone: "warning",
        title: t("原连接的授权已变更", "The original connection grant changed"),
        detail: t("可选择另一可用模型，在当前对话中衔接已完成的文字和草稿。", "Choose another available model to continue with the completed text and your draft."),
        actions: taskId ? ["open_sidebar_models", "handoff_task"] : ["open_sidebar_models"],
        primaryAction: "open_sidebar_models",
      };

    case "invalid_plain_chat_reply":
      return {
        code, taskId, tone: "warning",
        title: t("本轮已停止，输入已保留", "This turn stopped. Your input is saved."),
        detail: describeTaskIssue(code, t)!,
        actions: taskId ? ["sync_task", "open_sidebar_models"] : ["open_sidebar_models"],
      };

    case "chat_delivery_retry_exhausted":
      return {
        code, taskId, tone: "warning",
        title: t("内容校验未通过，本轮已停止", "This turn stopped after validation failed"),
        detail: t("草稿和原对话都已保留。修改问题后可以在这里继续发送。", "Your draft and conversation are saved. Edit the request to continue here."),
        actions: taskId ? ["sync_task", "start_new_chat"] : ["start_new_chat"],
      };

    case "host_restarted":
    case "host_stopped":
    case "chat_turn_paused":
      return {
        code, taskId, tone: "warning",
        title: t("上一轮已停止", "The previous turn has stopped"),
        detail: t("可以在当前对话继续发送。上一次的输入和执行记录仍可查看。", "You can send a message in this conversation. The previous input and run are still available."),
        actions: taskId ? ["sync_task", "start_new_chat"] : ["start_new_chat"],
      };

    case "chat_turn_running":
      return {
        code, taskId, tone: "warning",
        title: t("上一轮仍在执行", "The previous turn is still running"),
        detail: t("当前草稿已保留。可以等本轮结束，或在 Agent 透视中暂停它。", "Your draft is saved. Wait for the turn to finish or pause it in Agent inspector."),
        actions: taskId ? ["sync_task", "start_new_chat"] : ["start_new_chat"],
        primaryAction: taskId ? "sync_task" : "start_new_chat",
      };

    case "task_not_runnable":
    case "task_revision_conflict":
      return {
        code,
        taskId,
        tone: "warning",
        title: t("上一轮对话任务已暂停或状态已更新", "Previous conversation task paused or updated"),
        detail: t(
          "后台任务当前未处于可继续回复状态，因此暂未发出新消息。可同步最新结果、继续原对话，或直接开启新对话。",
          "The background chat task is not currently waiting for input. Sync its latest state, resume it, or start a new chat with your draft.",
        ),
        actions: taskId ? ["sync_task", "resume_task", "start_new_chat"] : ["start_new_chat"],
        primaryAction: taskId ? "sync_task" : "start_new_chat",
      };

    case "conversation_task_unresolved":
      return {
        code,
        taskId,
        tone: "warning",
        title: t("找不到对应的历史对话任务", "Could not match the original conversation task"),
        detail: t(
          "当前页面的旧对话无法与后台唯一对应。点「开启新对话」即可用当前草稿正常提问，原有历史记录仍保留在「共识与进度」。",
          "This local thread can no longer match a single backend task. Start a new chat to send your draft cleanly while keeping past history intact.",
        ),
        actions: ["start_new_chat"],
        primaryAction: "start_new_chat",
      };

    case "model_call_budget":
      return {
        code,
        taskId,
        tone: "warning",
        codeTag: t("单会话次数护栏", "Call guard"),
        title: t("当前会话对话次数已达护栏上限", "Current session call limit reached"),
        detail: t(
          "为避免单会话失控消耗，本次消息暂未发出。可直接点「+ 新建对话」开启独立干净会话，或一键扩容后继续（草稿完整保留）。",
          "Sending was paused at this session's call guard. Start a new chat below for a clean session or expand the limit in 1 click (draft preserved).",
        ),
        actions: ["open_budget", "start_new_chat"],
        primaryAction: "open_budget",
      };

    case "active_time_budget":
    case "active_time_budget_estimate":
      return {
        code,
        taskId,
        tone: "warning",
        codeTag: t("单会话时长护栏", "Runtime guard"),
        title: t("当前会话主动运行时长已达护栏上限", "Current session active-time limit reached"),
        detail: t(
          "本会话累计模型推理时长已达单次会话保护上限，输入草稿完整保留。建议直接「+ 新建对话」切换干净上下文与新护栏，或使用下方一键扩容后继续。",
          "Cumulative active inference time in this session reached the guard limit and your draft is preserved. Start a new chat for clean context & a fresh guard, or expand in 1 click below.",
        ),
        actions: ["open_budget", "start_new_chat"],
        primaryAction: "open_budget",
      };

    case "tool_call_budget":
      return {
        code,
        taskId,
        tone: "warning",
        codeTag: t("共享工具上限", "Tool budget"),
        title: t("当前工作区工具读取次数已达上限", "Workspace tool-read budget reached"),
        detail: t(
          "为避免超额消耗，本次操作暂未继续，输入草稿完整保留。点「调整共享额度」前往「共识与进度 → 任务 → 工作区共享额度」调高「工具读取」上限即可继续。",
          "Sending was paused to protect your workspace tool budget, and your draft is preserved. Click Adjust shared budget to raise Tool reads under Shared Memory → Tasks.",
        ),
        actions: ["open_budget"],
        primaryAction: "open_budget",
      };

    case "account_model_budget_exhausted":
    case "account_tool_budget_exhausted":
      return {
        code,
        taskId,
        tone: "warning",
        codeTag: t("账号预算上限", "Account budget"),
        title: t("当前账号总调用预算已达上限", "Account total budget limit reached"),
        detail: t(
          "当前 BetterMe 账号设置的模型或工具总预算已达上限，输入草稿完整保留。请前往「系统设置」查看或调高账号预算上限后再试。",
          "Your BetterMe account budget cap has been reached and your draft is preserved. Open System Settings to review or raise the account budget limit.",
        ),
        actions: ["open_settings"],
        primaryAction: "open_settings",
      };

    case "task_observation_lost":
      return {
        code, taskId, tone:"warning",
        title: t("与后台任务的连接暂时中断","Task observation disconnected"),
        detail: t("已提交的问题和任务记录保留。后台可能仍在运行；请重新连接原任务或请求暂停，未自动重发。","Your submitted input and task record are retained. The Host may still be running. Reconnect or request a pause; nothing was re-dispatched."),
        actions: taskId ? ["reattach_task","pause_task"] : ["reattach_task","open_settings"],
        primaryAction:"reattach_task",
      };
    case "outcome_unknown":
      return {
        code,
        taskId,
        tone: "warning",
        title: t("暂未收到本机 Agent 服务响应", "No response from local Agent Host yet"),
        detail: t(
          "刚才的请求可能超时或仍在后台执行，未自动重发以免重复扣费。请先同步原对话查看结果，或稍后重试。",
          "The request timed out or may still be running. Sync the thread first to check for a result before retrying.",
        ),
        actions: taskId ? ["sync_task", "open_settings"] : ["retry_send", "open_settings"],
        primaryAction: taskId ? "sync_task" : "retry_send",
      };

    case "local_chat_format_rejected":
    case "local_chat_thinking_unsupported":
    case "local_chat_option_rejected": {
      const title = code === "local_chat_format_rejected"
        ? t("当前本地模型不兼容结构化回复协议","Local model does not support the structured reply format")
        : code === "local_chat_thinking_unsupported"
          ? t("当前本地模型不支持所选推理模式","Local model does not support the selected reasoning mode")
          : t("本地模型服务拒绝本轮请求选项","Local model service rejected the requested options");
      return {code,taskId,tone:"warning",title,codeTag:t("入口兼容性 · 400","Compatibility · 400"),
        detail:t("请求未进入有效生成，这不是模型智能测评结果。原输入和用量记录保留，未自动重发、换模型或重复提交费用。可选择支持所需协议的模型、调整模型配置，或精简请求再明确提交。",
          "The request did not produce a valid generation; this is not a measure of model intelligence. Input and usage history are retained. Nothing was automatically resent or switched. Choose a compatible model, adjust its settings, or simplify the request before explicitly submitting again."),
        actions:["open_sidebar_models","open_settings"],primaryAction:"open_sidebar_models"};
    }
    case "local_chat_context_limit": {
      const resumeInPlace = taskId && sharedResume;
      return {
        code, taskId, tone: "warning",
        title: t("本地模型放不下本轮材料", "This turn exceeds the local model window"),
        detail: resumeInPlace
          ? t("草稿已保留。可在原任务重试，或切换到窗口更大的模型。", "Your draft is saved. Retry the original task or switch to a model with a larger window.")
          : t("草稿已保留。请缩短问题或引用后发送，或切换到窗口更大的模型。", "Your draft is saved. Shorten the question or quotes, or choose a model with a larger window."),
        actions: resumeInPlace ? ["resume_task", "open_sidebar_models", "start_new_chat"] : ["open_sidebar_models", "start_new_chat"],
        primaryAction: resumeInPlace ? "resume_task" : "open_sidebar_models",
      };
    }

    case "model_output_incomplete":
      return {
        code,
        taskId,
        tone: "warning",
        title: t("本轮回复未生成完整", "This turn's reply did not complete"),
        detail: t(
          "模型在生成阶段提前停止，草稿已保留。可以在原任务重试简短答复，或切换模型后继续。",
          "The model stopped during generation. Your draft is saved. Retry a shorter reply in this task or switch models to continue.",
        ),
        actions: taskId ? ["resume_task", "open_sidebar_models", "handoff_task", "sync_task"] : ["retry_send"],
        primaryAction: taskId ? "resume_task" : "retry_send",
      };

    case "identity_required":
      return {
        code,
        taskId,
        tone: "danger",
        title: t("登录状态已失效，请重新登录 BetterMe", "Sign-in required"),
        detail: t(
          "当前页面未检测到有效账号会话，暂未发出请求。重新登录后可直接发送草稿。",
          "Your local BetterMe session is no longer active. Sign back in to send your preserved draft.",
        ),
        actions: [],
      };

    default:
      if (
        code.startsWith("model_provider_") ||
        code.startsWith("antigravity_") ||
        code.startsWith("native_cli_") ||
        code.startsWith("acp_") ||
        code === "operation_failed" ||
        code === "root_runtime_authorization_changed" ||
        code === "rate_limited" ||
        code === "subscription_sharing_usage_limit_exceeded" ||
        code === "invalid_free_chat_reply" ||
        code === "decision_repair_exhausted"
      ) {
        return buildModelProviderGuidance(code, taskError?.message || rawMessage, taskId, t);
      }
      return undefined;
  }
}
