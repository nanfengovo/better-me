import { useState } from "react";
import { Pause } from "lucide-react";
import type { AgentTask } from "@better-me/agent-contracts";
import type { UiTranslator } from "../../lib/ui-preferences";
import { pauseRun } from "./run-data";

export function RunPauseButton({ task, t, onPaused, onError }: {
  task: AgentTask;
  t: UiTranslator;
  onPaused: (task: AgentTask) => void;
  onError: (message: string) => void;
}) {
  const [pending, setPending] = useState(false);
  const label = t("暂停执行", "Pause run");

  async function pause() {
    setPending(true);
    onError("");
    try {
      onPaused(await pauseRun(task));
    } catch {
      onError(t("未能确认暂停，请查看任务的最新状态。", "Pause was not confirmed. Check the latest run status."));
    } finally {
      setPending(false);
    }
  }

  return <button className="bm-runs-pause" type="button" aria-label={label} title={label}
    disabled={pending} onClick={() => void pause()}>
    <Pause size={14}/>
    {pending ? t("正在暂停…", "Pausing…") : label}
  </button>;
}
