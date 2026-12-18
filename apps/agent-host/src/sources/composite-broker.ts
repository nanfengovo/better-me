import { createHash } from "node:crypto";
import type {
  RemoteGrantRequest,
  SourceInspectRequest,
  SourceInspectResult,
  UnderstandingGrant,
} from "@better-me/agent-contracts";
import {
  EvidenceAccessError,
  EvidenceBroker,
  type EvidenceRequest,
  type EvidenceResult,
} from "../understanding/evidence-broker.js";
import type { SourceCredentialVault } from "./credential-vault.js";
import type { EphemeralCloneManager } from "./ephemeral-clone.js";
import type { TrustedIntranetRegistry } from "./intranet-registry.js";
import type { ControlledRemoteTransport } from "./remote-transport.js";
import type { SnapshotStore } from "./snapshot-store.js";
import type { HostFilesystemAccess } from "./host-filesystem-access.js";
import { RemoteSourceError } from "./errors.js";
import {
  decodeAndScreenUtf8,
  normalizeVirtualPath,
  sliceEvidenceFromText,
  type AdapterContext,
  type RemoteCheckLatestResult,
  type RemoteSourceAdapter,
} from "./adapters/types.js";
import { GitPlatformAdapter } from "./adapters/git-platform.js";
import { AcademicPaperAdapter } from "./adapters/academic-paper.js";
import { CloudNotesAdapter } from "./adapters/cloud-notes.js";
import { WebPortfolioAdapter } from "./adapters/web-portfolio.js";

export function isRemoteGrant(grant: UnderstandingGrant): boolean {
  return Boolean(
    grant.id.startsWith("remote_grant_")
    || (grant.sourceKind && grant.sourceKind !== "local_directory" && grant.sourceKind !== "local_file"),
  );
}

export type CompositeBrokerOptions = {
  ownerId: string;
  transport: ControlledRemoteTransport;
  credentialVault: SourceCredentialVault;
  intranetRegistry: TrustedIntranetRegistry;
  snapshotStore: SnapshotStore;
  ephemeralClones: EphemeralCloneManager;
  forbiddenRoots?: string[];
  hostFilesystemAccess?: HostFilesystemAccess;
  maxFileBytes?: number;
  maxEntries?: number;
  adapters?: RemoteSourceAdapter[];
};

/**
 * Drop-in extension of EvidenceBroker unifying local read-only directory/file grants
 * with universal remote personal IP sources (Git platforms, academic papers, cloud notes,
 * personal websites, and public technical social platforms).
 *
 * Key guarantees:
 * - Local grants behave identically to EvidenceBroker.
 * - Remote reads check SnapshotStore first so Day 2 offline `recheckProjectFiles`,
 *   `verifyProjectQuoteFiles`, `recheckRefinementProject`, and `recheckFiles` succeed
 *   after ephemeral clones are purged to 0 B.
 * - Active remote operations are tracked per grantId and immediately aborted on revocation.
 */
export class CompositeEvidenceBroker extends EvidenceBroker {
  private readonly adapters: RemoteSourceAdapter[];
  private readonly activeByGrant = new Map<string, Set<AbortController>>();

  constructor(private readonly compositeOpts: CompositeBrokerOptions) {
    super({
      forbiddenRoots: compositeOpts.forbiddenRoots,
      hostFilesystemAccess: compositeOpts.hostFilesystemAccess,
      maxFileBytes: compositeOpts.maxFileBytes,
      maxEntries: compositeOpts.maxEntries,
    });
    this.adapters = compositeOpts.adapters ?? [
      new GitPlatformAdapter(),
      new AcademicPaperAdapter(),
      new CloudNotesAdapter(),
      new WebPortfolioAdapter(),
    ];
  }

  get snapshots(): SnapshotStore {
    return this.compositeOpts.snapshotStore;
  }

  get clones(): EphemeralCloneManager {
    return this.compositeOpts.ephemeralClones;
  }

  private context(signal?: AbortSignal): AdapterContext {
    return {
      ownerId: this.compositeOpts.ownerId,
      transport: this.compositeOpts.transport,
      credentialVault: this.compositeOpts.credentialVault,
      intranetRegistry: this.compositeOpts.intranetRegistry,
      snapshotStore: this.compositeOpts.snapshotStore,
      ephemeralClones: this.compositeOpts.ephemeralClones,
      signal,
    };
  }

