export class AtlasClientError extends Error {
  constructor(public readonly code: "invalid-endpoint" | "missing-token" | "http-error" | "query-rejected" | "too-large" | "invalid-response" | "stale-snapshot", message: string) {
    super(message);
    this.name = "AtlasClientError";
  }
}
