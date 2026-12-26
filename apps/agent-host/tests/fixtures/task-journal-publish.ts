import type { TestContext } from "node:test";
import type { AgentTaskKernel } from "../../src/kernel/service.js";

/** A paused lease is already idle, and archiving a late provider result must
 * not publish a public revision. Observe this fixture's actual private commit
 * before opening its mirror, then let the caller inspect the exported bytes. */
export async function releaseAndWaitForArchive(
  t: TestContext,
  kernel: AgentTaskKernel,
  taskId: string,
  release: () => void,
) {
  const journal = kernel["taskJournal"];
  const write = journal.write.bind(journal);
  const published = Promise.withResolvers<void>();
  const observer = t.mock.method(journal, "write", async (store: Parameters<typeof write>[0]) => {
    if (store.task.id !== taskId) return write(store);
    try {
      const result = await write(store);
      published.resolve();
      return result;
    } catch (error) {
      published.reject(error);
      throw error;
    }
  });
  const deadline = setTimeout(() => published.reject(new Error("Late task archive did not commit")), 25_000);
  try {
    release();
    await published.promise;
  } finally {
    clearTimeout(deadline);
    observer.mock.restore();
  }
}
