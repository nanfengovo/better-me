import { createHash, randomUUID } from "node:crypto";
import { emptyCheckpoint, type BaseCheckpointSaver } from "@langchain/langgraph";

/**
 * Seeds the exact historical LangGraph checkpoint tuple format directly into
 * `BaseCheckpointSaver` without invoking retired LangGraph workflow executors.
 */
export async function seedLegacyCareer(
  checkpointer: BaseCheckpointSaver,
  ownerId: string | null,
  threadId: string,
  task: string,
  completed = false,
) {
  const resolvedThreadId =
    ownerId === null
      ? threadId
      : createHash("sha256")
          .update(JSON.stringify([ownerId, "career", threadId]))
          .digest("hex");
  const config = {
    configurable: {
      thread_id: resolvedThreadId,
      checkpoint_ns: "",
    },
  };
  const base = emptyCheckpoint();
  const workers = [
    "job-scout",
    "normalizer",
    "location-verifier",
    "fact-checker",
    "resume-strategist",
  ].map((role, idx) => ({ id: `worker-${idx + 1}`, role, status: "planned" }));
  const artifacts = [
    { id: "art-plan", type: "SearchPlan", payload: { task } },
    { id: "art-receipt", type: "CoverageReceipt", payload: { completed: 0, total: 5 } },
  ];
  const checkpoint = {
    ...base,
    id: randomUUID(),
    channel_values: {
      task,
      workspaceId: "synthetic-legacy",
      workers,
      artifacts,
      coverage: { completed: 0, total: 5 },
      ...(completed
        ? {
            approval: {
              status: "approved",
              actorScope: ownerId,
              idempotencyKey: "synthetic-historical-approval",
            },
          }
        : {}),
      stepLog: completed
        ? [`intake:${task.slice(0, 24)}`, "approved:deterministic business tools"]
        : [`intake:${task.slice(0, 24)}`],
      errors: [],
    },
  };
  await checkpointer.put(
    config,
    checkpoint,
    { source: "input", step: completed ? 2 : 1, writes: {} } as never,
    {},
  );
  const readConfig = { configurable: { thread_id: resolvedThreadId } };
  return { config: readConfig, tuple: await checkpointer.getTuple(readConfig) };
}
