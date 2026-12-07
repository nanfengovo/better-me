// Modified for BetterMe bilingual localization and dark-mode token integration per Section 4(b) of the Sign-in with ChatGPT DevKit Noncommercial License v1.0.
import { forwardRef } from 'react';
import type { ButtonHTMLAttributes } from 'react';
import { ChatGPTMark, ExternalLinkIcon, classes } from './shared.js';
import type { ChatGPTBrandProps, ChatGPTLocale } from './shared.js';

export interface ChatGPTManageUsageButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  appearance?: 'primary' | 'secondary';
  locale?: ChatGPTLocale;
}

export const ChatGPTManageUsageButton = forwardRef<HTMLButtonElement, ChatGPTManageUsageButtonProps>(
  function ChatGPTManageUsageButton({ appearance = 'secondary', locale = 'en', type = 'button', className, ...props }, ref) {
    const label = locale === 'zh' ? '管理用量' : 'Manage usage';
    const ariaLabel = locale === 'zh' ? '管理 ChatGPT 用量（在浏览器中打开）' : 'Manage ChatGPT usage (opens in browser)';
    return (
      <button aria-label={ariaLabel} {...props} ref={ref} type={type} className={classes('siwc', 'siwc-manage', `siwc-manage--${appearance}`, className)}>
        <span>{label}</span>
        <ExternalLinkIcon kind={appearance === 'primary' ? 'white-16' : 'black-16'} />
      </button>
    );
  },
);

export interface ChatGPTUsageCalloutProps extends ChatGPTBrandProps {
  onManageUsage: () => void;
  disabled?: boolean;
}

export function ChatGPTUsageCallout({ logoSrc, locale = 'en', onManageUsage, disabled, className }: ChatGPTUsageCalloutProps) {
  return (
    <div className={classes('siwc', 'siwc-usage-callout', className)}>
      <div className="siwc-usage-callout__message">
        <ChatGPTMark src={logoSrc} kind="callout" />
        <span>{locale === 'zh' ? '查看并管理你的 ChatGPT 用量' : 'View and manage your ChatGPT usage'}</span>
      </div>
      <ChatGPTManageUsageButton appearance="primary" locale={locale} onClick={onManageUsage} disabled={disabled} />
    </div>
  );
}
