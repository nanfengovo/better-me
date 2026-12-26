import type { UnderstandingCapability } from "@better-me/agent-contracts";

type Translate = (chinese: string, english: string) => string;
const chineseOnly: Translate = chinese => chinese;

export function nativeToolStatus(item: UnderstandingCapability, t: Translate = chineseOnly): string {
  const labels: Record<NonNullable<UnderstandingCapability["code"]>, string> = {
    ready: t("已验证 · 本账号可用", "Verified · available to this account"),
    needs_verification: t("已授权 · 待运行验证", "Authorized · awaiting a live check"),
    needs_authorization: t("已安装 · 待本账号授权", "Installed · needs authorization for this account"),
    authorization_pending: t("等待本人完成登录", "Waiting for you to finish signing in"),
    not_installed: t("未安装", "Not installed"),
    adapter_missing: t("尚未接入", "Not integrated yet"),
    sandbox_unavailable: t("系统隔离不可用", "System isolation unavailable"),
    protocol_check_pending: t("正在检查 CLI", "Checking CLI compatibility"),
    protocol_check_timeout: t("CLI 检查超时", "CLI check timed out"),
    protocol_incompatible: t("CLI 版本不兼容", "CLI version incompatible"),
    managed_policy_unavailable: t("管理策略同步受阻", "Managed policy sync blocked"),
    runtime_terminated: t("隔离启动被系统终止", "Isolated launch terminated by the system"),
  };
  return item.code ? labels[item.code] : !item.available ? t("未安装", "Not installed") : item.supported ? t("可用于受控取证", "Available for controlled evidence reading") : t("未通过兼容检查", "Failed the compatibility check");
}

export function describeNativeLoginFailure(errorCode: string | undefined, t: Translate = chineseOnly): string {
  switch (errorCode) {
    case "network_proxy_blocked":
      return t(
        "沙箱内网络未连接到可验证的代理出口（检测到 TUN 虚拟 IP，且未找到可用的本机 HTTP 代理）。请开启系统 HTTP 代理或在网络设置中填写手动 HTTP 代理后重试。",
        "The isolated CLI resolved the provider to a TUN virtual IP without a reachable host HTTP proxy. Enable system HTTP proxy or set a manual HTTP proxy in Network Settings, then try again.",
      );
    case "managed_policy_unavailable":
      return t(
        "本地受控管理策略（Managed Preferences）限制了独立沙箱登录，未能完成认证。",
        "Local managed preferences blocked the isolated CLI sign-in.",
      );
    case "sandbox_unavailable":
      return t(
        "当前系统隔离沙箱不可用，出于凭据边界保护未降级为非隔离运行。",
        "OS sandbox isolation is unavailable; sign-in was halted rather than running unsandboxed.",
      );
    case "timeout":
      return t(
        "本次官方授权已超时，请重新点击发起设备码登录。",
        "Authorization timed out. Click to start a new sign-in.",
      );
    default:
      return t(
        "本次登录未完成，未复用电脑上的共享登录。可以重新发起。",
        "Sign-in did not finish and the shared sign-in on this computer was not reused. You can start again.",
      );
  }
}
