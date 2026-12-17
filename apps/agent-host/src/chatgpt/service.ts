import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
import type {
  ChatGptIssue,
  ChatGptModel,
  ChatGptProfile,
  ChatGptResponseRequest,
  ChatGptState,
  CredentialEncryption,
} from "@better-me/agent-contracts";
import { createOsCredentialEncryption, createTestCredentialEncryption } from "./credential-encryption.js";
import { ChatGptError, failure, fromSdkError, safeFailure } from "./errors.js";
import {
  CHATGPT_USAGE_URL,
  SIWC_LOCAL_UNAVAILABLE_REASON,
  createOptionalChatGPT,
  createSdkCancelledError,
  isSdkChatGPTError,
  type SdkChatGPTClient,
  type SdkResponseUsage,
} from "./siwc-adapter.js";

type AccountRequest = Omit<ChatGptResponseRequest, "consentToSend">;
export type AccountOutput = {
  text: string;
  model: string;
  profileId: string;
  finishReason: string;
  issue?: ChatGptIssue;
  usage?: SdkResponseUsage;
};

type SignInInput =
  | string
  | { profileId?: string; newProfile?: boolean; reconsent?: boolean; label?: string; openInSystemBrowser?: boolean };

function isAllowedSystemBrowserLaunchUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    const isLoopbackLaunch =
      parsed.protocol === "http:"
      && (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "[::1]")
      && parsed.pathname.startsWith("/auth/continue/");
    const isOfficialAuth = parsed.protocol === "https:" && parsed.hostname === "auth.openai.com";
    return isLoopbackLaunch || isOfficialAuth ? parsed.href : null;
  } catch {
    return null;
  }
}

type ActiveAttempt = NonNullable<ChatGptState["attempt"]> & {
  controller: AbortController;
  timer?: ReturnType<typeof setTimeout>;
  timedOut: boolean;
};

/**
 * Isolated test-only encryption keys scoped by resolved temp directory so
 * synthetic tests that reopen the same store directory share one ephemeral key
 * without touching the user's real OS Keychain. Never used when fetch is live.
 */
const syntheticTestKeys = new Map<string, Buffer>();
function testEncryptionForDirectory(directory: string): CredentialEncryption {
  const resolved = path.resolve(directory);
  let key = syntheticTestKeys.get(resolved);
  if (!key) {
    key = randomBytes(32);
    syntheticTestKeys.set(resolved, key);
  }
  return createTestCredentialEncryption(key);
}

/**
 * Dedicated Sign in with ChatGPT service powered by OpenAI's official @siwc/local
 * DevKit: OS-encrypted credential storage, PKCE + OIDC nonce + JWKS verification,
 * interprocess lockfile, pending-refresh checkpoint recovery, and direct Responses
 * streaming with zero API-key or billing fallback.
 */
export class ChatGptPlanService {
  private readonly sdk?: SdkChatGPTClient;
  private attempt?: ActiveAttempt;
  private activeSignIn?: Promise<void>;
  private starting = false;
  private closed = false;
  private browserUrlSink?: (url: string) => void;
  private readonly controllers = new Map<string, Set<AbortController>>();
  private readonly issues = new Map<string, ChatGptIssue>();
  private readonly completed = new Map<string, string>();
  private readonly disconnecting = new Set<string>();

