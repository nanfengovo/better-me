// Modified for BetterMe bilingual localization and dark-mode token integration per Section 4(b) of the Sign-in with ChatGPT DevKit Noncommercial License v1.0.
import { ContinueWithChatGPTButton } from './continue-button.js';
import { ActionButton, ChatGPTMark, classes } from './shared.js';
import type { ChatGPTBrandProps } from './shared.js';
import { ChatGPTManageUsageButton } from './manage-usage.js';

export type ChatGPTConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'reauth_required';

export interface ChatGPTConnectionCardProps extends ChatGPTBrandProps {
  status: ChatGPTConnectionStatus;
  sharing: boolean;
  identity?: { name?: string; email?: string };
  onConnect: () => void;
  onDisconnect?: () => void;
  onManageUsage?: () => void;
  appName?: string;
  onConnectCodex?: () => void;
  context?: 'default' | 'setup';
}

export function ChatGPTConnectionCard({ logoSrc, locale = 'en', status, sharing, identity, onConnect, onDisconnect, onManageUsage, appName = 'this app', onConnectCodex, context = 'default', className }: ChatGPTConnectionCardProps) {
  const zh = locale === 'zh';
  const connected = status === 'connected';
  if (!connected) {
    const title = status === 'reauth_required'
      ? (zh ? '重新连接 ChatGPT' : 'Reconnect to ChatGPT')
      : (zh ? '连接你的 ChatGPT 套餐' : 'Connect your ChatGPT plan');
    const description = status === 'connecting'
      ? (zh ? '请在浏览器中完成授权连接。' : 'Finish connecting in your browser.')
      : status === 'reauth_required'
        ? (zh ? '请重新登录以续期你的 ChatGPT 连接。' : 'Reconnect to renew your ChatGPT connection.')
        : context === 'setup'
          ? (zh ? `在 ${appName} 中直接使用你的 ChatGPT 订阅套餐。` : `Use your ChatGPT plan in ${appName}.`)
          : (zh ? `登录 ChatGPT，在 ${appName} 中使用你的订阅套餐。` : `Sign in with ChatGPT to use your plan in ${appName}.`);
    return (
      <section className={classes('siwc', 'siwc-connection', `siwc-connection--${context}`, className)} aria-label={zh ? 'ChatGPT 连接' : 'ChatGPT connection'}>
        <div className="siwc-connection__content">
          <div className="siwc-connection__message" aria-live="polite">
            <h2 className="siwc-connection__title">{title}</h2>
            <p className="siwc-connection__description">{description}</p>
          </div>
          <ContinueWithChatGPTButton logoSrc={logoSrc} locale={locale} onClick={onConnect} loading={status === 'connecting'} />
        </div>
        {onConnectCodex && <button type="button" className="siwc-connection__codex" onClick={onConnectCodex} disabled={status === 'connecting'}>{zh ? '通过 Codex 连接' : 'Connect through Codex'}</button>}
      </section>
    );
  }
  return (
    <section className={classes('siwc', 'siwc-connection', 'siwc-connection--connected', className)} aria-label={zh ? 'ChatGPT 连接' : 'ChatGPT connection'}>
      <div className="siwc-connection__header">
        <ChatGPTMark src={logoSrc} kind="card" />
        <div className="siwc-connection__identity">
          <strong>{identity?.name || (zh ? '已连接 ChatGPT' : 'Connected with ChatGPT')}</strong>
          {identity?.email && <span>{identity.email}</span>}
        </div>
        <span className="siwc-connection__status">{zh ? '已连接' : 'Connected'}</span>
      </div>
      <p className="siwc-connection__description" aria-live="polite">
        {sharing
          ? (zh ? '已开启套餐用量共享。' : 'Usage sharing is enabled.')
          : (zh ? '已登录，但尚未开启套餐用量共享。' : 'You’re signed in. Usage sharing is off.')}
      </p>
      <div className="siwc-connection__actions">
        {!sharing && <ActionButton onClick={onConnect}>{zh ? '开启套餐共享' : 'Enable usage sharing'}</ActionButton>}
        {sharing && onManageUsage && <ChatGPTManageUsageButton locale={locale} onClick={onManageUsage} />}
        {onDisconnect && <ActionButton onClick={onDisconnect} secondary>{zh ? '断开连接' : 'Disconnect'}</ActionButton>}
      </div>
    </section>
  );
}
