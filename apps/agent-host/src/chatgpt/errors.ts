import { ChatGPTError as SdkChatGPTError } from "@siwc/local";
import type { ChatGptIssue } from "@better-me/agent-contracts";

export class ChatGptError extends Error {
  constructor(readonly issue: ChatGptIssue) { super(issue.message); this.name = "ChatGptError"; }
}

export function failure(kind: ChatGptIssue["kind"], code: string, message: string, status?: number, retryable?: boolean): ChatGptError {
  return new ChatGptError({
    kind,
    code,
    message,
    ...(status ? { status } : {}),
    ...(retryable !== undefined ? { retryable } : {}),
  });
}

const SDK_CODE_MAP: Record<string, { kind: ChatGptIssue["kind"]; message: string; defaultStatus?: number }> = {
  "3p_login_workspace_scope_denied": {
    kind: "permission",
    message: "OpenAI 拒绝了此连接访问所选工作区。可使用请求编号向 OpenAI 支持核对具体规则。",
    defaultStatus: 403,
  },
  subscription_sharing_usage_limit_exceeded: {
    kind: "limit",
    message: "ChatGPT 套餐或本应用额度达到限制。请查看用量设置，确认恢复后再重试；未切换付费 API。",
    defaultStatus: 429,
  },
  subscription_sharing_user_not_eligible: {
    kind: "eligibility",
    message: "当前账号、工作区或策略不支持本应用使用 ChatGPT 套餐。请核实接入资格；不会反复登录或改用付费 API。",
    defaultStatus: 403,
  },
  subscription_sharing_v2_user_not_eligible: {
    kind: "eligibility",
    message: "当前账号、工作区或策略不支持本应用使用 ChatGPT 套餐。请核实接入资格；不会反复登录或改用付费 API。",
    defaultStatus: 403,
  },
  subscription_sharing_unsupported_capability: {
    kind: "protocol",
    message: "ChatGPT 套餐通道不支持本次模型、请求或能力。请检查兼容性；不会用其他计费通道重发。",
    defaultStatus: 422,
  },
  subscription_sharing_route_not_supported: {
    kind: "protocol",
    message: "ChatGPT 套餐通道不支持本次模型、请求或能力。请检查兼容性；不会用其他计费通道重发。",
    defaultStatus: 422,
  },
  subscription_sharing_v2_route_not_supported: {
    kind: "protocol",
    message: "ChatGPT 套餐通道不支持本次模型、请求或能力。请检查兼容性；不会用其他计费通道重发。",
    defaultStatus: 422,
  },
  subscription_sharing_v2_client_not_enabled: {
    kind: "eligibility",
    message: "当前应用未启用 ChatGPT 套餐共享能力，未发送模型请求或切换付费 API。",
    defaultStatus: 403,
  },
  sharing_not_enabled: {
    kind: "permission",
    message: "账号已登录，但尚未允许本应用使用 ChatGPT 套餐。请开启套餐共享授权；未发送模型请求。",
    defaultStatus: 403,
  },
  chatpass_v2_scope_not_authorized: {
    kind: "permission",
    message: "已授予的 ChatGPT 权限不包含本次请求所需范围，请重新核对授权；未切换付费 API。",
    defaultStatus: 403,
  },
  chatpass_v2_invalid_authorization_context: {
    kind: "permission",
    message: "当前 ChatGPT 授权上下文不允许本次请求，请检查授权设置；未切换付费 API。",
    defaultStatus: 403,
  },
  access_denied: {
    kind: "permission",
    message: "授权未获同意或未完成，未发送模型请求，也未切换其他计费。",
    defaultStatus: 403,
  },
  sign_in_required: {
    kind: "auth",
    message: "请先登录授权所选 ChatGPT 账号；不会使用 API Key 替代。",
    defaultStatus: 401,
  },
  profile_not_found: {
    kind: "auth",
    message: "请先连接或重新选择 ChatGPT 账号。",
    defaultStatus: 401,
  },
  invalid_grant: {
    kind: "auth",
    message: "ChatGPT 授权已失效，请重新登录同一账号。",
    defaultStatus: 401,
  },
  invalid_refresh_token: {
    kind: "auth",
    message: "ChatGPT 授权已失效，请重新登录同一账号。",
    defaultStatus: 401,
  },
  token_expired: {
    kind: "auth",
    message: "ChatGPT 授权已过期，请重新登录同一账号。",
    defaultStatus: 401,
  },
  refresh_token_expired: {
    kind: "auth",
    message: "ChatGPT 授权已过期，请重新登录同一账号。",
    defaultStatus: 401,
  },
  refresh_token_invalidated: {
    kind: "auth",
    message: "ChatGPT 授权已失效，请重新登录同一账号。",
    defaultStatus: 401,
  },
  refresh_token_reused: {
    kind: "auth",
    message: "ChatGPT 授权凭据已失效，请重新登录同一账号。",
    defaultStatus: 401,
  },
  invalid_token: {
    kind: "auth",
    message: "ChatGPT 授权未被接受。请重新授权所选账号；对话和输入已保留。",
    defaultStatus: 401,
  },
  invalid_api_key: {
    kind: "auth",
    message: "ChatGPT 授权未被接受。请重新授权所选账号；对话和输入已保留。",
    defaultStatus: 401,
  },
  invalid_id_token: {
    kind: "auth",
    message: "返回身份未能通过签名校验，未替换原账号凭据。",
    defaultStatus: 401,
  },
  invalid_token_response: {
    kind: "auth",
    message: "ChatGPT 授权返回不完整，未替换凭据。",
    defaultStatus: 401,
  },
  account_mismatch: {
    kind: "auth",
    message: "返回身份与所选 ChatGPT 账号不一致，未替换原凭据；可改用「添加账号」单独连接。",
    defaultStatus: 409,
  },
  authorization_changed: {
    kind: "auth",
    message: "ChatGPT 授权已变化，请核对原任务；不会使用新授权重发旧任务。",
    defaultStatus: 409,
  },
  connection_changed: {
    kind: "auth",
    message: "授权过程中账号状态已变化，请重试；原凭据已保留。",
    defaultStatus: 409,
  },
  registration_incomplete: {
    kind: "auth",
    message: "ChatGPT 应用注册未完成或返回不匹配，请重新发起登录。",
    defaultStatus: 400,
  },
  registration_upgrade_required: {
    kind: "auth",
    message: "此连接使用旧版回调地址注册，请点击「添加账号」创建新版 127.0.0.1 连接；原连接已保留。",
    defaultStatus: 409,
  },
  invalid_client: {
    kind: "protocol",
    message: "ChatGPT 注册信息未被接受，请核实本应用接入配置。",
    defaultStatus: 422,
  },
  model_not_found: {
    kind: "model",
    message: "所选 ChatGPT 模型当前不可用。请刷新该账号的模型列表并主动重新选择。",
    defaultStatus: 404,
  },
  invalid_model_catalog: {
    kind: "protocol",
    message: "ChatGPT 模型目录格式不完整，未使用缓存或猜测的模型。",
    defaultStatus: 502,
  },
  response_incomplete: {
    kind: "incomplete",
    message: "ChatGPT 本轮答复未完成，未把部分内容当作建议。输入和历史已保留。",
    defaultStatus: 502,
  },
  stream_interrupted: {
    kind: "incomplete",
    message: "ChatGPT 连接结束但未收到完整成功答复，未采用部分结果。可以保留输入后重试。",
    defaultStatus: 502,
  },
  invalid_stream: {
    kind: "protocol",
    message: "ChatGPT 未返回有效事件流，未采用结果。",
    defaultStatus: 502,
  },
  cancelled: {
    kind: "cancelled",
    message: "本轮已停止，输入和历史仍保留；不会自动重发。",
  },
  connection_busy: {
    kind: "unavailable",
    message: "已有 ChatGPT 账号连接变更正在进行，请完成或取消后再试。",
    defaultStatus: 409,
  },
  storage_encryption_unavailable: {
    kind: "unavailable",
    message: "系统安全凭据加密当前不可用，请解锁系统钥匙串或安全存储后重试；已有凭据已保留。",
    defaultStatus: 503,
  },
  storage_decryption_failed: {
    kind: "unavailable",
    message: "无法解密已保存的 ChatGPT 凭据，原加密文件未被覆盖；请检查系统钥匙串访问权限。",
    defaultStatus: 503,
  },
  storage_provider_mismatch: {
    kind: "unavailable",
    message: "当前安全加密提供方与已有凭据文件不匹配，原文件已保留。",
    defaultStatus: 503,
  },
  storage_unsafe: {
    kind: "unavailable",
    message: "ChatGPT 独立授权目录或文件权限不安全，未读取或覆盖凭据。",
    defaultStatus: 503,
  },
  storage_invalid: {
    kind: "unavailable",
    message: "ChatGPT 独立授权存储无法安全读取，原文件未被覆盖。",
    defaultStatus: 503,
  },
  identity_verification_unavailable: {
    kind: "unavailable",
    message: "ChatGPT 身份签名校验服务暂时不可达，连接已保留，请稍后重试。",
    defaultStatus: 503,
  },
  refresh_not_ready: {
    kind: "unavailable",
    message: "ChatGPT 凭据暂不可刷新，请稍后重试。",
    defaultStatus: 503,
  },
  subscription_sharing_usage_unavailable: {
    kind: "unavailable",
    message: "ChatGPT 套餐用量暂不可核查，请稍后重试；未切换付费 API。",
    defaultStatus: 503,
  },
  subscription_sharing_user_unavailable: {
    kind: "unavailable",
    message: "ChatGPT 账号或工作区暂时不可用，请稍后重试；未切换付费 API。",
    defaultStatus: 503,
  },
  network_error: {
    kind: "unavailable",
    message: "无法连接 ChatGPT 服务，请检查网络或代理设置；输入已保留，未切换付费 API。",
    defaultStatus: 503,
  },
};

