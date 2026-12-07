import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { BaseCheckpointSaver } from "@langchain/langgraph";

export interface JdMatchGraph {
  invoke(_input: unknown, _config?: unknown): Promise<never>;
  getState(_config?: unknown): Promise<never>;
}

/**
 * Tombstone stub preserved for package barrel backward compatibility.
 * Live JD matching moved to `AgentTaskKernel` (`kind: "jd_match"`).
 */
export function buildJdMatchGraph(
  _model: BaseChatModel,
  _checkpointer: BaseCheckpointSaver,
): JdMatchGraph {
  const retired = async (): Promise<never> => {
    throw Object.assign(new Error("jd_match_workflow_moved_to_tasks"), {
      code: "jd_match_workflow_moved_to_tasks",
      status: 410,
    });
  };
  return { invoke: retired, getState: retired };
}
