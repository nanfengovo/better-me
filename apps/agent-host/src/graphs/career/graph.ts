import type { BaseCheckpointSaver } from "@langchain/langgraph";

export interface CareerOrchestrator {
  invoke(_input: unknown, _config?: unknown): Promise<never>;
  getState(_config?: unknown): Promise<never>;
}

/**
 * Tombstone stub preserved for package barrel backward compatibility.
 * Live career workflow execution moved to `AgentTaskKernel` (`/api/v1/agent/tasks`);
 * historical checkpoints remain readable via `/api/v1/agent/workflows/career/state/:threadId`.
 */
export function buildCareerOrchestrator(_checkpointer: BaseCheckpointSaver): CareerOrchestrator {
  const retired = async (): Promise<never> => {
    throw Object.assign(new Error("career_workflow_moved_to_tasks"), {
      code: "career_workflow_moved_to_tasks",
      status: 410,
    });
  };
  return { invoke: retired, getState: retired };
}