export function fromSdkError(error: unknown): ChatGptError {
  if (error instanceof ChatGptError) return error;
  if (error instanceof SdkChatGPTError) {
    const mapped = SDK_CODE_MAP[error.code];
    const kind: ChatGptIssue["kind"] = mapped?.kind
      ?? (error.status === 401 ? "auth"
        : error.status === 403 ? "permission"
          : error.status === 404 ? "model"
            : error.status === 400 || error.status === 422 ? "protocol"
              : "unavailable");
    const status = error.status ?? mapped?.defaultStatus;
    const message = mapped?.message
      ?? (kind === "auth" ? "ChatGPT 授权未被接受。请重新授权所选账号；对话和输入已保留。"
        : kind === "permission" ? "ChatGPT 拒绝了本次权限或访问地区。请核实账号与授权范围；不会绕过限制或更换计费。"
          : kind === "model" ? "所选 ChatGPT 模型当前不可用。请刷新该账号的模型列表并主动重新选择。"
            : "ChatGPT 请求暂未完成，可能是服务繁忙、限流或网络异常。输入已保留；不会自动重发或更换提供方。");
    const issue: ChatGptIssue = {
      kind,
      code: error.code,
      message,
      ...(status ? { status } : {}),
      ...(error.requestId ? { requestId: error.requestId } : {}),
      ...(error.retryable ? { retryable: true } : {}),
    };
    return new ChatGptError(issue);
  }
  return failure("unavailable", "connection_unavailable", "ChatGPT 连接暂不可用，已有记录已保留；未自动重试或切换付费 API。");
}

