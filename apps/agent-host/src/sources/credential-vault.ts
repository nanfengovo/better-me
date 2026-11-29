import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { CredentialEncryption } from "@siwc/local";
import {
  CredentialPlatformSchema,
  SourceCredentialSaveSchema,
  SourceCredentialSummarySchema,
  type SourceCredentialSave,
  type SourceCredentialSummary,
} from "@better-me/agent-contracts";
import { createOsCredentialEncryption } from "../chatgpt/credential-encryption.js";
import { privateDirectory, readPrivateJson, writePrivateJson } from "../identity/private-json.js";
import { normalizeOriginPort, RemoteSourceError } from "./errors.js";

const StoredCredentialEnvelopeSchema = z.object({
  version: z.literal(1),
  id: z.string().regex(/^cred_[a-f0-9]{24}$/),
  ownerId: z.string().min(1),
  label: z.string().min(1).max(160),
  platform: CredentialPlatformSchema,
  instanceOrigin: z.string().min(1).max(500),
  platformAccountLogin: z.string().min(1).max(200),
  tokenHint: z.string().min(1).max(64),
  encryptionBackend: z.string().min(1).max(120),
  ciphertextBase64: z.string().min(1),
  createdAt: z.string(),
  updatedAt: z.string(),
}).strict();
type StoredCredentialEnvelope = z.infer<typeof StoredCredentialEnvelopeSchema>;

function maskToken(token: string): string {
  const trimmed = token.trim();
  if (trimmed.length <= 8) return "••••";
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
}

/**
 * Per-owner OS-encrypted read-only PAT/token vault.
 * - Rejects plaintext / basic_text fallback (requires verified OS encryption).
 * - Strictly binds every credential to the 3-tuple:
 *   (betterMeOwnerId, platformInstanceOrigin, platformAccountLogin).
 * - Never returns plaintext tokens from list/save endpoints or logs.
 */
export class SourceCredentialVault {
  private readonly dir: string;
  private readonly encryption: CredentialEncryption;
  private writes: Promise<unknown> = Promise.resolve();

  constructor(private readonly opts: {
    ownerId: string;
    directory: string;
    encryption?: CredentialEncryption;
  }) {
    this.dir = path.join(opts.directory, "credentials");
    this.encryption = opts.encryption ?? createOsCredentialEncryption(`betterme-sources:${opts.ownerId}`);
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.writes.then(fn, fn);
    this.writes = next.catch(() => {});
    return next;
  }

  private async ensureEncryptionAvailable(): Promise<void> {
    if (this.encryption.id.includes("basic_text") || this.encryption.id.includes("plaintext")) {
      throw new RemoteSourceError("credential_encryption_unavailable", "系统安全加密后端不可用（拒绝明文存储凭据）。", 503);
    }
    const available = await Promise.resolve(this.encryption.isAvailable()).catch(() => false);
    if (!available) {
      throw new RemoteSourceError("credential_encryption_unavailable", "当前环境无法使用系统钥匙串/安全存储加密凭据，已拒绝明文保存。", 503);
    }
  }

  private filePath(id: string): string {
    if (!/^cred_[a-f0-9]{24}$/.test(id)) {
      throw new RemoteSourceError("credential_not_found", "凭据编号无效。", 404);
    }
    return path.join(this.dir, `${id}.enc.json`);
  }

  private toSummary(env: StoredCredentialEnvelope): SourceCredentialSummary {
    return SourceCredentialSummarySchema.parse({
      id: env.id,
      ownerId: env.ownerId,
      label: env.label,
      platform: env.platform,
      instanceOrigin: env.instanceOrigin,
      platformAccountLogin: env.platformAccountLogin,
      tokenHint: env.tokenHint,
      encryptionBackend: env.encryptionBackend,
      createdAt: env.createdAt,
      updatedAt: env.updatedAt,
    });
  }

  private async readEnvelope(id: string): Promise<StoredCredentialEnvelope | undefined> {
    const raw = await readPrivateJson(this.filePath(id));
    if (!raw) return undefined;
    const parsed = StoredCredentialEnvelopeSchema.safeParse(raw);
    if (!parsed.success || parsed.data.ownerId !== this.opts.ownerId) {
      throw new RemoteSourceError("credential_corrupted", "凭据记录校验失败或不属于当前账号。", 403);
    }
    return parsed.data;
  }