  constructor(private readonly options: {
    directory: string;
    /** Trusted process injection for isolated tests only; never exposed by HTTP/config. */
    fetch?: typeof fetch;
    authorizationTimeoutMs?: number;
    authorizationUnavailableReason?: string;
    credentialEncryption?: CredentialEncryption;
    redirectPort?: number;
    sendHostId?: boolean;
    /** Optional test hook for opening the validated launch URL in the host browser. */
    openSystemBrowser?: (url: string) => Promise<boolean>;
  }) {
    const encryption = options.credentialEncryption
      ?? (options.fetch ? testEncryptionForDirectory(options.directory) : createOsCredentialEncryption(options.directory));

    this.sdk = createOptionalChatGPT({
      appName: "BetterMe",
      appId: "betterme",
      redirectPort: options.redirectPort ?? 0,
      storageDir: options.directory,
      credentialEncryption: encryption,
      ...(options.fetch ? { fetch: options.fetch } : {}),
      ...(options.sendHostId !== undefined ? { sendHostId: options.sendHostId } : {}),
      openBrowser: async (url: string) => {
        const sink = this.browserUrlSink;
        if (!sink) throw createSdkCancelledError("Sign-in was cancelled.");
        this.browserUrlSink = undefined;
        sink(url);
      },
    });
  }

  private unavailableReason(): string | undefined {
    return this.options.authorizationUnavailableReason
      ?? (this.sdk ? undefined : SIWC_LOCAL_UNAVAILABLE_REASON);
  }

  private requireSdk(): SdkChatGPTClient {
    if (!this.sdk) {
      throw failure("unavailable", "authorization_unavailable", SIWC_LOCAL_UNAVAILABLE_REASON, 503);
    }
    return this.sdk;
  }

  async state(): Promise<ChatGptState> {
    const unavailableReason = this.unavailableReason();
    if (!this.sdk) {
      return {
        profiles: [],
        usageUrl: CHATGPT_USAGE_URL,
        automaticBillingFallback: false,
        ...(unavailableReason ? { authorizationUnavailableReason: unavailableReason } : {}),
      };
    }
    const attempt = this.attempt;
    const attemptState = attempt && { id: attempt.id, profileId: attempt.profileId, phase: attempt.phase,
      expiresAt: attempt.expiresAt, ...(attempt.issue ? { issue: attempt.issue } : {}) };
    let profiles: ChatGptProfile[];
    let activeProfileId: string | undefined;
    try {
      const accounts = await this.sdk.getAccounts();
      activeProfileId = accounts.activeProfileId;
      profiles = accounts.profiles.map(profile => {
        const displayLabel = profile.identity?.email
          ? `${profile.identity.email} · ${profile.id.slice(-6)}`
          : profile.label;
        const mappedState: ChatGptProfile["state"] =
          profile.status === "connected"
            ? (profile.sharing ? "connected" : "plan-disabled")
            : profile.status === "reauth_required"
              ? "reauth-required"
              : "signed-out";
        return {
          id: profile.id,
          label: displayLabel,
          state: mappedState,
          ...(profile.identity?.name ? { name: profile.identity.name } : {}),
          ...(profile.identity?.email ? { email: profile.identity.email } : {}),
          sharing: profile.sharing,
          ...(profile.pending ? { pending: true } : {}),
          ...(profile.requiresNewRegistration ? { requiresNewRegistration: true } : {}),
          ...(this.issues.has(profile.id) ? { issue: this.issues.get(profile.id) } : {}),
          ...(this.completed.has(profile.id) ? { lastCompletedAt: this.completed.get(profile.id) } : {}),
        };
      });
    } catch (error) {
      // Storage encryption/integrity error: preserve files and surface issue on attempt/state.
      const safe = safeFailure(error);
      return {
        profiles: [],
        attempt: {
          id: this.attempt?.id ?? "storage-error",
          profileId: this.attempt?.profileId ?? "",
          phase: "error",
          expiresAt: new Date().toISOString(),
          issue: safe.issue,
        },
        usageUrl: CHATGPT_USAGE_URL,
        automaticBillingFallback: false,
        ...(this.options.authorizationUnavailableReason ? { authorizationUnavailableReason: this.options.authorizationUnavailableReason } : {}),
      };
    }

    return {
      profiles,
      ...(activeProfileId ? { activeProfileId } : {}),
      ...(attemptState ? { attempt: attemptState } : {}),
      usageUrl: CHATGPT_USAGE_URL,
      automaticBillingFallback: false,
      ...(this.options.authorizationUnavailableReason ? { authorizationUnavailableReason: this.options.authorizationUnavailableReason } : {}),
    };
  }

