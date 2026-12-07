// Modified for BetterMe bilingual localization and dark-mode token integration per Section 4(b) of the Sign-in with ChatGPT DevKit Noncommercial License v1.0.
import { forwardRef } from 'react';
import type { ButtonHTMLAttributes } from 'react';
import { ChatGPTMark, classes } from './shared.js';
import type { ChatGPTBrandProps } from './shared.js';

export interface ContinueWithChatGPTButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'>, ChatGPTBrandProps {
  loading?: boolean;
  appearance?: 'black' | 'white';
  label?: 'continue' | 'sign-in';
  /** Compatibility alias: solid maps to black, outline to the borderless white design. */
  variant?: 'solid' | 'outline';
}

export const ContinueWithChatGPTButton = forwardRef<HTMLButtonElement, ContinueWithChatGPTButtonProps>(
  function ContinueWithChatGPTButton({ logoSrc, locale = 'en', loading = false, appearance, label = 'continue', variant, className, disabled, type = 'button', ...props }, ref) {
    const color = appearance ?? (variant === 'outline' ? 'white' : 'black');
    const text = locale === 'zh'
      ? (loading ? '正在打开 ChatGPT…' : label === 'sign-in' ? '登录 ChatGPT' : '使用 ChatGPT 登录')
      : (loading ? 'Opening ChatGPT…' : label === 'sign-in' ? 'Sign-in with ChatGPT' : 'Continue with ChatGPT');
    return (
      <button {...props} ref={ref} type={type} className={classes('siwc', 'siwc-continue', `siwc-continue--${color}`, className)} disabled={disabled || loading} aria-busy={loading || undefined}>
        <ChatGPTMark src={logoSrc} kind={color === 'black' ? 'button-white' : 'button-black'} />
        <span>{text}</span>
      </button>
    );
  },
);
