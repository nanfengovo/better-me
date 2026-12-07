// Modified for BetterMe bilingual localization and dark-mode token integration per Section 4(b) of the Sign-in with ChatGPT DevKit Noncommercial License v1.0.
import { useEffect, useId, useRef } from 'react';
import { ActionButton, ChatGPTMark, classes } from './shared.js';
import type { ChatGPTBrandProps, ChatGPTLocale } from './shared.js';
import type { ChatGPTLimitWindow } from './usage-indicator.js';
import { usageLimitLabel } from './usage-indicator.js';

export type ChatGPTRecoveryKind = 'usage_limit' | 'sharing_declined' | 'reauth_required' | 'connection_error';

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

function recoveryCopy(kind: ChatGPTRecoveryKind, appName: string, limitWindow: ChatGPTLimitWindow, locale: ChatGPTLocale) {
  const zh = locale === 'zh';
  switch (kind) {
    case 'usage_limit':
      return {
        title: usageLimitLabel(limitWindow, locale),
        description: zh ? '请前往 ChatGPT 查看并管理你的用量设置。' : 'Review your usage settings in ChatGPT.',
        action: zh ? '管理用量' : 'Manage usage',
      };
    case 'sharing_declined':
      return {
        title: zh ? '已登录 ChatGPT' : 'You’re signed in with ChatGPT',
        description: zh ? `当前未开启套餐共享。开启后即可在 ${appName} 中使用你的 ChatGPT 套餐。` : `Usage sharing is off. Enable it to use your ChatGPT plan in ${appName}.`,
        action: zh ? '开启套餐共享' : 'Enable usage sharing',
      };
    case 'reauth_required':
      return {
        title: zh ? '重新连接 ChatGPT' : 'Reconnect to ChatGPT',
        description: zh ? `授权已过期，重新连接后即可在 ${appName} 中继续使用 ChatGPT。` : `Your connection needs to be renewed before ${appName} can use ChatGPT again.`,
        action: zh ? '重新连接 ChatGPT' : 'Reconnect to ChatGPT',
      };
    case 'connection_error':
      return {
        title: zh ? '暂时无法连接 ChatGPT' : 'Couldn’t connect to ChatGPT',
        description: zh ? '请检查网络连接或本机服务后重试；你当前的计费方式保持不变。' : 'Check your connection and try again. Your existing billing choice stays the same.',
        action: zh ? '重试' : 'Try again',
      };
  }
}

function RecoveryContent({ logoSrc, locale = 'en', kind, appName = 'this app', limitWindow = 'unknown', onPrimaryAction, primaryActionLabel, onSecondaryAction, secondaryActionLabel, onDismiss, busy, titleId, descriptionId, modal = false }: ChatGPTRecoveryNoticeProps & { titleId: string; descriptionId: string; modal?: boolean }) {
  const copy = recoveryCopy(kind, appName, limitWindow, locale);
  const usageLimit = kind === 'usage_limit';
  const zh = locale === 'zh';
  return (
    <>
      {onDismiss && (!modal || !usageLimit) && <button className="siwc-recovery__dismiss" type="button" onClick={onDismiss} aria-label={modal ? (zh ? '关闭弹窗' : 'Close dialog') : (zh ? '关闭提示' : 'Dismiss notice')}>{zh ? '关闭' : 'Close'}</button>}
      {!modal && <div className="siwc-recovery__header"><ChatGPTMark src={logoSrc} kind="card" /><span>ChatGPT</span></div>}
      <div className="siwc-recovery__content">
        {modal && <ChatGPTMark src={logoSrc} kind="dialog" />}
        <div className="siwc-recovery__copy">
          <h2 id={titleId} className="siwc-recovery__title">{copy.title}</h2>
          <p id={descriptionId} className="siwc-recovery__description">{copy.description}</p>
        </div>
      </div>
      <div className="siwc-recovery__actions">
        <ActionButton onClick={onPrimaryAction} disabled={busy} external={usageLimit}>{primaryActionLabel ?? copy.action}</ActionButton>
        {onSecondaryAction && secondaryActionLabel && <ActionButton onClick={onSecondaryAction} disabled={busy} secondary>{secondaryActionLabel}</ActionButton>}
      </div>
    </>
  );
}

export function ChatGPTRecoveryNotice({ className, ...props }: ChatGPTRecoveryNoticeProps) {
  const id = useId();
  return (
    <section className={classes('siwc', 'siwc-recovery', 'siwc-recovery--inline', props.kind !== 'usage_limit' && 'siwc-recovery--integration', className)} aria-labelledby={`${id}-title`} aria-describedby={`${id}-description`} aria-busy={props.busy || undefined}>
      <RecoveryContent {...props} titleId={`${id}-title`} descriptionId={`${id}-description`} />
    </section>
  );
}

export function ChatGPTRecoveryDialog({ open, onDismiss, className, ...props }: ChatGPTRecoveryDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!open) {
      if (dialog.open) dialog.close();
      return;
    }
    const previousFocus = document.activeElement;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected && (document.activeElement === document.body || dialog.contains(document.activeElement))) {
        previousFocus.focus();
      }
    };
  }, [open]);

  return (
    <dialog ref={ref} className={classes('siwc', 'siwc-recovery', 'siwc-recovery--dialog', props.kind !== 'usage_limit' && 'siwc-recovery--integration', className)} aria-labelledby={`${id}-title`} aria-describedby={`${id}-description`} aria-busy={props.busy || undefined} onCancel={(event) => { event.preventDefault(); onDismiss(); }} onClose={() => { if (open && !ref.current?.open) onDismiss(); }} onClick={(event) => {
      if (event.target !== event.currentTarget) return;
      const rect = event.currentTarget.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onDismiss();
    }}>
      <RecoveryContent {...props} onDismiss={onDismiss} titleId={`${id}-title`} descriptionId={`${id}-description`} modal />
    </dialog>
  );
}
