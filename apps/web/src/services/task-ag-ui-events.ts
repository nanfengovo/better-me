import { TaskAgUiProgressSchema, TaskAgUiProjectionSchema, type TaskAgUiProgress, type TaskAgUiProjection } from "@better-me/agent-contracts";

export type ProgressListener = (progress: TaskAgUiProgress | null) => void;

export async function observeTaskAgUi(
  body: ReadableStream<Uint8Array>,
  id: string,
  assertCurrent: () => void,
  onState: (state: TaskAgUiProjection) => Promise<void>,
  progress?: { after: number; onProgress: ProgressListener },
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let cursor = progress?.after ?? 0;
  let stateRevision = 0;
  let stateCursor = -1;
  let previousState = "";
  let previousCommit: { revision: number; manifest: string } | undefined;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      assertCurrent();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? "";
      if (buffer.length > 128_000) throw Error("ag_ui_event_too_large");
      for (const frame of frames) {
        if (frame.length > 128_000) throw Error("ag_ui_event_too_large");
        const data = frame.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n");
        if (!data) continue;
        const event = JSON.parse(data);
        if (progress && event.type === "CUSTOM") {
          assertCurrent();
          if (event.name === "betterme.task.history_reset") {
            progress.onProgress(null);
            throw Error("ag_ui_history_reset");
          }
          if (event.name !== "betterme.task.progress") continue;
          // Older hosts only report a kind and a cursor. Their state frames still trigger a full read.
          if (!event.value?.taskId) continue;
          const item = TaskAgUiProgressSchema.parse(event.value);
          if (item.taskId !== id) throw Error("ag_ui_wrong_task");
          if (item.sequence <= cursor) continue;
          if (item.sequence !== cursor + 1) {
            progress.onProgress(null);
            throw Error("ag_ui_history_gap");
          }
          cursor = item.sequence;
          progress.onProgress(item);
          continue;
        }
        const delta = event.delta?.[0];
        const raw: unknown = event.type === "STATE_SNAPSHOT"
          ? event.snapshot
          : event.type === "STATE_DELTA" && delta?.op === "replace" && delta.path === "" ? delta.value : undefined;
        if (raw === undefined) continue;
        const state = TaskAgUiProjectionSchema.parse(raw);
        if (state.taskId !== id) throw Error("ag_ui_wrong_task");
        if (state.revision < stateRevision || state.cursor < stateCursor) continue;
        // Phone observation can change counters without advancing the task revision/cursor.
        const serialized = JSON.stringify(state);
        if (serialized === previousState) continue;
        if (state.presentation && state.presentation.sequence > state.cursor) throw Error("ag_ui_invalid_presentation_receipt");
        // Same committed task revision cannot silently change document identity.
        // Stream receipt is observational; a conflict closes this stream and
        // normal authenticated task readback remains the authoritative recovery.
        if (state.presentation?.manifest) {
          const manifest = JSON.stringify(state.presentation.manifest);
          if (previousCommit?.revision === state.revision && previousCommit.manifest !== manifest)
            throw Error("ag_ui_conflicting_presentation_receipt");
          previousCommit = { revision: state.revision, manifest };
        }

        stateRevision = state.revision;
        stateCursor = state.cursor;
        previousState = serialized;
        assertCurrent();
        await onState(state);
      }
    }
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
