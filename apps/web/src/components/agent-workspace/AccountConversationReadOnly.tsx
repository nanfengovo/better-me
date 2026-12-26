/** @jsxRuntime automatic */
import type { AccountConversationThread } from "../../services/account-conversations";
import type { UiTranslator } from "../../lib/ui-preferences";
import { X } from "lucide-react";
import "./account-conversation.css";
export type AccountConversationPreview={thread:AccountConversationThread;loading?:boolean;error?:string};
export function AccountConversationReadOnly({preview,onClose,onOpenLocal,t}:{preview:AccountConversationPreview;onClose:()=>void;onOpenLocal?:()=>void;t:UiTranslator}){
  const {thread}=preview;
  return <section className="bm-account-conversation-preview" aria-label={t("账号会话只读预览","Read-only account conversation")}>
    <header><strong>{thread.restricted?t("受保护会话","Protected conversation"):thread.title}</strong><span>{t("只读","Read-only")}</span><button type="button" onClick={onClose} aria-label={t("关闭账号会话预览","Close account preview")}><X size={13}/></button></header>
    {preview.error?<p role="alert">{preview.error}</p>:preview.loading?<p role="status">{t("正在核对原会话…","Checking original conversation…")}</p>:thread.restricted?<p>{t("此会话含受保护资料，账号目录仅同步标识，不同步内容。请在原设备核对。","Protected materials remain on the original device. Only directory metadata is synchronized.")}</p>:<>
      <p>{t("以下为已提交的安全文本记录，不可作为模型输入或自动继续原任务。","These submitted text records are read-only and cannot be sent as model context.")}</p>
      <div className="bm-account-conversation-text">{thread.messages.map(message=><article key={message.id}><strong>{message.role==="user"?t("用户","User"):t("Agent","Agent")}</strong><p>{message.content}</p></article>)}</div>
      {thread.truncatedMessages&&<p role="status">{t("账号预览仅含部分已提交消息，不能当成完整会话。","This preview contains only part of the conversation.")}</p>}
    </>}
    {onOpenLocal&&<button type="button" onClick={onOpenLocal}>{t("打开本机原记录","Open local original")}</button>}
  </section>;
}
