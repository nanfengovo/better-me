import {
  forwardRef,
  type ButtonHTMLAttributes,
  type ComponentType,
  type ForwardRefExoticComponent,
  type RefAttributes,
} from "react";

export type ChatGPTLocale = "en" | "zh";

export interface ChatGPTBrandProps {
  logoSrc?: string;
  className?: string;
  locale?: ChatGPTLocale;
}

export type ChatGPTConnectionStatus = "disconnected" | "connecting" | "connected" | "reauth_required";
export type ChatGPTUsageSource = "plan" | "credits" | "unknown";
export type ChatGPTLimitWindow = "five_hour" | "weekly" | "unknown";
export type ChatGPTRecoveryKind = "usage_limit" | "sharing_declined" | "reauth_required" | "connection_error";

export interface ContinueWithChatGPTButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children">,
    ChatGPTBrandProps {
  loading?: boolean;
  appearance?: "black" | "white";
  label?: "continue" | "sign-in";
  variant?: "solid" | "outline";
}

export interface ChatGPTUsageIndicatorProps extends ChatGPTBrandProps {
  source: ChatGPTUsageSource;
  onManageUsage: () => void;
  limitReached?: boolean;
  limitWindow?: ChatGPTLimitWindow;
  disabled?: boolean;
}

export interface ChatGPTRecoveryNoticeProps extends ChatGPTBrandProps {
  kind: ChatGPTRecoveryKind;
  appName?: string;
  limitWindow?: ChatGPTLimitWindow;
  onPrimaryAction: () => void;
  primaryActionLabel?: string;
  onSecondaryAction?: () => void;
  secondaryActionLabel?: string;
  onDismiss?: () => void;
  busy?: boolean;
}

export interface ChatGPTRecoveryDialogProps extends ChatGPTRecoveryNoticeProps {
  open: boolean;
  onDismiss: () => void;
}

export interface ChatGPTConnectionCardProps extends ChatGPTBrandProps {
  status: ChatGPTConnectionStatus;
  sharing: boolean;
  identity?: { name?: string; email?: string };
  onConnect: () => void;
  onDisconnect?: () => void;
  onManageUsage?: () => void;
  appName?: string;
  onConnectCodex?: () => void;
  context?: "default" | "setup";
}

interface SiwcReactModule {
  ContinueWithChatGPTButton: ForwardRefExoticComponent<
    ContinueWithChatGPTButtonProps & RefAttributes<HTMLButtonElement>
  >;
  ChatGPTUsageIndicator: ComponentType<ChatGPTUsageIndicatorProps>;
  ChatGPTRecoveryNotice: ComponentType<ChatGPTRecoveryNoticeProps>;
  ChatGPTRecoveryDialog: ComponentType<ChatGPTRecoveryDialogProps>;
  ChatGPTConnectionCard: ComponentType<ChatGPTConnectionCardProps>;
}

// Vite replaces the glob call at build time. The browser has no import.meta.glob
// function to feature-detect, even when the optional components were bundled.
const viteSiwcModules: Record<string, unknown> | undefined = import.meta.env?.MODE
  ? import.meta.glob("../../../../../extensions/siwc-react/dist/{index.js,styles.css}", { eager: true })
  : undefined;

function loadOptionalSiwcReact(): SiwcReactModule | undefined {
  if (viteSiwcModules) {
    for (const [key, mod] of Object.entries(viteSiwcModules)) {
      if (
        key.endsWith("/index.js")
        && mod
        && typeof (mod as Partial<SiwcReactModule>).ChatGPTConnectionCard === "function"
        && Boolean((mod as Partial<SiwcReactModule>).ContinueWithChatGPTButton)
      ) {
        return mod as SiwcReactModule;
      }
    }
    return undefined;
  }

  try {
    const proc = (
      globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }
    ).process;
    const nodeModule = proc?.getBuiltinModule?.("node:module") as
      | { createRequire?: (url: string) => (id: string) => unknown }
      | undefined;
    if (typeof nodeModule?.createRequire === "function") {
      const req = nodeModule.createRequire(import.meta.url);
      const loaded = req("../../../../../extensions/siwc-react/dist/index.js") as Partial<SiwcReactModule>;
      if (typeof loaded?.ChatGPTConnectionCard === "function" && Boolean(loaded?.ContinueWithChatGPTButton)) {
        return loaded as SiwcReactModule;
      }
    }
  } catch {
    // Optional noncommercial extension absent in pure Apache-2.0 builds.
  }
  return undefined;
}

const siwcReact = loadOptionalSiwcReact();

export function isSiwcUiAvailable(): boolean {
  return siwcReact !== undefined;
}

function joinClasses(...values: (string | undefined | false)[]): string {
  return values.filter(Boolean).join(" ");
}

