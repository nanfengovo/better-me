// Modified for BetterMe bilingual localization and dark-mode token integration per Section 4(b) of the Sign-in with ChatGPT DevKit Noncommercial License v1.0.
import { ChatGPTMark, classes } from './shared.js';
import type { ChatGPTBrandProps, ChatGPTLocale } from './shared.js';
import { ChatGPTManageUsageButton } from './manage-usage.js';

export type ChatGPTUsageSource = 'plan' | 'credits' | 'unknown';
export type ChatGPTLimitWindow = 'five_hour' | 'weekly' | 'unknown';

export interface ChatGPTUsageIndicatorProps extends ChatGPTBrandProps {
  /** Pass only a source confirmed by the runtime; sign-in alone cannot establish it. */
  source: ChatGPTUsageSource;
  onManageUsage: () => void;
  limitReached?: boolean;
  limitWindow?: ChatGPTLimitWindow;
  disabled?: boolean;
}

export function usageLimitLabel(window: ChatGPTLimitWindow = 'unknown', locale: ChatGPTLocale = 'en'): string {
  if (locale === 'zh') {
    if (window === 'weekly') return '已达到 ChatGPT 每周用量上限';
    if (window === 'five_hour') return '已达到 ChatGPT 5 小时用量上限';
    return '已达到 ChatGPT 用量上限';
  }
  if (window === 'weekly') return 'ChatGPT weekly usage limit reached';
  if (window === 'five_hour') return 'ChatGPT five-hour usage limit reached';
  return 'ChatGPT usage limit reached';
}

export function ChatGPTUsageIndicator({ logoSrc, locale = 'en', source, onManageUsage, limitReached = false, limitWindow, disabled = false, className }: ChatGPTUsageIndicatorProps) {
  const label = locale === 'zh'
    ? (source === 'unknown' ? '已连接 ChatGPT' : source === 'credits' ? '正在使用 ChatGPT 额度' : '正在使用 ChatGPT 套餐')
    : (source === 'unknown' ? 'Connected with ChatGPT' : `Using ChatGPT ${source}`);
  return (
    <div className={classes('siwc', 'siwc-usage', limitReached && 'siwc-usage--with-detail', source === 'unknown' && 'siwc-usage--unknown', className)}>
      <ChatGPTMark src={logoSrc} kind="usage" />
      <div className="siwc-usage__copy" aria-live="polite" aria-atomic="true">
        <span className="siwc-usage__label">{label}</span>
        {limitReached && <span className="siwc-usage__detail">{usageLimitLabel(limitWindow, locale)}</span>}
      </div>
      <ChatGPTManageUsageButton locale={locale} onClick={onManageUsage} disabled={disabled} />
    </div>
  );
}
