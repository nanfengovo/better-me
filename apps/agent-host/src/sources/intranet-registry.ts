import { isIP } from "node:net";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  TrustedIntranetInstanceCreateSchema,
  TrustedIntranetInstanceSchema,
  type TrustedIntranetInstance,
  type TrustedIntranetInstanceCreate,
} from "@better-me/agent-contracts";
import { privateDirectory, readPrivateJson, writePrivateJson } from "../identity/private-json.js";
import { normalizeOriginPort, RemoteSourceError } from "./errors.js";

const METADATA_HOSTNAMES = new Set([
  "localhost",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
  "instance-data.ec2.internal",
]);

function expandIpv6Words(address: string): number[] | undefined {
  if (isIP(address) !== 6 || address.includes("%")) return undefined;
  let expanded = address.toLowerCase();
  if (expanded.includes(".")) {
    const split = expanded.lastIndexOf(":");
    const v4 = expanded.slice(split + 1);
    if (isIP(v4) !== 4) return undefined;
    const parts = v4.split(".").map(Number);
    expanded = `${expanded.slice(0, split)}:${((parts[0]! << 8) | parts[1]!).toString(16)}:${((parts[2]! << 8) | parts[3]!).toString(16)}`;
  }
  const halves = expanded.split("::");
  if (halves.length > 2) return undefined;
  const left = halves[0] ? halves[0].split(":").map(w => Number.parseInt(w, 16)) : [];
  const right = halves[1] ? halves[1].split(":").map(w => Number.parseInt(w, 16)) : [];
  const missing = 8 - left.length - right.length;
  if (missing < 0) return undefined;
  const words = halves.length === 2 ? [...left, ...Array.from({ length: missing }, () => 0), ...right] : left;
  return words.length === 8 ? words : undefined;
}

/**
 * Returns true if the hostname or IP is loopback, unspecified, link-local,
 * cloud instance metadata, or multicast — NEVER permitted even in TrustedIntranetRegistry.
 * Standard RFC1918 enterprise intranet ranges (10/8, 172.16/12, 192.168/16) remain allowed.
 */
export function isForbiddenIntranetHostOrIp(
  hostnameOrIp: string,
  options: { allowLoopback?: boolean } = {},
): boolean {
  const allowLoopback = options.allowLoopback === true;
  const bare = hostnameOrIp.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!bare) return true;
  if (METADATA_HOSTNAMES.has(bare)) {
    if (allowLoopback && bare === "localhost") return false;
    return true;
  }
  if (bare.endsWith(".localhost")) return !allowLoopback;
  const ipVer = isIP(bare);
  if (ipVer === 4) {
    const [a, b] = bare.split(".").map(Number) as [number, number, number, number];
    if (a === 127) return !allowLoopback;
    if (a === 0 || a >= 224) return true;
    if (a === 169 && b === 254) return true; // link-local & AWS/GCP/Cloud IMDS
    if (bare === "168.63.129.16" || bare === "100.100.100.200") return true; // Azure / Alibaba IMDS
    return false;
  }
  if (ipVer === 6) {
    const words = expandIpv6Words(bare);
    if (!words) return true;
    // IPv4-mapped IPv6 (::ffff:a.b.c.d)
    if (words[0] === 0 && words[1] === 0 && words[2] === 0 && words[3] === 0 && words[4] === 0 && words[5] === 0xffff) {
      const a = (words[6]! >> 8) & 0xff;
      const b = words[6]! & 0xff;
      const c = (words[7]! >> 8) & 0xff;
      const d = words[7]! & 0xff;
      return isForbiddenIntranetHostOrIp(`${a}.${b}.${c}.${d}`, options);
    }
    const isUnspecified = words.every(w => w === 0);
    const isLoopback = words.slice(0, 7).every(w => w === 0) && words[7] === 1;
    const isLinkLocal = (words[0]! & 0xffc0) === 0xfe80;
    const isMulticast = (words[0]! & 0xff00) === 0xff00;
    const isAwsIpv6Imds = words[0] === 0xfd00 && words[1] === 0x0ec2 && words[2] === 0 && words[3] === 0 && words[4] === 0 && words[5] === 0 && words[6] === 0 && words[7] === 0x0254;
    if (isLoopback) return !allowLoopback;
    return isUnspecified || isLinkLocal || isMulticast || isAwsIpv6Imds;
  }
  return false;
}

const RegistryFileSchema = z.object({
  version: z.literal(1),
  ownerId: z.string().min(1),
  instances: z.array(TrustedIntranetInstanceSchema).max(64),
}).strict();

/**
 * Per-owner explicit registry of trusted enterprise intranet instances.
 * Every entry is strictly bound to exact (protocol, hostname, port).
 * Zero privilege inheritance: public web reads, README links, redirects, and
 * git submodules never inherit intranet reachability.
 */
