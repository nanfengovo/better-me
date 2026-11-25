import type { PlatformSearchProvider } from "@better-me/source-adapters";
import type { NativeCdp, NativeTargetList } from "./jd-native-cdp";
import { connectRealChromeCdp, probeRealChromeCdp } from "./jd-real-chrome-launcher";
import { matchesPlannedJobSearchUrl } from "./jd-session-router";
import { HarvestVisualRecovery } from "./jd-harvest-visual";

type Entry = { targetId?: string; url: string; busy: boolean; discard: boolean };
export type LiveSearchTabLease = {
  targetId: string;
  resumeCurrent?: boolean;
  observeOwnedUrl(url: string): void;
  release(reusable: boolean, preserve?: boolean): Promise<void>;
};

/** Only targets created here are reusable. Never adopts an existing user tab. */
export class LiveSearchTabs {
  readonly visualRecovery = new HarvestVisualRecovery();
  private readonly entries = new Map<PlatformSearchProvider, Entry>();
  private closing = false;
  private generation?: string;
  private readonly retiredGenerations = new Set<string>();
  get active() { return [...this.entries.values()].some(entry => entry.busy); }
  get empty() { return this.entries.size === 0; }

  belongsTo(generation: string) { return !this.generation || this.generation === generation; }

  private useGeneration(cdp: NativeCdp) {
    const generation = cdp.browserGeneration;
    if (!cdp.connected || generation && this.retiredGenerations.has(generation)) return false;
    if (!generation) return true;
    if (this.generation && this.generation !== generation) {
      this.retiredGenerations.add(this.generation);
      this.entries.clear();
    }
    this.generation = generation;
    return true;
  }

  private sameSearchPage(actual: string, expected: string) {
    return actual === "about:blank"
      || (matchesPlannedJobSearchUrl(actual, expected) && matchesPlannedJobSearchUrl(expected, actual));
  }

  private async remove(cdp: NativeCdp, provider: PlatformSearchProvider, entry: Entry): Promise<void> {
    if (entry.targetId) {
      const { targetInfos } = await cdp.send<NativeTargetList>("Target.getTargets", {}, undefined, 2000);
      const target = targetInfos.find(value => value.targetId === entry.targetId);
      // A user-navigated tab is no longer ours to navigate or close.
      if (target && this.sameSearchPage(target.url, entry.url)) {
        const result = await cdp.send<{ success?: boolean }>("Target.closeTarget", { targetId: entry.targetId }, undefined, 2000);
        if (result.success !== true) throw new Error("采集后台页尚未确认关闭；保留所有权，未创建替代页。");
        const remaining = await cdp.send<NativeTargetList>("Target.getTargets", {}, undefined, 2000);
        if (remaining.targetInfos.some(value => value.targetId === entry.targetId)) {
          throw new Error("采集后台页尚未确认关闭；保留所有权，未创建替代页。");
        }
      }
    }
    if (this.entries.get(provider) === entry) this.entries.delete(provider);
  }

  async acquire(cdp: NativeCdp, provider: PlatformSearchProvider, url: string): Promise<LiveSearchTabLease> {
    if (this.closing) throw new Error("本轮后台页面正在收尾，未重复启动采集。");
    if (!this.useGeneration(cdp)) throw new Error("招聘专用浏览器会话已变化，请重新读取。");
    let entry = this.entries.get(provider);
    if (entry?.busy || entry?.discard) throw new Error("该平台后台页正在读取或等待清理，未重复打开标签页。");
    if (!entry) {
      entry = { url, busy: false, discard: false };
      this.entries.set(provider, entry);
    }
    entry.busy = true;
    const owned = entry;
    try {
      if (owned.targetId) {
        const { targetInfos } = await cdp.send<NativeTargetList>("Target.getTargets", {}, undefined, 2000);
        const target = targetInfos.find(value => value.targetId === owned.targetId && value.type === "page");
        if (!target || !this.sameSearchPage(target.url, owned.url)) owned.targetId = undefined;
      }
      if (!owned.targetId) {
        const created = await cdp.send<{ targetId?: string }>("Target.createTarget", { url: "about:blank", background: true }, undefined, 4000);
        if (!created.targetId) throw new Error("无法创建平台搜索后台页。");
        owned.targetId = created.targetId;
      }
      if (this.entries.get(provider) !== owned || !cdp.connected) throw new Error("招聘专用浏览器会话已变化，请重新读取。");
      owned.url = url;
      let released = false;
      return { targetId: owned.targetId,
        observeOwnedUrl: observed => { if (!released && this.entries.get(provider) === owned) owned.url = observed; },
        release: async (reusable, preserve = false) => {
        if (released || this.entries.get(provider) !== owned) return;
        released = true;
        owned.busy = false;
        if (preserve) { this.entries.delete(provider); return; }
        if (reusable && !this.closing) return;
        owned.discard = true;
        await this.remove(cdp, provider, owned);
      } };
    } catch (error) {
      owned.busy = false;
      owned.discard = true;
      // A failed create/attach cannot make the registry forget a known target.
      if (!owned.targetId && this.entries.get(provider) === owned) this.entries.delete(provider);
      throw error;
    }
  }

