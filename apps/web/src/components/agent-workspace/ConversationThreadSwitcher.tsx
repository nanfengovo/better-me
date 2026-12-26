/** @jsxRuntime automatic */
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Check, History, MessageSquarePlus, RefreshCw, Sparkles, Trash2, X } from "lucide-react";
import type { UiTranslator } from "../../lib/ui-preferences";
import { deriveChatThreadTitle, type ChatThreadSnapshot } from "../../lib/advisor-recovery";
import type { AccountThreadRow } from "../../lib/account-conversation-index";
import type { ChatMessage } from "../../services/agent-client";

export interface ConversationThreadSwitcherProps {
  threads: readonly ChatThreadSnapshot[];
  activeThreadId?: string;
  currentMessages: readonly ChatMessage[];
  disabled?: boolean;
  isDark?: boolean;
  compact?: boolean;
  popoverAlign?: "right" | "left" | "stretch";
  showNewWhenEmpty?: boolean;
  newButtonTestId?: string;
  historyButtonTestId?: string;
  onStartNewThread: () => void;
  onSelectThread: (threadId: string) => void;
  onDeleteThread?: (threadId: string) => void;
  accountRows?:readonly AccountThreadRow[];
  accountSync?:{busy:boolean;error?:string;synced:boolean;accountTotal?:number;localUnmatched?:number;refresh:()=>void;legacyCount?:number;legacyImport?:()=>void;importing?:boolean;importNotice?:string};
  onSelectAccountThread?:(row:AccountThreadRow)=>void;
  t: UiTranslator;
}

// Only the index can pair a local snapshot with a Host task by lineage.
// Protected and failed Host projections cannot restore the local transcript.
function localOriginal(row: AccountThreadRow) {
  const { local, remote } = row;
  if (!remote || remote.source === "legacy") return local;
  if (!remote.identityVerified || row.conflict || remote.conflict || remote.status === "revoked") return;
  if (remote.restricted || ["failed", "interrupted", "paused", "budget_exhausted"].includes(remote.status ?? "")) return local;
}

function historyLabel(row: AccountThreadRow, local: ChatThreadSnapshot | undefined, t: UiTranslator) {
  if (local && !local.messages.length && local.inputMessage) return t("草稿 · 本机", "Draft · local");
  if (local || !row.remote) {
    const count = local?.messages.length ?? row.messageCount;
    return t(`${count} 条 · 本机`, `${count} msgs · local`);
  }
  if (row.remote.restricted) return t("受保护 · 仅目录", "Protected · directory only");
  const status = row.conflict ? t("待核对", "check needed")
    : row.remote.status === "awaiting_answer" ? t("账号记录", "account") : t("只读", "read-only");
  return t(`${row.messageCount} 条 · ${status}`, `${row.messageCount} msgs · ${status}`);
}