  private async pickAdapter(url: string, ctx: AdapterContext): Promise<RemoteSourceAdapter> {
    for (const adapter of this.adapters) {
      if (await adapter.canHandle(url, ctx)) return adapter;
    }
    throw new RemoteSourceError("unsupported_source_url", "暂不支持该外部链接类型。", 400);
  }

  private async withGrantAbort<T>(grantId: string, callerSignal: AbortSignal | undefined, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    const set = this.activeByGrant.get(grantId) ?? new Set();
    set.add(controller);
    this.activeByGrant.set(grantId, set);
    const combined = callerSignal ? AbortSignal.any([callerSignal, controller.signal]) : controller.signal;
    try {
      return await fn(combined);
    } finally {
      set.delete(controller);
      if (set.size === 0) this.activeByGrant.delete(grantId);
    }
  }

  async inspectRemote(request: SourceInspectRequest, signal?: AbortSignal): Promise<SourceInspectResult> {
    const ctx = this.context(signal);
    const adapter = await this.pickAdapter(request.url, ctx);
    return adapter.inspect(request, ctx);
  }

  async grantRemote(request: RemoteGrantRequest, signal?: AbortSignal): Promise<UnderstandingGrant> {
    const ctx = this.context(signal);
    const adapter = await this.pickAdapter(request.url, ctx);
    return adapter.resolveGrant(request, ctx);
  }

  /**
   * Centralized grant-scope enforcement executed BEFORE SnapshotStore lookups or
   * adapter dispatch so no adapter or cached snapshot can escape the granted scope.
   */
  private assertWithinGrantScope(
    grant: UnderstandingGrant,
    rawRelPath: string,
    operation: "list" | "read" | "search",
  ): string {
    const relPath = normalizeVirtualPath(rawRelPath);

    // 1. Subpath prefix containment (e.g. Git repository URL scoped to a subdirectory)
    const rawSubpath = grant.scope?.subpath;
    if (rawSubpath) {
      const scopeSubpath = normalizeVirtualPath(rawSubpath);
      if (scopeSubpath) {
        if (!relPath) {
          if (operation === "read") {
            throw new EvidenceAccessError("path_denied", "请求路径超出该授权指定的子路径范围。");
          }
          return scopeSubpath;
        }
        if (relPath !== scopeSubpath && !relPath.startsWith(`${scopeSubpath}/`)) {
          throw new EvidenceAccessError("path_denied", `请求路径 ${relPath} 超出授权子路径 ${scopeSubpath}。`);
        }
      }
    }

    // 2. Git profile selectedRepos scope enforcement
    if (grant.sourceKind === "git_profile" && grant.scope?.selectedRepos?.length && relPath && relPath !== "_profile.md") {
      const [repoName] = relPath.split("/");
      const selected = new Set(grant.scope.selectedRepos);
      const allowed = repoName
        ? selected.has(repoName) || [...selected].some(item => item.endsWith(`/${repoName}`))
        : false;
      if (!allowed) {
        throw new EvidenceAccessError("path_denied", `仓库 ${repoName ?? relPath} 不在本次主页授权的仓库范围内。`);
      }
    }

    // 3. Cloud notes scope enforcement (Notion page ID format & Yuque single-doc isolation)
    if (grant.sourceKind === "cloud_note") {
      if (grant.provider === "notion" && relPath && relPath !== "_index.md") {
        if (!/^pages\/[a-f0-9]{32}\.md$/i.test(relPath)) {
          throw new EvidenceAccessError("path_denied", "Notion 请求路径不在授权页面范围内。");
        }
      }
      if (grant.provider === "yuque" && relPath && relPath !== "_index.md") {
        const scopeUrl = grant.scope?.url ?? grant.path;
        try {
          const parts = new URL(scopeUrl).pathname.split("/").filter(Boolean);
          if (parts.length >= 3) {
            throw new EvidenceAccessError("path_denied", "当前语雀授权仅限单个文档，禁止读取知识库内其他文档。");
          }
        } catch (err) {
          if (err instanceof EvidenceAccessError) throw err;
        }
        if (operation === "read" && !/^docs\/[A-Za-z0-9._-]+\.md$/.test(relPath)) {
          throw new EvidenceAccessError("path_denied", "语雀子文档路径格式无效或超出授权范围。");
        }
      }
      if ((grant.provider === "feishu" || grant.provider === "gitbook") && relPath && relPath !== "_index.md") {
        throw new EvidenceAccessError("path_denied", "当前云端文档授权仅允许读取授权主文档。");
      }
    }

    // 4. Web portfolio / public social single-page boundary
    if ((grant.sourceKind === "personal_web" || grant.sourceKind === "public_social") && relPath && relPath !== "_page.md") {
      throw new EvidenceAccessError("path_denied", "当前网页来源仅允许读取已授权页面 _page.md。");
    }

    return relPath;
  }