  private async launchInHostBrowser(url: string): Promise<boolean> {
    const safeUrl = isAllowedSystemBrowserLaunchUrl(url);
    if (!safeUrl) return false;
    if (this.options.openSystemBrowser) {
      try {
        return Boolean(await this.options.openSystemBrowser(safeUrl));
      } catch {
        return false;
      }
    }
    if (process.env.NODE_ENV === "test" || Boolean(process.env.NODE_TEST_CONTEXT)) {
      return false;
    }
    try {
      if (process.platform === "darwin") {
        await execFileAsync("/usr/bin/open", [safeUrl]);
        return true;
      }
      if (process.platform === "linux") {
        await execFileAsync("xdg-open", [safeUrl]);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  async startSignIn(input?: SignInInput): Promise<{ attemptId: string; authorizationUrl: string; openedInSystemBrowser: boolean }> {
    if (this.options.authorizationUnavailableReason) {
      throw failure("protocol", "interactive_authorization_unavailable", this.options.authorizationUnavailableReason, 422);
    }
    const sdk = this.requireSdk();
    if (this.closed || this.starting || (this.attempt && ["waiting", "exchanging"].includes(this.attempt.phase))) {
      throw failure("auth", "authorization_pending", "已有授权正在进行，请完成或取消后再试。", 409);
    }
    if (this.activeSignIn) {
      await this.activeSignIn.catch(() => undefined);
    }

    const opts = typeof input === "string" ? { profileId: input } : (input ?? {});
    if (opts.newProfile && opts.profileId) {
      throw failure("protocol", "invalid_config", "不能同时指定已有账号和新建账号。", 400);
    }

    this.starting = true;
    try {
      const existingProfiles = await sdk.listProfiles();
      const targetProfile = opts.profileId ? existingProfiles.find(item => item.id === opts.profileId) : undefined;
      if (opts.profileId && !targetProfile) {
        throw failure("auth", "profile_not_found", "所选账号记录不存在，请刷新账号列表。", 404);
      }

      // If no specific profileId was passed and no newProfile flag was set,
      // check whether the user is connecting a fresh account (no active profile)
      // or adding a new account when another connected profile already exists.
      const reconsent = opts.reconsent ?? Boolean(targetProfile && targetProfile.status === "connected" && !targetProfile.sharing);
      const newProfile = opts.newProfile ?? (!opts.profileId && existingProfiles.some(p => p.status === "connected" && p.sharing));

      const ttl = this.options.authorizationTimeoutMs ?? 10 * 60_000;
      const attemptId = randomUUID();
      const controller = new AbortController();
      const attempt: ActiveAttempt = {
        id: attemptId,
        profileId: targetProfile?.id ?? "",
        phase: "waiting",
        expiresAt: new Date(Date.now() + ttl).toISOString(),
        controller,
        timedOut: false,
      };
      this.attempt = attempt;

      let resolveUrl!: (url: string) => void;
      let rejectUrl!: (error: unknown) => void;
      const urlReady = new Promise<string>((resolve, reject) => {
        resolveUrl = resolve;
        rejectUrl = reject;
      });
      void urlReady.catch(() => undefined);

      this.browserUrlSink = (url: string) => {
        // Begin the user-approval wait timeout only after OIDC discovery, DCR, and
        // loopback setup succeed and the authorization URL is actually ready.
        attempt.expiresAt = new Date(Date.now() + ttl).toISOString();
        attempt.timer = setTimeout(() => {
          if (this.attempt?.id === attemptId && ["waiting", "exchanging"].includes(this.attempt.phase)) {
            attempt.timedOut = true;
            this.finishAttempt(attempt, "expired", failure("auth", "authorization_expired", "授权等待已超时，请重新发起；输入和对话仍保留。").issue);
            this.sdk?.cancelSignIn();
          }
        }, ttl);
        attempt.timer.unref?.();
        resolveUrl(url);
      };

      const signInPromise = sdk.signIn({
        ...(newProfile ? { newProfile: true } : {}),
        ...(opts.profileId ? { profileId: opts.profileId } : {}),
        ...(opts.label ? { label: opts.label } : {}),
        ...(reconsent ? { reconsent: true } : {}),
        signal: controller.signal,
        onExchanging: () => {
          if (this.attempt?.id === attemptId && this.attempt.phase === "waiting") {
            this.attempt.phase = "exchanging";
          }
        },
      });

      const settled = signInPromise.then(session => {
        if (this.browserUrlSink) { this.browserUrlSink = undefined; rejectUrl(failure("auth", "sign_in_failed", "未能生成官方授权链接，请重试。")); }
        if (session.profileId) {
          attempt.profileId = session.profileId;
          // Existing task closures may not borrow a replacement grant.
          this.controllers.get(session.profileId)?.forEach(c => c.abort());
          this.issues.delete(session.profileId);
        }
        if (this.attempt?.id === attemptId && ["waiting", "exchanging"].includes(this.attempt.phase)) {
          this.finishAttempt(attempt, "completed");
        }
      }, (error: unknown) => {
        const safe = fromSdkError(error);
        if (this.browserUrlSink) {
          this.browserUrlSink = undefined;
          if (this.attempt?.id === attemptId) {
            this.finishAttempt(attempt, safe.issue.code === "cancelled" ? "cancelled" : "error", safe.issue.code === "cancelled" ? undefined : safe.issue);
          }
          rejectUrl(safe);
          return;
        }
        if (this.attempt?.id === attemptId && ["waiting", "exchanging"].includes(this.attempt.phase)) {
          if (attempt.timedOut) {
            this.finishAttempt(attempt, "expired", failure("auth", "authorization_expired", "授权等待已超时，请重新发起；输入和对话仍保留。").issue);
          } else if (safe.issue.code === "access_denied") {
            this.finishAttempt(attempt, "cancelled", failure("permission", "authorization_declined", "授权未获同意或未完成，未发送模型请求，也未切换其他计费。").issue);
          } else if (safe.issue.code === "cancelled") {
            this.finishAttempt(attempt, "cancelled");
          } else {
            this.finishAttempt(attempt, "error", safe.issue);
          }
        }
      });
      this.activeSignIn = settled;
      settled.then(() => { if (this.activeSignIn === settled) this.activeSignIn = undefined; }, () => { if (this.activeSignIn === settled) this.activeSignIn = undefined; });

      const authorizationUrl = await urlReady;
      const openedInSystemBrowser = opts.openInSystemBrowser ? await this.launchInHostBrowser(authorizationUrl) : false;
      return { attemptId, authorizationUrl, openedInSystemBrowser };
    } catch (error) {
      this.browserUrlSink = undefined;
      throw safeFailure(error);
    } finally {
      this.starting = false;
    }
  }

  cancelSignIn(id: string): void {
    if (this.attempt?.id === id && ["waiting", "exchanging"].includes(this.attempt.phase)) {
      this.finishAttempt(this.attempt, "cancelled");
      this.sdk?.cancelSignIn();
    }
  }

  async selectProfile(profileId: string): Promise<ChatGptState> {
    const sdk = this.requireSdk();
    try {
      await sdk.selectProfile(profileId);
      return await this.state();
    } catch (error) {
      throw fromSdkError(error);
    }
  }

  private finishAttempt(attempt: ActiveAttempt, phase: ActiveAttempt["phase"], issue?: ChatGptIssue): void {
    attempt.phase = phase;
    attempt.issue = issue;
    if (attempt.timer) clearTimeout(attempt.timer);
    if (phase === "cancelled" || phase === "expired") {
      attempt.controller.abort();
    }
  }

  async models(profileId: string, signal?: AbortSignal): Promise<ChatGptModel[]> {
    const sdk = this.requireSdk();
    const grant = await this.authorizationFingerprint(profileId);
    const priorIssue = this.issues.get(profileId);
    try {
      const catalog = await sdk.listModels({ profileId, signal });
      if (await this.safeGrantFingerprint(profileId) !== grant) {
        throw failure("auth", "authorization_changed", "账号授权已替换，旧模型目录未采用。", 409);
      }
      if (priorIssue?.kind === "auth" && this.issues.get(profileId) === priorIssue) {
        this.issues.delete(profileId);
      }
      return catalog;
    } catch (error) {
      if (await this.safeGrantFingerprint(profileId) !== grant) {
        throw failure("auth", "authorization_changed", "账号授权已替换，旧模型目录未采用。", 409);
      }
      // A failed catalog read belongs to this lookup. Inference has its own
      // recovery state and must not stay blocked after a later catalog succeeds.
      throw safeFailure(error);
    }
  }

  /**
   * Opaque grant identity, stable through ordinary token refresh and restart.
   * No token, subject, email or client ID is exposed to the task ledger.
   */
  async authorizationFingerprint(profileId: string): Promise<string> {
    const sdk = this.requireSdk();
    if (this.closed || this.disconnecting.has(profileId)) {
      throw failure("auth", "account_disconnecting", "所选 ChatGPT 账号正在断开，未发送请求。", 401);
    }
    try {
      return await sdk.getGrantFingerprint(profileId);
    } catch (error) {
      throw fromSdkError(error);
    }
  }

  private async safeGrantFingerprint(profileId: string): Promise<string | undefined> {
    try { return await this.authorizationFingerprint(profileId); }
    catch { return undefined; }
  }

  async respond(input: AccountRequest, signal: AbortSignal): Promise<{ text: string; model: string; profileId: string; usage?: SdkResponseUsage }> {
    const { text, model, profileId, usage } = await this.perform(input, signal);
    return { text, model, profileId, ...(usage ? { usage } : {}) };
  }

  /**
   * Exactly one inference dispatch. Kernel owns repair, continuation and
   * budgets; incomplete text is returned intact for its private audit.
   */
  async respondTask(input: AccountRequest, signal: AbortSignal, expectedAuthorization: string, onReplyDelta?: (delta: string) => void): Promise<AccountOutput> {
    return this.perform(input, signal, expectedAuthorization, onReplyDelta);
  }

  private async perform(input: AccountRequest, signal: AbortSignal, expectedAuthorization?: string, onReplyDelta?: (delta: string) => void): Promise<AccountOutput> {
    const existingIssue = this.issues.get(input.profileId);
    if (existingIssue && ["limit", "eligibility", "permission"].includes(existingIssue.kind)) {
      throw new ChatGptError(existingIssue);
    }
    const controller = new AbortController();
    const combined = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(180_000)]);
    const active = this.controllers.get(input.profileId) ?? new Set<AbortController>();
    active.add(controller);
    this.controllers.set(input.profileId, active);

    let partialText = "";
    try {
      const checkGrant = async () => {
        if (expectedAuthorization && await this.authorizationFingerprint(input.profileId) !== expectedAuthorization) {
          throw failure("auth", "authorization_changed", "ChatGPT 授权已变化，请核对原任务；不会使用新授权重发旧任务。", 409);
        }
      };
      await checkGrant();
      const catalog = await this.models(input.profileId, combined);
      if (!catalog.some(model => model.slug === input.model)) {
        throw failure("model", "model_not_available", "所选模型不在该账号的当前目录中。请刷新后主动选择，不会自动替换模型。", 422);
      }
      await checkGrant();
      combined.throwIfAborted();

      const streamed = await this.requireSdk().streamResponse({
        profileId: input.profileId,
        model: input.model,
        instructions: input.instructions,
        ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
        input: input.input,
        signal: combined,
        onDelta: (delta) => {
          partialText += delta;
          if (!combined.aborted) onReplyDelta?.(delta);
        },
      });

      combined.throwIfAborted();
      await checkGrant();

      if (!streamed.text.trim()) {
        throw failure("incomplete", "stream_interrupted", "ChatGPT 连接结束但未收到完整成功答复，未采用部分结果。可以保留输入后重试。");
      }
      if (!expectedAuthorization && streamed.text.length > 100_000) {
        throw failure("protocol", "output_too_large", "ChatGPT 答复过长，未采用结果。");
      }

      this.issues.delete(input.profileId);
      this.completed.set(input.profileId, new Date().toISOString());
      return {
        text: streamed.text,
        model: input.model,
        profileId: input.profileId,
        finishReason: "stop",
        ...(streamed.usage ? { usage: streamed.usage } : {}),
      };
    } catch (error) {
      if (signal.aborted || controller.signal.aborted) {
        throw failure("cancelled", "request_cancelled", "本轮已停止，输入和历史仍保留；不会自动重发。");
      }
      const safe = this.record(input.profileId, error);
      if (expectedAuthorization && partialText.length > 0 && !["auth", "cancelled"].includes(safe.issue.kind)) {
        // Partial/invalid text is audit data, never a successful answer.
        return {
          text: partialText,
          model: input.model,
          profileId: input.profileId,
          finishReason: "incomplete",
          issue: safe.issue,
        };
      }
      throw safe;
    } finally {
      active.delete(controller);
      if (!active.size) this.controllers.delete(input.profileId);
    }
  }

  /** Explicit user action after checking usage; model discovery alone never clears a limit. */
  retry(profileId: string): void {
    this.issues.delete(profileId);
  }

  async signOut(profileId: string): Promise<{ remoteRevoked: boolean }> {
    return { remoteRevoked: await this.endSession(profileId, false) !== "unconfirmed" };
  }

  async removeProfile(profileId: string) {
    return { revocation: await this.endSession(profileId, true) };
  }

  private async endSession(profileId: string, forget: boolean): Promise<"revoked" | "unconfirmed" | "no-local-session"> {
    const sdk = this.requireSdk();
    if (this.disconnecting.has(profileId)) throw failure("unavailable", "connection_busy", "账号正在更新，请稍后再试。", 409);
    this.disconnecting.add(profileId);
    if (this.attempt?.profileId === profileId && ["waiting", "exchanging"].includes(this.attempt.phase)) {
      this.finishAttempt(this.attempt, "cancelled");
      sdk.cancelSignIn();
    }
    try {
      this.controllers.get(profileId)?.forEach(controller => controller.abort());
      let revocation: "revoked" | "unconfirmed" | "no-local-session" = "revoked";
      try {
        if (forget) {
          if (this.attempt?.profileId === profileId && this.activeSignIn) await this.activeSignIn;
          revocation = await sdk.removeProfile(profileId);
        } else await sdk.disconnect(profileId);
      } catch (error) {
        if (isSdkChatGPTError(error) && error.code === "revocation_failed") {
          revocation = "unconfirmed";
        } else {
          throw fromSdkError(error);
        }
      }
      this.issues.delete(profileId);
      this.completed.delete(profileId);
      if (forget && (this.attempt?.profileId === profileId || this.attempt?.phase === "error" && !this.attempt.profileId)) this.attempt = undefined;
      return revocation;
    } finally {
      this.disconnecting.delete(profileId);
    }
  }

  async dispose(): Promise<void> {
    this.closed = true;
    if (this.attempt) {
      this.finishAttempt(this.attempt, "cancelled");
      this.sdk?.cancelSignIn();
    }
    this.controllers.forEach(set => set.forEach(controller => controller.abort()));
    // The SDK may acquire a storage lock while unwinding an aborted sign-in.
    // Keep the owner directory alive until that work has settled.
    await this.activeSignIn;
  }

  private record(id: string, error: unknown): ChatGptError {
    const safe = safeFailure(error);
    this.issues.set(id, safe.issue);
    return safe;
  }
}