export class TrustedIntranetRegistry {
  private readonly filePath: string;
  private writes: Promise<unknown> = Promise.resolve();

  constructor(private readonly opts: { ownerId: string; directory: string; allowLoopbackForTests?: boolean; allowPrivateNetwork?: boolean }) {
    this.filePath = path.join(opts.directory, "instances.json");
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.writes.then(fn, fn);
    this.writes = next.catch(() => {});
    return next;
  }

  private async readAll(): Promise<TrustedIntranetInstance[]> {
    const raw = await readPrivateJson(this.filePath);
    if (!raw) return [];
    const parsed = RegistryFileSchema.safeParse(raw);
    if (!parsed.success || parsed.data.ownerId !== this.opts.ownerId) {
      throw new RemoteSourceError("invalid_intranet_registry", "受信内网实例配置已损坏，拒绝加载。", 503);
    }
    return parsed.data.instances;
  }

  private async saveAll(instances: TrustedIntranetInstance[]): Promise<void> {
    await privateDirectory(this.opts.directory);
    await writePrivateJson(this.filePath, {
      version: 1,
      ownerId: this.opts.ownerId,
      instances,
    });
  }

  async list(): Promise<TrustedIntranetInstance[]> {
    return this.serial(() => this.readAll());
  }

  async get(id: string): Promise<TrustedIntranetInstance | undefined> {
    const all = await this.list();
    return all.find(item => item.id === id);
  }

  async register(rawInput: TrustedIntranetInstanceCreate): Promise<TrustedIntranetInstance> {
    if (this.opts.allowPrivateNetwork === false) {
      throw new RemoteSourceError("host_intranet_unavailable", "托管工作区只允许连接受控的公开 HTTPS 来源，不能登记服务器的内网实例。", 403);
    }
    const input = TrustedIntranetInstanceCreateSchema.parse(rawInput);
    const parsedOrigin = normalizeOriginPort(input.origin);
    let url: URL;
    try { url = new URL(input.origin); } catch {
      throw new RemoteSourceError("invalid_intranet_origin", "请填写完整的内网实例地址（协议 + 主机 + 端口）。", 400);
    }
    if ((url.pathname && url.pathname !== "/") || url.search || url.hash) {
      throw new RemoteSourceError("invalid_intranet_origin", "内网实例只允许登记协议、主机和端口，不能包含路径或查询参数。", 400);
    }
    if (isForbiddenIntranetHostOrIp(parsedOrigin.hostname, { allowLoopback: this.opts.allowLoopbackForTests })) {
      throw new RemoteSourceError("intranet_host_forbidden", "禁止将本机回环、链路本地或云元数据地址登记为受信内网实例。", 403);
    }
    return this.serial(async () => {
      const existing = await this.readAll();
      if (existing.some(item => item.protocol === parsedOrigin.protocol && item.hostname === parsedOrigin.hostname && item.port === parsedOrigin.port)) {
        throw new RemoteSourceError("intranet_instance_exists", "该内网实例（协议 + 主机 + 端口）已登记。", 409);
      }
      if (existing.length >= 64) {
        throw new RemoteSourceError("intranet_instance_limit", "受信内网实例数量已达上限（64）。", 422);
      }
      const record: TrustedIntranetInstance = {
        id: `inst_${randomUUID().replace(/-/g, "").slice(0, 24)}`,
        ownerId: this.opts.ownerId,
        label: input.label,
        provider: input.provider,
        origin: parsedOrigin.origin,
        protocol: parsedOrigin.protocol,
        hostname: parsedOrigin.hostname,
        port: parsedOrigin.port,
        createdAt: new Date().toISOString(),
      };
      await this.saveAll([...existing, record]);
      return record;
    });
  }

  async remove(id: string): Promise<boolean> {
    return this.serial(async () => {
      const existing = await this.readAll();
      const next = existing.filter(item => item.id !== id);
      if (next.length === existing.length) return false;
      await this.saveAll(next);
      return true;
    });
  }

  /** Match exact (protocol, hostname, port). Never matches wildcards, subdomains, or alternate ports. */
  async matchUrl(rawUrl: string, requiredInstanceId?: string): Promise<TrustedIntranetInstance | undefined> {
    // Historical registrations retain no private-network authority in a hosted workspace.
    if (this.opts.allowPrivateNetwork === false) return undefined;
    let normalized: ReturnType<typeof normalizeOriginPort>;
    try {
      normalized = normalizeOriginPort(rawUrl);
    } catch {
      return undefined;
    }
    const existing = await this.list();
    return existing.find(item =>
      (!requiredInstanceId || item.id === requiredInstanceId)
      && item.protocol === normalized.protocol
      && item.hostname === normalized.hostname
      && item.port === normalized.port,
    );
  }
}