export function providerFailure(status: number, body: unknown, requestId?: string): ChatGptError {
  const error = body && typeof body === "object" && "error" in body ? body.error : undefined;
  const code = error && typeof error === "object" && "code" in error && typeof error.code === "string" && /^[a-z0-9_]{1,160}$/.test(error.code)
    ? error.code : `http_${status}`;
  const mapped = SDK_CODE_MAP[code];
  let result: ChatGptError;
  if (mapped) result = failure(mapped.kind, code, mapped.message, status);
  else if (status === 401) result = failure("auth", code, "ChatGPT 授权未被接受。请重新授权所选账号；对话和输入已保留。", status);
  else if (status === 403) result = failure("permission", code, "ChatGPT 拒绝了本次权限或访问地区。请核实账号与授权范围；不会绕过限制或更换计费。", status);
  else if (status === 404) result = failure("model", code, "所选 ChatGPT 模型当前不可用。请刷新该账号的模型列表并主动重新选择。", status);
  else result = failure("unavailable", code, "ChatGPT 请求暂未完成，可能是服务繁忙、限流或网络异常。输入已保留；不会自动重发或更换提供方。", status);
  if (requestId && /^[A-Za-z0-9_-]{1,160}$/.test(requestId)) result.issue.requestId = requestId;
  return result;
}

export function safeFailure(error: unknown): ChatGptError {
  return fromSdkError(error);
}
