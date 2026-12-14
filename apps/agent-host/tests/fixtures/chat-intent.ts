/** Planner and answer use different Host protocols on every real adapter. */
export function syntheticIntent(input: unknown): string | undefined {
  const text = typeof input === "string" ? input : JSON.stringify(input);
  if (!text?.includes("skillCatalog") || !text.includes("loadedSkills")) return;
  return JSON.stringify({
    operation: "对话交互", action: "text", question: "", skills: [], count: 0,
    languages: [], criteria: [], topics: [], layout: "without_headings",
  });
}
