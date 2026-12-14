import { type CareerTask } from "@better-me/agent-contracts";
import { BookOpen } from "lucide-react";
import { useUiPreferences, type UiTranslator } from "../../lib/ui-preferences";
import { kindLabels, observedTime } from "./messages";
const eventLabels = (t: UiTranslator): Record<CareerTask["events"][number]["kind"], string> => ({
  created: t("建立约定", "Agreement created"),
  started: t("开始执行", "Started"),
  model: t("模型调用", "Model call"),
  tool_call: t("调用工具", "Tool call"),
  tool_result: t("工具结果", "Tool result"),
  decision: t("下一步", "Next step"),
  question: t("请求补充", "Question asked"),
  answer: t("收到补充", "Answer received"),
  draft: t("草稿", "Draft"),
  stopped: t("停止", "Stopped"),
  budget: t("预算", "Budget"),
  receipt: t("保存回执", "Save receipt"),
  fact: t("事实确认", "Fact confirmation"),
});

type SourcesProps = { task: CareerTask; evidenceById: ReadonlyMap<string, CareerTask["evidence"][number]> };
export function Sources({ task, ids, evidenceById }: SourcesProps & { ids: string[] }) {
  const { t } = useUiPreferences(),
    kindText = kindLabels(t);
  return (
    <ul className="ct-sources">
      {ids.map((id) => {
        const item = evidenceById.get(id);
        if (item?.revokedSource || task.sourceHistoryRevoked || task.status === "revoked")
          return <li key={id}>{t("此依据已撤回", "This evidence was withdrawn")}</li>;
        return (
          <li key={id}>
            {item ? (
              <>
                <strong>
                  {kindText[item.kind]} · {item.label}
                </strong>
                {item.path && (
                  <small>
                    {item.path}
                    {item.startLine
                      ? t(` · ${item.startLine}–${item.endLine ?? item.startLine} 行`, ` · lines ${item.startLine}–${item.endLine ?? item.startLine}`)
                      : ""}
                  </small>
                )}
                <blockquote>{item.excerpt}</blockquote>
              </>
            ) : (
              <span>
                {t("未取得引用：", "Citation unavailable: ")}
                {id}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
function Events({ items }: { items: CareerTask["events"] }) {
  const { t, locale } = useUiPreferences(),
    eventText = eventLabels(t);
  return (
    <ol className="ct-events">
      {items.map((e) => (
        <li key={e.sequence}>
          <strong>{eventText[e.kind]}</strong> {e.detail} <time dateTime={e.at}>{observedTime(e.at, locale, t)}</time>
        </li>
      ))}
    </ol>
  );
}
export function TaskEvidence({ task, evidenceById }: SourcesProps) {
  const { t } = useUiPreferences();
  return (
    <>
      <details className="ct-section">
        <summary>
          <span className="ct-kicker">
            <BookOpen size={13} aria-hidden="true" /> {t("完整回执与证据", "Full receipts and evidence")}
          </span>
        </summary>
        {task.events.length ? <Events items={task.events.slice(-8)} /> : <p>{t("尚无已记录的动作。", "No actions have been recorded yet.")}</p>}
        {task.events.length > 8 && (
          <details>
            <summary>{t(`更早的 ${task.events.length - 8} 项动作`, `${task.events.length - 8} earlier actions`)}</summary>
            <Events items={task.events.slice(0, -8)} />
          </details>
        )}
        {task.evidence.length > 0 && (
          <details>
            <summary>{t(`已读取证据（${task.evidence.length}）`, `Evidence read (${task.evidence.length})`)}</summary>
            <Sources task={task} evidenceById={evidenceById} ids={task.evidence.map((e) => e.id)} />
          </details>
        )}
      </details>
    </>
  );
}
