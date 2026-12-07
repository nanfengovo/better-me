export {};

declare global {
  interface Response {
    readonly json: () => Promise<any>;
  }
}
