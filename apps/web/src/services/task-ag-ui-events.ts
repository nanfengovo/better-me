import { TaskAgUiProjectionSchema, type TaskAgUiProjection } from "@better-me/agent-contracts";

export async function observeTaskAgUi(
  body: ReadableStream<Uint8Array>,
  id: string,
  assertCurrent: () => void,
  onState: (state: TaskAgUiProjection) => Promise<void>,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      assertCurrent();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      if (buffer.length > 128_000) throw Error("ag_ui_event_too_large");
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? "";
      for (const frame of frames) {
        const data = frame.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n");
        if (!data) continue;
        const event = JSON.parse(data);
        const delta = event.delta?.[0];
        const raw: unknown = event.type === "STATE_SNAPSHOT"
          ? event.snapshot
          : event.type === "STATE_DELTA" && delta?.op === "replace" && delta.path === "" ? delta.value : undefined;
        if (raw === undefined) continue;
        const state = TaskAgUiProjectionSchema.parse(raw);
        if (state.taskId !== id) throw Error("ag_ui_wrong_task");
        assertCurrent();
        await onState(state);
      }
    }
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
