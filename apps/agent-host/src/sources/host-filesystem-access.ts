import { RemoteSourceError } from "./errors.js";

export type HostFilesystemAccess = "local" | "hosted";

/** A deployment boundary, not a user grant or request-controlled setting. */
export class HostFilesystemUnavailableError extends RemoteSourceError {
  constructor() {
    super("host_filesystem_unavailable", "当前为托管工作区，不能读取服务器本机路径。请上传指定文件、粘贴资料，或使用已授权的远程来源。", 403);
  }
}

export function assertHostFilesystemAccess(access?: HostFilesystemAccess): void {
  if (access === "hosted") throw new HostFilesystemUnavailableError();
}
