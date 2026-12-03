import {
  PHONE_PLATFORM_NAMES,
  PHONE_PLATFORMS,
  type PhonePlatform,
  type PhonePlatformName,
} from "./types.js";

export interface PhoneAppCatalogEntry {
  platform: PhonePlatform;
  platformName: PhonePlatformName;
  androidPackages: readonly string[];
  spotlightQueries: readonly string[];
  asciiSpotlightQuery: string;
  iconRegex: RegExp;
  jobTabs: readonly string[];
  wrongTabs: readonly string[];
  searchPlaceholders: readonly string[];
  fallbackSearchTap: readonly [number, number];
  inAppBrandRegex: RegExp;
  inAppUniqueTabs: readonly string[];
  inAppFilterChips: readonly string[];
}

export const PHONE_APP_CATALOG: Readonly<Record<PhonePlatform, PhoneAppCatalogEntry>> = {
  boss: {
    platform: "boss",
    platformName: PHONE_PLATFORM_NAMES.boss,
    androidPackages: ["com.hpbr.bosszhipin"],
    spotlightQueries: ["BOSS直聘", "Boss直聘"],
    asciiSpotlightQuery: "boss",
    iconRegex: /boss\s*直聘|bosszhipin/i,
    jobTabs: ["职位"],
    wrongTabs: ["有了", "消息", "我的"],
    searchPlaceholders: ["搜索职位", "搜索公司", "搜索"],
    fallbackSearchTap: [0.89, 0.105],
    inAppBrandRegex: /boss\s*直聘|bosszhipin/i,
    inAppUniqueTabs: ["有了"],
    inAppFilterChips: ["推荐", "附近", "最新"],
  },
  "51job": {
    platform: "51job",
    platformName: PHONE_PLATFORM_NAMES["51job"],
    androidPackages: ["com.job.android"],
    spotlightQueries: ["前程无忧", "51Job"],
    asciiSpotlightQuery: "51job",
    iconRegex: /前程无忧|51\s*j[o0]b/i,
    jobTabs: ["职位", "首页"],
    wrongTabs: ["消息", "我的", "社区"],
    searchPlaceholders: ["搜索职位", "搜索公司", "请输入关键词", "搜索"],
    fallbackSearchTap: [0.48, 0.105],
    inAppBrandRegex: /前程无忧|51\s*job|无忧/i,
    inAppUniqueTabs: [],
    inAppFilterChips: ["推荐", "最新", "综合", "筛选"],
  },
  liepin: {
    platform: "liepin",
    platformName: PHONE_PLATFORM_NAMES.liepin,
    androidPackages: ["com.lietou.mishu"],
    spotlightQueries: ["猎聘"],
    asciiSpotlightQuery: "liepin",
    iconRegex: /猎聘|liepin/i,
    jobTabs: ["职位"],
    wrongTabs: ["社区", "消息", "我的"],
    searchPlaceholders: ["搜索职位", "搜索公司", "搜索"],
    fallbackSearchTap: [0.48, 0.105],
    inAppBrandRegex: /猎聘|liepin/i,
    inAppUniqueTabs: ["社区"],
    inAppFilterChips: ["推荐", "最新", "筛选", "猎头"],
  },
  linkedin: {
    platform: "linkedin",
    platformName: PHONE_PLATFORM_NAMES.linkedin,
    androidPackages: ["com.linkedin.android", "com.linkedin.android.injobs"],
    spotlightQueries: ["LinkedIn", "领英"],
    asciiSpotlightQuery: "linkedin",
    iconRegex: /linked\s*[il1]n|领英/iu,
    jobTabs: ["Jobs", "职位"],
    wrongTabs: [
      "Home",
      "My Network",
      "Post",
      "Notifications",
      "Messaging",
      "首页",
      "人脉",
      "通知",
      "消息",
    ],
    searchPlaceholders: ["Search jobs", "Search", "搜索职位", "搜索"],
    fallbackSearchTap: [0.48, 0.095],
    inAppBrandRegex: /linked\s*in|领英|easy\s+apply|my\s+network/iu,
    inAppUniqueTabs: ["My Network", "Notifications", "Jobs", "人脉", "通知"],
    inAppFilterChips: ["Jobs", "Easy Apply", "Top job picks", "Recommended"],
  },
  zhaopin: {
    platform: "zhaopin",
    platformName: PHONE_PLATFORM_NAMES.zhaopin,
    androidPackages: ["com.zhaopin.social"],
    spotlightQueries: ["智联招聘"],
    asciiSpotlightQuery: "zhilianzhaopin",
    iconRegex: /智联招聘|智联/i,
    jobTabs: ["职位"],
    wrongTabs: ["消息", "简历", "我的", "职言"],
    searchPlaceholders: ["搜索职位", "搜索公司", "搜索"],
    fallbackSearchTap: [0.48, 0.105],
    inAppBrandRegex: /智联招聘|智联/i,
    inAppUniqueTabs: ["简历", "职言"],
    inAppFilterChips: ["推荐", "最新", "筛选", "附近"],
  },
};

export function findPlatformByAndroidPackage(packageName: string | null | undefined): PhonePlatform | null {
  if (!packageName) return null;
  const cleaned = packageName.trim();
  if (!cleaned) return null;
  for (const platform of PHONE_PLATFORMS) {
    if (PHONE_APP_CATALOG[platform].androidPackages.includes(cleaned)) {
      return platform;
    }
  }
  return null;
}

export function getPhoneAppCatalogEntry(platform: PhonePlatform): PhoneAppCatalogEntry {
  return PHONE_APP_CATALOG[platform];
}