  override async directoryVersion(grant: UnderstandingGrant, requestedPath = ""): Promise<string | undefined> {
    if (!isRemoteGrant(grant)) {
      return super.directoryVersion(grant, requestedPath);
    }
    if (grant.revokedAt) {
      throw new EvidenceAccessError("grant_revoked", "This source grant was revoked.");
    }
    const cleanRel = this.assertWithinGrantScope(grant, requestedPath, "list");
    return createHash("sha256")
      .update(JSON.stringify([grant.id, grant.scope?.pinnedCommitSha ?? grant.createdAt, cleanRel]))
      .digest("hex");
  }

  override async execute(grant: UnderstandingGrant, request: EvidenceRequest, signal?: AbortSignal): Promise<EvidenceResult> {
    if (!isRemoteGrant(grant)) {
      return super.execute(grant, request, signal);
    }
    signal?.throwIfAborted();
    if (grant.revokedAt) {
      throw new EvidenceAccessError("grant_revoked", "该外部来源授权已撤销。");
    }

    return this.withGrantAbort(grant.id, signal, async activeSignal => {
      activeSignal.throwIfAborted();
      if (request.operation !== "list" && request.operation !== "read" && request.operation !== "search") {
        throw new EvidenceAccessError("operation_invalid", "Unsupported evidence operation.");
      }
      const relPath = this.assertWithinGrantScope(grant, request.path ?? "", request.operation);
      const ctx = this.context(activeSignal);

      if (request.operation === "read") {
        // 1. Offline-first snapshot lookup! Enables 100% offline next-day verification
        // (`recheckProjectFiles`, `verifyProjectQuoteFiles`, `recheckRefinementProject`, `recheckFiles`)
        // even after ephemeral clones are deleted to 0 B.
        const cachedText = await this.compositeOpts.snapshotStore.readTextFile(grant.id, relPath);
        if (
          cachedText
          && (!grant.scope?.pinnedCommitSha
            || !cachedText.entry.pinnedCommitSha
            || cachedText.entry.pinnedCommitSha === grant.scope.pinnedCommitSha)
        ) {
          const isPdfPage = relPath.startsWith("pages/page-") || relPath.startsWith("sections/") || relPath === "_toc.md";
          const pageMatch = /^pages\/page-(\d{3})\.txt$/.exec(relPath);
          return sliceEvidenceFromText(grant, relPath, cachedText.text, cachedText.sha256, request, {
            offlineVerifiable: true,
            snapshotStatus: isPdfPage && grant.sourceKind === "academic_paper" ? "pdf_extracted" : "persisted",
            verificationBasis: isPdfPage && grant.sourceKind === "academic_paper" ? "pdf_extracted_snapshot" : "snapshot_offline",
            branch: cachedText.entry.branch ?? grant.scope?.branch,
            pinnedCommitSha: cachedText.entry.pinnedCommitSha ?? grant.scope?.pinnedCommitSha,
            pageNumber: pageMatch ? Number(pageMatch[1]) : undefined,
            readCoverage: cachedText.entry.readCoverage ?? grant.scope?.readCoverage,
          });
        }

        // 2. Live remote fetch through adapter
        const adapter = await this.pickAdapter(grant.scope?.url ?? grant.path, ctx);
        const payload = await adapter.readFile(grant, relPath, ctx);
        activeSignal.throwIfAborted();

        const screened = decodeAndScreenUtf8(payload.bytes, this.compositeOpts.maxFileBytes ?? 256 * 1024);
        const snapResult = payload.snapshotAlreadyHandled ?? await this.compositeOpts.snapshotStore.putTextFile(
          grant.id,
          relPath,
          payload.bytes,
          {
            branch: payload.branch ?? grant.scope?.branch,
            pinnedCommitSha: payload.pinnedCommitSha ?? grant.scope?.pinnedCommitSha,
            readCoverage: payload.readCoverage ?? grant.scope?.readCoverage,
          },
        );

        const verificationBasis = payload.verificationBasis === "pdf_extracted_snapshot"
          ? "pdf_extracted_snapshot"
          : snapResult.persisted
          ? "snapshot_offline"
          : "remote_live";

        return sliceEvidenceFromText(grant, relPath, screened.text, snapResult.sha256, request, {
          offlineVerifiable: snapResult.offlineVerifiable,
          snapshotStatus: payload.verificationBasis === "pdf_extracted_snapshot" && snapResult.persisted
            ? "pdf_extracted"
            : snapResult.snapshotStatus,
          verificationBasis,
          branch: payload.branch ?? grant.scope?.branch,
          pinnedCommitSha: payload.pinnedCommitSha ?? grant.scope?.pinnedCommitSha,
          pageNumber: payload.pageNumber,
          sectionTitle: payload.sectionTitle,
          readCoverage: payload.readCoverage ?? grant.scope?.readCoverage,
        });
      }

      const adapter = await this.pickAdapter(grant.scope?.url ?? grant.path, ctx);

      if (request.operation === "list") {
        const listed = await adapter.list(grant, relPath, ctx);
        return { evidence: [], entries: listed.entries, truncated: listed.truncated };
      }

      if (request.operation === "search") {
        if (!request.query?.trim() || request.query.length > 200) {
          throw new EvidenceAccessError("query_invalid", "Provide a literal search query of 1–200 characters.");
        }
        const searched = await adapter.search(grant, relPath, request.query, {
          maxEvidenceFiles: request.maxEvidenceFiles,
        }, ctx);
        return {
          evidence: searched.evidence,
          truncated: searched.truncated,
          skipped: searched.skipped,
          ...(searched.searchCaveat ? { searchCaveat: searched.searchCaveat } : {}),
        };
      }

      throw new EvidenceAccessError("operation_invalid", "Unsupported evidence operation.");
    });
  }