  async save(rawInput: SourceCredentialSave): Promise<SourceCredentialSummary> {
    const input = SourceCredentialSaveSchema.parse(rawInput);
    const { origin } = normalizeOriginPort(input.instanceOrigin);
    await this.ensureEncryptionAvailable();
    const token = input.token.trim();
    if (!token || /[\r\n\0]/.test(token)) {
      throw new RemoteSourceError("invalid_credential_token", "凭据内容不能包含换行或控制字符。", 400);
    }
    return this.serial(async () => {
      await privateDirectory(this.dir);
      const id = `cred_${randomUUID().replace(/-/g, "").slice(0, 24)}`;
      const ciphertext = await this.encryption.encrypt(JSON.stringify({
        ownerId: this.opts.ownerId,
        instanceOrigin: origin,
        platformAccountLogin: input.platformAccountLogin,
        token,
      }));
      const now = new Date().toISOString();
      const envelope: StoredCredentialEnvelope = {
        version: 1,
        id,
        ownerId: this.opts.ownerId,
        label: input.label,
        platform: input.platform,
        instanceOrigin: origin,
        platformAccountLogin: input.platformAccountLogin,
        tokenHint: maskToken(token),
        encryptionBackend: this.encryption.id,
        ciphertextBase64: Buffer.from(ciphertext).toString("base64"),
        createdAt: now,
        updatedAt: now,
      };
      await writePrivateJson(this.filePath(id), envelope);
      return this.toSummary(envelope);
    });
  }

  async list(): Promise<SourceCredentialSummary[]> {
    return this.serial(async () => {
      const names = await fs.readdir(this.dir).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];
        throw error;
      });
      const summaries: SourceCredentialSummary[] = [];
      for (const name of names) {
        if (!/^cred_[a-f0-9]{24}\.enc\.json$/.test(name)) continue;
        const id = name.slice(0, -".enc.json".length);
        const env = await this.readEnvelope(id).catch(() => undefined);
        if (env) summaries.push(this.toSummary(env));
      }
      return summaries.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    });
  }

  async getSummary(id: string): Promise<SourceCredentialSummary | undefined> {
    const env = await this.readEnvelope(id);
    return env ? this.toSummary(env) : undefined;
  }

  async remove(id: string): Promise<boolean> {
    return this.serial(async () => {
      try {
        await fs.unlink(this.filePath(id));
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
        throw error;
      }
    });
  }

  /**
   * Decrypts a token ONLY after strictly verifying the 3-tuple:
   * (betterMeOwnerId, platformInstanceOrigin, platformAccountLogin).
   */
  async resolveForRequest(params: {
    credentialRefId: string;
    targetOrigin: string;
    expectedPlatformAccountLogin?: string;
  }): Promise<{ token: string; summary: SourceCredentialSummary }> {
    await this.ensureEncryptionAvailable();
    const target = normalizeOriginPort(params.targetOrigin).origin;
    const env = await this.readEnvelope(params.credentialRefId);
    if (!env) {
      throw new RemoteSourceError("credential_not_found", "所选平台凭据不存在或已被删除。", 404);
    }
    if (env.ownerId !== this.opts.ownerId) {
      throw new RemoteSourceError("credential_owner_mismatch", "凭据不属于当前 BetterMe 账号。", 403);
    }
    if (env.instanceOrigin !== target) {
      throw new RemoteSourceError(
        "credential_origin_mismatch",
        `凭据绑定实例 ${env.instanceOrigin} 与目标地址 ${target} 不一致，已拒绝发送凭据。`,
        403,
      );
    }
    if (
      params.expectedPlatformAccountLogin
      && env.platformAccountLogin.toLowerCase() !== params.expectedPlatformAccountLogin.toLowerCase()
    ) {
      throw new RemoteSourceError(
        "credential_account_mismatch",
        `凭据绑定账号（${env.platformAccountLogin}）与请求的平台账号不一致。`,
        403,
      );
    }
    let decoded: { ownerId?: string; instanceOrigin?: string; platformAccountLogin?: string; token?: string };
    try {
      const plaintext = await this.encryption.decrypt(Buffer.from(env.ciphertextBase64, "base64"));
      decoded = JSON.parse(plaintext) as typeof decoded;
    } catch {
      throw new RemoteSourceError("credential_decrypt_failed", "无法解密已保存的平台凭据，请重新配置。", 503);
    }
    if (
      decoded.ownerId !== this.opts.ownerId
      || decoded.instanceOrigin !== target
      || decoded.platformAccountLogin !== env.platformAccountLogin
      || typeof decoded.token !== "string"
      || !decoded.token
    ) {
      throw new RemoteSourceError("credential_binding_mismatch", "凭据密文三元组绑定核验失败，已拒绝使用。", 403);
    }
    return { token: decoded.token, summary: this.toSummary(env) };
  }
}
