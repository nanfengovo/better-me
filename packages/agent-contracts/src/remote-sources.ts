import { z } from "zod";
import { HttpUrlSchema, RemoteSourceUrlSchema } from "./http-url.js";

const id = z.string().trim().min(1).max(200);
const shortText = (max = 300) => z.string().trim().min(1).max(max);

export const SourceKindSchema = z.enum([
  "local_directory",
  "local_file",
  "git_repo",
  "git_profile",
  "cloud_note",
  "personal_web",
  "academic_paper",
  "public_social",
]);
export type SourceKind = z.infer<typeof SourceKindSchema>;

export const SourceProviderSchema = z.enum([
  "local",
  "github",
  "gitee",
  "gitlab",
  "git_generic",
  "notion",
  "yuque",
  "feishu",
  "gitbook",
  "arxiv",
  "orcid",
  "semantic_scholar",
  "doi",
  "web",
  "rss",
  "devto",
  "hashnode",
]);
export type SourceProvider = z.infer<typeof SourceProviderSchema>;

export const SourceReadModeSchema = z.enum(["local", "cloud_api", "ephemeral_clone", "hybrid"]);
export type SourceReadMode = z.infer<typeof SourceReadModeSchema>;

export const SourceVisibilitySchema = z.enum(["public", "private", "intranet"]);
export type SourceVisibility = z.infer<typeof SourceVisibilitySchema>;

export const SnapshotStatusSchema = z.enum([
  "persisted",
  "oversize_file",
  "quota_exceeded",
  "not_captured",
  "pdf_extracted",
]);
export type SnapshotStatus = z.infer<typeof SnapshotStatusSchema>;

export const VerificationBasisSchema = z.enum([
  "snapshot_offline",
  "remote_live",
  "pdf_extracted_snapshot",
  "local_disk",
]);
export type VerificationBasis = z.infer<typeof VerificationBasisSchema>;

export const ReadCoverageSchema = z.enum(["full", "abstract_only", "partial_sections"]);
export type ReadCoverage = z.infer<typeof ReadCoverageSchema>;

/**
 * Private source content egress policy.
 * - `local_only`: default for private/intranet sources; requires verified local execution.
 * - `allow_specific_cloud`: one-time authorization bound to exact `CareerRuntimeBinding.id`
 *   (which pins provider, model name, and endpoint path hash).
 */
export const ContentEgressPolicySchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("local_only") }).strict(),
  z.object({
    mode: z.literal("allow_specific_cloud"),
    allowedRuntimeIds: z.array(z.string().trim().min(1).max(300)).min(1).max(16),
    authorizedAt: z.string().optional(),
  }).strict(),
]);
export type ContentEgressPolicy = z.infer<typeof ContentEgressPolicySchema>;

export const RemoteSourceScopeSchema = z.object({
  url: RemoteSourceUrlSchema.max(2000),
  branch: z.string().trim().min(1).max(200).optional(),
  pinnedCommitSha: z.string().regex(/^[a-f0-9]{7,64}$/i).optional(),
  instanceId: z.string().trim().min(1).max(120).optional(),
  instanceOrigin: z.string().trim().min(1).max(500).optional(),
  username: z.string().trim().min(1).max(200).optional(),
  repoFullName: z.string().trim().min(1).max(300).optional(),
  includeForks: z.boolean().optional(),
  includePrivate: z.boolean().optional(),
  credentialRefId: z.string().trim().min(1).max(120).optional(),
  subpath: z.string().max(1000).optional(),
  readCoverage: ReadCoverageSchema.optional(),
  selectedRepos: z.array(z.string().trim().min(1).max(300)).max(50).optional(),
  continuousSync: z.boolean().optional(),
}).strict();
export type RemoteSourceScope = z.infer<typeof RemoteSourceScopeSchema>;

export const RemoteGrantRequestSchema = z.object({
  url: RemoteSourceUrlSchema.max(2000),
  label: shortText(300).optional(),
  branch: z.string().trim().min(1).max(200).optional(),
  pinnedCommitSha: z.string().regex(/^[a-f0-9]{7,64}$/i).optional(),
  includeForks: z.boolean().optional(),
  includePrivate: z.boolean().optional(),
  credentialRefId: z.string().trim().min(1).max(120).optional(),
  instanceId: z.string().trim().min(1).max(120).optional(),
  visibility: SourceVisibilitySchema.optional(),
  contentEgressPolicy: ContentEgressPolicySchema.optional(),
  libraryItemId: z.string().trim().min(1).max(120).optional(),
  selectedRepos: z.array(z.string().trim().min(1).max(300)).max(50).optional(),
}).strict();
export type RemoteGrantRequest = z.infer<typeof RemoteGrantRequestSchema>;

export const SourceInspectRequestSchema = z.object({
  url: RemoteSourceUrlSchema.max(2000),
  branch: z.string().trim().min(1).max(200).optional(),
  credentialRefId: z.string().trim().min(1).max(120).optional(),
  instanceId: z.string().trim().min(1).max(120).optional(),
  includeForks: z.boolean().optional(),
  includePrivate: z.boolean().optional(),
}).strict();
export type SourceInspectRequest = z.infer<typeof SourceInspectRequestSchema>;

export const SourceInspectRepoItemSchema = z.object({
  fullName: z.string(),
  name: z.string(),
  ownerLogin: z.string(),
  isFork: z.boolean(),
  upstreamFullName: z.string().optional(),
  isPrivate: z.boolean(),
  defaultBranch: z.string(),
  description: z.string().optional(),
  updatedAt: z.string().optional(),
}).strict();
export type SourceInspectRepoItem = z.infer<typeof SourceInspectRepoItemSchema>;