export const ConversationThreadSwitcher = memo(function ConversationThreadSwitcher({
  threads,
  activeThreadId,
  currentMessages,
  disabled = false,
  isDark = false,
  compact = false,
  popoverAlign = "right",
  showNewWhenEmpty = true,
  newButtonTestId = "start-new-thread-btn",
  historyButtonTestId = "thread-history-trigger",
  onStartNewThread,
  onSelectThread,
  onDeleteThread,
  accountRows,accountSync,onSelectAccountThread,
  t,
}: ConversationThreadSwitcherProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const sortedThreads = useMemo(
    () => [...threads].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1)),
    [threads],
  );

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const node = containerRef.current;
      if (node && event.target instanceof Node && !node.contains(event.target)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const activeTitle = deriveChatThreadTitle(
    currentMessages,
    t("当前新对话", "Current chat"),
  );
  const rows=accountRows??sortedThreads.map(item=>({key:item.scopeTag+":"+item.id,id:item.id,title:item.title,updatedAt:item.updatedAt,messageCount:item.messages.length,local:item}));
  const totalCount = rows.length + (currentMessages.length > 0 ? 1 : 0);
  const canStartNew = !disabled && (currentMessages.length > 0 || Boolean(activeThreadId));
  const shouldRenderNewButton = showNewWhenEmpty || currentMessages.length > 0 || rows.length > 0||Boolean(accountSync);

  const btnSurfaceClass = isDark
    ? "border-[var(--ui-border,#484b58)] bg-[var(--ui-surface,#27282f)] text-[var(--ui-text-secondary,#c7cad4)] hover:border-emerald-500/45 hover:text-emerald-300"
    : "border-slate-200 bg-white text-slate-700 hover:border-emerald-300 hover:text-emerald-800";

  const popoverPlacementClass =
    popoverAlign === "stretch"
      ? "inset-x-0 w-auto max-w-full"
      : popoverAlign === "left"
        ? "left-0 w-72 max-w-[85vw]"
        : "right-0 w-72 max-w-[85vw]";

  return (
    <div
      ref={containerRef}
      className={`agent-thread-switcher ${popoverAlign === "stretch" ? "" : "relative "}inline-flex items-center gap-1.5`.trim()}
    >
      {(rows.length > 0||Boolean(accountSync)) && (
        <button
          type="button"
          data-testid={historyButtonTestId}
          aria-expanded={open}
          disabled={disabled&&!accountSync}
          onClick={() => { if(!open&&accountSync&&!accountSync.busy)accountSync.refresh();setOpen(prev=>!prev); }}
          title={t("切换历史会话或查看先前对话记录", "Switch between saved conversation threads")}
          className={`agent-thread-switcher-btn is-history inline-flex items-center gap-1 rounded-lg border ${compact ? "h-[26px] px-2 text-[10.5px]" : "px-2.5 py-1 text-[11px]"} font-semibold whitespace-nowrap transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 disabled:opacity-50 cursor-pointer ${btnSurfaceClass}`}
        >
          <History size={11} aria-hidden="true" />
          <span>{accountSync?(accountSync.synced&&accountSync.accountTotal!==undefined?t(`账号会话 (${accountSync.accountTotal})`,`Account threads (${accountSync.accountTotal})`):accountSync.accountTotal!==undefined?t(`账号会话 (${accountSync.accountTotal}) · 未同步`,`Account threads (${accountSync.accountTotal}) · not synced`):t(`本机会话 (${totalCount})`,`Local threads (${totalCount})`)):t(`会话 (${totalCount})`, `Threads (${totalCount})`)}</span>
        </button>
      )}

      {shouldRenderNewButton && (
        <button
          type="button"
          data-testid={newButtonTestId}
          disabled={!canStartNew}
          onClick={() => {
            setOpen(false);
            onStartNewThread();
          }}
          title={t(
            "归档当前会话并开启新对话（独立干净上下文与新会话护栏，草稿保留）",
            "Archive current thread and start a fresh chat with clean context & session guard (keeps draft)",
          )}
          className={`agent-thread-switcher-btn is-new inline-flex items-center gap-1 rounded-lg border ${compact ? "h-[26px] px-2 text-[10.5px]" : "px-2.5 py-1 text-[11px]"} font-semibold whitespace-nowrap transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 disabled:opacity-45 cursor-pointer ${btnSurfaceClass}`}
        >
          <MessageSquarePlus size={11} aria-hidden="true" />
          <span>{t("+ 新对话", "+ New chat")}</span>
        </button>
      )}

      {open && (rows.length > 0||Boolean(accountSync)) && (
        <div
          role="dialog"
          aria-label={t("历史会话列表", "Conversation threads")}
          data-testid="thread-history-popover"
          className={`absolute ${popoverPlacementClass} top-full mt-1.5 rounded-xl border p-2.5 shadow-xl z-40 space-y-1.5 ${
            isDark
              ? "border-[var(--ui-border,#484b58)] bg-[var(--ui-surface-raised,#2e3038)] text-[var(--ui-text,#edeef4)]"
              : "border-slate-200/95 bg-white text-slate-900"
          }`}
        >
          <div className="flex items-center justify-between px-1.5 pb-1 text-[10px] font-semibold opacity-70">
            <span>{t("同一简历可开多个干净会话", "Isolated clean threads for this resume")}</span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label={t("关闭会话列表", "Close thread list")}
              className="rounded p-0.5 hover:opacity-100 cursor-pointer"
            >
              <X size={11} aria-hidden="true" />
            </button>
          </div>

          <div
            className={`flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-[11px] ${
              isDark ? "bg-emerald-500/12 text-emerald-200" : "bg-emerald-50 text-emerald-900"
            }`}
          >
            <div className="min-w-0">
              <div className="truncate font-medium">{activeTitle}</div>
              <div className="text-[10px] opacity-75">
                {t(`当前会话 · ${currentMessages.length} 条消息`, `Active · ${currentMessages.length} msgs`)}
              </div>
            </div>
            <Check size={12} className="shrink-0" aria-hidden="true" />
          </div>

          {accountSync&&<div className="flex flex-wrap items-center gap-1 px-1.5 text-[11px]">
            <span role="status">{accountSync.busy?t("正在核对账号会话","Checking account threads"):accountSync.error?t("本机记录 · 未同步","Local history · not synchronized"):accountSync.synced?t("同账号目录已核对 · 本机草稿独立","Account directory checked · drafts stay local"):t("本机记录 · 待同步","Local history · sync pending")}</span>
            <button type="button" disabled={accountSync.busy} onClick={accountSync.refresh} className="ml-auto inline-flex items-center gap-1 cursor-pointer disabled:opacity-40" aria-label={t("同步账号会话","Sync account conversations")}><RefreshCw size={11} aria-hidden="true"/>{t("同步","Sync")}</button>
            {accountSync.error&&<p className="w-full text-[10px] break-words" role="alert">{accountSync.error}</p>}
            {accountSync.synced&&accountSync.accountTotal!==undefined&&<p className="w-full text-[10px]">{t(`账号 ${accountSync.accountTotal} 条 · 另有本机未同步 ${accountSync.localUnmatched??0} 条`,`Account: ${accountSync.accountTotal} · additional local-only: ${accountSync.localUnmatched??0}`)}</p>}
            {Boolean(accountSync.legacyCount)&&<button type="button" disabled={disabled||accountSync.busy||accountSync.importing||!accountSync.synced} className="w-full text-left border border-[var(--ui-border)] rounded-md px-2 py-1.5 disabled:opacity-40 cursor-pointer"
              onClick={accountSync.legacyImport}>{accountSync.importing?t("正在同步本机旧记录…","Importing local records…"):t(`同步本机旧记录（${accountSync.legacyCount}）`,`Import local completed chats (${accountSync.legacyCount})`)}</button>}
            {accountSync.importNotice&&<p className="w-full text-[10px] break-words" role="status">{accountSync.importNotice}</p>}
            {disabled&&<p className="w-full text-[10px]">{t("原任务仍在执行或待核对，可查看目录；暂不切换本地会话。","Current turn is running or pending verification. Browse the directory without switching local chats.")}</p>}
          </div>}
          <div className="max-h-56 overflow-y-auto space-y-1">
            {rows.map((item: AccountThreadRow) => {
              const local = disabled ? undefined : localOriginal(item);
              return <div
                key={item.key}
                className={`flex items-center justify-between gap-1.5 rounded-lg border px-2 py-1.5 text-[11px] transition-colors ${
                  isDark
                    ? "border-transparent hover:border-[var(--ui-border,#484b58)] hover:bg-[var(--ui-surface,#27282f)]"
                    : "border-transparent hover:border-slate-200 hover:bg-slate-50"
                }`}
              >
                <button
                  type="button"
                  data-testid={`thread-history-item-${item.id}`}
                  disabled={disabled&&!item.remote}
                  onClick={() => {
                    setOpen(false);
                    if (local) onSelectThread(local.id);
                    else if (item.remote) onSelectAccountThread?.(item);
                  }}
                  className="min-w-0 flex-1 text-left cursor-pointer"
                >
                  <div className="truncate font-medium">{item.title}</div>
                  <div className="text-[10px] opacity-65">{historyLabel(item, local, t)}</div>
                </button>
                {item.local&&onDeleteThread&&!disabled && (
                  <button
                    type="button"
                    aria-label={accountSync?t(`移除本机副本 ${item.title}`,`Remove local copy of ${item.title}`):t(`删除会话 ${item.title}`, `Delete thread ${item.title}`)}
                    onClick={() => onDeleteThread(item.id)}
                    className="shrink-0 rounded p-1 opacity-55 hover:opacity-100 hover:text-rose-500 cursor-pointer"
                  >
                    <Trash2 size={11} aria-hidden="true" />
                  </button>
                )}
              </div>;
            })}
          </div>
        </div>
      )}
    </div>
  );
});