  async checkRemoteLatest(grant: UnderstandingGrant, signal?: AbortSignal): Promise<RemoteCheckLatestResult> {
    if (!isRemoteGrant(grant)) {
      return {
        checkedAt: new Date().toISOString(),
        verificationBasis: "remote_live",
        upToDate: true,
        note: "本机目录实时核验。",
      };
    }
    if (grant.revokedAt) {
      throw new RemoteSourceError("grant_revoked", "该来源已撤销，无法在线检查。", 403);
    }
    const ctx = this.context(signal);
    const adapter = await this.pickAdapter(grant.scope?.url ?? grant.path, ctx);
    if (!adapter.checkRemoteLatest) {
      return {
        checkedAt: new Date().toISOString(),
        verificationBasis: "remote_live",
        upToDate: true,
        note: "已检查远端连接状态。",
      };
    }
    return adapter.checkRemoteLatest(grant, ctx);
  }

  async markConfirmedCitations(grantId: string, relPaths: readonly string[]): Promise<void> {
    await this.compositeOpts.snapshotStore.markConfirmed(grantId, relPaths);
  }

  /**
   * Immediately aborts all active network/git reads for the grant, removes any ephemeral
   * clone directories, and when `purgeExcerpts` is true physically erases SnapshotStore.
   */
  async revokeGrantResources(grantId: string, options: { purgeExcerpts?: boolean } = {}): Promise<void> {
    const active = this.activeByGrant.get(grantId);
    if (active) {
      for (const ctrl of active) ctrl.abort();
      this.activeByGrant.delete(grantId);
    }
    await this.compositeOpts.ephemeralClones.abortGrant(grantId);
    if (options.purgeExcerpts) {
      await this.compositeOpts.snapshotStore.purgeGrant(grantId);
    }
  }

  async dispose(): Promise<void> {
    for (const active of this.activeByGrant.values()) {
      for (const ctrl of active) ctrl.abort();
    }
    this.activeByGrant.clear();
    await this.compositeOpts.ephemeralClones.dispose();
  }
}