export const SourceInspectResultSchema = z.object({
  url: RemoteSourceUrlSchema,
  label: z.string(),
  sourceKind: SourceKindSchema,
  provider: SourceProviderSchema,
  readMode: SourceReadModeSchema,
  visibility: SourceVisibilitySchema,
  instanceOrigin: z.string().optional(),
  instanceId: z.string().optional(),
  defaultBranch: z.string().optional(),
  branches: z.array(z.string()).max(200).optional(),
  pinnedCommitSha: z.string().optional(),
  username: z.string().optional(),
  repoFullName: z.string().optional(),
  nonForkRepoCount: z.number().int().nonnegative().optional(),
  forkRepoCount: z.number().int().nonnegative().optional(),
  privateRepoCount: z.number().int().nonnegative().optional(),
  repos: z.array(SourceInspectRepoItemSchema).max(200).optional(),
  continuousSyncNotice: z.string().optional(),
  readCoverage: ReadCoverageSchema.optional(),
  defaultEgressPolicy: ContentEgressPolicySchema,
  requiresCredential: z.boolean().optional(),
  restrictedPlatform: z.boolean().optional(),
  restrictionGuidance: z.string().optional(),
  warnings: z.array(z.string()).max(20).default([]),
}).strict();
export type SourceInspectResult = z.infer<typeof SourceInspectResultSchema>;

export const CredentialPlatformSchema = z.enum([
  "github",
  "gitee",
  "gitlab",
  "git_generic",
  "notion",
  "yuque",
  "feishu",
]);
export type CredentialPlatform = z.infer<typeof CredentialPlatformSchema>;

export const SourceCredentialSaveSchema = z.object({
  label: shortText(160),
  platform: CredentialPlatformSchema,
  instanceOrigin: HttpUrlSchema.max(500),
  platformAccountLogin: z.string().trim().min(1).max(200),
  token: z.string().min(1).max(4096),
}).strict();
export type SourceCredentialSave = z.infer<typeof SourceCredentialSaveSchema>;

export const SourceCredentialSummarySchema = z.object({
  id,
  ownerId: id,
  label: z.string(),
  platform: CredentialPlatformSchema,
  instanceOrigin: z.string(),
  platformAccountLogin: z.string(),
  tokenHint: z.string(),
  encryptionBackend: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
}).strict();
export type SourceCredentialSummary = z.infer<typeof SourceCredentialSummarySchema>;

export const TrustedIntranetInstanceCreateSchema = z.object({
  label: shortText(160),
  provider: z.enum(["gitlab", "gitee", "git_generic", "feishu", "yuque", "web"]),
  origin: HttpUrlSchema.max(500),
}).strict();
export type TrustedIntranetInstanceCreate = z.infer<typeof TrustedIntranetInstanceCreateSchema>;

export const TrustedIntranetInstanceSchema = z.object({
  id,
  ownerId: id,
  label: z.string(),
  provider: z.enum(["gitlab", "gitee", "git_generic", "feishu", "yuque", "web"]),
  origin: z.string(),
  protocol: z.enum(["http:", "https:"]),
  hostname: z.string(),
  port: z.number().int().min(1).max(65535),
  createdAt: z.string(),
}).strict();
export type TrustedIntranetInstance = z.infer<typeof TrustedIntranetInstanceSchema>;

export const AccountSourceLibraryCreateSchema = z.object({
  label: shortText(300),
  url: HttpUrlSchema.max(2000),
  sourceKind: SourceKindSchema,
  provider: SourceProviderSchema,
  visibility: SourceVisibilitySchema,
  scope: RemoteSourceScopeSchema,
  contentEgressPolicy: ContentEgressPolicySchema.optional(),
}).strict();
export type AccountSourceLibraryCreate = z.infer<typeof AccountSourceLibraryCreateSchema>;

export const AccountSourceLibraryItemSchema = AccountSourceLibraryCreateSchema.extend({
  id,
  ownerId: id,
  createdAt: z.string(),
  updatedAt: z.string(),
}).strict();
export type AccountSourceLibraryItem = z.infer<typeof AccountSourceLibraryItemSchema>;

export const PdfExtractedPageSchema = z.object({
  pageNumber: z.number().int().positive(),
  status: z.enum(["ok", "parse_failed"]),
  text: z.string(),
  startOffset: z.number().int().nonnegative(),
  endOffset: z.number().int().nonnegative(),
  issue: z.string().optional(),
}).strict();
export type PdfExtractedPage = z.infer<typeof PdfExtractedPageSchema>;

export const PdfExtractedPagesSnapshotSchema = z.object({
  snapshotKind: z.literal("pdf_extracted_pages_v1"),
  extractorVersion: z.string().min(1).max(60),
  capturedAt: z.string(),
  totalPages: z.number().int().nonnegative(),
  failedPages: z.array(z.number().int().positive()),
  fullText: z.string(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  pages: z.array(PdfExtractedPageSchema),
}).strict();
export type PdfExtractedPagesSnapshot = z.infer<typeof PdfExtractedPagesSnapshotSchema>;

export const RevokeGrantOptionsSchema = z.object({
  purgeExcerpts: z.boolean().optional(),
}).strict();
export type RevokeGrantOptions = z.infer<typeof RevokeGrantOptionsSchema>;