export interface ContextLengthHintBarProps {
  messagesCount: number;
  threadKey: string;
  disabled?: boolean;
  isDark?: boolean;
  threshold?: number;
  onStartNewThread: () => void;
  t: UiTranslator;
}

export const ContextLengthHintBar = memo(function ContextLengthHintBar({
  messagesCount,
  threadKey,
  disabled = false,
  isDark = false,
  threshold = 16,
  onStartNewThread,
  t,
}: ContextLengthHintBarProps) {
  const [dismissedForThread, setDismissedForThread] = useState("");
  if (messagesCount < threshold || dismissedForThread === threadKey) return null;

  return (
    <div
      data-testid="context-length-hint-bar"
      role="status"
      className={`agent-context-hint ${isDark ? "is-dark" : ""}`.trim()}
    >
      <div className="agent-context-hint-body">
        <span className="agent-context-hint-icon" aria-hidden="true">
          <Sparkles size={12} />
        </span>
        <span className="agent-context-hint-copy">
          {t(
            `当前会话已累计 ${messagesCount} 条消息。自动压缩会损失简历细节，进入下一话题建议先采纳结论再「新建对话」，上下文更干净、额度独立。`,
            `${messagesCount} messages in this thread. Context compression loses resume details — once key edits are applied, start a new chat for clean context and a fresh session guard.`,
          )}
        </span>
      </div>
      <div className="agent-context-hint-actions">
        <button
          type="button"
          data-testid="context-hint-new-thread-btn"
          disabled={disabled}
          onClick={onStartNewThread}
          className="agent-context-hint-cta"
        >
          <MessageSquarePlus size={11} aria-hidden="true" />
          <span>{t("+ 新建对话", "+ New chat")}</span>
        </button>
        <button
          type="button"
          aria-label={t("忽略长上下文建议", "Dismiss context length hint")}
          onClick={() => setDismissedForThread(threadKey)}
          className="agent-context-hint-dismiss"
        >
          <X size={12} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
});