  async close(cdp: NativeCdp): Promise<boolean> {
    if (!this.useGeneration(cdp)) return false;
    this.closing = true;
    await Promise.allSettled([...this.entries].filter(([, entry]) => !entry.busy).map(async ([provider, entry]) => {
      entry.discard = true;
      await this.remove(cdp, provider, entry);
    }));
    return this.empty;
  }
}

type Collection = { owner: string; tabs: LiveSearchTabs; retainVisualBudget: boolean; cleanupFailures?: number; timer?: ReturnType<typeof setTimeout> };
const collections = new Map<string, Collection>();
const IDLE_MS = 120_000;

/** An ephemeral capability is scoped to the requesting local origin, not a saved login. */
export function liveSearchTabsFor(id: string, owner: string, retainVisualBudget = false): LiveSearchTabs {
  let collection = collections.get(id);
  if (collection && collection.owner !== owner) throw new Error("采集后台页不属于当前工作台。");
  if (!collection) {
    if (collections.size >= 8) throw new Error("后台采集会话已达上限，请等待现有采集收尾。");
    collection = { owner, tabs: new LiveSearchTabs(), retainVisualBudget };
    collections.set(id, collection);
  }
  // Even if every failed page was closed, later keywords must not get a fresh model allowance.
  if (retainVisualBudget) collection.retainVisualBudget = true;
  clearTimeout(collection.timer);
  return collection.tabs;
}

export async function releaseLiveSearchTabs(id: string, owner: string, runtime = { connect: connectRealChromeCdp, probe: probeRealChromeCdp }): Promise<boolean> {
  const collection = collections.get(id);
  if (!collection) return true;
  if (collection.owner !== owner) return false;
  clearTimeout(collection.timer);
  if (collection.tabs.empty) { collections.delete(id); return true; }
  let cdp: NativeCdp | undefined;
  try {
    cdp = await runtime.connect();
    if (await collection.tabs.close(cdp)) { collections.delete(id); return true; }
  } catch {
    const endpoint = await runtime.probe().catch(() => "unknown" as const);
    if (endpoint === "absent" || endpoint instanceof URL && !collection.tabs.belongsTo(endpoint.href)) {
      if (collections.get(id) === collection) collections.delete(id);
      return true;
    }
  } finally { cdp?.close(); }
  if (!collection.tabs.active) collection.cleanupFailures = (collection.cleanupFailures ?? 0) + 1;
  if ((collection.cleanupFailures ?? 0) >= 3) {
    // No close is authorized without a live matching browser. A permanently
    // uninspectable slot relinquishes its targets after bounded cleanup attempts.
    if (collections.get(id) === collection) collections.delete(id);
    return false;
  }
  idleLiveSearchTabs(id, owner);
  return false;
}

/** Bounded fallback if a renderer disappears before its explicit release. */
export function idleLiveSearchTabs(id: string, owner: string) {
  const collection = collections.get(id);
  if (!collection || collection.owner !== owner) return;
  clearTimeout(collection.timer);
  if (collection.tabs.empty && !collection.retainVisualBudget) { collections.delete(id); return; }
  collection.timer = setTimeout(() => { void releaseLiveSearchTabs(id, owner); }, IDLE_MS);
  collection.timer.unref();
}
