declare module "proper-lockfile" {
  export interface LockOptions {
    stale?: number;
    update?: number;
    retries?: number;
    realpath?: boolean;
    lockfilePath?: string;
    onCompromised?: (err: Error) => void;
  }

  export function lock(file: string, options?: LockOptions): Promise<() => Promise<void>>;

  const lockfile: {
    lock: typeof lock;
  };
  export default lockfile;
}