export const ContinueWithChatGPTButton = forwardRef<HTMLButtonElement, ContinueWithChatGPTButtonProps>(
  function ContinueWithChatGPTButtonAdapter(props, ref) {
    if (siwcReact) {
      const Impl = siwcReact.ContinueWithChatGPTButton;
      return <Impl ref={ref} {...props} />;
    }
    const {
      locale = "en",
      loading = false,
      appearance: _appearance,
      label = "continue",
      variant: _variant,
      logoSrc: _logoSrc,
      className,
      disabled,
      type = "button",
      ...rest
    } = props;
    const isBusy = Boolean(loading);
    const labelText = isBusy
      ? (locale === "zh" ? "正在等待浏览器授权…" : "Waiting for browser sign-in…")
      : disabled
        ? (locale === "zh" ? "ChatGPT 登录暂不可用" : "ChatGPT sign-in unavailable")
        : label === "sign-in"
          ? (locale === "zh" ? "登录 ChatGPT" : "Sign in with ChatGPT")
          : (locale === "zh" ? "使用 ChatGPT 登录" : "Continue with ChatGPT");
    return (
      <button
        {...rest}
        ref={ref}
        type={type}
        disabled={disabled ?? false}
        aria-busy={isBusy || undefined}
        className={joinClasses(
          "siwc",
          "siwc-continue",
          disabled && !isBusy ? "siwc-continue--unavailable" : undefined,
          className,
        )}
      >
        <span>{labelText}</span>
      </button>
    );
  },
);

export function ChatGPTUsageIndicator(props: ChatGPTUsageIndicatorProps) {
  if (siwcReact) {
    const Impl = siwcReact.ChatGPTUsageIndicator;
    return <Impl {...props} />;
  }
  const { locale = "en", onManageUsage, disabled, className } = props;
  return (
    <div className={joinClasses("siwc", "siwc-usage", className)}>
      <span className="siwc-usage__label">
        {locale === "zh" ? "ChatGPT 用量" : "ChatGPT usage"}
      </span>
      <button type="button" className="siwc-manage" onClick={onManageUsage} disabled={disabled}>
        {locale === "zh" ? "管理用量" : "Manage usage"}
      </button>
    </div>
  );
}

function recoveryMessage({ locale, kind }: ChatGPTRecoveryNoticeProps) {
  const zh = locale === "zh";
  if (kind === "usage_limit") return zh ? "已达到 ChatGPT 用量上限" : "ChatGPT usage limit reached";
  if (kind === "connection_error") return zh ? "暂时无法连接 ChatGPT" : "Couldn’t connect to ChatGPT";
  if (kind === "sharing_declined") return zh ? "尚未开启套餐共享" : "Usage sharing is off";
  return zh ? "请重新授权 ChatGPT 账号" : "Reconnect your ChatGPT account";
}

export function ChatGPTRecoveryNotice(props: ChatGPTRecoveryNoticeProps) {
  if (siwcReact) {
    const Impl = siwcReact.ChatGPTRecoveryNotice;
    return <Impl {...props} />;
  }
  const { locale = "en", onPrimaryAction, primaryActionLabel, onSecondaryAction, secondaryActionLabel, busy, className } = props;
  const action = props.kind === "usage_limit" ? (locale === "zh" ? "管理用量" : "Manage usage")
    : (locale === "zh" ? "重试" : "Retry");
  return (
    <section className={joinClasses("siwc", "siwc-recovery", "siwc-recovery--inline", className)}>
      <p className="siwc-recovery__description">
        {recoveryMessage(props)}
      </p>
      <div className="siwc-recovery__actions">
        <button type="button" className="siwc-action" onClick={onPrimaryAction} disabled={busy}>
          {primaryActionLabel ?? action}
        </button>
        {onSecondaryAction && secondaryActionLabel && (
          <button type="button" className="siwc-action siwc-action--secondary" onClick={onSecondaryAction} disabled={busy}>
            {secondaryActionLabel}
          </button>
        )}
      </div>
    </section>
  );
}

export function ChatGPTRecoveryDialog(props: ChatGPTRecoveryDialogProps) {
  if (siwcReact) {
    const Impl = siwcReact.ChatGPTRecoveryDialog;
    return <Impl {...props} />;
  }
  if (!props.open) return null;
  const zh = props.locale === "zh";
  return (
    <dialog open className={joinClasses("siwc", "siwc-recovery", "siwc-recovery--dialog", props.className)}>
      <p className="siwc-recovery__description">
        {recoveryMessage(props)}
      </p>
      <button type="button" className="siwc-action" onClick={props.onDismiss}>
        {zh ? "关闭" : "Close"}
      </button>
    </dialog>
  );
}

export function ChatGPTConnectionCard(props: ChatGPTConnectionCardProps) {
  if (siwcReact) {
    const Impl = siwcReact.ChatGPTConnectionCard;
    return <Impl {...props} />;
  }
  const zh = props.locale === "zh";
  const connected = props.status === "connected";
  return (
    <section
      className={joinClasses("siwc", "siwc-connection", props.className)}
      aria-label={zh ? "ChatGPT 连接" : "ChatGPT connection"}
    >
      <div className="siwc-connection__content">
        <div className="siwc-connection__message">
          <h2 className="siwc-connection__title">
            {connected ? (zh ? "ChatGPT 账号已连接" : "ChatGPT account connected")
              : (zh ? "未安装 ChatGPT 登录组件" : "ChatGPT sign-in component unavailable")}
          </h2>
          <p className="siwc-connection__description">
            {connected
              ? (zh ? "本机服务已返回账号信息，当前版本未包含可选登录组件。" : "Your local service reported this account. The optional sign-in component is not installed.")
              : (zh ? "当前版本未包含可选登录组件。你可以使用 API 密钥或本地模型。" : "You can use an API key or a local model in this build.")}
          </p>
        </div>
        {connected && props.onManageUsage && (
          <button type="button" className="siwc-manage" onClick={props.onManageUsage}>
            {zh ? "管理用量" : "Manage usage"}
          </button>
        )}
      </div>
    </section>
  );
}
