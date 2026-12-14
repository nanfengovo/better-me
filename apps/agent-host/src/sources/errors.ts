export class EvidenceAccessError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "EvidenceAccessError";
  }
}

/**
 * Structured error for remote IP source authorization, transport, credential,
 * snapshot, and egress enforcement. Extends EvidenceAccessError so existing
 * broker and kernel catch handlers recognize it cleanly.
 */
export class RemoteSourceError extends EvidenceAccessError {
  constructor(
    code: string,
    message: string,
    readonly status = 400,
    readonly details?: Record<string, unknown>,
  ) {
    super(code, message);
    this.name = "RemoteSourceError";
  }
}

export function normalizeOriginPort(raw: string): {
  origin: string;
  protocol: "http:" | "https:";
  hostname: string;
  port: number;
} {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new RemoteSourceError("invalid_source_url", "请提供有效的 URL 地址。", 400);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new RemoteSourceError("unsupported_url_protocol", "仅支持 http:// 或 https:// 协议。", 400);
  }
  if (url.username || url.password) {
    throw new RemoteSourceError("url_credentials_forbidden", "禁止在 URL 中嵌入用户名或密码/Token，请使用加密凭据库。", 400);
  }
  const hostname = url.hostname.toLowerCase();
  if (!hostname) {
    throw new RemoteSourceError("invalid_source_url", "URL 缺少有效主机名。", 400);
  }
  const defaultPort = url.protocol === "https:" ? 443 : 80;
  const port = url.port ? Number(url.port) : defaultPort;
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new RemoteSourceError("invalid_source_url", "URL 端口不合法。", 400);
  }
  const hostDisplay = hostname.includes(":") && !hostname.startsWith("[") ? `[${hostname}]` : hostname;
  const origin = `${url.protocol}//${hostDisplay}${port === defaultPort ? "" : `:${port}`}`;
  return { origin, protocol: url.protocol, hostname, port };
}
