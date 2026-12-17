import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { projectPhoneCollectionAgUi } from "@better-me/agent-contracts";
import { MemorySaver } from "@langchain/langgraph";
import { createAgentServer } from "../src/server.js";
import { HostHardwareLeaseManager } from "../src/hardware/lease-manager.js";
import type { DeviceMirrorService, HostDeviceMirrorStatus } from "../src/device-mirror/index.js";
import {
  classifyScreenState,
  createPhoneDriver,
  createPhoneJobCollector,
  createPhoneNavigator,
  createPhoneUseService,
  createPhoneVisionAdvisor,
  createVisionBridge,
  detectHumanGateFromBlocks,
  detectVisibleHomeAppIcons,
  extractJobDetailText,
  isForbiddenWriteActionText,
  parseIosSpotlightDiscovery,
  parsePhoneJobCards,
  type PhoneDriver,
  type PhoneOcrBlock,
  type PhonePlatform,
} from "../src/phone-use/index.js";
import { isIosHomeJiggleMode, isSpotlightOpen } from "../src/phone-use/navigator.js";
import { registerTestIdentity } from "./fixtures/identity.js";

const SAMPLE_SHA256 = createHash("sha256").update("boss-real-screenshot-frame-1").digest("hex");
const SAMPLE_SHA256_PAGE2 = createHash("sha256").update("boss-real-screenshot-frame-2").digest("hex");
const SAMPLE_SHA256_DETAIL = createHash("sha256").update("boss-real-detail-frame-1").digest("hex");

function searchResultsFor(query: string): PhoneOcrBlock[] {
  return [
    makeBlock(98, query, [0.15, 0.06, 0.65, 0.083]),
    ...REAL_BOSS_SCREENSHOT_BLOCKS.filter(b => !["推荐", "附近", "最新"].includes(b.text)),
  ];
}

function makeBlock(
  id: number,
  text: string,
  bbox: [number, number, number, number],
  confidence = 0.98,
): PhoneOcrBlock {
  return {
    id,
    text,
    confidence,
    bbox,
    center: [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2],
  };
}

/**
 * Real BOSS直聘 screenshot OCR fixture reproducing all 4 job cards from the user's iPhone Mirroring capture:
 * 1. 自动化控制工程师，软件 (MJ012919) | 20-40K | 特斯拉 Tesla 已上市 10000人以上 | 崔女士·Recruiter | 浦东新区 临港
 * 2. 仓库自动化专家 | 30-60K·18薪 | 拼多多集团-PDD | 5-10年 本科 | 陈先生·招聘专家 | 长宁区 娄山关路
 * 3. 研发制造应用工程师 | 15-25K·13薪 | 蔚来汽车 已上市 10000人以上 | 3-5年 本科 | 王女士·HRBP | 嘉定区 安亭
 * 4. Agent Harness工程师【无经验可转】 | 30-60K·16薪 | 智元机器人 B轮 500-999人 | 1-3年 硕士 | 李先生·技术总监 | 浦东新区 张江
 */
const REAL_BOSS_SCREENSHOT_BLOCKS: PhoneOcrBlock[] = [
  // Top status + search chrome (must be ignored)
  makeBlock(1, "17:16", [0.06, 0.02, 0.18, 0.045]),
  makeBlock(2, "5G", [0.82, 0.02, 0.9, 0.045]),
  makeBlock(3, "推荐", [0.08, 0.09, 0.18, 0.11]),
  makeBlock(4, "附近", [0.22, 0.09, 0.32, 0.11]),
  makeBlock(5, "最新", [0.36, 0.09, 0.46, 0.11]),

  // Card 1: Tesla
  makeBlock(10, "自动化控制工程师，软件 (MJ012919)", [0.05, 0.15, 0.68, 0.185]),
  makeBlock(11, "20-40K", [0.74, 0.15, 0.94, 0.185]),
  makeBlock(12, "特斯拉 Tesla 已上市 10000人以上", [0.05, 0.195, 0.72, 0.222]),
  makeBlock(13, "3-5年", [0.05, 0.23, 0.16, 0.255]),
  makeBlock(14, "本科", [0.18, 0.23, 0.27, 0.255]),
  makeBlock(15, "PLC", [0.29, 0.23, 0.38, 0.255]),
  makeBlock(16, "运动控制", [0.4, 0.23, 0.54, 0.255]),
  makeBlock(17, "崔女士·Recruiter", [0.05, 0.265, 0.42, 0.29]),
  makeBlock(18, "浦东新区 临港", [0.68, 0.265, 0.94, 0.29]),

  // Card 2: PDD
  makeBlock(20, "仓库自动化专家", [0.05, 0.33, 0.48, 0.365]),
  makeBlock(21, "30-60K·18薪", [0.68, 0.33, 0.94, 0.365]),
  makeBlock(22, "拼多多集团-PDD 已上市 10000人以上", [0.05, 0.375, 0.74, 0.402]),
  makeBlock(23, "5-10年", [0.05, 0.41, 0.18, 0.435]),
  makeBlock(24, "本科", [0.2, 0.41, 0.29, 0.435]),
  makeBlock(25, "仓储物流", [0.31, 0.41, 0.46, 0.435]),
  makeBlock(26, "AGV调度", [0.48, 0.41, 0.62, 0.435]),
  makeBlock(27, "陈先生·招聘专家", [0.05, 0.445, 0.42, 0.47]),
  makeBlock(28, "长宁区", [0.78, 0.445, 0.94, 0.47]),

  // Card 3: Manufacturing App Engineer
  makeBlock(30, "研发制造应用工程师", [0.05, 0.51, 0.55, 0.545]),
  makeBlock(31, "15-25K·13薪", [0.68, 0.51, 0.94, 0.545]),
  makeBlock(32, "蔚来汽车 已上市 10000人以上", [0.05, 0.555, 0.68, 0.582]),
  makeBlock(33, "3-5年", [0.05, 0.59, 0.16, 0.615]),
  makeBlock(34, "本科", [0.18, 0.59, 0.27, 0.615]),
  makeBlock(35, "MES", [0.29, 0.59, 0.39, 0.615]),
  makeBlock(36, "C#", [0.41, 0.59, 0.48, 0.615]),
  makeBlock(37, "王女士·HRBP", [0.05, 0.625, 0.38, 0.65]),
  makeBlock(38, "嘉定区", [0.78, 0.625, 0.94, 0.65]),

  // Card 4: Agent Harness Engineer
  makeBlock(40, "Agent Harness工程师【无经验可转】", [0.05, 0.69, 0.66, 0.725]),
  makeBlock(41, "30-60K·16薪", [0.68, 0.69, 0.94, 0.725]),
  makeBlock(42, "智元机器人 B轮 500-999人", [0.05, 0.735, 0.65, 0.762]),
  makeBlock(43, "经验不限", [0.05, 0.77, 0.2, 0.795]),
  makeBlock(44, "硕士", [0.22, 0.77, 0.31, 0.795]),
  makeBlock(45, "LLM", [0.33, 0.77, 0.43, 0.795]),
  makeBlock(46, "Python", [0.45, 0.77, 0.58, 0.795]),
  makeBlock(47, "李先生·技术总监", [0.05, 0.805, 0.42, 0.83]),
  makeBlock(48, "浦东新区 张江", [0.68, 0.805, 0.94, 0.83]),

  // Bottom tab bar (must be ignored)
  makeBlock(90, "职位", [0.08, 0.93, 0.2, 0.97]),
  makeBlock(91, "有了", [0.3, 0.93, 0.42, 0.97]),
  makeBlock(92, "消息", [0.55, 0.93, 0.68, 0.97]),
  makeBlock(93, "我的", [0.78, 0.93, 0.9, 0.97]),
];

function createMockMirrorStatus(overrides: Partial<HostDeviceMirrorStatus> = {}): HostDeviceMirrorStatus {
  return {
    platform: "darwin",
    iphoneMirroringAppInstalled: true,
    iphoneMirroringRunning: true,
    iphoneMirroringWindowFound: true,
    iphoneMirroringBundleId: "com.apple.ScreenContinuity",
    quickTimeInstalled: true,
    usbIosDevices: [],
    permissions: {
      screenRecording: "granted",
      accessibility: "granted",
    },
    iosStreamEngine: {
      screenCaptureKitAvailable: true,
      helperBinaryReady: true,
      windowBounds: { width: 294, height: 649 },
    },
    android: {
      adbInstalled: true,
      scrcpyInstalled: true,
      scrcpyVersion: "3.1",
      scrcpyServerPath: "/opt/homebrew/share/scrcpy/scrcpy-server",
      devices: [],
    },
    checkedAt: Date.now(),
    ...overrides,
  };
}

describe("5-Platform Phone Job Card Parsers, Detail JD Extractor & Human-Gate Detection", () => {
  it("parses all 4 jobs from the real BOSS直聘 screenshot OCR fixture with high precision", () => {
    const capturedAt = "2026-11-29T09:15:00.000Z";
    const jobs = parsePhoneJobCards(
      "boss",
      undefined,
      REAL_BOSS_SCREENSHOT_BLOCKS,
      SAMPLE_SHA256,
      capturedAt,
    );

    assert.equal(jobs.length, 4);

    // 1. Tesla
    assert.equal(jobs[0]!.platform, "boss");
    assert.equal(jobs[0]!.platformName, "BOSS直聘");
    assert.equal(jobs[0]!.title, "自动化控制工程师，软件 (MJ012919)");
    assert.equal(jobs[0]!.salaryText, "20-40K");
    assert.equal(jobs[0]!.company, "特斯拉 Tesla");
    assert.equal(jobs[0]!.experienceText, "3-5年");
    assert.equal(jobs[0]!.educationText, "本科");
    assert.equal(jobs[0]!.recruiterText, "崔女士·Recruiter");
    assert.equal(jobs[0]!.locationText, "浦东新区 临港");
    assert.ok(jobs[0]!.tags.includes("PLC"));
    assert.ok(jobs[0]!.tags.includes("运动控制"));
    assert.ok(jobs[0]!.tags.includes("已上市"));
    assert.equal(jobs[0]!.screenshotHash, SAMPLE_SHA256);

    // 2. PDD
    assert.equal(jobs[1]!.title, "仓库自动化专家");
    assert.equal(jobs[1]!.salaryText, "30-60K·18薪");
    assert.equal(jobs[1]!.company, "拼多多集团-PDD");
    assert.equal(jobs[1]!.experienceText, "5-10年");
    assert.equal(jobs[1]!.educationText, "本科");
    assert.equal(jobs[1]!.recruiterText, "陈先生·招聘专家");
    assert.equal(jobs[1]!.locationText, "长宁区");

    // 3. Manufacturing Application Engineer
    assert.equal(jobs[2]!.title, "研发制造应用工程师");
    assert.equal(jobs[2]!.salaryText, "15-25K·13薪");
    assert.equal(jobs[2]!.company, "蔚来汽车");
    assert.equal(jobs[2]!.locationText, "嘉定区");

    // 4. Agent Harness Engineer
    assert.equal(jobs[3]!.title, "Agent Harness工程师【无经验可转】");
    assert.equal(jobs[3]!.salaryText, "30-60K·16薪");
    assert.equal(jobs[3]!.company, "智元机器人");
    assert.equal(jobs[3]!.experienceText, "经验不限");
    assert.equal(jobs[3]!.educationText, "硕士");
    assert.equal(jobs[3]!.recruiterText, "李先生·技术总监");
    assert.equal(jobs[3]!.locationText, "浦东新区 张江");
    assert.ok(jobs[3]!.tags.includes("LLM"));

    for (const salaryText of ["面议", "年薪 25-35K", "25-35K 美元", "30000-35000元/月", "2.5-3.5万元/月"]) {
      const blocks = REAL_BOSS_SCREENSHOT_BLOCKS.map(block => block.text === "20-40K" ? { ...block, text: salaryText } : block);
      const observed = parsePhoneJobCards("boss", undefined, blocks, SAMPLE_SHA256, capturedAt);
      assert.equal(observed[0]?.salaryText, salaryText);
    }

    const secondOffice = REAL_BOSS_SCREENSHOT_BLOCKS.map(block => {
      if (block.id === 20) return { ...block, text: jobs[0]!.title };
      if (block.id === 22) return { ...block, text: "特斯拉 Tesla 已上市 10000人以上" };
      return block;
    });
    const offices = parsePhoneJobCards("boss", undefined, secondOffice, SAMPLE_SHA256, capturedAt);
    assert.equal(offices.length, 4);
    assert.equal(offices[1]?.title, offices[0]?.title);
    assert.notEqual(offices[1]?.id, offices[0]?.id);

  });

  it("rejects LinkedIn refresh errors and people suggestions even when OCR segments them like jobs", () => {
    const read = (lines: string[]) => {
      const blocks = lines.map((text, i) => makeBlock(i + 1, text, [0.14, 0.35 + i * .04, 0.72, 0.377 + i * .04]));
      return parsePhoneJobCards("linkedin", [{ index: 0, bbox: [.1, .3, .8, .6], tapCenter: [.5, .4], ocrLines: lines, blocks }],
        blocks, SAMPLE_SHA256, "2026-12-15T00:00:00Z");
    };
    assert.equal(read(["出了点问题", "请尝试刷新页面。", "刷新"]).length, 0);
    assert.equal(read(["Something went wrong", "Please try refreshing the page.", "Refresh"]).length, 0);
    assert.equal(read(["示例联系人", "Software Developer", "关注"]).length, 0);
    assert.equal(read(["C# Software Developer", "示例公司", "上海", "申请"]).length, 1);
  });

  it("parses 51JOB, 猎聘, LinkedIn, and 智联招聘 job cards accurately", () => {
    const capturedAt = "2026-11-29T09:16:00.000Z";

    // ── 51JOB ──
    const blocks51Job: PhoneOcrBlock[] = [
      makeBlock(1, "高级C#上位机工程师", [0.05, 0.16, 0.62, 0.195]),
      makeBlock(2, "1.5-2.5万", [0.74, 0.16, 0.94, 0.195]),
      makeBlock(3, "汇川技术股份有限公司 已上市 1000-9999人", [0.05, 0.21, 0.78, 0.24]),
      makeBlock(4, "苏州·工业园区 | 3-5年 | 本科", [0.05, 0.25, 0.72, 0.28]),
      makeBlock(5, "五险一金", [0.05, 0.29, 0.22, 0.315]),
      makeBlock(6, "年终奖", [0.25, 0.29, 0.38, 0.315]),
      makeBlock(7, "AI大模型算法架构师", [0.05, 0.37, 0.6, 0.405]),
      makeBlock(8, "20-35万/年", [0.72, 0.37, 0.94, 0.405]),
      makeBlock(9, "科大讯飞股份有限公司", [0.05, 0.42, 0.62, 0.45]),
      makeBlock(10, "合肥·高新区", [0.05, 0.46, 0.35, 0.485]),
    ];
    const parsed51 = parsePhoneJobCards("51job", undefined, blocks51Job, SAMPLE_SHA256, capturedAt);
    assert.equal(parsed51.length, 2);
    assert.equal(parsed51[0]!.platformName, "51JOB");
    assert.equal(parsed51[0]!.title, "高级C#上位机工程师");
    assert.equal(parsed51[0]!.salaryText, "1.5-2.5万");
    assert.equal(parsed51[0]!.company, "汇川技术股份有限公司");
    assert.equal(parsed51[0]!.locationText, "苏州·工业园区");
    assert.equal(parsed51[0]!.experienceText, "3-5年");
    assert.equal(parsed51[0]!.educationText, "本科");
    assert.equal(parsed51[1]!.salaryText, "20-35万/年");

    // ── 猎聘 (Liepin) ──
    const blocksLiepin: PhoneOcrBlock[] = [
      makeBlock(1, "急聘 具身智能系统专家", [0.05, 0.18, 0.62, 0.215]),
      makeBlock(2, "30-50k·15薪", [0.7, 0.18, 0.94, 0.215]),
      makeBlock(3, "某知名自动驾驶独角兽公司 D轮及以上 1000-9999人", [0.05, 0.23, 0.85, 0.26]),
      makeBlock(4, "5-10年", [0.05, 0.27, 0.18, 0.295]),
      makeBlock(5, "硕士", [0.2, 0.27, 0.3, 0.295]),
      makeBlock(6, "ROS2", [0.32, 0.27, 0.44, 0.295]),
      makeBlock(7, "周先生·猎头顾问", [0.05, 0.31, 0.42, 0.335]),
      makeBlock(8, "上海-浦东新区", [0.7, 0.31, 0.94, 0.335]),
    ];
    const parsedLiepin = parsePhoneJobCards("liepin", undefined, blocksLiepin, SAMPLE_SHA256, capturedAt);
    assert.equal(parsedLiepin.length, 1);
    assert.equal(parsedLiepin[0]!.platformName, "猎聘");
    assert.equal(parsedLiepin[0]!.title, "具身智能系统专家");
    assert.equal(parsedLiepin[0]!.salaryText, "30-50k·15薪");
    assert.equal(parsedLiepin[0]!.company, "某知名自动驾驶独角兽公司");
    assert.equal(parsedLiepin[0]!.recruiterText, "周先生·猎头顾问");
    assert.equal(parsedLiepin[0]!.locationText, "上海-浦东新区");

    // ── LinkedIn ──
    const blocksLinkedIn: PhoneOcrBlock[] = [
      makeBlock(1, "Senior AI Agent Infrastructure Engineer", [0.14, 0.17, 0.92, 0.205]),
      makeBlock(2, "Microsoft", [0.14, 0.215, 0.52, 0.242]),
      makeBlock(3, "Shanghai, China (Hybrid)", [0.14, 0.25, 0.68, 0.278]),
      makeBlock(4, "$150K - $190K/yr", [0.14, 0.285, 0.52, 0.31]),
      makeBlock(5, "Easy Apply", [0.14, 0.32, 0.36, 0.345]),
      makeBlock(6, "Staff Robotics Controls Engineer", [0.14, 0.41, 0.9, 0.445]),
      makeBlock(7, "NVIDIA", [0.14, 0.455, 0.45, 0.482]),
      makeBlock(8, "Beijing, China (On-site)", [0.14, 0.49, 0.66, 0.518]),
      makeBlock(9, "Actively recruiting", [0.14, 0.525, 0.48, 0.55]),
    ];
    const parsedLinkedIn = parsePhoneJobCards("linkedin", undefined, blocksLinkedIn, SAMPLE_SHA256, capturedAt);
    assert.equal(parsedLinkedIn.length, 2);
    assert.equal(parsedLinkedIn[0]!.platformName, "LinkedIn");
    assert.equal(parsedLinkedIn[0]!.title, "Senior AI Agent Infrastructure Engineer");
    assert.equal(parsedLinkedIn[0]!.company, "Microsoft");
    assert.equal(parsedLinkedIn[0]!.locationText, "Shanghai, China (Hybrid)");
    assert.equal(parsedLinkedIn[0]!.salaryText, "$150K - $190K/yr");
    assert.equal(parsedLinkedIn[1]!.title, "Staff Robotics Controls Engineer");
    assert.equal(parsedLinkedIn[1]!.company, "NVIDIA");
    assert.equal(parsedLinkedIn[1]!.locationText, "Beijing, China (On-site)");

    // ── 智联招聘 (Zhaopin) ──
    const blocksZhaopin: PhoneOcrBlock[] = [
      makeBlock(1, "工业视觉算法工程师", [0.05, 0.18, 0.58, 0.215]),
      makeBlock(2, "1.5-2.5万/月", [0.7, 0.18, 0.94, 0.215]),
      makeBlock(3, "大族激光科技产业集团 已上市 10000人以上", [0.05, 0.23, 0.78, 0.26]),
      makeBlock(4, "3-5年", [0.05, 0.27, 0.18, 0.295]),
      makeBlock(5, "本科", [0.2, 0.27, 0.3, 0.295]),
      makeBlock(6, "OpenCV", [0.32, 0.27, 0.48, 0.295]),
      makeBlock(7, "深圳·南山区·粤海街道", [0.58, 0.31, 0.94, 0.335]),
      makeBlock(8, "林女士·HR", [0.05, 0.31, 0.35, 0.335]),
    ];
    const parsedZhaopin = parsePhoneJobCards("zhaopin", undefined, blocksZhaopin, SAMPLE_SHA256, capturedAt);
    assert.equal(parsedZhaopin.length, 1);
    assert.equal(parsedZhaopin[0]!.platformName, "智联招聘");
    assert.equal(parsedZhaopin[0]!.title, "工业视觉算法工程师");
    assert.equal(parsedZhaopin[0]!.salaryText, "1.5-2.5万/月");
    assert.equal(parsedZhaopin[0]!.company, "大族激光科技产业集团");
    assert.equal(parsedZhaopin[0]!.locationText, "深圳·南山区·粤海街道");
    assert.equal(parsedZhaopin[0]!.recruiterText, "林女士·HR");
  });

  it("cleans header/CTA buttons when extracting full JD text and detects HITL human gates", () => {
    const detailBlocks: PhoneOcrBlock[] = [
      makeBlock(1, "17:20", [0.06, 0.02, 0.16, 0.045]),
      makeBlock(2, "职位详情", [0.4, 0.06, 0.6, 0.08]),
      makeBlock(3, "分享", [0.82, 0.06, 0.92, 0.08]),
      makeBlock(4, "职位描述", [0.05, 0.18, 0.3, 0.21]),
      makeBlock(5, "1. 负责工厂产线PLC及运动控制系统架构设计与调试；", [0.05, 0.23, 0.92, 0.27]),
      makeBlock(6, "2. 使用 C++ / Python 开发设备数据采集与视觉检测软件。", [0.05, 0.28, 0.92, 0.32]),
      makeBlock(7, "任职要求", [0.05, 0.36, 0.3, 0.39]),
      makeBlock(8, "本科及以上学历，自动化、机电或计算机相关专业，3年以上经验。", [0.05, 0.41, 0.92, 0.45]),
      makeBlock(9, "收藏", [0.1, 0.92, 0.22, 0.96]),
      makeBlock(10, "立即沟通", [0.35, 0.91, 0.92, 0.97]),
    ];

    const jdText = extractJobDetailText("boss", detailBlocks);
    assert.ok(jdText.includes("职位描述"));
    assert.ok(jdText.includes("负责工厂产线PLC及运动控制系统架构设计与调试"));
    assert.ok(jdText.includes("任职要求"));
    assert.equal(jdText.includes("立即沟通"), false);
    assert.equal(jdText.includes("收藏"), false);

    assert.equal(
      detectHumanGateFromBlocks([makeBlock(1, "请拖动下方滑块完成拼图", [0.1, 0.4, 0.9, 0.5])])?.reason,
      "captcha",
    );
    assert.equal(
      detectHumanGateFromBlocks([makeBlock(1, "手机号登录", [0.2, 0.3, 0.8, 0.4])])?.reason,
      "login",
    );
    assert.equal(
      detectHumanGateFromBlocks([makeBlock(1, "访问频率过快，请稍后再试", [0.1, 0.4, 0.9, 0.5])])?.reason,
      "risk_control",
    );
    assert.equal(
      detectHumanGateFromBlocks([makeBlock(1, "iPhone使用中", [0.2, 0.45, 0.8, 0.52])])?.reason,
      "device_locked",
    );
    for (const lockedPhrase of [
      "iPhone 使用中",
      "iPhone in Use",
      "Lock your iPhone to continue",
      "iPhone Mirroring ended",
      "Unable to Connect to iPhone",
    ]) {
      assert.equal(
        detectHumanGateFromBlocks([makeBlock(1, lockedPhrase, [0.2, 0.45, 0.8, 0.52])])?.reason,
        "device_locked",
        `expected device_locked for "${lockedPhrase}"`,
      );
    }
    assert.equal(isForbiddenWriteActionText("立即沟通").blocked, true);
    assert.equal(isForbiddenWriteActionText("一键投递").blocked, true);
    assert.equal(isForbiddenWriteActionText("Submit application").blocked, true);
    assert.equal(isForbiddenWriteActionText("自动化控制工程师").blocked, false);
  });
});

describe("PhoneDriver Safety Guard, Temp Rolling Cleanup & Stateful Collector HITL Loop", () => {
  it("blocks forbidden write-action buttons on both tapByText and coordinate tap, and prunes temp frames to max 20", async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "phone-use-unit-test-"));
    const daemonCommands: Array<Record<string, unknown>> = [];

    try {
      const visionOcrArgsLog: Array<readonly string[]> = [];
      const bridge = createVisionBridge({
        platform: "darwin",
        tempDir: path.join(tmpRoot, "frames"),
        maxTempFiles: 20,
        existsSync: () => false,
        ensureHelperBinary: async () => ({ binaryPath: "/mock/iphone-mirror-helper" }),
        execFile: async (_file, args) => {
          if (args[0] === "vision-ocr") {
            visionOcrArgsLog.push(args);
            return {
              code: 0,
              stdout: JSON.stringify({
                ok: true,
                engine: "apple-vision",
                elapsedMs: 42,
                width: 588,
                height: 1298,
                sha256: SAMPLE_SHA256,
                blocks: [
                  makeBlock(1, "自动化控制工程师，软件 (MJ012919)", [0.05, 0.2, 0.72, 0.24]),
                  makeBlock(2, "立即沟通", [0.3, 0.9, 0.9, 0.96]),
                ],
              }),
              stderr: "",
            };
          }
          return { code: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
        },
      });

      // Verify rolling cleanup keeps at most 20 PNG files
      for (let i = 0; i < 26; i += 1) {
        const p = await bridge.allocateTempPngPath("roll");
        await fs.writeFile(p, "png-stub");
      }
      await bridge.pruneTempFrames();
      const files = await fs.readdir(path.join(tmpRoot, "frames"));
      assert.ok(files.length <= 20, `expected <= 20 temp frames, got ${files.length}`);

      let liveStreamOpen = true;
      const livePngPayload = Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
        0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
        0x00, 0x00, 0x02, 0x4c, 0x00, 0x00, 0x05, 0x12,
      ]);
      let inventoryReads = 0;
      const mockMirror: DeviceMirrorService = {
        getStatus: async () => { inventoryReads++; return createMockMirrorStatus(); },
        launch: async (target) => ({ ok: true, launched: target, status: createMockMirrorStatus() }),
        openPrivacy: async (pane) => ({ ok: true, pane }),
        hideNativeWindow: async () => ({ ok: true }),
        showNativeWindow: async () => ({ ok: true }),
        getLatestIosFramePng: async () =>
          liveStreamOpen
            ? { png: livePngPayload, width: 588, height: 1298, capturedAt: Date.now() }
            : null,
        connectAndroid: async () => ({ ok: true, output: "", status: createMockMirrorStatus() }),
        startStreamSession: async () => ({ close() {} }),
      };

      const driver = createPhoneDriver({
        deviceMirrorService: mockMirror,
        visionBridge: bridge,
        spawnProcess: () => {
          const stdin = new PassThrough();
          const stdout = new PassThrough();
          stdin.on("data", (chunk: Buffer) => {
            for (const line of chunk.toString("utf8").split("\n").filter(Boolean)) {
              daemonCommands.push(JSON.parse(line));
              stdout.write(JSON.stringify({ ok: true }) + "\n");
            }
          });
          return Object.assign(new EventEmitter(), {
            stdin,
            stdout,
            stderr: new PassThrough(),
            exitCode: null,
            signalCode: null,
            kill() {
              return true;
            },
          }) as never;
        },
      });

      for (const forbidden of ["立即沟通", "投递简历", "一键投递", "打招呼", "发送", "Submit application"]) {
        const res = await driver.tapByText(forbidden);
        assert.equal(res.ok, false);
        assert.equal(res.blockedBySafety, true);
        assert.equal(res.reason, "confirm_action");
      }
      assert.equal(daemonCommands.length, 0, "forbidden write actions must NEVER reach control-daemon");

      // Safe tapByText on job title succeeds and reuses live SCStream PNG (--image, NEVER --out-image!)
      const safeTap = await driver.tapByText("自动化控制工程师");
      assert.equal(safeTap.ok, true);
      assert.equal(daemonCommands.length, 1);
      assert.equal(daemonCommands[0]!.type, "tap");
      assert.equal(
        visionOcrArgsLog.at(-1)?.includes("--image"),
        true,
        "when live SCStream frame is available, vision-ocr MUST run with --image without touching SCScreenshotManager",
      );
      assert.equal(visionOcrArgsLog.at(-1)?.includes("--out-image"), false);

      // When live stream is closed, fallback uses --out-image cleanly and NEVER passes --fast (macOS Vision .fast drops CJK)
      liveStreamOpen = false;
      const fallbackObs = await driver.observe({ fast: true });
      assert.equal(fallbackObs.ok, true);
      assert.equal(visionOcrArgsLog.at(-1)?.includes("--out-image"), true);
      assert.equal(
        visionOcrArgsLog.some((args) => args.includes("--fast")),
        false,
        "visionOcr({ fast: true }) must NEVER pass --fast to helper so CJK text is preserved",
      );

      // Coordinate tap directly over observed "立即沟通" button [0.3, 0.9, 0.9, 0.96] is ALSO blocked!
      const coordOverApply = await driver.tap({ x: 0.6, y: 0.93 });
      assert.equal(coordOverApply.ok, false);
      assert.equal(coordOverApply.blockedBySafety, true);
      assert.equal(coordOverApply.reason, "confirm_action");
      assert.equal(daemonCommands.length, 1);

      // Discovery observes the same selected iPhone throughout Spotlight and Home Screen fallback.
      const beforeDiscovery = inventoryReads;
      const beforeOcr = visionOcrArgsLog.length;
      const discovery = await createPhoneNavigator({ driver, settleMs: 0 }).discoverApps({ strategy: "auto" });
      assert.equal(discovery.ok, true);
      assert.ok(visionOcrArgsLog.length - beforeOcr > 1, "the scan reads multiple live screens");
      assert.equal(inventoryReads - beforeDiscovery, 1, "one live device inventory per automatic scan");
      await driver.close();
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it("pauses immediately on CAPTCHA/login humanGate, resumes cleanly after human confirmation, deduplicates, and supports openDetail JD capture", async () => {
    let screenStage: "page1" | "captcha" | "page2" | "detail" = "page1";
    const actionsLog: string[] = [];

    const page2Blocks: PhoneOcrBlock[] = [
      // Overlapping duplicate from page 1 (must be deduplicated!)
      makeBlock(1, "Agent Harness工程师【无经验可转】", [0.05, 0.16, 0.66, 0.195]),
      makeBlock(2, "30-60K·16薪", [0.68, 0.16, 0.94, 0.195]),
      makeBlock(3, "智元机器人 B轮 500-999人", [0.05, 0.205, 0.65, 0.232]),
      makeBlock(4, "浦东新区 张江", [0.68, 0.24, 0.94, 0.265]),
      // New 5th job on page 2
      makeBlock(10, "具身智能运控算法工程师", [0.05, 0.34, 0.62, 0.375]),
      makeBlock(11, "40-70K·16薪", [0.68, 0.34, 0.94, 0.375]),
      makeBlock(12, "宇树科技 Unitree C轮 500-999人", [0.05, 0.385, 0.7, 0.415]),
      makeBlock(13, "杭州·滨江区", [0.7, 0.425, 0.94, 0.45]),
    ];

    let detailTitle = "Agent Harness工程师【无经验可转】";
    let stuckOnDetail = false;
    let moveSecondCard = false;
    const tappedLocations: number[] = [];
    const detailBlocks = (): PhoneOcrBlock[] => [
      makeBlock(10, "BOSS直聘", [0.42, 0.02, 0.64, 0.05]),
      makeBlock(11, detailTitle, [0.05, 0.075, 0.75, 0.10]),
      makeBlock(12, "智元机器人", [0.05, 0.12, 0.35, 0.15]),
      makeBlock(1, "职位描述", [0.05, 0.18, 0.3, 0.21]),
      makeBlock(2, "负责全身运动控制(WBC)与强化学习Sim2Real部署。", [0.05, 0.23, 0.92, 0.28]),
      makeBlock(3, "立即沟通", [0.3, 0.91, 0.9, 0.96]),
    ];

    const mockDriver = {
      getStatus: async () => ({
        ok: true,
        platform: "darwin",
        activeDeviceType: "ios-continuity" as const,
        appleVisionAvailable: true,
        opencvAvailable: true,
        opencvVersion: "5.0.0",
        ready: true,
        permissions: { screenRecording: "granted" as const, accessibility: "granted" as const },
        iosWindowFound: true,
        androidDevices: [],
      }),
      snapshotOnly: async () => ({
        ok: true,
        imagePath: `/tmp/mock-${screenStage}.png`,
        sha256: SAMPLE_SHA256,
      }),
      observe: async (opts?: { platform?: "boss" | "51job" | "liepin" | "linkedin" | "zhaopin" }) => {
        actionsLog.push(`observe:${screenStage}`);
        if (screenStage === "captcha") {
          const blocks = [makeBlock(1, "安全验证：请拖动下方滑块完成拼图", [0.1, 0.4, 0.9, 0.5])];
          return {
            ok: true,
            elapsedMs: 80,
            width: 588,
            height: 1298,
            sha256: SAMPLE_SHA256,
            imagePath: "/tmp/mock-captcha.png",
            ocrEngine: "apple-vision",
            blocks,
            cards: [],
            humanGate: detectHumanGateFromBlocks(blocks),
          };
        }
        if (screenStage === "detail") {
          return {
            ok: true,
            elapsedMs: 90,
            width: 588,
            height: 1298,
            sha256: SAMPLE_SHA256_DETAIL,
            imagePath: "/tmp/mock-detail.png",
            ocrEngine: "apple-vision",
            blocks: detailBlocks(),
            cards: [],
            humanGate: null,
          };
        }
        const blocks = screenStage === "page1" ? REAL_BOSS_SCREENSHOT_BLOCKS : page2Blocks;
        const hash = screenStage === "page1" ? SAMPLE_SHA256 : SAMPLE_SHA256_PAGE2;
        return {
          ok: true,
          elapsedMs: 110,
          width: 588,
          height: 1298,
          sha256: hash,
          imagePath: `/tmp/mock-${screenStage}.png`,
          ocrEngine: "apple-vision",
          blocks,
          cards: opts?.platform
            ? parsePhoneJobCards(opts.platform, undefined, blocks, hash, "2026-11-29T09:18:00.000Z")
            : [],
          humanGate: null,
        };
      },
      tap: async (opts: { y: number }) => {
        tappedLocations.push(opts.y);
        actionsLog.push("tap-card");
        screenStage = "detail";
        return { ok: true };
      },
      tapByText: async () => ({ ok: true }),
      swipe: async () => {
        actionsLog.push("swipe-up");
        if (screenStage === "page1") {
          screenStage = "captcha";
        }
        return { ok: true };
      },
      type: async () => ({ ok: true }),
      key: async (k: { key: string }) => {
        actionsLog.push(`key:${k.key}`);
        if (!stuckOnDetail && k.key === "back" && screenStage === "detail") {
          screenStage = "page2";
          if (moveSecondCard) {
            for (const block of page2Blocks.filter(item => item.id >= 10)) {
              block.bbox[1] += 0.2;
              block.bbox[3] += 0.2;
              block.center[1] += 0.2;
            }
            moveSecondCard = false;
          }
        }
        return { ok: true };
      },
      close: async () => {},
    };

    const collector = createPhoneJobCollector({
      driver: mockDriver,
      visionBridge: {
        checkStability: async () => ({ ok: true, stable: true, diffScore: 0.002, changedRatio: 0.001 }),
        checkScrollDelta: async () => ({
          ok: true,
          deltaYNorm: 0.42,
          confidence: 0.95,
          reachedBottom: false,
          diffScore: 0.22,
        }),
      },
      sleep: async () => {},
      readingDelayMs: () => 0,
      stabilityPollDelayMs: 0,
      detailSettleDelayMs: 0,
    });

    const started = await collector.startCollection("owner-1", {
      platform: "boss",
      maxJobs: 5,
      openDetail: false,
      autoRun: false,
    });
    assert.equal(started.session.status, "running");

    // Step 1: captures 4 BOSS jobs from page 1, swipes up (which triggers captcha on next screen)
    const step1 = await collector.stepCollection("owner-1", started.session.sessionId);
    assert.equal(step1.session.jobs.length, 4);
    assert.equal(step1.session.scrollCount, 1);
    assert.equal(step1.session.status, "running");

    // Step 2: encounters CAPTCHA -> MUST immediately pause_for_human without swiping!
    const swipeCountBeforeCaptcha = actionsLog.filter((a) => a === "swipe-up").length;
    const step2 = await collector.stepCollection("owner-1", started.session.sessionId);
    assert.equal(step2.session.status, "paused_for_human");
    assert.equal(step2.session.pauseReason, "captcha");
    assert.ok(step2.session.pauseMessage?.includes("验证"));
    assert.equal(
      actionsLog.filter((a) => a === "swipe-up").length,
      swipeCountBeforeCaptcha,
      "collector must NEVER swipe or bypass when CAPTCHA is active",
    );

    // Human solves CAPTCHA in mirror window -> screen is now page 2 -> resumeCollection
    screenStage = "page2";
    const resumed = await collector.resumeCollection("owner-1", started.session.sessionId);
    assert.equal(resumed.session.status, "running");
    assert.equal(resumed.session.humanGate, null);

    // Step 3: deduplicates "Agent Harness工程师【无经验可转】", adds 5th job "宇树科技 Unitree", reaches maxJobs=5 -> completed!
    const step3 = await collector.stepCollection("owner-1", started.session.sessionId);
    assert.equal(step3.session.status, "completed");
    assert.equal(step3.session.jobs.length, 5);
    assert.equal(step3.session.jobs[4]!.company, "宇树科技 Unitree");

    // Verify openDetail mode enters detail page, extracts JD, and presses back cleanly
    screenStage = "page2";
    const detailRun = await collector.startCollection("owner-1", {
      platform: "boss",
      maxJobs: 1,
      openDetail: true,
      autoRun: false,
    });
    const detailStep = await collector.stepCollection("owner-1", detailRun.session.sessionId);
    assert.equal(detailStep.session.status, "completed");
    assert.equal(detailStep.session.jobs.length, 1);
    assert.ok(detailStep.session.jobs[0]!.jdText?.includes("全身运动控制(WBC)"));
    assert.ok(actionsLog.includes("key:back"));

    assert.equal(detailStep.session.jobs[0]?.listScreenshotHash, SAMPLE_SHA256_PAGE2);
    assert.equal(detailStep.session.jobs[0]?.screenshotHash, SAMPLE_SHA256_DETAIL);

    // Same company, different detail title: never attribute the neighboring JD to this job.
    detailTitle = "设备控制工程师";
    moveSecondCard = true;
    tappedLocations.length = 0;
    const mismatch = await collector.startCollection("owner-1", { platform: "boss", maxJobs: 2, openDetail: true });
    const checkedMismatch = (await collector.stepCollection("owner-1", mismatch.session.sessionId)).session;
    assert.equal(checkedMismatch.jobs.length, 2);
    assert.ok(checkedMismatch.jobs.every(item => item.jdText === undefined));
    assert.equal(tappedLocations.length, 2);
    assert.ok(tappedLocations[1]! > 0.5, "second tap follows the new list position");

    // A back gesture and a fallback tap that both leave the detail open may never tap a second card.
    stuckOnDetail = true;
    tappedLocations.length = 0;
    const stuck = await collector.startCollection("owner-1", { platform: "boss", maxJobs: 2, openDetail: true });
    const checkedStuck = (await collector.stepCollection("owner-1", stuck.session.sessionId)).session;
    assert.equal(checkedStuck.lastError, "detail_return_unconfirmed");
    assert.equal(checkedStuck.reviewedJobs?.length, 1);
    assert.equal(tappedLocations.length, 2);
    assert.equal(tappedLocations[1], 0.072);

    screenStage = "page1";
    const quota = await collector.startCollection("owner-1", { platform: "boss", maxJobs: 5 });
    const first = (await collector.stepCollection("owner-1", quota.session.sessionId)).session;
    const excluded = first.jobs[0]!;
    await collector.reviewJob("owner-1", quota.session.sessionId, excluded.id, "exclude");
    screenStage = "page2";
    const moreBlocks = [
      makeBlock(31, "测试开发工程师", [0.05, 0.78, 0.62, 0.815]),
      makeBlock(32, "15-25K", [0.68, 0.78, 0.94, 0.815]),
      makeBlock(33, "示例软件有限公司", [0.05, 0.825, 0.65, 0.85]),
    ];
    page2Blocks.push(...moreBlocks);
    const after = (await collector.stepCollection("owner-1", quota.session.sessionId)).session;
    assert.equal(after.jobs.length, 5);
    assert.equal(after.reviewedJobs?.length, 6);
    await assert.rejects(collector.reviewJob("owner-1", quota.session.sessionId, excluded.id, "restore"), /collection_match_limit/u);
    assert.equal(collector.getCollectionStatus("owner-1", quota.session.sessionId).session?.jobs.length, 5);


    await collector.close();
  });
});

describe("agent-host /api/v1/agent/phone-use/* Authenticated Owner HTTP Routes", () => {
  const token = "phone-use-http-test-bearer-token-2026";
  let tmpDir = "";
  let server: ReturnType<typeof createAgentServer>;
  let baseUrl = "";
  let ownerAHeaders: Record<string, string> = {};
  let ownerBHeaders: Record<string, string> = {};
  let observationGate: Promise<void> | undefined;
  let queryText: string | undefined;
  let editing = false;
  const hardwareLeases = new HostHardwareLeaseManager();

  before(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-host-phone-use-http-"));
    const mockDriver = {
      getStatus: async () => ({
        ok: true,
        platform: "darwin",
        activeDeviceType: "ios-continuity" as const,
        appleVisionAvailable: true,
        opencvAvailable: true,
        opencvVersion: "5.0.0",
        ready: true,
        permissions: { screenRecording: "granted" as const, accessibility: "granted" as const },
        iosWindowFound: true,
        androidDevices: [],
      }),
      snapshotOnly: async () => ({ ok: true, imagePath: "/tmp/snap.png", sha256: SAMPLE_SHA256 }),
      observe: async (opts?: { platform?: PhonePlatform }) => {
        await observationGate;
        return {
          ok: true,
          deviceType: "ios-continuity" as const,
          elapsedMs: 118,
          width: 588,
          height: 1298,
          sha256: SAMPLE_SHA256,
          ocrEngine: "apple-vision",
          blocks: editing ? [
            makeBlock(1, "BOSS直聘", [0.05, 0.015, 0.25, 0.04]),
            makeBlock(2, queryText || "搜索职位", [0.12, 0.08, 0.64, 0.11]),
            makeBlock(3, "搜索", [0.82, 0.08, 0.94, 0.115]),
            makeBlock(4, "历史搜索", [0.06, 0.18, 0.28, 0.21]),
          ] : queryText
            ? searchResultsFor(queryText)
            : REAL_BOSS_SCREENSHOT_BLOCKS,
          cards: opts?.platform && !editing
            ? parsePhoneJobCards(
                opts.platform,
                undefined,
                REAL_BOSS_SCREENSHOT_BLOCKS,
                SAMPLE_SHA256,
                "2026-11-29T09:20:00.000Z",
              )
            : [],
          humanGate: null,
        };
      },
      tap: async (opts: { targetText?: string; x?: number; y?: number }) => {
        if (opts.x === 0.89 && opts.y === 0.105) editing = true;
        if (editing && opts.x === 0.88 && queryText) editing = false;
        if (opts.targetText && isForbiddenWriteActionText(opts.targetText).blocked) {
          return { ok: false, blockedBySafety: true, reason: "confirm_action" as const };
        }
        return { ok: true };
      },
      tapByText: async () => ({ ok: true }),
      swipe: async () => ({ ok: true }),
      type: async ({ text }: { text: string }) => {
        if (text === "上海 .NET C#") queryText = text;
        return { ok: true };
      },
      key: async () => ({ ok: true }),
      close: async () => {},
    };

    const phoneUseService = createPhoneUseService({
      driver: mockDriver,
      readingDelayMs: () => 0,
      sleep: async () => {},
      settleMs: 0,
      launchSettleMs: 0,
      searchSettleMs: 0,
    });

    server = createAgentServer({
      port: 0,
      host: "127.0.0.1",
      allowedOrigins: ["http://127.0.0.1:5173"],
      authToken: token,
      checkpointer: new MemorySaver() as never,
      runsDirectory: tmpDir,
      pricingSyncEnabled: false,
      phoneUseService,
      hardwareLeaseManager: hardwareLeases,
    });

    await new Promise<void>((resolve) => {
      if (server.listening) resolve();
      else server.once("listening", resolve);
    });
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;

    const idA = await registerTestIdentity(baseUrl, token, "phone-owner-a");
    const idB = await registerTestIdentity(baseUrl, token, "phone-owner-b");
    ownerAHeaders = {
      ...idA.headers,
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    };
    ownerBHeaders = {
      ...idB.headers,
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    };
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("persists only explicitly confirmed search preferences for the signed-in account", async () => {
    const url = baseUrl + "/api/v1/agent/phone-use/search-preference";
    const change = (headers: Record<string,string>, expectedRevision: number, criteria: unknown) =>
      fetch(url, { method: "POST", headers, body: JSON.stringify({ expectedRevision, criteria }) });
    assert.equal((await fetch(url)).status, 401);
    const first = await change(ownerAHeaders, 0, {city:"上海", minMonthlyCny:25000});
    assert.equal(first.status, 200);
    const saved = await first.json();
    assert.equal(saved.fact.source, "user_confirmation");
    assert.equal((await (await fetch(url, {headers:ownerAHeaders})).json()).fact.minMonthlyCny, 25000);
    assert.equal((await (await fetch(url, {headers:ownerBHeaders})).json()).fact, null);
    assert.equal((await change(ownerAHeaders, 0, null)).status, 409);
    assert.equal((await change(ownerAHeaders, saved.revision, null)).status, 200);
    assert.equal((await (await fetch(url, {headers:ownerAHeaders})).json()).fact, null);
  });

  it("enforces bearer + owner authentication, validates inputs, isolates owner sessions, and serves all 11 phone-use endpoints", async () => {
    // Unauthenticated request rejected with 401
    const unauth = await fetch(`${baseUrl}/api/v1/agent/phone-use/status`);
    assert.equal(unauth.status, 401);

    // 1. GET /status
    const statusRes = await fetch(`${baseUrl}/api/v1/agent/phone-use/status`, {
      headers: ownerAHeaders,
    });
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.ok, true);
    assert.equal(statusJson.activeDeviceType, "ios-continuity");
    assert.equal(statusJson.appleVisionAvailable, true);
    assert.equal(statusJson.opencvVersion, "5.0.0");

    // 2. POST /observe
    const obsRes = await fetch(`${baseUrl}/api/v1/agent/phone-use/observe`, {
      method: "POST",
      headers: ownerAHeaders,
      body: JSON.stringify({ platform: "boss" }),
    });
    assert.equal(obsRes.status, 200);
    const obsJson = await obsRes.json();
    assert.equal(obsJson.ok, true);
    assert.equal(obsJson.cards.length, 4);
    assert.equal(obsJson.cards[0].company, "特斯拉 Tesla");

    // 3. POST /tap (forbidden CTA blocked + valid tap succeeds + missing x/targetText -> 400)
    const blockedTapRes = await fetch(`${baseUrl}/api/v1/agent/phone-use/tap`, {
      method: "POST",
      headers: ownerAHeaders,
      body: JSON.stringify({ targetText: "立即沟通" }),
    });
    assert.equal(blockedTapRes.status, 200);
    assert.deepEqual(await blockedTapRes.json(), {
      ok: false,
      blockedBySafety: true,
      reason: "confirm_action",
    });

    const badTapRes = await fetch(`${baseUrl}/api/v1/agent/phone-use/tap`, {
      method: "POST",
      headers: ownerAHeaders,
      body: JSON.stringify({ index: 0 }),
    });
    assert.equal(badTapRes.status, 400);

    const okTapRes = await fetch(`${baseUrl}/api/v1/agent/phone-use/tap`, {
      method: "POST",
      headers: ownerAHeaders,
      body: JSON.stringify({ x: 0.4, y: 0.25 }),
    });
    assert.equal(okTapRes.status, 200);
    assert.equal((await okTapRes.json()).ok, true);

    // 4. POST /swipe, /type, /key
    const swipeRes = await fetch(`${baseUrl}/api/v1/agent/phone-use/swipe`, {
      method: "POST",
      headers: ownerAHeaders,
      body: JSON.stringify({ from: [0.5, 0.75], to: [0.5, 0.28], durationMs: 320 }),
    });
    assert.equal(swipeRes.status, 200);

    const typeRes = await fetch(`${baseUrl}/api/v1/agent/phone-use/type`, {
      method: "POST",
      headers: ownerAHeaders,
      body: JSON.stringify({ text: "机器人算法", submit: true }),
    });
    assert.equal(typeRes.status, 200);

    const keyRes = await fetch(`${baseUrl}/api/v1/agent/phone-use/key`, {
      method: "POST",
      headers: ownerAHeaders,
      body: JSON.stringify({ key: "back" }),
    });
    assert.equal(keyRes.status, 200);

    // 5. Collect lifecycle + strict Owner A vs Owner B isolation
    const startRes = await fetch(`${baseUrl}/api/v1/agent/phone-use/collect/start`, {
      method: "POST",
      headers: ownerAHeaders,
      body: JSON.stringify({ platform: "boss", maxJobs: 10, autoRun: false }),
    });
    assert.equal(startRes.status, 200);
    const { session: startedSession } = await startRes.json();
    assert.equal(startedSession.status, "running");

    const observerUrl = `${baseUrl}/api/v1/agent/phone-use/collect/ag-ui?sessionId=${startedSession.sessionId}`;
    assert.equal((await fetch(observerUrl, { headers: ownerBHeaders })).status, 404);
    const observer = await fetch(observerUrl, { headers: ownerAHeaders, signal: AbortSignal.timeout(12_000) });
    assert.match(observer.headers.get("content-type") ?? "", /^text\/event-stream/);
    const readObservation = observer.text();
    void readObservation.catch(() => {});

    // Owner B cannot see or step Owner A's session!
    const ownerBStatusRes = await fetch(`${baseUrl}/api/v1/agent/phone-use/collect/status`, {
      headers: ownerBHeaders,
    });
    assert.equal((await ownerBStatusRes.json()).session, null);

    const ownerBStealStep = await fetch(`${baseUrl}/api/v1/agent/phone-use/collect/step`, {
      method: "POST",
      headers: ownerBHeaders,
      body: JSON.stringify({ sessionId: startedSession.sessionId }),
    });
    assert.equal(ownerBStealStep.status, 404);

    // Owner A steps, checks status, resumes, and stops cleanly
    const stepRes = await fetch(`${baseUrl}/api/v1/agent/phone-use/collect/step`, {
      method: "POST",
      headers: ownerAHeaders,
      body: JSON.stringify({ sessionId: startedSession.sessionId }),
    });
    assert.equal(stepRes.status, 200);
    const stepped = (await stepRes.json()).session;
    assert.equal(stepped.jobs.length, 4);
    const review = (headers: Record<string, string>, action: string, jobId: string) => fetch(
      `${baseUrl}/api/v1/agent/phone-use/collect/review`,
      { method: "POST", headers, body: JSON.stringify({ sessionId: startedSession.sessionId, action, jobId }) },
    );
    const jobId = stepped.jobs[1].id;
    const selection = (headers: Record<string, string>, expectedVersion: number, jobIds: string[]) => fetch(
      `${baseUrl}/api/v1/agent/phone-use/collect/import-selection`,
      { method: "POST", headers, body: JSON.stringify({ sessionId: startedSession.sessionId, expectedVersion, jobIds }) },
    );
    assert.equal((await selection(ownerBHeaders, 1, [jobId])).status, 404);
    const accepted = await selection(ownerAHeaders, 1, [jobId]);
    assert.equal(accepted.status, 200);
    const selected = await accepted.json();
    assert.deepEqual(selected.jobs, [stepped.jobs[1]]);
    assert.equal(selected.criteriaVersion, 1);
    assert.match(selected.commandId, /^[0-9a-f]{64}$/);
    assert.equal((await (await selection(ownerAHeaders, 1, [jobId])).json()).commandId, selected.commandId);
    assert.equal((await review(ownerBHeaders, "exclude", jobId)).status, 404);
    assert.equal((await review(ownerAHeaders, "accept", jobId)).status, 400);
    assert.equal((await review(ownerAHeaders, "exclude", "missing")).status, 404);
    for (let i = 0; i < 2; i++) {
      const excluded = (await (await review(ownerAHeaders, "exclude", jobId)).json()).session;
      assert.equal(excluded.jobs.length, 3);
      assert.deepEqual(excluded.reviewedJobs[1].review, { ...stepped.jobs[1].review, status: "excluded", userExcluded: true });
    }
    const restored = (await (await review(ownerAHeaders, "restore", jobId)).json()).session;
    assert.deepEqual(restored.jobs, stepped.jobs);


    const revise = (headers: Record<string, string>, expectedVersion: number, minMonthlyCny: number | null) =>
      fetch(`${baseUrl}/api/v1/agent/phone-use/collect/criteria`, {
        method: "POST", headers, body: JSON.stringify({ sessionId: startedSession.sessionId, expectedVersion, minMonthlyCny }),
      });
    assert.equal(startedSession.criteriaVersion, 1);
    assert.equal((await revise(ownerBHeaders, 1, 25000)).status, 404);
    assert.equal((await revise(ownerAHeaders, 1, -1)).status, 400);
    const raised = await revise(ownerAHeaders, 1, 25000);
    assert.equal(raised.status, 200);
    const revised = (await raised.json()).session;
    assert.equal(revised.criteriaVersion, 2);
    assert.equal(revised.minMonthlyCny, 25000);
    assert.equal((await selection(ownerAHeaders, 1, [jobId])).status, 409);
    const salaryExcluded = await selection(ownerAHeaders, 2, [stepped.jobs[0].id]);
    assert.equal(salaryExcluded.status, 409);
    assert.equal((await salaryExcluded.json()).error, "collect_job_not_matched");
    assert.deepEqual(revised.jobs.map((job: { salaryText: string }) => job.salaryText), ["30-60K·18薪", "30-60K·16薪"]);
    const stale = await revise(ownerAHeaders, 1, null);
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).error, "criteria_version_conflict");
    assert.equal((await review(ownerAHeaders, "exclude", jobId)).status, 200);
    const excludedSelection = await selection(ownerAHeaders, 2, [jobId]);
    assert.equal(excludedSelection.status, 409);
    assert.equal((await excludedSelection.json()).error, "collect_job_not_matched");
    const cleared = await revise(ownerAHeaders, 2, null);
    assert.equal(cleared.status, 200);
    const current = (await cleared.json()).session;
    assert.equal(current.jobs.length, 3);
    assert.equal(current.reviewedJobs.find((job: { id: string }) => job.id === jobId).review.userExcluded, true);
    assert.equal((await (await review(ownerAHeaders, "restore", jobId)).json()).session.jobs.length, 4);

    const pollRes = await fetch(
      `${baseUrl}/api/v1/agent/phone-use/collect/status?sessionId=${encodeURIComponent(startedSession.sessionId)}`,
      { headers: ownerAHeaders },
    );
    assert.equal(pollRes.status, 200);
    assert.equal((await pollRes.json()).session.jobs.length, 4);

    const resumeRes = await fetch(`${baseUrl}/api/v1/agent/phone-use/collect/resume`, {
      method: "POST",
      headers: ownerAHeaders,
      body: JSON.stringify({}),
    });
    assert.equal(resumeRes.status, 200);

    const stopRes = await fetch(`${baseUrl}/api/v1/agent/phone-use/collect/stop`, {
      method: "POST",
      headers: ownerAHeaders,
      body: JSON.stringify({}),
    });
    assert.equal(stopRes.status, 200);
    assert.equal((await stopRes.json()).session.status, "stopped");
    const observed = await readObservation;
    const events = observed.trim().split("\n\n").map(frame => JSON.parse(frame.slice("data: ".length)));
    assert.equal(events[0].threadId, startedSession.sessionId);
    assert.equal(events[1].snapshot.status, "running");
    assert.deepEqual(events.at(-1).result.phoneCollection, { scanned: 4, matched: 4, reviewable: 4 });
    assert.equal(events.at(-1).outcome.interrupts[0].reason, "awaiting_review");
    assert.ok(events.some(event => event.type === "STATE_DELTA" && event.delta[0].value.action === "review"));
    assert.ok(!observed.includes(stepped.jobs[0].title));

    // 6. Phase 21 expanded /key + /apps/discover, /apps/launch, /apps/search + auth & Zod validation
    const unauthDiscover = await fetch(`${baseUrl}/api/v1/agent/phone-use/apps/discover`, {
      method: "POST",
      body: JSON.stringify({}),
    });
    assert.equal(unauthDiscover.status, 401);

    const spotlightKeyRes = await fetch(`${baseUrl}/api/v1/agent/phone-use/key`, {
      method: "POST",
      headers: ownerAHeaders,
      body: JSON.stringify({ key: "spotlight" }),
    });
    assert.equal(spotlightKeyRes.status, 200);
    assert.equal((await spotlightKeyRes.json()).ok, true);

    const clearKeyRes = await fetch(`${baseUrl}/api/v1/agent/phone-use/key`, {
      method: "POST",
      headers: ownerAHeaders,
      body: JSON.stringify({ key: "clear" }),
    });
    assert.equal(clearKeyRes.status, 200);

    const escapeKeyRes = await fetch(`${baseUrl}/api/v1/agent/phone-use/key`, {
      method: "POST",
      headers: ownerAHeaders,
      body: JSON.stringify({ key: "escape" }),
    });
    assert.equal(escapeKeyRes.status, 200);

    const discoverRes = await fetch(`${baseUrl}/api/v1/agent/phone-use/apps/discover`, {
      method: "POST",
      headers: ownerAHeaders,
      body: JSON.stringify({ strategy: "fast" }),
    });
    assert.equal(discoverRes.status, 200);
    const discoverJson = await discoverRes.json();
    assert.equal(discoverJson.ok, true);
    assert.equal(discoverJson.strategy, "fast");
    assert.equal(discoverJson.activePlatform, "boss");
    assert.equal(discoverJson.screenState, "target_app_job_list");
    assert.ok(Array.isArray(discoverJson.apps));
    assert.equal(discoverJson.apps.find((a: { platform: string }) => a.platform === "boss")?.installState, "installed");

    // Empty body allowed for /apps/discover
    const discoverEmptyRes = await fetch(`${baseUrl}/api/v1/agent/phone-use/apps/discover`, {
      method: "POST",
      headers: ownerAHeaders,
      body: JSON.stringify({}),
    });
    assert.equal(discoverEmptyRes.status, 200);

    // Invalid strategy rejected with 400
    const badDiscoverRes = await fetch(`${baseUrl}/api/v1/agent/phone-use/apps/discover`, {
      method: "POST",
      headers: ownerAHeaders,
      body: JSON.stringify({ strategy: "invalid_mode" }),
    });
    assert.equal(badDiscoverRes.status, 400);

    // /apps/launch (BOSS is already foreground on mockDriver)
    const launchRes = await fetch(`${baseUrl}/api/v1/agent/phone-use/apps/launch`, {
      method: "POST",
      headers: ownerAHeaders,
      body: JSON.stringify({ platform: "boss" }),
    });
    assert.equal(launchRes.status, 200);
    const launchJson = await launchRes.json();
    assert.equal(launchJson.ok, true);
    assert.equal(launchJson.launched, true);
    assert.equal(launchJson.alreadyForeground, true);
    assert.equal(launchJson.platformName, "BOSS直聘");

    const badLaunchRes = await fetch(`${baseUrl}/api/v1/agent/phone-use/apps/launch`, {
      method: "POST",
      headers: ownerAHeaders,
      body: JSON.stringify({ platform: "unknown_app" }),
    });
    assert.equal(badLaunchRes.status, 400);

    // /apps/search + Zod empty keyword rejection
    const badSearchRes = await fetch(`${baseUrl}/api/v1/agent/phone-use/apps/search`, {
      method: "POST",
      headers: ownerAHeaders,
      body: JSON.stringify({ platform: "boss", keyword: "   " }),
    });
    assert.equal(badSearchRes.status, 400);

    const searchRes = await fetch(`${baseUrl}/api/v1/agent/phone-use/apps/search`, {
      method: "POST",
      headers: ownerAHeaders,
      body: JSON.stringify({ platform: "boss", keyword: ".NET C#", city: "上海" }),
    });
    assert.equal(searchRes.status, 200);
    const searchJson = await searchRes.json();
    assert.equal(searchJson.ok, true);
    assert.equal(searchJson.platform, "boss");
    assert.equal(searchJson.keyword, ".NET C#");
    assert.equal(searchJson.city, "上海");
    assert.equal(searchJson.cards.length, 4);

    // /collect/start accepts keyword, city, autoNavigate
    const autoStartRes = await fetch(`${baseUrl}/api/v1/agent/phone-use/collect/start`, {
      method: "POST",
      headers: ownerAHeaders,
      body: JSON.stringify({
        platform: "boss",
        keyword: "机器人算法",
        city: "上海",
        autoNavigate: true,
        maxJobs: 4,
        autoRun: false,
      }),
    });
    assert.equal(autoStartRes.status, 200);
    const autoStartJson = await autoStartRes.json();
    assert.equal(autoStartJson.session.keyword, "机器人算法");
    assert.equal(autoStartJson.session.city, "上海");
    assert.equal(autoStartJson.session.autoNavigate, true);
    assert.equal(autoStartJson.session.phase, "launching_app");
    assert.ok(Array.isArray(autoStartJson.session.trace) && autoStartJson.session.trace.length >= 1);
    await fetch(`${baseUrl}/api/v1/agent/phone-use/collect/stop`, { method: "POST", headers: ownerAHeaders });
  });

  it("retains a background collection lease and releases only that hold on stop", async () => {
    const current = hardwareLeases.snapshot()!;
    const mirrorLease = await hardwareLeases.acquire({
      ownerId: current.ownerId, sessionDigest: current.sessionDigest, channel: "device-mirror", pinHold: true,
    });
    let releaseObservation!: () => void;
    observationGate = new Promise<void>((resolve) => { releaseObservation = resolve; });
    try {
      const start = await fetch(`${baseUrl}/api/v1/agent/phone-use/collect/start`, {
        method: "POST", headers: ownerAHeaders,
        body: JSON.stringify({ platform: "boss", autoRun: true, autoNavigate: false }),
      });
      assert.equal(start.status, 200);
      const { session } = await start.json();
      assert.equal(hardwareLeases.snapshot()?.activeHolds, 2);
      const status = await fetch(`${baseUrl}/api/v1/agent/phone-use/collect/status`, { headers: ownerAHeaders });
      assert.equal((await status.json()).session.sessionId, session.sessionId);

      const stop = fetch(`${baseUrl}/api/v1/agent/phone-use/collect/stop`, {
        method: "POST", headers: ownerAHeaders, body: JSON.stringify({ sessionId: session.sessionId }),
      });
      releaseObservation();
      assert.equal((await (await stop).json()).session.status, "stopped");
      assert.equal(hardwareLeases.snapshot()?.leaseId, mirrorLease.leaseId);
      assert.equal(hardwareLeases.snapshot()?.activeHolds, 1);
    } finally {
      releaseObservation();
      observationGate = undefined;
      hardwareLeases.releaseHold(mirrorLease.ownerId, mirrorLease.leaseId);
    }
  });
});

describe("Phase 21 Autonomy: Screen-State Classifier, Multi-OS Discovery, Launcher, Search & End-to-End Autonomous Collector", () => {
  it("classifies home_screen, benign_popup, wrong_tab, search_input, job_list, job_detail, spotlight, and human_gate accurately", () => {
    // 1. Home screen with LinkedIn + BOSS直聘 icons
    const homeBlocks: PhoneOcrBlock[] = [
      makeBlock(1, "17:22", [0.06, 0.02, 0.16, 0.045]),
      makeBlock(2, "微信", [0.06, 0.22, 0.2, 0.25]),
      makeBlock(3, "BOSS直聘", [0.28, 0.22, 0.46, 0.25]),
      makeBlock(4, "LinkedIn", [0.54, 0.22, 0.72, 0.25]),
      makeBlock(5, "支付宝", [0.78, 0.22, 0.94, 0.25]),
      makeBlock(6, "高德地图", [0.06, 0.36, 0.22, 0.39]),
      makeBlock(7, "美团", [0.3, 0.36, 0.44, 0.39]),
      makeBlock(8, "搜索", [0.42, 0.81, 0.58, 0.84]),
    ];
    const homeCls = classifyScreenState(homeBlocks, "boss");
    assert.equal(homeCls.state, "home_screen");
    assert.equal(homeCls.detectedPlatform, null);
    assert.equal(homeCls.visibleAppIcons.length, 2);
    const bossIcon = homeCls.visibleAppIcons.find((i) => i.platform === "boss");
    assert.ok(bossIcon);
    assert.equal(bossIcon!.matchedLabel, "BOSS直聘");
    assert.ok(bossIcon!.iconCenter[1] < bossIcon!.labelCenter[1], "icon tap center must sit above label");

    // 2a. Benign splash popup ("跳过 3s" in top-right)
    const splashBlocks: PhoneOcrBlock[] = [
      makeBlock(1, "跳过 3s", [0.76, 0.08, 0.92, 0.12]),
      makeBlock(2, "秋季校招专场广告", [0.2, 0.45, 0.8, 0.52]),
    ];
    const splashCls = classifyScreenState(splashBlocks, "boss");
    assert.equal(splashCls.state, "benign_popup");
    assert.equal(splashCls.dismissTarget?.text, "跳过 3s");

    // 2b. Benign update modal ("稍后再说" with "发现新版本")
    const updateBlocks: PhoneOcrBlock[] = [
      makeBlock(1, "发现新版本 v12.5", [0.25, 0.38, 0.75, 0.43]),
      makeBlock(2, "立即更新", [0.55, 0.58, 0.85, 0.63]),
      makeBlock(3, "稍后再说", [0.15, 0.58, 0.45, 0.63]),
    ];
    const updateCls = classifyScreenState(updateBlocks, "boss");
    assert.equal(updateCls.state, "benign_popup");
    assert.equal(updateCls.dismissTarget?.text, "稍后再说");

    // 3. Wrong tab: BOSS 消息 tab with bottom 职位 tab visible
    const wrongTabBlocks: PhoneOcrBlock[] = [
      makeBlock(1, "消息", [0.06, 0.08, 0.2, 0.11]),
      makeBlock(2, "全部", [0.06, 0.14, 0.18, 0.17]),
      makeBlock(3, "新招呼", [0.22, 0.14, 0.38, 0.17]),
      makeBlock(4, "未读", [0.42, 0.14, 0.54, 0.17]),
      makeBlock(5, "职位", [0.08, 0.93, 0.2, 0.97]),
      makeBlock(6, "有了", [0.3, 0.93, 0.42, 0.97]),
      makeBlock(7, "消息", [0.55, 0.93, 0.68, 0.97]),
      makeBlock(8, "我的", [0.78, 0.93, 0.9, 0.97]),
    ];
    const wrongTabCls = classifyScreenState(wrongTabBlocks, "boss", 0);
    assert.equal(wrongTabCls.state, "target_app_wrong_tab");
    assert.equal(wrongTabCls.detectedPlatform, "boss");
    assert.equal(wrongTabCls.jobTabTarget?.text, "职位");

    // 4. Search input screen
    const searchInputBlocks: PhoneOcrBlock[] = [
      makeBlock(1, "BOSS直聘", [0.06, 0.04, 0.24, 0.065]),
      makeBlock(2, ".NET C#", [0.14, 0.08, 0.68, 0.115]),
      makeBlock(3, "搜索", [0.8, 0.08, 0.94, 0.115]),
      makeBlock(4, "历史搜索", [0.06, 0.18, 0.28, 0.21]),
      makeBlock(5, "热门搜索", [0.06, 0.32, 0.28, 0.35]),
    ];
    const searchInputCls = classifyScreenState(searchInputBlocks, "boss", 0);
    assert.equal(searchInputCls.state, "target_app_search_input");
    assert.equal(searchInputCls.submitSearchTarget?.text, "搜索");

    // 5. Job list (real BOSS screenshot fixture)
    const jobListCls = classifyScreenState(REAL_BOSS_SCREENSHOT_BLOCKS, "boss", 4);
    assert.equal(jobListCls.state, "target_app_job_list");
    assert.equal(jobListCls.detectedPlatform, "boss");
    assert.deepEqual(jobListCls.searchBarTarget?.center, [0.89, 0.105]);

    // 6. Job detail screen
    const detailBlocks: PhoneOcrBlock[] = [
      makeBlock(1, "BOSS直聘", [0.4, 0.06, 0.62, 0.09]),
      makeBlock(2, "职位描述", [0.05, 0.18, 0.3, 0.21]),
      makeBlock(3, "负责工业软件上位机 C#/.NET 开发", [0.05, 0.23, 0.9, 0.28]),
      makeBlock(4, "立即沟通", [0.35, 0.91, 0.92, 0.96]),
    ];
    const detailCls = classifyScreenState(detailBlocks, "boss", 0);
    assert.equal(detailCls.state, "target_app_job_detail");

    const consent = [
      makeBlock(1, "欢迎使用智联招聘", [.2, .18, .7, .22]),
      makeBlock(2, "登录 / 注册", [.24, .23, .72, .27]),
      makeBlock(3, "同意用户协议和隐私政策", [.1, .37, .9, .41]),
      makeBlock(4, "登录", [.46, .49, .56, .52]),
    ];
    const held = classifyScreenState(consent, "zhaopin", 0);
    assert.equal(held.state, "human_gate");
    assert.equal(held.humanGate?.reason, "login");
    assert.equal(detectHumanGateFromBlocks([makeBlock(1, "登录注册模块开发工程师", [.2, .2, .7, .24])]), null);
    assert.equal(detectHumanGateFromBlocks([consent[0]!, consent[2]!]), null);

    // 7. Human gate ALWAYS beats benign popup ("稍后再说" on a login modal must stay human_gate!)
    const loginModalBlocks: PhoneOcrBlock[] = [
      makeBlock(1, "手机号登录", [0.25, 0.32, 0.75, 0.37]),
      makeBlock(2, "稍后再说", [0.25, 0.62, 0.75, 0.67]),
    ];
    const loginCls = classifyScreenState(loginModalBlocks, "boss");
    assert.equal(loginCls.state, "human_gate");
    assert.equal(loginCls.humanGate?.reason, "login");
  });

  it("recognizes a scrolled BOSS job detail even when short OCR tokens resemble the iPhone icon grid", async () => {
    // Replays the layout of the reported screenshot with representative labels.
    const detail = [
      makeBlock(1, "BOSS 直聘", [0.406, 0.014, 0.590, 0.036]),
      makeBlock(2, "C#", [0.115, 0.063, 0.165, 0.091]),
      makeBlock(3, "股票", [0.054, 0.105, 0.137, 0.125]),
      makeBlock(4, "职位详情", [0.050, 0.182, 0.248, 0.207]),
      makeBlock(5, "主要职责：", [0.054, 0.230, 0.237, 0.250]),
      makeBlock(6, "C#、C++、WPF", [0.598, 0.334, 0.915, 0.353]),
      makeBlock(7, "负责用户界面开发", [0.11, 0.420, 0.45, 0.442]),
      makeBlock(8, "EFEM", [0.742, 0.490, 0.895, 0.512]),
      makeBlock(9, "和 WCF", [0.053, 0.602, 0.205, 0.624]),
      makeBlock(10, "立即沟通", [0.414, 0.908, 0.590, 0.930]),
    ];
    const detailState = classifyScreenState(detail, "boss", 0);
    assert.equal(detailState.state, "target_app_job_detail");
    assert.equal(detailState.detectedPlatform, "boss");
    assert.equal(classifyScreenState(detail, "liepin", 0).state, "other_app");
    assert.equal(classifyScreenState(detail.slice(1), "boss", 0).detectedPlatform, null);
    assert.equal(classifyScreenState(detail.slice(1), "boss", 0).state, "other_app");
    assert.equal(classifyScreenState([
      ...detail, makeBlock(11, "请拖动下方滑块完成拼图", [0.28, 0.50, 0.82, 0.55]),
    ], "boss", 0).state, "human_gate");

    const home = [
      makeBlock(20, "设置", [0.11, 0.22, 0.21, 0.25]),
      makeBlock(21, "地图", [0.35, 0.22, 0.45, 0.25]),
      makeBlock(22, "照片", [0.60, 0.22, 0.70, 0.25]),
      makeBlock(23, "BOSS直聘", [0.10, 0.35, 0.24, 0.38]),
    ];
    assert.equal(classifyScreenState(home, "boss", 0).state, "home_screen");
    const searchInput = [
      makeBlock(30, "BOSS直聘", [0.06, 0.04, 0.24, 0.065]),
      makeBlock(31, "历史搜索", [0.06, 0.18, 0.28, 0.21]),
      makeBlock(32, "搜索", [0.82, 0.08, 0.94, 0.115]),
      makeBlock(33, "搜索职位", [0.12, 0.08, 0.64, 0.11]),
    ];
    const searchResult = searchResultsFor(".NET 全栈工程师");
    const baseCard = parsePhoneJobCards("boss", undefined, REAL_BOSS_SCREENSHOT_BLOCKS, SAMPLE_SHA256, "2026-12-09T07:57:00.000Z")[0]!;
    const card = { ...baseCard, title: ".NET 全栈工程师", cardText: ".NET 全栈工程师", locationText: "上海" };
    let stage: string = "home";
    let staleLaunchFrame = false;
    let missedHeaderFrames = 0;
    const actions: string[] = [];
    const driver: PhoneDriver = {
      getStatus: async () => ({
        ok: true, platform: "darwin", activeDeviceType: "ios-continuity",
        appleVisionAvailable: true, opencvAvailable: true, ready: true,
        permissions: { screenRecording: "granted", accessibility: "granted" }, iosWindowFound: true, androidDevices: [],
      }),
      observe: async () => {
        const detailFrame = stage === "detail" && missedHeaderFrames > 0 ? detail.slice(1) : detail;
        if (stage === "detail" && missedHeaderFrames > 0) missedHeaderFrames -= 1;
        const blocks = staleLaunchFrame || stage === "home" ? home
          : stage === "detail" ? detailFrame : stage === "search" ? searchInput
          : stage === "list" ? REAL_BOSS_SCREENSHOT_BLOCKS : searchResult;
        staleLaunchFrame = false;
        return {
          ok: true, deviceType: "ios-continuity", elapsedMs: 1, width: 556, height: 1200,
          sha256: SAMPLE_SHA256, blocks, cards: stage === "results" ? [card] : [],
          ocrEngine: "apple-vision", humanGate: null,
        };
      },
      snapshotOnly: async () => ({ ok: false }),
      tap: async ({ x, y }) => {
        assert.ok(y !== undefined && y < 0.82);
        if (stage === "home") {
          actions.push("launch");
          stage = "detail";
          staleLaunchFrame = true;
        } else if (stage === "detail") {
          assert.ok(x !== undefined && x < 0.18 && y < 0.13);
          actions.push("back-chevron");
          stage = "list";
        } else if (stage === "list") {
          actions.push("open-search");
          stage = "search";
        } else if (stage === "search") {
          assert.equal(searchInput[3]?.text, ".NET 全栈工程师");
          actions.push("submit-target");
          stage = "results";
        }
        return { ok: true };
      },
      key: async ({ key }) => { actions.push(key); return { ok: true }; },
      type: async ({ text }) => {
        assert.equal(text, ".NET 全栈工程师");
        actions.push("type-target");
        searchInput[3]!.text = text;
        return { ok: true };
      },
      tapByText: async () => ({ ok: false }),
      swipe: async () => ({ ok: false }),
      close: async () => {},
    };
    const navigator = createPhoneNavigator({ driver, settleMs: 0, searchSettleMs: 0, launchSettleMs: 0 });
    const collector = createPhoneJobCollector({ driver, navigator, detailSettleDelayMs: 0 });
    try {
      const { session } = await collector.startCollection("detail-recovery", {
        platform: "boss", keyword: ".NET 全栈工程师", maxJobs: 1, autoNavigate: true,
      });
      const { session: completed } = await collector.stepCollection("detail-recovery", session.sessionId);
      assert.equal(completed.status, "completed");
      assert.deepEqual(completed.jobs.map((item) => item.title), [".NET 全栈工程师"]);
      assert.deepEqual(actions, ["launch", "back", "back-chevron", "open-search", "clear", "type-target", "submit-target"]);
      assert.ok(completed.trace.some((item) => item.action === "launch_verified" && item.detail.includes("target_app_job_detail")));

      stage = "detail";
      actions.length = 0;
      missedHeaderFrames = 20;
      const unverified = await navigator.launchApp({ platform: "boss" });
      assert.equal(unverified.error, "launch_verification_failed");
      assert.equal(unverified.launched, false);
      assert.deepEqual(actions, []);

      missedHeaderFrames = 1;
      const recovered = await navigator.launchApp({ platform: "boss" });
      assert.equal(recovered.ok, true);
      assert.equal(recovered.screenState, "target_app_job_detail");
      assert.deepEqual(actions, []);
    } finally {
      await collector.close();
    }
  });

  it("discovers and launches Android recruitment apps via adb pm list packages, dumpsys, and monkey", async () => {
    const adbCalls: string[][] = [];
    let inventoryReads = 0;
    const mockAndroidMirror: DeviceMirrorService = {
      getStatus: async () => {
        inventoryReads++;
        return createMockMirrorStatus({
          iphoneMirroringWindowFound: false,
          iphoneMirroringRunning: false,
          android: {
            adbInstalled: true,
            scrcpyInstalled: true,
            scrcpyVersion: "3.1",
            scrcpyServerPath: "/mock/scrcpy-server",
            devices: [{ serial: "emulator-5554", state: "device", model: "Pixel_8", transport: "usb" }],
          },
        });
      },
      launch: async (target) => ({ ok: true, launched: target, status: createMockMirrorStatus() }),
      openPrivacy: async (pane) => ({ ok: true, pane }),
      hideNativeWindow: async () => ({ ok: true }),
      showNativeWindow: async () => ({ ok: true }),
      connectAndroid: async () => ({ ok: true, output: "", status: createMockMirrorStatus() }),
      startStreamSession: async () => ({ close() {} }),
    };

    const minimalPng = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0x04, 0x38, 0x00, 0x00, 0x09, 0x60,
    ]);

    let currentAndroidFgPkg = "com.hpbr.bosszhipin";
    const driver = createPhoneDriver({
      deviceMirrorService: mockAndroidMirror,
      visionBridge: createVisionBridge({
        platform: "darwin",
        existsSync: () => false,
        ensureHelperBinary: async () => ({ binaryPath: null }),
        execFile: async () => ({ code: 1, stdout: "", stderr: "" }),
      }),
      execAdbBinary: async (_adbPath, args) => {
        adbCalls.push([...args]);
        const joined = args.join(" ");
        if (joined.includes("pm list packages")) {
          return {
            code: 0,
            stdout: Buffer.from(
              "package:com.hpbr.bosszhipin\npackage:com.linkedin.android\npackage:com.android.settings\n",
            ),
            stderr: "",
          };
        }
        if (joined.includes("dumpsys activity activities")) {
          return {
            code: 0,
            stdout: Buffer.from(
              `  topResumedActivity=ActivityRecord{abc u0 ${currentAndroidFgPkg}/.MainActivity t42}\n`,
            ),
            stderr: "",
          };
        }
        if (joined.includes("monkey -p")) {
          const pkgIdx = args.indexOf("-p");
          if (pkgIdx >= 0 && args[pkgIdx + 1]) {
            currentAndroidFgPkg = args[pkgIdx + 1]!;
          }
          return { code: 0, stdout: Buffer.from("Events injected: 1\n"), stderr: "" };
        }
        if (joined.includes("screencap -p")) {
          return { code: 0, stdout: minimalPng, stderr: "" };
        }
        if (joined.includes("uiautomator dump")) {
          if (currentAndroidFgPkg === "com.linkedin.android") {
            return {
              code: 0,
              stdout: Buffer.from(
                '<hierarchy><node text="LinkedIn" bounds="[80,100][360,180]" /><node text="Home" bounds="[60,2200][200,2350]" /><node text="My Network" bounds="[240,2200][480,2350]" /><node text="Jobs" bounds="[560,2200][720,2350]" /><node text="Notifications" bounds="[760,2200][1020,2350]" /></hierarchy>',
              ),
              stderr: "",
            };
          }
          return {
            code: 0,
            stdout: Buffer.from(
              '<hierarchy><node text="职位" bounds="[80,2200][220,2350]" /><node text="有了" bounds="[300,2200][440,2350]" /><node text="消息" bounds="[560,2200][700,2350]" /><node text="我的" bounds="[820,2200][960,2350]" /></hierarchy>',
            ),
            stderr: "",
          };
        }
        return { code: 0, stdout: Buffer.alloc(0), stderr: "" };
      },
    });

    const navigator = createPhoneNavigator({
      driver,
      sleep: async () => {},
      settleMs: 0,
      launchSettleMs: 0,
      searchSettleMs: 0,
    });

    // Discover via adb pm + dumpsys
    const disc = await navigator.discoverApps({ strategy: "auto" });
    assert.equal(disc.ok, true);
    assert.equal(disc.deviceType, "android-scrcpy");
    assert.equal(disc.activePlatform, "boss");
    assert.equal(disc.apps.find((a) => a.platform === "boss")?.installState, "installed");
    assert.equal(disc.apps.find((a) => a.platform === "boss")?.active, true);
    assert.equal(disc.apps.find((a) => a.platform === "boss")?.discoveryMethod, "adb-pm");
    assert.equal(disc.apps.find((a) => a.platform === "linkedin")?.installState, "installed");
    assert.equal(disc.apps.find((a) => a.platform === "zhaopin")?.installState, "not_installed");

    assert.equal(inventoryReads, 1, "package, foreground and screenshot commands share the selected Android serial");
    assert.ok(adbCalls.every(args => args[0] === "-s" && args[1] === "emulator-5554"));

    // Discovery cache surfaced in driver.getStatus()
    const status = await driver.getStatus();
    assert.equal(status.activePlatform, "boss");
    assert.equal(status.discoveredApps?.length, 5);
    assert.ok(status.lastDiscoveryAt);

    // Launch uninstalled zhaopin -> clean app_not_installed error
    const missingLaunch = await navigator.launchApp({ platform: "zhaopin" });
    assert.equal(missingLaunch.ok, false);
    assert.equal(missingLaunch.installed, false);
    assert.equal(missingLaunch.error, "app_not_installed");

    // Launch installed LinkedIn -> invokes monkey -p com.linkedin.android
    const linkedinLaunch = await navigator.launchApp({ platform: "linkedin" });
    assert.equal(linkedinLaunch.ok, true);
    assert.equal(linkedinLaunch.launched, true);
    assert.ok(
      adbCalls.some((c) => c.includes("monkey") && c.includes("com.linkedin.android")),
      "must launch LinkedIn via adb monkey",
    );

    await driver.close();
  });

  it("distinguishes iOS Spotlight Installed Top Hit vs App Store '获取' Not Installed and supports Home Screen OCR icon discovery", async () => {
    // Pure parseIosSpotlightDiscovery tests
    const installedSpotlightBlocks: PhoneOcrBlock[] = [
      makeBlock(1, "BOSS直聘", [0.15, 0.08, 0.55, 0.11]),
      makeBlock(2, "取消", [0.82, 0.08, 0.94, 0.11]),
      makeBlock(3, "最佳匹配", [0.06, 0.16, 0.28, 0.19]),
      makeBlock(4, "BOSS直聘", [0.22, 0.22, 0.48, 0.255]),
      makeBlock(5, "App Store", [0.06, 0.38, 0.32, 0.41]),
      makeBlock(6, "BOSS直聘-找工作", [0.22, 0.44, 0.6, 0.475]),
      makeBlock(7, "获取", [0.8, 0.44, 0.94, 0.475]),
    ];
    const bossSpot = parseIosSpotlightDiscovery("boss", installedSpotlightBlocks);
    assert.equal(bossSpot.installState, "installed");
    assert.equal(bossSpot.matchedLabel, "BOSS直聘");
    assert.ok(bossSpot.tapCenter && bossSpot.tapCenter[1] < 0.3);

    const notInstalledSpotlightBlocks: PhoneOcrBlock[] = [
      makeBlock(1, "智联招聘", [0.15, 0.08, 0.55, 0.11]),
      makeBlock(2, "取消", [0.82, 0.08, 0.94, 0.11]),
      makeBlock(3, "App Store", [0.06, 0.17, 0.32, 0.2]),
      makeBlock(4, "智联招聘", [0.22, 0.23, 0.48, 0.265]),
      makeBlock(5, "获取", [0.8, 0.23, 0.94, 0.265]),
      makeBlock(6, "在 App Store 中搜索", [0.2, 0.36, 0.72, 0.4]),
    ];
    const zhaopinSpot = parseIosSpotlightDiscovery("zhaopin", notInstalledSpotlightBlocks);
    assert.equal(zhaopinSpot.installState, "not_installed");

    // End-to-end iOS Spotlight + Home Screen discovery via navigator
    let spotlightOpen = false;
    let typedQuery = "";
    const keysSent: string[] = [];
    const emptySpotlightBlocks: PhoneOcrBlock[] = [
      makeBlock(1, "搜索", [0.15, 0.08, 0.55, 0.11]),
      makeBlock(2, "取消", [0.82, 0.08, 0.94, 0.11]),
      makeBlock(3, "Siri 建议", [0.06, 0.16, 0.28, 0.19]),
    ];
    const mockIosDriver: PhoneDriver = {
      getStatus: async () => ({
        ok: true,
        platform: "darwin",
        activeDeviceType: "ios-continuity",
        appleVisionAvailable: true,
        opencvAvailable: true,
        ready: true,
        permissions: { screenRecording: "granted", accessibility: "granted" },
        iosWindowFound: true,
        androidDevices: [],
      }),
      snapshotOnly: async () => ({ ok: true, imagePath: "/tmp/ios.png", sha256: SAMPLE_SHA256 }),
      observe: async () => {
        if (spotlightOpen && typedQuery === "boss") {
          return {
            ok: true,
            deviceType: "ios-continuity",
            elapsedMs: 50,
            width: 588,
            height: 1298,
            sha256: "sha-spotlight-boss",
            ocrEngine: "apple-vision",
            blocks: installedSpotlightBlocks,
            cards: [],
            humanGate: null,
          };
        }
        if (spotlightOpen && typedQuery === "zhilianzhaopin") {
          return {
            ok: true,
            deviceType: "ios-continuity",
            elapsedMs: 50,
            width: 588,
            height: 1298,
            sha256: "sha-spotlight-zhaopin",
            ocrEngine: "apple-vision",
            blocks: notInstalledSpotlightBlocks,
            cards: [],
            humanGate: null,
          };
        }
        if (spotlightOpen) {
          return {
            ok: true,
            deviceType: "ios-continuity",
            elapsedMs: 50,
            width: 588,
            height: 1298,
            sha256: "sha-spotlight-empty",
            ocrEngine: "apple-vision",
            blocks: emptySpotlightBlocks,
            cards: [],
            humanGate: null,
          };
        }
        // Home Screen with LinkedIn visible directly!
        return {
          ok: true,
          deviceType: "ios-continuity",
          elapsedMs: 50,
          width: 588,
          height: 1298,
          sha256: SAMPLE_SHA256,
          ocrEngine: "apple-vision",
          blocks: [
            makeBlock(1, "微信", [0.1, 0.22, 0.22, 0.25]),
            makeBlock(2, "LinkedIn", [0.35, 0.22, 0.52, 0.25]),
            makeBlock(3, "设置", [0.6, 0.22, 0.72, 0.25]),
            makeBlock(4, "相机", [0.82, 0.22, 0.94, 0.25]),
            makeBlock(5, "相册", [0.1, 0.36, 0.22, 0.39]),
            makeBlock(6, "日历", [0.35, 0.36, 0.48, 0.39]),
            makeBlock(7, "搜索", [0.42, 0.82, 0.58, 0.85]),
          ],
          cards: [],
          humanGate: null,
        };
      },
      tap: async (opts) => {
        // Tapping Spotlight "取消" closes Spotlight cleanly
        if (spotlightOpen && typeof opts.x === "number" && opts.x >= 0.78 && typeof opts.y === "number" && opts.y <= 0.15) {
          spotlightOpen = false;
          typedQuery = "";
        }
        return { ok: true };
      },
      tapByText: async () => ({ ok: true }),
      swipe: async () => ({ ok: true }),
      type: async (opts) => {
        if (spotlightOpen) typedQuery = opts.text;
        return { ok: true };
      },
      key: async (opts) => {
        keysSent.push(opts.key);
        if (opts.key === "spotlight") spotlightOpen = true;
        if (opts.key === "escape" || opts.key === "home") {
          spotlightOpen = false;
          typedQuery = "";
        }
        if (opts.key === "clear") typedQuery = "";
        return { ok: true };
      },
      close: async () => {},
    };

    const navigator = createPhoneNavigator({
      driver: mockIosDriver,
      sleep: async () => {},
      settleMs: 0,
      launchSettleMs: 0,
      searchSettleMs: 0,
    });

    const disc = await navigator.discoverApps({
      strategy: "auto",
      platforms: ["linkedin", "boss", "zhaopin"],
    });
    assert.equal(disc.ok, true);
    assert.equal(disc.apps.find((a) => a.platform === "linkedin")?.installState, "installed");
    assert.equal(disc.apps.find((a) => a.platform === "linkedin")?.discoveryMethod, "homescreen-ocr");
    assert.equal(disc.apps.find((a) => a.platform === "boss")?.installState, "installed");
    assert.equal(disc.apps.find((a) => a.platform === "boss")?.discoveryMethod, "ios-spotlight");
    assert.equal(disc.apps.find((a) => a.platform === "zhaopin")?.installState, "not_installed");
    assert.equal(disc.apps.find((a) => a.platform === "zhaopin")?.discoveryMethod, "ios-spotlight");
    assert.ok(keysSent.includes("spotlight"));
    assert.equal(keysSent.at(-1), "home", "Spotlight must be dismissed cleanly via home key");
    assert.equal(spotlightOpen, false, "Spotlight must be closed after discovery");
  });

  it("runs full autonomous collector from Home Screen -> Spotlight launch BOSS -> dismiss splash -> switch tab -> search '.NET 全栈开发工程师' -> keep only matching cards -> HITL CAPTCHA pause & resume", async () => {
    type Stage =
      | "home"
      | "spotlight_empty"
      | "spotlight_boss"
      | "splash"
      | "wrong_tab_msg"
      | "boss_recommend"
      | "search_input"
      | "search_results_page1"
      | "captcha"
      | "search_results_page2";

    let stage: Stage = "home";
    let searchValue = "";
    const events: string[] = [];

    const stageBlocks = (): PhoneOcrBlock[] => {
      switch (stage) {
        case "home":
          return [
            makeBlock(1, "微信", [0.08, 0.22, 0.2, 0.25]),
            makeBlock(2, "支付宝", [0.32, 0.22, 0.48, 0.25]),
            makeBlock(3, "地图", [0.56, 0.22, 0.68, 0.25]),
            makeBlock(4, "设置", [0.8, 0.22, 0.92, 0.25]),
            makeBlock(5, "相册", [0.08, 0.36, 0.2, 0.39]),
            makeBlock(6, "音乐", [0.32, 0.36, 0.44, 0.39]),
            makeBlock(7, "搜索", [0.42, 0.82, 0.58, 0.85]),
          ];
        case "spotlight_empty":
          return [
            makeBlock(1, "搜索", [0.14, 0.08, 0.5, 0.11]),
            makeBlock(2, "取消", [0.82, 0.08, 0.94, 0.11]),
            makeBlock(3, "Siri 建议", [0.06, 0.16, 0.28, 0.19]),
          ];
        case "spotlight_boss":
          return [
            makeBlock(1, "BOSS直聘", [0.14, 0.08, 0.5, 0.11]),
            makeBlock(2, "取消", [0.82, 0.08, 0.94, 0.11]),
            makeBlock(3, "最佳匹配", [0.06, 0.16, 0.26, 0.19]),
            makeBlock(4, "BOSS直聘", [0.22, 0.22, 0.48, 0.255]),
          ];
        case "splash":
          return [
            makeBlock(1, "跳过 3s", [0.76, 0.08, 0.92, 0.12]),
            makeBlock(2, "春季招聘节广告", [0.22, 0.46, 0.78, 0.52]),
          ];
        case "wrong_tab_msg":
          return [
            makeBlock(1, "消息", [0.06, 0.08, 0.2, 0.11]),
            makeBlock(2, "全部", [0.06, 0.14, 0.18, 0.17]),
            makeBlock(3, "新招呼", [0.22, 0.14, 0.38, 0.17]),
            makeBlock(4, "职位", [0.08, 0.93, 0.2, 0.97]),
            makeBlock(5, "有了", [0.3, 0.93, 0.42, 0.97]),
            makeBlock(6, "消息", [0.55, 0.93, 0.68, 0.97]),
            makeBlock(7, "我的", [0.78, 0.93, 0.9, 0.97]),
          ];
        case "boss_recommend":
          return [
            makeBlock(1, "推荐", [0.08, 0.09, 0.18, 0.11]),
            makeBlock(2, "附近", [0.22, 0.09, 0.32, 0.11]),
            makeBlock(3, "最新", [0.36, 0.09, 0.46, 0.11]),
            makeBlock(4, "职位", [0.08, 0.93, 0.2, 0.97]),
            makeBlock(5, "有了", [0.3, 0.93, 0.42, 0.97]),
            makeBlock(6, "消息", [0.55, 0.93, 0.68, 0.97]),
            makeBlock(7, "我的", [0.78, 0.93, 0.9, 0.97]),
          ];
        case "search_input":
          return [
            makeBlock(1, "BOSS直聘", [0.06, 0.04, 0.24, 0.065]),
            makeBlock(2, searchValue || "搜索职位", [0.14, 0.08, 0.64, 0.115]),
            makeBlock(3, "搜索", [0.82, 0.08, 0.94, 0.115]),
            makeBlock(4, "历史搜索", [0.06, 0.18, 0.28, 0.21]),
          ];
        case "search_results_page1":
          return searchResultsFor(".NET 全栈开发工程师");
        case "captcha":
          return [makeBlock(1, "安全验证：请拖动下方滑块完成拼图", [0.1, 0.4, 0.9, 0.5])];
        case "search_results_page2":
          return [
            makeBlock(1, ".NET 全栈开发工程师", [0.05, 0.16, 0.58, 0.195]),
            makeBlock(2, "35-55K·16薪", [0.68, 0.16, 0.94, 0.195]),
            makeBlock(3, "迈瑞医疗 已上市 10000人以上", [0.05, 0.205, 0.7, 0.235]),
            makeBlock(4, "深圳·南山区", [0.7, 0.245, 0.94, 0.27]),
            makeBlock(90, "职位", [0.08, 0.93, 0.2, 0.97]),
            makeBlock(91, "有了", [0.3, 0.93, 0.42, 0.97]),
            makeBlock(92, "消息", [0.55, 0.93, 0.68, 0.97]),
            makeBlock(93, "我的", [0.78, 0.93, 0.9, 0.97]),
          ];
      }
    };

    const autonomousDriver: PhoneDriver = {
      getStatus: async () => ({
        ok: true,
        platform: "darwin",
        activeDeviceType: "ios-continuity",
        appleVisionAvailable: true,
        opencvAvailable: true,
        ready: true,
        permissions: { screenRecording: "granted", accessibility: "granted" },
        iosWindowFound: true,
        androidDevices: [],
      }),
      snapshotOnly: async () => ({ ok: true, imagePath: `/tmp/${stage}.png`, sha256: SAMPLE_SHA256 }),
      observe: async (opts) => {
        events.push(`observe:${stage}`);
        const blocks = stageBlocks();
        const gate = detectHumanGateFromBlocks(blocks);
        const cards =
          !gate && opts?.platform && (stage === "search_results_page1" || stage === "search_results_page2")
            ? parsePhoneJobCards(
                opts.platform as PhonePlatform,
                undefined,
                blocks,
                stage === "search_results_page1" ? SAMPLE_SHA256 : SAMPLE_SHA256_PAGE2,
                "2026-11-29T12:20:00.000Z",
              )
            : [];
        if (stage === "search_results_page1" && cards.length >= 3) {
          cards[1] = { ...cards[1]!, title: "C# 全栈工程师", cardText: "ASP.NET Core + Vue" };
          cards[2] = { ...cards[2]!, title: "WPF/C#工程师", cardText: "负责桌面客户端" };
        }
        return {
          ok: true,
          deviceType: "ios-continuity",
          elapsedMs: 60,
          width: 588,
          height: 1298,
          sha256: `sha-${stage}`,
          imagePath: `/tmp/${stage}.png`,
          ocrEngine: "apple-vision",
          blocks,
          cards,
          humanGate: gate,
        };
      },
      tap: async (opts) => {
        events.push(`tap:${stage}:(${opts.x?.toFixed(2)},${opts.y?.toFixed(2)})`);
        if (stage === "spotlight_boss") {
          stage = "splash";
        } else if (stage === "splash") {
          stage = "wrong_tab_msg";
        } else if (stage === "wrong_tab_msg") {
          stage = "boss_recommend";
        } else if (stage === "boss_recommend") {
          stage = "search_input";
        } else if (stage === "search_input" && searchValue) {
          stage = "search_results_page1";
        }
        return { ok: true };
      },
      tapByText: async () => ({ ok: true }),
      swipe: async () => {
        events.push(`swipe:${stage}`);
        if (stage === "search_results_page1") {
          stage = "captcha";
        }
        return { ok: true };
      },
      type: async (opts) => {
        events.push(`type:${stage}:${opts.text}`);
        if (stage === "spotlight_empty" && opts.text === "boss") {
          stage = "spotlight_boss";
        } else if (stage === "search_input" && opts.text.includes(".NET 全栈开发工程师")) {
          assert.equal(opts.submit, false);
          searchValue = opts.text;
        }
        return { ok: true };
      },
      key: async (opts) => {
        events.push(`key:${stage}:${opts.key}`);
        if (stage === "home" && opts.key === "spotlight") {
          stage = "spotlight_empty";
        }
        return { ok: true };
      },
      close: async () => {},
    };

    const navigator = createPhoneNavigator({
      driver: autonomousDriver,
      sleep: async () => {},
      settleMs: 0,
      launchSettleMs: 0,
      searchSettleMs: 0,
    });
    const collector = createPhoneJobCollector({
      driver: autonomousDriver,
      navigator,
      sleep: async () => {},
      readingDelayMs: () => 0,
      stabilityPollDelayMs: 0,
      detailSettleDelayMs: 0,
    });

    const started = await collector.startCollection("owner-auto", {
      platform: "boss",
      keyword: ".NET 全栈开发工程师",
      maxJobs: 2,
      autoNavigate: true,
      autoRun: false,
    });
    assert.equal(started.session.autoNavigate, true);
    assert.equal(started.session.keyword, ".NET 全栈开发工程师");

    // Step 1: Home -> Spotlight launch BOSS -> dismiss splash 跳过 -> switch 消息->职位 -> search .NET C# -> retain the matching full-stack card -> swipe into captcha
    const step1 = await collector.stepCollection("owner-auto", started.session.sessionId);
    assert.deepEqual(step1.session.jobs.map((job) => job.title), ["C# 全栈工程师"]);
    assert.equal(step1.session.scrollCount, 1);
    assert.equal(step1.session.status, "running");
    assert.ok(events.includes("key:home:spotlight"), "must open Spotlight from Home Screen");
    assert.ok(events.includes("type:spotlight_empty:boss"), "must query romanized 'boss' in Spotlight");
    assert.ok(events.some((e) => e.startsWith("tap:splash:")), "must auto-dismiss splash 跳过");
    assert.ok(events.some((e) => e.startsWith("tap:wrong_tab_msg:")), "must switch from 消息 to 职位");
    assert.ok(events.includes("type:search_input:.NET 全栈开发工程师"), "must search keyword .NET C#");
    assert.ok(step1.session.trace.length >= 4 && step1.session.trace.length <= 30);

    // Step 2: encounters CAPTCHA -> pauses immediately for human without swiping
    const step2 = await collector.stepCollection("owner-auto", started.session.sessionId);
    assert.equal(step2.session.status, "paused_for_human");
    assert.equal(step2.session.phase, "paused_for_human");
    assert.equal(step2.session.pauseReason, "captcha");

    // Human clears CAPTCHA -> screen is search_results_page2 -> resume & collect 5th job without re-searching!
    const typeCountBeforeResume = events.filter((e) => e.startsWith("type:")).length;
    stage = "search_results_page2";
    const resumed = await collector.resumeCollection("owner-auto", started.session.sessionId);
    assert.equal(resumed.session.status, "running");

    const step3 = await collector.stepCollection("owner-auto", started.session.sessionId);
    assert.equal(step3.session.status, "completed");
    assert.equal(step3.session.phase, "completed");
    assert.equal(step3.session.jobs.length, 2);
    assert.equal(step3.session.jobs[1]!.company, "迈瑞医疗");
    assert.equal(
      events.filter((e) => e.startsWith("type:")).length,
      typeCountBeforeResume,
      "resume after CAPTCHA must continue directly without re-launching or re-searching",
    );

    await collector.close();
  });

  it("lets a local model change the search tool input while enforcing the original .NET full-stack and Shanghai target", async () => {
    const searchQueries: string[] = [];
    const original = ".NET 全栈开发工程师";
    const fixture = parsePhoneJobCards("boss", undefined, REAL_BOSS_SCREENSHOT_BLOCKS, SAMPLE_SHA256, new Date().toISOString());
    const job = (idx: number, title: string, locationText: string) => ({
      ...fixture[idx]!, id: `${idx}:${title}:${locationText}`, title, locationText, cardText: title,
    });
    const noise = [job(0, "自动化工程师", "上海")];
    const refined = [
      job(0, "C# 全栈工程师", "浦东新区 张江"),
      job(1, "ASP.NET 全栈工程师", "深圳"),
      job(2, "WPF/C#工程师", "上海"),
    ];
    let resumePreferenceRun = false;
    const vueFirst = [job(0, "ASP.NET Core 全栈工程师 Vue 3", "上海")];
    const originalResults = [job(1, "C# 全栈工程师 React", "上海")];
    const driver: PhoneDriver = {
      getStatus: async () => ({ ok: true, ready: true, platform: "darwin",
        activeDeviceType: "ios-continuity", appleVisionAvailable: true, opencvAvailable: true,
        permissions: { accessibility: "granted", screenRecording: "granted" }, iosWindowFound: true, androidDevices: [],
      }),
      snapshotOnly: async () => ({ ok: false }),
      observe: async () => ({
        ok: true, elapsedMs: 10, width: 588, height: 1298, ocrEngine: "apple-vision", sha256: SAMPLE_SHA256,
        blocks: REAL_BOSS_SCREENSHOT_BLOCKS, humanGate: null,
        cards: resumePreferenceRun
          ? (searchQueries.at(-1) === original ? originalResults : vueFirst)
          : (searchQueries.at(-1) === "ASP.NET Core 全栈" ? refined : noise),
      }),
      tap: async () => ({ ok: true }),
      tapByText: async () => ({ ok: true }),
      swipe: async () => ({ ok: true }),
      type: async () => ({ ok: true }),
      key: async () => ({ ok: true }),
      close: async () => {},
    };
    const navigator = createPhoneNavigator({ driver });
    navigator.searchJobs = async ({ platform, keyword, city }) => {
      searchQueries.push(keyword);
      assert.equal(city, "上海");
      return { ok: true, platform, keyword, city, screenState: "target_app_job_list", cards: [], humanGate: null, trace: [] };
    };
    let modelCalls = 0;
    const visionAdvisor = createPhoneVisionAdvisor({
      fetch: async (url, init) => {
        if (String(url).endsWith("/api/tags")) return Response.json({ models: [{ name: "gemma4:e2b-it-qat" }] });
        modelCalls++;
        const body = JSON.parse(String(init?.body));
        assert.equal(body.messages[1].images, undefined);
        const observation = JSON.parse(body.messages[1].content);
        assert.equal(observation.keyword, original);
        assert.equal(observation.cards[0].title, "自动化工程师");
        return Response.json({ message: { content: '{"alternative":2}' } });
      },
    });
    const collector = createPhoneJobCollector({ driver, navigator, visionAdvisor, readingDelayMs: () => 0 });
    try {
      const { session } = await collector.startCollection("model-phone", {
        platform: "boss", keyword: original, city: "上海", maxJobs: 40, maxScrolls: 1,
      });
      const initial = await collector.stepCollection("model-phone", session.sessionId);
      assert.equal(initial.session.jobs.length, 0);
      assert.equal(initial.session.scrollCount, 0);
      await collector.stepCollection("model-phone", session.sessionId);
      const final = await collector.stepCollection("model-phone", session.sessionId);
      assert.deepEqual(searchQueries, [original, "ASP.NET Core 全栈"]);
      assert.equal(modelCalls, 1);
      assert.equal(final.session.status, "completed");
      assert.equal(final.session.maxJobs, 40);
      assert.equal(final.session.keyword, original);
      assert.deepEqual(final.session.jobs.map((card) => card.title), ["C# 全栈工程师"]);
      assert.equal(final.session.reviewedJobs?.length, 4);
      assert.equal(new Set(final.session.reviewedJobs?.map(card => card.id)).size, 4);
      assert.ok(final.session.reviewedJobs?.every(card => card.review?.criteria.length));
      assert.equal(final.session.reviewedJobs?.find(card => card.locationText === "深圳")?.review?.status, "excluded");
      assert.ok(final.session.trace.some((entry) => entry.action === "agent_search_decision"));

      // One narrow match followed by the page budget still gets an original-query search.
      resumePreferenceRun = true;
      searchQueries.length = 0;
      const preferred = await collector.startCollection("model-phone", {
        platform: "boss", keyword: original, city: "上海", maxJobs: 2, maxScrolls: 1,
        preferredStack: { backend: "ASP.NET Core", frontend: "Vue 3" },
      });
      await collector.stepCollection("model-phone", preferred.session.sessionId);
      await collector.stepCollection("model-phone", preferred.session.sessionId);
      const broadened = await collector.stepCollection("model-phone", preferred.session.sessionId);
      assert.deepEqual(searchQueries, ["ASP.NET Core Vue 3 全栈", original]);
      assert.equal(modelCalls, 1, "original-query retry is deterministic");
      assert.equal(broadened.session.status, "completed");
      assert.deepEqual(broadened.session.jobs.map(card => card.title), [vueFirst[0]!.title, originalResults[0]!.title]);
    } finally {
      await collector.close();
    }
  });

  it("halts discoverApps immediately with device_locked on 'iPhone 使用中' without opening Spotlight", async () => {
    const keysSent: string[] = [];
    const observeOptsLog: Array<Record<string, unknown>> = [];
    const lockedDriver: PhoneDriver = {
      getStatus: async () => ({
        ok: true,
        platform: "darwin",
        activeDeviceType: "ios-continuity",
        appleVisionAvailable: true,
        opencvAvailable: true,
        ready: true,
        permissions: { screenRecording: "granted", accessibility: "granted" },
        iosWindowFound: true,
        androidDevices: [],
      }),
      snapshotOnly: async () => ({ ok: true, imagePath: "/tmp/locked.png", sha256: SAMPLE_SHA256 }),
      observe: async (opts) => {
        observeOptsLog.push({ ...(opts ?? {}) });
        const blocks = [
          makeBlock(1, "iPhone 使用中", [0.22, 0.44, 0.78, 0.5]),
          makeBlock(2, "请锁定 iPhone 后再使用 iPhone 镜像", [0.15, 0.52, 0.85, 0.58]),
        ];
        return {
          ok: true,
          deviceType: "ios-continuity",
          elapsedMs: 40,
          width: 588,
          height: 1298,
          sha256: SAMPLE_SHA256,
          ocrEngine: "apple-vision",
          blocks,
          cards: [],
          humanGate: detectHumanGateFromBlocks(blocks),
        };
      },
      tap: async () => ({ ok: true }),
      tapByText: async () => ({ ok: true }),
      swipe: async () => ({ ok: true }),
      type: async () => ({ ok: true }),
      key: async (opts) => {
        keysSent.push(opts.key);
        return { ok: true };
      },
      close: async () => {},
    };

    const navigator = createPhoneNavigator({
      driver: lockedDriver,
      sleep: async () => {},
      settleMs: 0,
      launchSettleMs: 0,
      searchSettleMs: 0,
    });

    const result = await navigator.discoverApps({ strategy: "auto" });
    assert.equal(result.ok, false);
    assert.equal(result.error, "device_locked");
    assert.equal(result.screenState, "device_locked");
    assert.equal(result.humanGate?.reason, "device_locked");
    assert.equal(keysSent.length, 0, "must NEVER open Spotlight or send keys when iPhone is in use / locked");
    assert.equal(
      observeOptsLog.some((o) => o.fast === true),
      false,
      "discoverApps must use accurate CJK OCR (fast !== true)",
    );
  });
});

describe("Phase 22 Regressions: Strict Card Gate, Verified Launch & Multi-Path Home-Screen Discovery", () => {
  it("produces 0 cards for file/system noise ('3 KB', '7 KB', timestamps) + widget-heavy iOS Home Screen in both parsePhoneJobCards and driver.observe, and targets the iOS process for keyboard input", async () => {
    const fileAndWidgetHomeBlocks: PhoneOcrBlock[] = [
      makeBlock(1, "08:20", [0.06, 0.02, 0.16, 0.045]),
      makeBlock(2, "备忘录", [0.08, 0.12, 0.24, 0.15]),
      makeBlock(3, "电池", [0.56, 0.12, 0.68, 0.15]),
      makeBlock(4, "日历", [0.08, 0.2, 0.2, 0.23]),
      makeBlock(5, "今天无日程", [0.08, 0.24, 0.32, 0.27]),
      makeBlock(6, "ip_v4_cxn_xg", [0.08, 0.34, 0.54, 0.37]),
      makeBlock(7, "LBS 3 KB 2026/9/28 08:17", [0.08, 0.38, 0.72, 0.41]),
      makeBlock(8, "v_cubeCache", [0.08, 0.48, 0.52, 0.51]),
      makeBlock(9, "LICENCE 7 KB 2026/9/28 08:17", [0.08, 0.52, 0.76, 0.55]),
      makeBlock(10, "照片", [0.08, 0.68, 0.2, 0.71]),
      makeBlock(11, "FaceTime 通话", [0.32, 0.68, 0.58, 0.71]),
      makeBlock(12, "设置", [0.76, 0.68, 0.9, 0.71]),
    ];

    // 1. Widget-heavy Home Screen is accurately classified as home_screen (NOT other_app / target_app_job_list)
    const homeCls = classifyScreenState(fileAndWidgetHomeBlocks, "boss", 0);
    assert.equal(homeCls.state, "home_screen");
    assert.equal(homeCls.detectedPlatform, null);
    assert.equal(isSpotlightOpen(fileAndWidgetHomeBlocks), false);

    // 2. parsePhoneJobCards produces ZERO cards across ALL 5 platforms (including LinkedIn and even raw file noise without Home widgets!)
    const pureFileNoiseBlocks: PhoneOcrBlock[] = [
      makeBlock(1, "ip_v4_cxn_xg", [0.08, 0.2, 0.54, 0.23]),
      makeBlock(2, "LBS 3 KB 2026/9/28 08:17", [0.08, 0.24, 0.72, 0.27]),
      makeBlock(3, "v_cubeCache", [0.08, 0.35, 0.52, 0.38]),
      makeBlock(4, "LICENCE 7 KB 2026/9/28 08:17", [0.08, 0.39, 0.76, 0.42]),
      makeBlock(5, "config_backup 512KB", [0.08, 0.5, 0.62, 0.53]),
      makeBlock(6, "1-3 KB 2026-09-28 08:17", [0.08, 0.54, 0.72, 0.57]),
    ];
    for (const platform of ["boss", "51job", "liepin", "linkedin", "zhaopin"] as const) {
      assert.equal(
        parsePhoneJobCards(platform, undefined, fileAndWidgetHomeBlocks, SAMPLE_SHA256, "2026-11-29T12:55:00.000Z").length,
        0,
        `file+widget Home Screen must produce 0 cards for ${platform}`,
      );
      assert.equal(
        parsePhoneJobCards(platform, undefined, pureFileNoiseBlocks, SAMPLE_SHA256, "2026-11-29T12:55:00.000Z").length,
        0,
        `pure file/system noise must produce 0 cards for ${platform}`,
      );
    }

    // 3. driver.observe({ platform: "boss" }) hard-gates home_screen -> 0 cards & skips segmentation,
    //    AND driver.key / driver.type forward activate: true & mode: "unicode"
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "phone-use-p22-gate-"));
    const daemonCommands: Array<Record<string, unknown>> = [];
    let segmentCalls = 0;
    try {
      const bridge = createVisionBridge({
        platform: "darwin",
        tempDir: path.join(tmpRoot, "frames"),
        existsSync: () => false,
        ensureHelperBinary: async () => ({ binaryPath: "/mock/iphone-mirror-helper" }),
        execFile: async (_file, args) => {
          if (args[0] === "vision-ocr") {
            return {
              code: 0,
              stdout: JSON.stringify({
                ok: true,
                engine: "apple-vision",
                elapsedMs: 30,
                width: 588,
                height: 1298,
                sha256: SAMPLE_SHA256,
                blocks: fileAndWidgetHomeBlocks,
              }),
              stderr: "",
            };
          }
          segmentCalls += 1;
          return { code: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
        },
      });
      const wrappedBridge = {
        ...bridge,
        segmentCards: async (opts: Parameters<typeof bridge.segmentCards>[0]) => {
          segmentCalls += 1;
          return bridge.segmentCards(opts);
        },
      };
      const driver = createPhoneDriver({
        deviceMirrorService: {
          getStatus: async () => createMockMirrorStatus(),
          launch: async (target) => ({ ok: true, launched: target, status: createMockMirrorStatus() }),
          openPrivacy: async (pane) => ({ ok: true, pane }),
          hideNativeWindow: async () => ({ ok: true }),
          showNativeWindow: async () => ({ ok: true }),
          getLatestIosFramePng: async () => null,
          connectAndroid: async () => ({ ok: true, output: "", status: createMockMirrorStatus() }),
          startStreamSession: async () => ({ close() {} }),
        },
        visionBridge: wrappedBridge,
        spawnProcess: () => {
          const stdin = new PassThrough();
          const stdout = new PassThrough();
          stdin.on("data", (chunk: Buffer) => {
            for (const line of chunk.toString("utf8").split("\n").filter(Boolean)) {
              daemonCommands.push(JSON.parse(line));
              stdout.write(JSON.stringify({ ok: true }) + "\n");
            }
          });
          return Object.assign(new EventEmitter(), {
            stdin,
            stdout,
            stderr: new PassThrough(),
            exitCode: null,
            signalCode: null,
            kill() {
              return true;
            },
          }) as never;
        },
      });

      const obs = await driver.observe({ platform: "boss" });
      assert.equal(obs.ok, true);
      assert.equal(obs.screenState, "home_screen");
      assert.equal(obs.detectedPlatform, null);
      assert.equal(obs.cards.length, 0);
      assert.deepEqual(obs.segmentedCards, []);
      assert.equal(segmentCalls, 0, "driver.observe must skip card segmentation completely on home_screen");

      await driver.key({ key: "spotlight" });
      await driver.key({ key: "home" });
      await driver.key({ key: "enter" });
      await driver.key({ key: "escape" });
      await driver.key({ key: "clear" });
      await driver.type({ text: "BOSS", mode: "unicode", submit: false });

      const stripId = (cmd: Record<string, unknown>) => {
        assert.equal(typeof cmd.id, "number");
        const { id: _id, ...rest } = cmd;
        return rest;
      };
      assert.deepEqual(stripId(daemonCommands[0]!), { type: "action", action: "spotlight", background: true });
      assert.deepEqual(stripId(daemonCommands[1]!), { type: "action", action: "home", background: true });
      assert.deepEqual(stripId(daemonCommands[2]!), { type: "key", key: "Enter", background: true });
      assert.deepEqual(stripId(daemonCommands[3]!), { type: "key", key: "Escape", background: true });
      assert.deepEqual(stripId(daemonCommands[4]!), { type: "action", action: "clear", background: true });
      assert.deepEqual(stripId(daemonCommands[5]!), { type: "text", text: "BOSS", mode: "unicode", background: true });

      await driver.close();
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it("refuses to lie launched:true when phone stays on home_screen and aborts collector with 0 jobs", async () => {
    const stuckHomeBlocksNoIcon: PhoneOcrBlock[] = [
      makeBlock(1, "备忘录", [0.08, 0.14, 0.24, 0.17]),
      makeBlock(2, "电池", [0.56, 0.14, 0.68, 0.17]),
      makeBlock(3, "日历", [0.08, 0.24, 0.2, 0.27]),
      makeBlock(4, "照片", [0.34, 0.24, 0.46, 0.27]),
      makeBlock(5, "设置", [0.76, 0.24, 0.9, 0.27]),
      makeBlock(6, "ip_v4_cxn_xg", [0.08, 0.4, 0.54, 0.43]),
      makeBlock(7, "LBS 3 KB 2026/9/28 08:17", [0.08, 0.44, 0.72, 0.47]),
    ];
    const keysSent: string[] = [];

    // Case A: Spotlight fails to open AND app icon is nowhere on Home Screen -> app_not_found_on_device
    const stuckDriverNoIcon: PhoneDriver = {
      getStatus: async () => ({
        ok: true,
        platform: "darwin",
        activeDeviceType: "ios-continuity",
        appleVisionAvailable: true,
        opencvAvailable: true,
        ready: true,
        permissions: { screenRecording: "granted", accessibility: "granted" },
        iosWindowFound: true,
        androidDevices: [],
      }),
      snapshotOnly: async () => ({ ok: true, imagePath: "/tmp/home-stuck.png", sha256: "sha-stuck-home" }),
      observe: async () => ({
        ok: true,
        deviceType: "ios-continuity",
        elapsedMs: 40,
        width: 588,
        height: 1298,
        sha256: "sha-stuck-home",
        ocrEngine: "apple-vision",
        blocks: stuckHomeBlocksNoIcon,
        cards: [],
        humanGate: null,
        screenState: "home_screen",
        detectedPlatform: null,
      }),
      tap: async () => ({ ok: true }),
      tapByText: async () => ({ ok: true }),
      swipe: async () => ({ ok: true }),
      type: async () => ({ ok: true }),
      key: async (opts) => {
        keysSent.push(opts.key);
        return { ok: true };
      },
      close: async () => {},
    };

    const navNoIcon = createPhoneNavigator({
      driver: stuckDriverNoIcon,
      sleep: async () => {},
      settleMs: 0,
      launchSettleMs: 0,
      searchSettleMs: 0,
    });
    const resNoIcon = await navNoIcon.launchApp({ platform: "boss" });
    assert.equal(resNoIcon.ok, false);
    assert.equal(resNoIcon.launched, false);
    assert.equal(resNoIcon.error, "app_not_found_on_device");
    assert.equal(keysSent.includes("enter"), false, "launchApp must NEVER blindly press Enter on Home Screen");

    // Collector on stuck Home Screen MUST fail cleanly with 0 jobs!
    const collector = createPhoneJobCollector({
      driver: stuckDriverNoIcon,
      navigator: navNoIcon,
      sleep: async () => {},
      readingDelayMs: () => 0,
      stabilityPollDelayMs: 0,
      detailSettleDelayMs: 0,
    });
    const started = await collector.startCollection("owner-stuck", {
      platform: "boss",
      maxJobs: 5,
      autoNavigate: true,
      autoRun: false,
    });
    const stepped = await collector.stepCollection("owner-stuck", started.session.sessionId);
    assert.equal(stepped.session.status, "error");
    assert.equal(stepped.session.jobs.length, 0);
    assert.equal(stepped.session.lastError, "app_not_found_on_device");
    await collector.close();

    // Case B: Icon is visible on Home Screen, tapped, but phone STILL stays on home_screen -> launch_verification_failed!
    const stuckHomeWithBossIcon: PhoneOcrBlock[] = [
      ...stuckHomeBlocksNoIcon,
      makeBlock(20, "BOSS直聘", [0.34, 0.62, 0.54, 0.65]),
    ];
    const stuckDriverTapNoEffect: PhoneDriver = {
      ...stuckDriverNoIcon,
      observe: async () => ({
        ok: true,
        deviceType: "ios-continuity",
        elapsedMs: 40,
        width: 588,
        height: 1298,
        sha256: "sha-stuck-home-icon",
        ocrEngine: "apple-vision",
        blocks: stuckHomeWithBossIcon,
        cards: [],
        humanGate: null,
        screenState: "home_screen",
        detectedPlatform: null,
      }),
    };
    const navTapFails = createPhoneNavigator({
      driver: stuckDriverTapNoEffect,
      sleep: async () => {},
      settleMs: 0,
      launchSettleMs: 0,
      searchSettleMs: 0,
    });
    const resVerifyFailed = await navTapFails.launchApp({ platform: "boss" });
    assert.equal(resVerifyFailed.ok, false);
    assert.equal(resVerifyFailed.launched, false);
    assert.equal(resVerifyFailed.error, "launch_verification_failed");
    assert.equal(resVerifyFailed.screenState, "home_screen");
  });

  it("falls back to Home Screen page sweep in discoverApps(auto) when Spotlight fails to open, supports Unicode ASCII retry, and recognizes Spotlight '打开' while ignoring non-app sections", async () => {
    // 1. parseIosSpotlightDiscovery: recognizes '打开' button, rejects non-app '备忘录' / '文件' sections, rejects non-Spotlight screens
    const openBtnSpotlight: PhoneOcrBlock[] = [
      makeBlock(1, "BOSS", [0.15, 0.08, 0.45, 0.11]),
      makeBlock(2, "取消", [0.82, 0.08, 0.94, 0.11]),
      makeBlock(3, "最佳匹配", [0.06, 0.16, 0.28, 0.19]),
      makeBlock(4, "BOSS直聘", [0.22, 0.22, 0.5, 0.255]),
      makeBlock(5, "打开", [0.8, 0.22, 0.93, 0.255]),
    ];
    const parsedOpen = parseIosSpotlightDiscovery("boss", openBtnSpotlight);
    assert.equal(parsedOpen.installState, "installed");
    assert.equal(parsedOpen.matchedLabel, "BOSS直聘");
    assert.ok(parsedOpen.tapCenter && parsedOpen.tapCenter[0] > 0.75);

    const nonAppNoteSpotlight: PhoneOcrBlock[] = [
      makeBlock(1, "猎聘", [0.15, 0.08, 0.45, 0.11]),
      makeBlock(2, "取消", [0.82, 0.08, 0.94, 0.11]),
      makeBlock(3, "备忘录", [0.06, 0.16, 0.26, 0.19]),
      makeBlock(4, "猎聘面试笔记", [0.12, 0.22, 0.56, 0.255]),
      makeBlock(5, "在 App Store 中搜索", [0.2, 0.42, 0.72, 0.45]),
    ];
    assert.equal(
      parseIosSpotlightDiscovery("liepin", nonAppNoteSpotlight).installState,
      "not_installed",
      "备忘录 note matching app name must NEVER masquerade as installed app",
    );

    const plainHomeNotSpotlight: PhoneOcrBlock[] = [
      makeBlock(1, "备忘录", [0.08, 0.14, 0.24, 0.17]),
      makeBlock(2, "电池", [0.56, 0.14, 0.68, 0.17]),
      makeBlock(3, "BOSS直聘", [0.22, 0.24, 0.48, 0.27]),
      makeBlock(4, "设置", [0.76, 0.24, 0.9, 0.27]),
    ];
    assert.equal(
      parseIosSpotlightDiscovery("boss", plainHomeNotSpotlight).installState,
      "unknown",
      "parseIosSpotlightDiscovery must return unknown when Spotlight is not open",
    );

    // 2. discoverApps({ strategy: "auto" }) when Spotlight fails to open -> sweeps Home Screen pages and finds BOSS & LinkedIn on Page 2!
    let homePage = 0;
    const swipes: Array<{ from: [number, number]; to: [number, number] }> = [];
    const pages: PhoneOcrBlock[][] = [
      // Page 0: widget-heavy Home Screen with no recruitment apps
      [
        makeBlock(1, "备忘录", [0.08, 0.14, 0.24, 0.17]),
        makeBlock(2, "电池", [0.56, 0.14, 0.68, 0.17]),
        makeBlock(3, "日历", [0.08, 0.26, 0.2, 0.29]),
        makeBlock(4, "照片", [0.34, 0.26, 0.46, 0.29]),
        makeBlock(5, "设置", [0.76, 0.26, 0.9, 0.29]),
      ],
      // Page 1: non-recruitment apps
      [
        makeBlock(1, "微信", [0.08, 0.22, 0.2, 0.25]),
        makeBlock(2, "支付宝", [0.32, 0.22, 0.48, 0.25]),
        makeBlock(3, "美团", [0.56, 0.22, 0.68, 0.25]),
        makeBlock(4, "高德地图", [0.78, 0.22, 0.94, 0.25]),
        makeBlock(5, "邮件", [0.08, 0.36, 0.2, 0.39]),
        makeBlock(6, "天气", [0.32, 0.36, 0.44, 0.39]),
      ],
      // Page 2: BOSS直聘 + LinkedIn!
      [
        makeBlock(1, "BOSS直聘", [0.08, 0.22, 0.26, 0.25]),
        makeBlock(2, "LinkedIn", [0.34, 0.22, 0.52, 0.25]),
        makeBlock(3, "Safari", [0.6, 0.22, 0.74, 0.25]),
        makeBlock(4, "健康", [0.8, 0.22, 0.92, 0.25]),
        makeBlock(5, "地图", [0.08, 0.36, 0.2, 0.39]),
        makeBlock(6, "时钟", [0.34, 0.36, 0.46, 0.39]),
      ],
    ];

    const fallbackSweepDriver: PhoneDriver = {
      getStatus: async () => ({
        ok: true,
        platform: "darwin",
        activeDeviceType: "ios-continuity",
        appleVisionAvailable: true,
        opencvAvailable: true,
        ready: true,
        permissions: { screenRecording: "granted", accessibility: "granted" },
        iosWindowFound: true,
        androidDevices: [],
      }),
      snapshotOnly: async () => ({ ok: true, imagePath: `/tmp/page-${homePage}.png`, sha256: `sha-page-${homePage}` }),
      observe: async () => ({
        ok: true,
        deviceType: "ios-continuity",
        elapsedMs: 35,
        width: 588,
        height: 1298,
        sha256: `sha-page-${homePage}`,
        ocrEngine: "apple-vision",
        blocks: pages[homePage]!,
        cards: [],
        humanGate: null,
      }),
      tap: async () => ({ ok: true }),
      tapByText: async () => ({ ok: true }),
      swipe: async (opts) => {
        swipes.push({ from: opts.from, to: opts.to });
        // Horizontal left swipe advances Home Screen page; vertical pull-down fails to open Spotlight here
        if (opts.from[0] > 0.7 && opts.to[0] < 0.3 && homePage < pages.length - 1) {
          homePage += 1;
        }
        return { ok: true };
      },
      type: async () => ({ ok: true }),
      key: async (opts) => {
        if (opts.key === "home") homePage = 0;
        return { ok: true };
      },
      close: async () => {},
    };

    const navSweep = createPhoneNavigator({
      driver: fallbackSweepDriver,
      sleep: async () => {},
      settleMs: 0,
      launchSettleMs: 0,
      searchSettleMs: 0,
    });
    const discSweep = await navSweep.discoverApps({
      strategy: "auto",
      platforms: ["boss", "linkedin"],
    });
    assert.equal(discSweep.ok, true);
    const bossApp = discSweep.apps.find((a) => a.platform === "boss");
    const linkedinApp = discSweep.apps.find((a) => a.platform === "linkedin");
    assert.equal(bossApp?.installState, "installed");
    assert.equal(bossApp?.discoveryMethod, "homescreen-ocr");
    assert.equal(bossApp?.homePage, 3);
    assert.equal(linkedinApp?.installState, "installed");
    assert.equal(linkedinApp?.discoveryMethod, "homescreen-ocr");
    assert.equal(linkedinApp?.homePage, 3);
    assert.equal(
      swipes.some((s) => s.from[1] < 0.45 && s.to[1] > 0.65),
      false,
      "must NEVER perform downward Home Screen drag that can trigger iOS Jiggle/Edit mode",
    );

    // 3. iOS 26 live-probed behaviors:
    //    - minimal empty Spotlight ('搜索@(0.21, 0.92)') recognized by isSpotlightOpen
    //    - Cmd+3 toggle guard: never sends key('spotlight') when already open!
    //    - '设置@(0.10, 0.25)' above 'BOSS直聘@(0.37, 0.32)' + 'App@(0.30, 0.34)' parses as installed
    //    - 'Linked in' (with space from Apple Vision) matches linkedin
    //    - Pinyin candidate bar ('1 智联招聘' at y=0.87) commits with ONE key('enter') and parses iOS 26 bottom bar 'zhilianzhaopin 一 智联招聘'!
    const ios26EmptySpotlight: PhoneOcrBlock[] = [
      makeBlock(1, "08:22", [0.06, 0.02, 0.16, 0.045]),
      makeBlock(2, "搜索", [0.12, 0.9, 0.3, 0.94]),
    ];
    assert.equal(isSpotlightOpen(ios26EmptySpotlight), true);

    const ios26BossWithSettingsRow: PhoneOcrBlock[] = [
      makeBlock(1, "最佳搜索结果", [0.06, 0.16, 0.34, 0.19]),
      makeBlock(2, "设置", [0.06, 0.23, 0.14, 0.27]),
      makeBlock(3, "BOSS直聘", [0.28, 0.3, 0.46, 0.34]),
      makeBlock(4, "App", [0.26, 0.33, 0.34, 0.355]),
      makeBlock(5, "boss直聘 — 打开", [0.16, 0.9, 0.62, 0.94]),
    ];
    const parsedIos26Boss = parseIosSpotlightDiscovery("boss", ios26BossWithSettingsRow);
    assert.equal(parsedIos26Boss.installState, "installed");
    assert.equal(parsedIos26Boss.matchedLabel, "BOSS直聘");

    const ios26LinkedInSpaced: PhoneOcrBlock[] = [
      makeBlock(1, "最佳搜索结果", [0.06, 0.16, 0.34, 0.19]),
      makeBlock(2, "Linked in", [0.16, 0.22, 0.42, 0.26]),
      makeBlock(3, "linkedin — 打开", [0.16, 0.9, 0.62, 0.94]),
    ];
    assert.equal(parseIosSpotlightDiscovery("linkedin", ios26LinkedInSpaced).installState, "installed");

    let spAlreadyOpen = true;
    let currentQuery = "";
    let pinyinCommitted = false;
    const ios26TypeCalls: Array<{ text: string; mode?: string }> = [];
    const ios26Keys: string[] = [];

    const ios26SpotlightDriver: PhoneDriver = {
      ...fallbackSweepDriver,
      observe: async () => {
        if (!spAlreadyOpen) {
          return {
            ok: true,
            deviceType: "ios-continuity",
            elapsedMs: 30,
            width: 588,
            height: 1298,
            sha256: "sha-home-0",
            ocrEngine: "apple-vision",
            blocks: pages[0]!,
            cards: [],
            humanGate: null,
          };
        }
        if (currentQuery === "zhilianzhaopin" && !pinyinCommitted) {
          // Active Pinyin candidate bar before Enter commit
          return {
            ok: true,
            deviceType: "ios-continuity",
            elapsedMs: 30,
            width: 588,
            height: 1298,
            sha256: "sha-pinyin-bar",
            ocrEngine: "apple-vision",
            blocks: [
              makeBlock(1, "1 智联招聘", [0.06, 0.85, 0.42, 0.89]),
              makeBlock(2, "2 智联", [0.46, 0.85, 0.68, 0.89]),
              makeBlock(3, "zhilianzhaopin", [0.16, 0.9, 0.56, 0.94]),
            ],
            cards: [],
            humanGate: null,
          };
        }
        if (currentQuery === "zhilianzhaopin" && pinyinCommitted) {
          return {
            ok: true,
            deviceType: "ios-continuity",
            elapsedMs: 30,
            width: 588,
            height: 1298,
            sha256: "sha-zhaopin-committed",
            ocrEngine: "apple-vision",
            blocks: [
              makeBlock(1, "最佳搜索结果", [0.06, 0.16, 0.34, 0.19]),
              makeBlock(2, "zhilianzhaopin 一 智联招聘", [0.14, 0.9, 0.72, 0.94]),
            ],
            cards: [],
            humanGate: null,
          };
        }
        return {
          ok: true,
          deviceType: "ios-continuity",
          elapsedMs: 30,
          width: 588,
          height: 1298,
          sha256: "sha-ios26-sp-empty",
          ocrEngine: "apple-vision",
          blocks: ios26EmptySpotlight,
          cards: [],
          humanGate: null,
        };
      },
      type: async (opts) => {
        ios26TypeCalls.push({ text: opts.text, ...(opts.mode ? { mode: opts.mode } : {}) });
        currentQuery = opts.text;
        pinyinCommitted = false;
        return { ok: true };
      },
      key: async (opts) => {
        ios26Keys.push(opts.key);
        if (opts.key === "spotlight") spAlreadyOpen = !spAlreadyOpen; // Toggle like real iOS 26 Cmd+3!
        if (opts.key === "home") spAlreadyOpen = false;
        if (opts.key === "clear") {
          currentQuery = "";
          pinyinCommitted = false;
        }
        if (opts.key === "enter" && currentQuery === "zhilianzhaopin") {
          pinyinCommitted = true;
        }
        return { ok: true };
      },
    };
    const navIos26 = createPhoneNavigator({
      driver: ios26SpotlightDriver,
      sleep: async () => {},
      settleMs: 0,
      launchSettleMs: 0,
      searchSettleMs: 0,
    });
    const discIos26 = await navIos26.discoverApps({
      strategy: "auto",
      platforms: ["zhaopin"],
    });
    assert.equal(discIos26.ok, true);
    assert.equal(discIos26.apps[0]?.installState, "installed");
    assert.equal(discIos26.apps[0]?.discoveryMethod, "ios-spotlight");
    assert.equal(
      ios26Keys.includes("spotlight"),
      false,
      "Cmd+3 is a toggle on iOS 26: must NOT press spotlight when Spotlight is already open",
    );
    assert.ok(ios26Keys.includes("enter"), "must send Enter once to commit Pinyin candidate bar");
    assert.equal(ios26Keys.at(-1), "home", "must exit Spotlight cleanly via home key");
    assert.deepEqual(ios26TypeCalls, [{ text: "zhilianzhaopin", mode: "unicode" }]);
  });

  it("auto-clicks '连接' on 'iPhone 镜像已结束' in discoverApps and launchApp to recover Mirroring seamlessly, and still returns device_locked if iPhone remains in use", async () => {
    const mirrorEndedBlocks: PhoneOcrBlock[] = [
      makeBlock(1, "因 iPhone 被使用，iPhone 镜像已结束。", [0.14, 0.36, 0.86, 0.44]),
      makeBlock(2, "连接", [0.36, 0.68, 0.64, 0.74]),
    ];
    const homeWithBossBlocks: PhoneOcrBlock[] = [
      makeBlock(1, "备忘录", [0.08, 0.14, 0.24, 0.17]),
      makeBlock(2, "电池", [0.56, 0.14, 0.68, 0.17]),
      makeBlock(3, "日历", [0.08, 0.24, 0.2, 0.27]),
      makeBlock(4, "BOSS直聘", [0.34, 0.24, 0.54, 0.27]),
      makeBlock(5, "设置", [0.76, 0.24, 0.9, 0.27]),
    ];

    type Screen = "ended" | "home" | "boss";
    let screen: Screen = "ended";
    let allowReconnect = true;
    const tappedCoords: Array<[number, number]> = [];

    const reconnectDriver: PhoneDriver = {
      getStatus: async () => ({
        ok: true,
        platform: "darwin",
        activeDeviceType: "ios-continuity",
        appleVisionAvailable: true,
        opencvAvailable: true,
        ready: true,
        permissions: { screenRecording: "granted", accessibility: "granted" },
        iosWindowFound: true,
        androidDevices: [],
      }),
      snapshotOnly: async () => ({ ok: true, imagePath: `/tmp/${screen}.png`, sha256: `sha-${screen}` }),
      observe: async (opts) => {
        const blocks =
          screen === "ended"
            ? mirrorEndedBlocks
            : screen === "home"
              ? homeWithBossBlocks
              : REAL_BOSS_SCREENSHOT_BLOCKS;
        const gate = detectHumanGateFromBlocks(blocks);
        return {
          ok: true,
          deviceType: "ios-continuity",
          elapsedMs: 35,
          width: 588,
          height: 1298,
          sha256: `sha-${screen}`,
          ocrEngine: "apple-vision",
          blocks,
          cards:
            !gate && screen === "boss" && opts?.platform
              ? parsePhoneJobCards(opts.platform, undefined, blocks, "sha-boss", "2026-11-29T13:12:00.000Z")
              : [],
          humanGate: gate,
        };
      },
      tap: async (opts) => {
        if (typeof opts.x === "number" && typeof opts.y === "number") {
          tappedCoords.push([opts.x, opts.y]);
          // Tapping "连接" at y ≈ 0.71
          if (screen === "ended" && opts.y >= 0.65 && opts.y <= 0.78 && allowReconnect) {
            screen = "home";
          } else if (screen === "home" && opts.x >= 0.3 && opts.x <= 0.6 && opts.y <= 0.3) {
            screen = "boss";
          }
        }
        return { ok: true };
      },
      tapByText: async () => ({ ok: true }),
      swipe: async () => ({ ok: true }),
      type: async () => ({ ok: true }),
      key: async () => ({ ok: true }),
      close: async () => {},
    };

    const navigator = createPhoneNavigator({
      driver: reconnectDriver,
      sleep: async () => {},
      settleMs: 0,
      launchSettleMs: 0,
      searchSettleMs: 0,
      reconnectSettleMs: 0,
    });

    // 1. discoverApps auto-taps "连接", transitions to Home Screen, and discovers BOSS直聘!
    const discRes = await navigator.discoverApps({ strategy: "fast", platforms: ["boss"] });
    assert.equal(discRes.ok, true);
    assert.equal(discRes.screenState, "home_screen");
    assert.equal(discRes.apps.find((a) => a.platform === "boss")?.installState, "installed");
    assert.ok(discRes.trace.some((t) => t.action === "auto_reconnect_mirror" && t.ok));
    assert.ok(tappedCoords.some(([, y]) => y >= 0.65 && y <= 0.78));

    // 2. launchApp auto-taps "连接", transitions to Home Screen, taps BOSS直聘 icon, and verifies foreground!
    screen = "ended";
    const launchRes = await navigator.launchApp({ platform: "boss" });
    assert.equal(launchRes.ok, true);
    assert.equal(launchRes.launched, true);
    assert.equal(launchRes.screenState, "target_app_job_list");
    assert.ok(launchRes.trace.some((t) => t.action === "auto_reconnect_mirror" && t.ok));

    // 3. When physical iPhone is still awake in user's hand, reconnect keeps ended screen -> cleanly returns device_locked HITL gate!
    screen = "ended";
    allowReconnect = false;
    const stillLockedRes = await navigator.launchApp({ platform: "boss" });
    assert.equal(stillLockedRes.ok, false);
    assert.equal(stillLockedRes.launched, false);
    assert.equal(stillLockedRes.screenState, "device_locked");
    assert.equal(stillLockedRes.error, "device_locked");
    assert.equal(stillLockedRes.humanGate?.reason, "device_locked");
  });

  it("cleans BOSS locationText noise ('嘉定区 徐行 X', '今日活跃 公交34分钟 上海 X'), resolves '建议'/'在 App 中搜索' as not_installed without redundant Home sweep, and types ASCII searchJobs via mode:'unicode'", async () => {
    // 1. locationText noise cleanup
    const noisyBossBlocks: PhoneOcrBlock[] = [
      makeBlock(1, "视觉算法工程师", [0.05, 0.16, 0.58, 0.195]),
      makeBlock(2, "25-45K", [0.72, 0.16, 0.94, 0.195]),
      makeBlock(3, "禾赛科技 已上市 1000-9999人", [0.05, 0.21, 0.72, 0.24]),
      makeBlock(4, "张先生·HRBP", [0.05, 0.26, 0.36, 0.29]),
      makeBlock(5, "嘉定区 徐行 X", [0.62, 0.26, 0.94, 0.29]),
      makeBlock(10, "机器人软件架构师", [0.05, 0.36, 0.58, 0.395]),
      makeBlock(11, "35-55K·15薪", [0.68, 0.36, 0.94, 0.395]),
      makeBlock(12, "傅利叶智能 C轮 500-999人", [0.05, 0.41, 0.72, 0.44]),
      makeBlock(13, "今日活跃 公交34分钟 上海 X", [0.42, 0.46, 0.94, 0.49]),
    ];
    const cleanedJobs = parsePhoneJobCards(
      "boss",
      undefined,
      noisyBossBlocks,
      SAMPLE_SHA256,
      "2026-11-29T13:45:00.000Z",
    );
    assert.equal(cleanedJobs.length, 2);
    assert.equal(cleanedJobs[0]!.locationText, "嘉定区 徐行");
    assert.equal(cleanedJobs[1]!.locationText, "上海");

    // 2. Spotlight rendered '建议' / '在 App 中搜索' with zero local app match -> not_installed (NOT unknown)
    const liepinSuggestionsOnly: PhoneOcrBlock[] = [
      makeBlock(1, "建议", [0.06, 0.16, 0.2, 0.19]),
      makeBlock(2, "liepin", [0.16, 0.22, 0.4, 0.25]),
      makeBlock(3, "在 App 中搜索", [0.06, 0.36, 0.38, 0.39]),
      makeBlock(4, "搜索", [0.12, 0.9, 0.3, 0.94]),
    ];
    assert.equal(parseIosSpotlightDiscovery("liepin", liepinSuggestionsOnly).installState, "not_installed");

    // 3. searchJobs with pure ASCII keyword (".NET C#") sends mode: "unicode" on ios-continuity
    const searchTypeOpts: Array<{ text: string; mode?: string; submit?: boolean }> = [];
    let searchStage: "list" | "input" | "done" = "list";
    let keepsRecommendationFeed = true;
    let inputValue = "";
    const asciiSearchDriver: PhoneDriver = {
      getStatus: async () => ({
        ok: true,
        platform: "darwin",
        activeDeviceType: "ios-continuity",
        appleVisionAvailable: true,
        opencvAvailable: true,
        ready: true,
        permissions: { screenRecording: "granted", accessibility: "granted" },
        iosWindowFound: true,
        androidDevices: [],
      }),
      snapshotOnly: async () => ({ ok: true, imagePath: "/tmp/s.png", sha256: SAMPLE_SHA256 }),
      observe: async (opts) => {
        const blocks =
          searchStage === "input"
            ? [
                makeBlock(1, "BOSS直聘", [0.06, 0.04, 0.24, 0.065]),
                makeBlock(2, inputValue || "搜索职位", [0.14, 0.08, 0.64, 0.115]),
                makeBlock(3, "搜索", [0.82, 0.08, 0.94, 0.115]),
                makeBlock(4, "历史搜索", [0.06, 0.18, 0.28, 0.21]),
              ]
            : searchStage !== "done" ? REAL_BOSS_SCREENSHOT_BLOCKS
              : keepsRecommendationFeed
                ? [makeBlock(98, ".NET C#", [0.15, 0.06, 0.65, 0.083]), ...REAL_BOSS_SCREENSHOT_BLOCKS]
                : searchResultsFor(".NET C#");
        return {
          ok: true,
          deviceType: "ios-continuity",
          elapsedMs: 30,
          width: 588,
          height: 1298,
          sha256: SAMPLE_SHA256,
          ocrEngine: "apple-vision",
          blocks,
          cards:
            searchStage !== "input" && opts?.platform
              ? parsePhoneJobCards(opts.platform, undefined, blocks, SAMPLE_SHA256, "2026-11-29T13:45:00.000Z")
              : [],
          humanGate: null,
        };
      },
      tap: async () => {
        if (searchStage === "list") searchStage = "input";
        else if (searchStage === "input" && inputValue) searchStage = "done";
        return { ok: true };
      },
      tapByText: async () => ({ ok: true }),
      swipe: async () => ({ ok: true }),
      type: async (opts) => {
        searchTypeOpts.push({
          text: opts.text,
          ...(opts.mode ? { mode: opts.mode } : {}),
          ...(opts.submit !== undefined ? { submit: opts.submit } : {}),
        });
        if (searchStage === "input") inputValue = opts.text;
        return { ok: true };
      },
      key: async () => ({ ok: true }),
      close: async () => {},
    };
    const navAscii = createPhoneNavigator({
      driver: asciiSearchDriver,
      sleep: async () => {},
      settleMs: 0,
      launchSettleMs: 0,
      searchSettleMs: 0,
    });
    const wrongPage = await navAscii.searchJobs({ platform: "boss", keyword: ".NET C#" });
    assert.equal(wrongPage.error, "search_not_verified");
    assert.equal(wrongPage.cards.length, 0);
    keepsRecommendationFeed = false;
    inputValue = "";
    searchStage = "list";
    searchTypeOpts.length = 0;
    const searchRes = await navAscii.searchJobs({ platform: "boss", keyword: ".NET C#" });
    assert.equal(searchRes.ok, true);
    assert.deepEqual(searchTypeOpts, [{ text: ".NET C#", mode: "unicode", submit: false }]);
  });
});

describe("Phase 23 Upgrades: Zero-Focus Spotlight Enter Launch, Faster Scan Cadence & Clipped-Card Parser Polish", () => {
  it("launches Spotlight Top Hit via zero-focus key('enter') without any tap, and falls back to tap ONLY if Spotlight stays open", async () => {
    const homeBlocks: PhoneOcrBlock[] = [
      makeBlock(1, "微信", [0.08, 0.22, 0.2, 0.25]),
      makeBlock(2, "支付宝", [0.32, 0.22, 0.48, 0.25]),
      makeBlock(3, "地图", [0.56, 0.22, 0.68, 0.25]),
      makeBlock(4, "设置", [0.8, 0.22, 0.92, 0.25]),
      makeBlock(5, "相册", [0.08, 0.36, 0.2, 0.39]),
      makeBlock(6, "音乐", [0.32, 0.36, 0.44, 0.39]),
      makeBlock(7, "搜索", [0.42, 0.82, 0.58, 0.85]),
    ];
    const emptySpotlightBlocks: PhoneOcrBlock[] = [
      makeBlock(1, "搜索", [0.14, 0.08, 0.5, 0.11]),
      makeBlock(2, "取消", [0.82, 0.08, 0.94, 0.11]),
      makeBlock(3, "Siri 建议", [0.06, 0.16, 0.28, 0.19]),
    ];
    const bossSpotlightBlocks: PhoneOcrBlock[] = [
      makeBlock(1, "最佳搜索结果", [0.06, 0.16, 0.34, 0.19]),
      makeBlock(2, "BOSS直聘", [0.22, 0.22, 0.48, 0.255]),
      makeBlock(3, "boss — 打开", [0.16, 0.9, 0.62, 0.94]),
    ];

    // Case A: key("enter") launches BOSS directly in the background -> 0 tap calls, faster 280ms default settleMs & 550ms Enter check wait
    let stageA: "home" | "spotlight_empty" | "spotlight_boss" | "boss" = "home";
    const tapsA: Array<{ x?: number; y?: number }> = [];
    const keysA: string[] = [];
    const sleepsA: number[] = [];

    const enterLaunchDriver: PhoneDriver = {
      getStatus: async () => ({
        ok: true,
        platform: "darwin",
        activeDeviceType: "ios-continuity",
        appleVisionAvailable: true,
        opencvAvailable: true,
        ready: true,
        permissions: { screenRecording: "granted", accessibility: "granted" },
        iosWindowFound: true,
        androidDevices: [],
      }),
      snapshotOnly: async () => ({ ok: true, imagePath: `/tmp/${stageA}.png`, sha256: `sha-${stageA}` }),
      observe: async (opts) => {
        const blocks =
          stageA === "home"
            ? homeBlocks
            : stageA === "spotlight_empty"
              ? emptySpotlightBlocks
              : stageA === "spotlight_boss"
                ? bossSpotlightBlocks
                : REAL_BOSS_SCREENSHOT_BLOCKS;
        return {
          ok: true,
          deviceType: "ios-continuity",
          elapsedMs: 30,
          width: 588,
          height: 1298,
          sha256: `sha-${stageA}`,
          ocrEngine: "apple-vision",
          blocks,
          cards:
            stageA === "boss" && opts?.platform
              ? parsePhoneJobCards(opts.platform, undefined, blocks, SAMPLE_SHA256, "2026-11-29T14:30:00.000Z")
              : [],
          humanGate: null,
        };
      },
      tap: async (opts) => {
        tapsA.push({ x: opts.x, y: opts.y });
        return { ok: true };
      },
      tapByText: async () => ({ ok: true }),
      swipe: async () => ({ ok: true }),
      type: async (opts) => {
        if (stageA === "spotlight_empty" && opts.text === "boss") {
          stageA = "spotlight_boss";
        }
        return { ok: true };
      },
      key: async (opts) => {
        keysA.push(opts.key);
        if (stageA === "home" && opts.key === "spotlight") stageA = "spotlight_empty";
        if (stageA === "spotlight_boss" && opts.key === "enter") stageA = "boss";
        return { ok: true };
      },
      close: async () => {},
    };

    const navEnter = createPhoneNavigator({
      driver: enterLaunchDriver,
      sleep: async (ms) => {
        sleepsA.push(ms);
      },
    });
    const resEnter = await navEnter.launchApp({ platform: "boss" });
    assert.equal(resEnter.ok, true);
    assert.equal(resEnter.launched, true);
    assert.equal(resEnter.screenState, "target_app_job_list");
    assert.equal(tapsA.length, 0, "zero-focus Enter launch must NOT invoke mouse tap when Spotlight closes");
    assert.ok(keysA.includes("enter"), "must send key('enter') first in Spotlight");
    assert.ok(resEnter.trace.some((t) => t.action === "spotlight_enter_launch" && t.ok));
    assert.ok(sleepsA.includes(280), "default settleMs must be reduced to 280ms");
    assert.ok(sleepsA.includes(550), "Enter check wait must be capped at 550ms");

    // Case B: Spotlight remains open after key("enter") -> falls back to tap(spParsed.tapCenter) cleanly
    let stageB: "home" | "spotlight_empty" | "spotlight_boss" | "boss" = "home";
    const tapsB: Array<{ x?: number; y?: number }> = [];
    const keysB: string[] = [];

    const fallbackTapDriver: PhoneDriver = {
      ...enterLaunchDriver,
      observe: async (opts) => {
        const blocks =
          stageB === "home"
            ? homeBlocks
            : stageB === "spotlight_empty"
              ? emptySpotlightBlocks
              : stageB === "spotlight_boss"
                ? bossSpotlightBlocks
                : REAL_BOSS_SCREENSHOT_BLOCKS;
        return {
          ok: true,
          deviceType: "ios-continuity",
          elapsedMs: 30,
          width: 588,
          height: 1298,
          sha256: `sha-b-${stageB}`,
          ocrEngine: "apple-vision",
          blocks,
          cards:
            stageB === "boss" && opts?.platform
              ? parsePhoneJobCards(opts.platform, undefined, blocks, SAMPLE_SHA256, "2026-11-29T14:30:00.000Z")
              : [],
          humanGate: null,
        };
      },
      tap: async (opts) => {
        tapsB.push({ x: opts.x, y: opts.y });
        if (stageB === "spotlight_boss") stageB = "boss";
        return { ok: true };
      },
      type: async (opts) => {
        if (stageB === "spotlight_empty" && opts.text === "boss") stageB = "spotlight_boss";
        return { ok: true };
      },
      key: async (opts) => {
        keysB.push(opts.key);
        if (stageB === "home" && opts.key === "spotlight") stageB = "spotlight_empty";
        // Intentionally keep stageB === "spotlight_boss" on key("enter") to test tap fallback
        return { ok: true };
      },
    };

    const navFallback = createPhoneNavigator({
      driver: fallbackTapDriver,
      sleep: async () => {},
      settleMs: 0,
      launchSettleMs: 0,
      searchSettleMs: 0,
    });
    const resFallback = await navFallback.launchApp({ platform: "boss" });
    assert.equal(resFallback.ok, true);
    assert.equal(resFallback.launched, true);
    assert.equal(resFallback.screenState, "target_app_job_list");
    assert.ok(keysB.includes("enter"), "must try key('enter') before falling back to tap");
    assert.equal(tapsB.length, 1, "must fall back to a single tap when Spotlight stays open");
    assert.ok(resFallback.trace.some((t) => t.action === "spotlight_launch" && t.ok));
  });

  it("normalizes hyphenated '-13薪' salaries, cleans reply/typo location noise, and rejects clipped half-cards", () => {
    const capturedAt = "2026-11-29T14:32:00.000Z";

    // 1. Hyphenated '20-30K-13薪' + stray '-13薪' in title + reply/activity/typo location cleanup
    const blocks: PhoneOcrBlock[] = [
      // Card 1: '20-30K-13薪' normalized to '20-30K·13薪', '今日回复9次 上海X' -> '上海'
      makeBlock(1, "IT Engineer（MES 开发工程师）", [0.05, 0.16, 0.64, 0.195]),
      makeBlock(2, "20-30K-13薪", [0.7, 0.16, 0.94, 0.195]),
      makeBlock(3, "特斯拉 Tesla 已上市 10000人以上", [0.05, 0.205, 0.72, 0.235]),
      makeBlock(4, "陈女士·HR", [0.05, 0.25, 0.34, 0.28]),
      makeBlock(5, "今日回复9次 上海X", [0.56, 0.25, 0.94, 0.28]),

      // Card 2: stray '-13薪' attached to title + '今日活跌 浦东新区 康桥' -> '浦东新区 康桥'
      makeBlock(10, "IT Engineer（MES 开发工 -13薪", [0.05, 0.34, 0.66, 0.375]),
      makeBlock(11, "20-30K", [0.74, 0.34, 0.94, 0.375]),
      makeBlock(12, "上汽通用汽车 已上市 10000人以上", [0.05, 0.385, 0.72, 0.415]),
      makeBlock(13, "今日活跌 浦东新区 康桥", [0.46, 0.43, 0.94, 0.46]),

      // Card 3: '回复率高 5分钟前回复' / '刚刚回复 超快回复' location cleanup
      makeBlock(20, "工业软件架构师", [0.05, 0.52, 0.56, 0.555]),
      makeBlock(21, "35-50K-15薪", [0.68, 0.52, 0.94, 0.555]),
      makeBlock(22, "汇川技术股份有限公司 已上市", [0.05, 0.565, 0.72, 0.595]),
      makeBlock(23, "回复率高 5分钟前回复 浦东新区 张江", [0.36, 0.61, 0.94, 0.64]),

      makeBlock(30, "上位机开发工程师", [0.05, 0.7, 0.56, 0.735]),
      makeBlock(31, "25-40K", [0.72, 0.7, 0.94, 0.735]),
      makeBlock(32, "宇树科技 C轮 500-999人", [0.05, 0.745, 0.68, 0.775]),
      makeBlock(33, "刚刚回复 超快回复 杭州X", [0.42, 0.79, 0.94, 0.82]),
    ];

    const jobs = parsePhoneJobCards("boss", undefined, blocks, SAMPLE_SHA256, capturedAt);
    assert.equal(jobs.length, 4);

    assert.equal(jobs[0]!.title, "IT Engineer（MES 开发工程师）");
    assert.equal(jobs[0]!.salaryText, "20-30K·13薪");
    assert.equal(jobs[0]!.locationText, "上海");

    assert.equal(jobs[1]!.title, "IT Engineer（MES 开发工");
    assert.equal(jobs[1]!.title.includes("-13薪"), false);
    assert.equal(jobs[1]!.salaryText, "20-30K");
    assert.equal(jobs[1]!.locationText, "浦东新区 康桥");

    assert.equal(jobs[2]!.salaryText, "35-50K·15薪");
    assert.equal(jobs[2]!.locationText, "浦东新区 张江");

    assert.equal(jobs[3]!.locationText, "杭州");

    // 2. Clipped half-cards from mid-scroll viewport edges must be rejected cleanly
    const clippedSegments = [
      // Clipped location masquerading as row[0] title
      {
        index: 0,
        bbox: [0.04, 0.14, 0.96, 0.24] as [number, number, number, number],
        tapCenter: [0.4, 0.18] as [number, number],
        ocrLines: ["浦东新区 周浦 X", "上海某科技有限公司 已上市", "20-30K"],
        blocks: [
          makeBlock(101, "浦东新区 周浦 X", [0.05, 0.15, 0.58, 0.18]),
          makeBlock(102, "上海某科技有限公司 已上市", [0.05, 0.19, 0.68, 0.215]),
          makeBlock(103, "20-30K", [0.74, 0.19, 0.94, 0.215]),
        ],
      },
      // Clipped recruiter/猫头 line masquerading as row[0] title
      {
        index: 1,
        bbox: [0.04, 0.26, 0.96, 0.36] as [number, number, number, number],
        tapCenter: [0.4, 0.3] as [number, number],
        ocrLines: ["刈士•猫头限1", "上海某自动化集团", "18-28K"],
        blocks: [
          makeBlock(104, "刈士•猫头限1", [0.05, 0.27, 0.45, 0.3]),
          makeBlock(105, "上海某自动化集团", [0.05, 0.31, 0.6, 0.335]),
          makeBlock(106, "18-28K", [0.74, 0.31, 0.94, 0.335]),
        ],
      },
      // Clipped ultra-short fragment (< 3 chars) masquerading as title
      {
        index: 2,
        bbox: [0.04, 0.38, 0.96, 0.48] as [number, number, number, number],
        tapCenter: [0.4, 0.42] as [number, number],
        ocrLines: ["AB", "某科技股份有限公司", "25-35K"],
        blocks: [
          makeBlock(107, "AB", [0.05, 0.39, 0.16, 0.42]),
          makeBlock(108, "某科技股份有限公司", [0.05, 0.43, 0.6, 0.455]),
          makeBlock(109, "25-35K", [0.74, 0.43, 0.94, 0.455]),
        ],
      },
      // Valid full card right below clipped fragments -> MUST be preserved
      {
        index: 3,
        bbox: [0.04, 0.52, 0.96, 0.68] as [number, number, number, number],
        tapCenter: [0.4, 0.58] as [number, number],
        ocrLines: ["自动化控制系统工程师 22-35K-14薪", "中控技术股份有限公司 已上市", "浦东新区 康桥 X"],
        blocks: [
          makeBlock(110, "自动化控制系统工程师", [0.05, 0.53, 0.62, 0.56]),
          makeBlock(111, "22-35K-14薪", [0.68, 0.53, 0.94, 0.56]),
          makeBlock(112, "中控技术股份有限公司 已上市", [0.05, 0.58, 0.72, 0.61]),
          makeBlock(113, "浦东新区 康桥 X", [0.6, 0.63, 0.94, 0.66]),
        ],
      },
    ];

    const filteredJobs = parsePhoneJobCards("boss", clippedSegments, [], SAMPLE_SHA256, capturedAt);
    assert.equal(filteredJobs.length, 1, "all 3 clipped half-cards must be rejected while valid card is kept");
    assert.equal(filteredJobs[0]!.title, "自动化控制系统工程师");
    assert.equal(filteredJobs[0]!.salaryText, "22-35K·14薪");
    assert.equal(filteredJobs[0]!.locationText, "浦东新区 康桥");
  });
});

describe("Phase 24 Upgrades: Anchor Sync, In-App Spotlight, Jiggle Exit, 16-Page Sweep & Fast Collection", () => {
  it("discoverApps starting inside BOSS直聘 presses home FIRST before spotlight and discovers all 5 platforms cleanly", async () => {
    type Screen = "boss" | "home" | "spotlight";
    let screen: Screen = "boss";
    let typedQuery = "";
    const keyLog: string[] = [];
    const sleepLog: number[] = [];

    const homeBlocks: PhoneOcrBlock[] = [
      makeBlock(1, "微信", [0.08, 0.22, 0.2, 0.25]),
      makeBlock(2, "支付宝", [0.32, 0.22, 0.48, 0.25]),
      makeBlock(3, "地图", [0.56, 0.22, 0.68, 0.25]),
      makeBlock(4, "设置", [0.8, 0.22, 0.92, 0.25]),
      makeBlock(5, "相册", [0.08, 0.36, 0.2, 0.39]),
      makeBlock(6, "音乐", [0.32, 0.36, 0.44, 0.39]),
      makeBlock(7, "搜索", [0.42, 0.82, 0.58, 0.85]),
    ];

    const spotlightForQuery = (q: string): PhoneOcrBlock[] => {
      if (q === "51job") {
        return [
          makeBlock(1, "最佳搜索结果", [0.06, 0.16, 0.34, 0.19]),
          makeBlock(2, "前程无忧 51Job", [0.22, 0.22, 0.56, 0.255]),
          makeBlock(3, "打开", [0.8, 0.22, 0.93, 0.255]),
        ];
      }
      if (q === "liepin") {
        return [
          makeBlock(1, "建议", [0.06, 0.16, 0.2, 0.19]),
          makeBlock(2, "App Store", [0.06, 0.24, 0.32, 0.27]),
          makeBlock(3, "猎聘", [0.22, 0.3, 0.42, 0.335]),
          makeBlock(4, "获取", [0.8, 0.3, 0.94, 0.335]),
        ];
      }
      if (q === "linkedin") {
        return [
          makeBlock(1, "最佳搜索结果", [0.06, 0.16, 0.34, 0.19]),
          makeBlock(2, "LinkedIn", [0.22, 0.22, 0.48, 0.255]),
          makeBlock(3, "打开", [0.8, 0.22, 0.93, 0.255]),
        ];
      }
      if (q === "zhilianzhaopin") {
        return [
          makeBlock(1, "最佳搜索结果", [0.06, 0.16, 0.34, 0.19]),
          makeBlock(2, "智联招聘", [0.22, 0.22, 0.48, 0.255]),
          makeBlock(3, "打开", [0.8, 0.22, 0.93, 0.255]),
        ];
      }
      return [
        makeBlock(1, "搜索", [0.14, 0.08, 0.5, 0.11]),
        makeBlock(2, "取消", [0.82, 0.08, 0.94, 0.11]),
        makeBlock(3, "Siri 建议", [0.06, 0.16, 0.28, 0.19]),
      ];
    };

    const inAppDriver: PhoneDriver = {
      getStatus: async () => ({
        ok: true,
        platform: "darwin",
        activeDeviceType: "ios-continuity",
        appleVisionAvailable: true,
        opencvAvailable: true,
        ready: true,
        permissions: { screenRecording: "granted", accessibility: "granted" },
        iosWindowFound: true,
        androidDevices: [],
      }),
      snapshotOnly: async () => ({ ok: true, imagePath: `/tmp/${screen}.png`, sha256: `sha-${screen}` }),
      observe: async () => {
        const blocks =
          screen === "boss"
            ? REAL_BOSS_SCREENSHOT_BLOCKS
            : screen === "home"
              ? homeBlocks
              : spotlightForQuery(typedQuery);
        return {
          ok: true,
          deviceType: "ios-continuity",
          elapsedMs: 25,
          width: 588,
          height: 1298,
          sha256: `sha-${screen}-${typedQuery}`,
          ocrEngine: "apple-vision",
          blocks,
          cards: [],
          humanGate: null,
        };
      },
      tap: async () => ({ ok: true }),
      tapByText: async () => ({ ok: true }),
      swipe: async () => ({ ok: true }),
      type: async (opts) => {
        typedQuery = opts.text;
        return { ok: true };
      },
      key: async (opts) => {
        keyLog.push(opts.key);
        if (opts.key === "home") {
          screen = "home";
          typedQuery = "";
        } else if (opts.key === "spotlight") {
          // Real iOS: Spotlight ONLY opens cleanly from Home Screen, NOT while inside BOSS直聘
          if (screen === "home") {
            screen = "spotlight";
            typedQuery = "";
          }
        } else if (opts.key === "clear") {
          typedQuery = "";
        }
        return { ok: true };
      },
      close: async () => {},
    };

    const nav = createPhoneNavigator({
      driver: inAppDriver,
      sleep: async (ms) => {
        sleepLog.push(ms);
      },
    });
    const disc = await nav.discoverApps({ strategy: "auto" });
    assert.equal(disc.ok, true);
    assert.equal(disc.activePlatform, "boss");
    assert.equal(disc.apps.length, 5);
    assert.equal(disc.apps.find((a) => a.platform === "boss")?.installState, "installed");
    assert.equal(disc.apps.find((a) => a.platform === "boss")?.discoveryMethod, "foreground-ocr");
    assert.equal(disc.apps.find((a) => a.platform === "51job")?.installState, "installed");
    assert.equal(disc.apps.find((a) => a.platform === "liepin")?.installState, "not_installed");
    assert.equal(disc.apps.find((a) => a.platform === "linkedin")?.installState, "installed");
    assert.equal(disc.apps.find((a) => a.platform === "zhaopin")?.installState, "installed");

    const firstHomeIdx = keyLog.indexOf("home");
    const firstSpotlightIdx = keyLog.indexOf("spotlight");
    assert.ok(firstHomeIdx >= 0, "must press home when starting inside BOSS直聘");
    assert.ok(firstSpotlightIdx > firstHomeIdx, "must press home BEFORE pressing spotlight");
    assert.ok(sleepLog.includes(380), "must wait at least 380ms after returning home before Spotlight");
  });

  it("auto-exits iOS Jiggle/Edit Mode ('编辑' + '完成') via key('home') in both discoverApps and launchApp before opening Spotlight", async () => {
    const jiggleBlocks: PhoneOcrBlock[] = [
      makeBlock(1, "编辑", [0.06, 0.05, 0.2, 0.09]),
      makeBlock(2, "完成", [0.8, 0.05, 0.94, 0.09]),
      makeBlock(3, "微信", [0.08, 0.22, 0.2, 0.25]),
      makeBlock(4, "支付宝", [0.32, 0.22, 0.48, 0.25]),
      makeBlock(5, "设置", [0.76, 0.22, 0.9, 0.25]),
    ];
    const normalHomeBlocks: PhoneOcrBlock[] = [
      makeBlock(1, "微信", [0.08, 0.22, 0.2, 0.25]),
      makeBlock(2, "支付宝", [0.32, 0.22, 0.48, 0.25]),
      makeBlock(3, "地图", [0.56, 0.22, 0.68, 0.25]),
      makeBlock(4, "设置", [0.8, 0.22, 0.92, 0.25]),
      makeBlock(5, "相册", [0.08, 0.36, 0.2, 0.39]),
      makeBlock(6, "音乐", [0.32, 0.36, 0.44, 0.39]),
      makeBlock(7, "搜索", [0.42, 0.82, 0.58, 0.85]),
    ];
    const emptySpotlightBlocks: PhoneOcrBlock[] = [
      makeBlock(1, "搜索", [0.14, 0.08, 0.5, 0.11]),
      makeBlock(2, "取消", [0.82, 0.08, 0.94, 0.11]),
      makeBlock(3, "Siri 建议", [0.06, 0.16, 0.28, 0.19]),
    ];
    const bossSpotlightBlocks: PhoneOcrBlock[] = [
      makeBlock(1, "最佳搜索结果", [0.06, 0.16, 0.34, 0.19]),
      makeBlock(2, "BOSS直聘", [0.22, 0.22, 0.48, 0.255]),
      makeBlock(3, "boss — 打开", [0.16, 0.9, 0.62, 0.94]),
    ];

    assert.equal(isIosHomeJiggleMode(jiggleBlocks), true);
    assert.equal(isIosHomeJiggleMode(normalHomeBlocks), false);
    assert.equal(
      isIosHomeJiggleMode([
        makeBlock(1, "Edit", [0.06, 0.06, 0.22, 0.1]),
        makeBlock(2, "Done", [0.78, 0.06, 0.94, 0.1]),
      ]),
      true,
    );

    type Stage = "jiggle" | "home" | "spotlight_empty" | "spotlight_boss" | "boss";
    let stage: Stage = "jiggle";
    const keys: string[] = [];

    const jiggleDriver: PhoneDriver = {
      getStatus: async () => ({
        ok: true,
        platform: "darwin",
        activeDeviceType: "ios-continuity",
        appleVisionAvailable: true,
        opencvAvailable: true,
        ready: true,
        permissions: { screenRecording: "granted", accessibility: "granted" },
        iosWindowFound: true,
        androidDevices: [],
      }),
      snapshotOnly: async () => ({ ok: true, imagePath: `/tmp/${stage}.png`, sha256: `sha-${stage}` }),
      observe: async (opts) => {
        const blocks =
          stage === "jiggle"
            ? jiggleBlocks
            : stage === "home"
              ? normalHomeBlocks
              : stage === "spotlight_empty"
                ? emptySpotlightBlocks
                : stage === "spotlight_boss"
                  ? bossSpotlightBlocks
                  : REAL_BOSS_SCREENSHOT_BLOCKS;
        return {
          ok: true,
          deviceType: "ios-continuity",
          elapsedMs: 20,
          width: 588,
          height: 1298,
          sha256: `sha-${stage}`,
          ocrEngine: "apple-vision",
          blocks,
          cards:
            stage === "boss" && opts?.platform
              ? parsePhoneJobCards(opts.platform, undefined, blocks, SAMPLE_SHA256, "2026-11-29T15:10:00.000Z")
              : [],
          humanGate: null,
        };
      },
      tap: async () => ({ ok: true }),
      tapByText: async () => ({ ok: true }),
      swipe: async () => ({ ok: true }),
      type: async (opts) => {
        if (stage === "spotlight_empty" && opts.text === "boss") stage = "spotlight_boss";
        return { ok: true };
      },
      key: async (opts) => {
        keys.push(opts.key);
        if (opts.key === "home") {
          stage = "home";
        } else if (opts.key === "spotlight" && stage === "home") {
          stage = "spotlight_empty";
        } else if (opts.key === "enter" && stage === "spotlight_boss") {
          stage = "boss";
        }
        return { ok: true };
      },
      close: async () => {},
    };

    const nav = createPhoneNavigator({
      driver: jiggleDriver,
      sleep: async () => {},
      settleMs: 0,
      launchSettleMs: 0,
      searchSettleMs: 0,
    });

    // 1. discoverApps exits Jiggle mode via home FIRST, then opens Spotlight
    const discRes = await nav.discoverApps({ strategy: "auto", platforms: ["boss"] });
    assert.equal(discRes.ok, true);
    assert.equal(discRes.apps.find((a) => a.platform === "boss")?.installState, "installed");
    assert.equal(keys[0], "home", "discoverApps must exit Jiggle mode with home first");
    assert.equal(keys[1], "spotlight", "discoverApps must open Spotlight after exiting Jiggle mode");
    assert.ok(discRes.trace.some((t) => t.action === "exit_jiggle_mode" && t.ok));

    // 2. launchApp exits Jiggle mode via home FIRST, then opens Spotlight and launches BOSS
    stage = "jiggle";
    keys.length = 0;
    const launchRes = await nav.launchApp({ platform: "boss" });
    assert.equal(launchRes.ok, true);
    assert.equal(launchRes.launched, true);
    assert.equal(launchRes.screenState, "target_app_job_list");
    assert.equal(keys[0], "home", "launchApp must exit Jiggle mode with home first");
    assert.equal(keys[1], "spotlight", "launchApp must open Spotlight after exiting Jiggle mode");
    assert.ok(launchRes.trace.some((t) => t.action === "exit_jiggle_mode" && t.ok));
  });

  it("sweeps up to 16 Home Screen pages after jumping to Page 1 with double Home and finds LinkedIn on Page 8 & BOSS直聘 on Page 11", async () => {
    const pages: PhoneOcrBlock[][] = [];
    for (let i = 1; i <= 13; i += 1) {
      const base: PhoneOcrBlock[] = [
        makeBlock(1, `工具${i}A`, [0.08, 0.22, 0.24, 0.25]),
        makeBlock(2, `工具${i}B`, [0.34, 0.22, 0.5, 0.25]),
        makeBlock(3, `工具${i}C`, [0.6, 0.22, 0.76, 0.25]),
        makeBlock(4, `工具${i}D`, [0.8, 0.22, 0.94, 0.25]),
        makeBlock(5, `应用${i}E`, [0.08, 0.36, 0.24, 0.39]),
        makeBlock(6, `应用${i}F`, [0.34, 0.36, 0.5, 0.39]),
        makeBlock(7, "搜索", [0.42, 0.82, 0.58, 0.85]),
      ];
      if (i === 8) {
        base.push(makeBlock(20, "LinkedIn", [0.58, 0.36, 0.76, 0.39]));
      }
      if (i === 11) {
        base.push(makeBlock(21, "BOSS直聘", [0.58, 0.36, 0.78, 0.39]));
      }
      if (i === 13) {
        base.push(makeBlock(22, "App 资源库", [0.3, 0.08, 0.7, 0.12]));
      }
      pages.push(base);
    }

    // Start on Page 5 (0-based index 4) to prove double Home jumps cleanly back to Page 1!
    let pageIdx = 4;
    let homeCount = 0;
    const sweepDriver: PhoneDriver = {
      getStatus: async () => ({
        ok: true,
        platform: "darwin",
        activeDeviceType: "ios-continuity",
        appleVisionAvailable: true,
        opencvAvailable: true,
        ready: true,
        permissions: { screenRecording: "granted", accessibility: "granted" },
        iosWindowFound: true,
        androidDevices: [],
      }),
      snapshotOnly: async () => ({ ok: true, imagePath: `/tmp/p${pageIdx}.png`, sha256: `sha-p${pageIdx}` }),
      observe: async () => ({
        ok: true,
        deviceType: "ios-continuity",
        elapsedMs: 15,
        width: 588,
        height: 1298,
        sha256: `sha-home-page-${pageIdx + 1}`,
        ocrEngine: "apple-vision",
        blocks: pages[pageIdx]!,
        cards: [],
        humanGate: null,
      }),
      tap: async () => ({ ok: true }),
      tapByText: async () => ({ ok: true }),
      swipe: async (opts) => {
        if (opts.from[0] > 0.7 && opts.to[0] < 0.3 && pageIdx < pages.length - 1) {
          pageIdx += 1;
        }
        return { ok: true };
      },
      type: async () => ({ ok: true }),
      key: async (opts) => {
        if (opts.key === "home") {
          homeCount += 1;
          pageIdx = 0;
        }
        return { ok: true };
      },
      close: async () => {},
    };

    const nav = createPhoneNavigator({
      driver: sweepDriver,
      sleep: async () => {},
      settleMs: 0,
      launchSettleMs: 0,
      searchSettleMs: 0,
    });
    const res = await nav.discoverApps({
      strategy: "homescreen",
      platforms: ["linkedin", "boss"],
    });
    assert.equal(res.ok, true);
    assert.equal(homeCount, 2, "must press home twice before starting Home Screen sweep to jump to Page 1");
    const linkedin = res.apps.find((a) => a.platform === "linkedin");
    const boss = res.apps.find((a) => a.platform === "boss");
    assert.equal(linkedin?.installState, "installed");
    assert.equal(linkedin?.homePage, 8);
    assert.equal(boss?.installState, "installed");
    assert.equal(boss?.homePage, 11);
    assert.ok(res.trace.some((t) => t.detail.includes("桌面第 8 页发现：LinkedIn")));
    assert.ok(res.trace.some((t) => t.detail.includes("桌面第 11 页发现：BOSS直聘")));
  });

  it("offers partial results for review without reporting a failed collection as completed", () => {
    const failed = { sessionId: "partial-phone", status: "error" as const, jobs: [] };
    assert.equal(projectPhoneCollectionAgUi(failed).action, null);
    const partial = projectPhoneCollectionAgUi({
      ...failed, reviewedJobs: [{ review: { status: "pending" } }, { review: { status: "excluded" } }],
    });
    assert.equal(partial.status, "failed");
    assert.equal(partial.action, "review");
    assert.equal(partial.taskId, failed.sessionId);
    assert.equal(partial.phoneCollection?.reviewable, 1);
  });

  it("targets iOS tap, swipe and back independently of the visible mirror position, closes the vision bridge, and uses faster collector stride", async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "phone-use-p24-anchor-"));
    const daemonCommands: Array<Record<string, unknown>> = [];
    let currentAnchor: { screenX: number; screenY: number; width: number; height: number } | null = {
      screenX: 120,
      screenY: 88,
      width: 340,
      height: 736,
    };
    let visionCloseCalled = false;

    try {
      const baseBridge = createVisionBridge({
        platform: "darwin",
        tempDir: path.join(tmpRoot, "frames"),
        existsSync: () => false,
        ensureHelperBinary: async () => ({ binaryPath: "/mock/iphone-mirror-helper" }),
        execFile: async () => ({ code: 0, stdout: JSON.stringify({ ok: true }), stderr: "" }),
      });
      const wrappedBridge = {
        ...baseBridge,
        close: async () => {
          visionCloseCalled = true;
          await baseBridge.close?.();
        },
      };

      const parked: unknown[] = [];
      const mockMirror: DeviceMirrorService & {
        getIosAnchorRect: () => { screenX: number; screenY: number; width: number; height: number } | null;
      } = {
        getStatus: async () => createMockMirrorStatus(),
        launch: async (target) => ({ ok: true, launched: target, status: createMockMirrorStatus() }),
        openPrivacy: async (pane) => ({ ok: true, pane }),
        hideNativeWindow: async (point) => { parked.push(point); return { ok: true }; },
        showNativeWindow: async () => assert.fail("Background collection must never raise iPhone Mirroring"),
        getLatestIosFramePng: async () => null,
        getIosAnchorRect: () => currentAnchor,
        connectAndroid: async () => ({ ok: true, output: "", status: createMockMirrorStatus() }),
        startStreamSession: async () => ({ close() {} }),
      };

      const driver = createPhoneDriver({
        deviceMirrorService: mockMirror,
        visionBridge: wrappedBridge,
        spawnProcess: () => {
          const stdin = new PassThrough();
          const stdout = new PassThrough();
          stdin.on("data", (chunk: Buffer) => {
            for (const line of chunk.toString("utf8").split("\n").filter(Boolean)) {
              daemonCommands.push(JSON.parse(line));
              stdout.write(JSON.stringify({ ok: true }) + "\n");
            }
          });
          return Object.assign(new EventEmitter(), {
            stdin,
            stdout,
            stderr: new PassThrough(),
            exitCode: null,
            signalCode: null,
            kill() {
              return true;
            },
          }) as never;
        },
      });

      const stripId = (cmd: Record<string, unknown>) => {
        assert.equal(typeof cmd.id, "number");
        const { id: _id, ...rest } = cmd;
        return rest;
      };
      await driver.tap({ x: 0.4, y: 0.3 });
      await driver.swipe({ from: [0.5, 0.8], to: [0.5, 0.2], durationMs: 260 });
      currentAnchor = { screenX: 460, screenY: 100, width: 340, height: 736 };
      await driver.key({ key: "back" });
      assert.deepEqual(parked, [{ parkX: 120, parkY: 88 }]);
      assert.deepEqual(daemonCommands.map(stripId), [
        { type: "tap", nx: 0.4, ny: 0.3, button: "left", background: true },
        { type: "swipe", fromX: 0.5, fromY: 0.8, toX: 0.5, toY: 0.2, durationMs: 260, background: true },
        { type: "action", action: "back", background: true },
      ]);

      await driver.close();
      assert.equal(visionCloseCalled, true, "driver.close() must call vision.close?.()");
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }

    // Verify collector uses faster scroll stride [0.5, 0.80] -> [0.5, 0.20] @ 260ms and skips redundant checkStability after first scroll
    const recordedSwipes: Array<{ from: [number, number]; to: [number, number]; durationMs?: number }> = [];
    let stabilityCalls = 0;
    const fastDriver: PhoneDriver = {
      getStatus: async () => ({
        ok: true,
        platform: "darwin",
        activeDeviceType: "ios-continuity",
        appleVisionAvailable: true,
        opencvAvailable: true,
        ready: true,
        permissions: { screenRecording: "granted", accessibility: "granted" },
        iosWindowFound: true,
        androidDevices: [],
      }),
      snapshotOnly: async () => ({ ok: true, imagePath: "/tmp/fast-snap.png", sha256: SAMPLE_SHA256 }),
      observe: async (opts) => ({
        ok: true,
        deviceType: "ios-continuity",
        elapsedMs: 20,
        width: 588,
        height: 1298,
        sha256: SAMPLE_SHA256,
        imagePath: "/tmp/fast-obs.png",
        ocrEngine: "apple-vision",
        blocks: REAL_BOSS_SCREENSHOT_BLOCKS,
        cards: opts?.platform
          ? parsePhoneJobCards(opts.platform, undefined, REAL_BOSS_SCREENSHOT_BLOCKS, SAMPLE_SHA256, "2026-11-29T15:15:00.000Z")
          : [],
        humanGate: null,
      }),
      tap: async () => ({ ok: true }),
      tapByText: async () => ({ ok: true }),
      swipe: async (opts) => {
        recordedSwipes.push({ from: opts.from, to: opts.to, durationMs: opts.durationMs });
        return { ok: true };
      },
      type: async () => ({ ok: true }),
      key: async () => ({ ok: true }),
      close: async () => {},
    };

    const collector = createPhoneJobCollector({
      driver: fastDriver,
      visionBridge: {
        checkStability: async () => {
          stabilityCalls += 1;
          return { ok: true, stable: true, diffScore: 0, changedRatio: 0 };
        },
        checkScrollDelta: async () => ({
          ok: true,
          deltaYNorm: 0.52,
          confidence: 0.95,
          reachedBottom: false,
          diffScore: 0.25,
        }),
      },
      sleep: async () => {},
      readingDelayMs: () => 0,
      stabilityPollDelayMs: 0,
      detailSettleDelayMs: 0,
    });

    const started = await collector.startCollection("owner-fast", {
      platform: "boss",
      maxJobs: 20,
      autoNavigate: false,
      autoRun: false,
    });
    await collector.stepCollection("owner-fast", started.session.sessionId);
    await collector.stepCollection("owner-fast", started.session.sessionId);
    assert.equal(recordedSwipes.length, 2);
    assert.deepEqual(recordedSwipes[0], { from: [0.5, 0.8], to: [0.5, 0.2], durationMs: 260 });
    assert.equal(
      stabilityCalls,
      0,
      "collector must skip redundant waitForFrameStability before observe once scrollCount > 0",
    );
    await collector.close();
  });
});

describe("Phase 25 Upgrades: Layout-Safe Jiggle Guard, Wallpaper/Pinyin Resilience & Multimodal VLM Co-Pilot", () => {
  it("resists newspaper wallpaper hyphens, merges stacked 'BOSS'+'直聘' icon blocks & multi-column captions, and protects Home Screen layout with in-place Done exit + Jiggle Freeze Guard", async () => {
    // 1. Newspaper wallpaper with hyphenated English text at bottom must remain home_screen (NOT spotlight_search!)
    const newspaperHomePage2: PhoneOcrBlock[] = [
      makeBlock(1, "13:29", [0.1, 0.03, 0.22, 0.055]),
      makeBlock(2, "：InvestBrain.", [0.05, 0.21, 0.26, 0.23]),
      makeBlock(3, "4 ReactN.•", [0.28, 0.21, 0.45, 0.23]),
      makeBlock(4, "5个人所….", [0.54, 0.21, 0.67, 0.23]),
      makeBlock(5, "4.wPsOf...", [0.71, 0.21, 0.89, 0.23]),
      makeBlock(6, "大众点评", [0.32, 0.32, 0.45, 0.34]),
      makeBlock(7, "淘宝闪购", [0.54, 0.32, 0.67, 0.34]),
      makeBlock(8, "小 菜鸟", [0.75, 0.32, 0.86, 0.34]),
      // Stacked in-icon blocks on BOSS直聘 teal icon while newspaper print corrupted caption below!
      makeBlock(9, "BOSS", [0.765, 0.363, 0.898, 0.384]),
      makeBlock(10, "直聘", [0.762, 0.388, 0.891, 0.418]),
      // Wallpaper-merged 3-column caption row (> 28 chars) containing 猎聘 in column 3!
      makeBlock(11, "联想 mead weiphidne 猎聘 水印相机Part（..", [0.35, 0.75, 0.93, 0.775]),
      // Newspaper English hyphen at y = 0.88 that previously triggered false-positive Spotlight!
      makeBlock(12, "twenty-five - years of print", [0.18, 0.87, 0.78, 0.895]),
    ];

    assert.equal(isSpotlightOpen(newspaperHomePage2), false, "newspaper hyphen must NEVER trigger Spotlight");
    const cls = classifyScreenState(newspaperHomePage2);
    assert.equal(cls.state, "home_screen");
    const icons = detectVisibleHomeAppIcons(newspaperHomePage2);
    const bossIcon = icons.find((i) => i.platform === "boss");
    const liepinIcon = icons.find((i) => i.platform === "liepin");
    assert.ok(bossIcon, "must detect stacked 'BOSS' + '直聘' inside icon graphic");
    assert.ok(bossIcon.iconCenter[0] > 0.75 && bossIcon.iconCenter[1] > 0.36 && bossIcon.iconCenter[1] < 0.42);
    assert.ok(liepinIcon, "must extract 猎聘 from merged multi-column newspaper row");

    // 2. Mid-sweep Jiggle Mode on Page 2 taps top-right '完成' IN PLACE (without pressing Home back to Page 1!)
    //    AND Hard Jiggle Freeze Guard blocks all swipes/taps if Jiggle Mode fails to clear!
    let currentPage = 0;
    let page2Jiggle = true;
    const tappedCoords: Array<[number, number]> = [];
    const swipedCoords: Array<{ from: [number, number]; to: [number, number] }> = [];
    const homePage1Blocks: PhoneOcrBlock[] = [
      makeBlock(1, "美团", [0.08, 0.22, 0.2, 0.25]),
      makeBlock(2, "音乐", [0.32, 0.22, 0.44, 0.25]),
      makeBlock(3, "高德地图", [0.56, 0.22, 0.7, 0.25]),
      makeBlock(4, "滴滴", [0.8, 0.22, 0.92, 0.25]),
      makeBlock(5, "携程旅行", [0.08, 0.5, 0.22, 0.53]),
      makeBlock(6, "TikTok", [0.32, 0.5, 0.46, 0.53]),
      makeBlock(7, "电鸭", [0.8, 0.5, 0.92, 0.53]),
    ];

    const layoutSafeDriver: PhoneDriver = {
      getStatus: async () => ({
        ok: true,
        platform: "darwin",
        activeDeviceType: "ios-continuity",
        appleVisionAvailable: true,
        opencvAvailable: true,
        ready: true,
        permissions: { screenRecording: "granted", accessibility: "granted" },
        iosWindowFound: true,
        androidDevices: [],
      }),
      snapshotOnly: async () => ({ ok: true, imagePath: "/tmp/p.png", sha256: `sha-${currentPage}` }),
      observe: async (opts) => {
        if (currentPage === 99) {
          return {
            ok: true,
            deviceType: "ios-continuity",
            elapsedMs: 15,
            width: 588,
            height: 1298,
            sha256: SAMPLE_SHA256,
            ocrEngine: "apple-vision",
            blocks: REAL_BOSS_SCREENSHOT_BLOCKS,
            cards: opts?.platform
              ? parsePhoneJobCards(opts.platform, undefined, REAL_BOSS_SCREENSHOT_BLOCKS, SAMPLE_SHA256, "2026-12-01T06:00:00.000Z")
              : [],
            humanGate: null,
          };
        }
        const blocks =
          currentPage === 0
            ? homePage1Blocks
            : page2Jiggle
              ? [
                  makeBlock(90, "编辑", [0.06, 0.05, 0.2, 0.09]),
                  makeBlock(91, "完成", [0.8, 0.05, 0.94, 0.09]),
                  ...newspaperHomePage2,
                ]
              : newspaperHomePage2;
        return {
          ok: true,
          deviceType: "ios-continuity",
          elapsedMs: 15,
          width: 588,
          height: 1298,
          sha256: `sha-p${currentPage}-${page2Jiggle ? "jig" : "ok"}`,
          ocrEngine: "apple-vision",
          blocks,
          cards: [],
          humanGate: null,
        };
      },
      tap: async (opts) => {
        if (typeof opts.x === "number" && typeof opts.y === "number") {
          tappedCoords.push([opts.x, opts.y]);
          // Tapping '完成' at top-right clears jiggle mode IN PLACE on Page 2!
          if (opts.x > 0.75 && opts.y < 0.14) {
            page2Jiggle = false;
          } else if (currentPage === 1 && !page2Jiggle && opts.x > 0.75) {
            currentPage = 99; // BOSS直聘 launched!
          }
        }
        return { ok: true };
      },
      tapByText: async () => ({ ok: true }),
      swipe: async (opts) => {
        swipedCoords.push({ from: opts.from, to: opts.to });
        if (currentPage === 0) currentPage = 1;
        return { ok: true };
      },
      type: async () => ({ ok: true }),
      key: async (opts) => {
        // Real iOS behavior: pressing Home jumps back to Page 1!
        if (opts.key === "home") currentPage = 0;
        return { ok: true };
      },
      close: async () => {},
    };

    const nav = createPhoneNavigator({
      driver: layoutSafeDriver,
      sleep: async () => {},
      settleMs: 0,
      launchSettleMs: 0,
      searchSettleMs: 0,
    });
    const launchRes = await nav.launchApp({ platform: "boss" });
    assert.equal(launchRes.ok, true, "must exit Jiggle Mode in place on Page 2 and launch BOSS直聘");
    assert.equal(
      swipedCoords[0]?.from[1],
      0.812,
      "Home Screen page-turn swipe must stay in empty inter-band gap y=0.812, never on icon rows",
    );

    // 3. Hard Jiggle Freeze Guard: if Jiggle Mode refuses to exit, ZERO swipes or icon taps may occur!
    let stuckJiggleSwipes = 0;
    let stuckJiggleIconTaps = 0;
    const stuckJiggleDriver: PhoneDriver = {
      ...layoutSafeDriver,
      observe: async () => ({
        ok: true,
        deviceType: "ios-continuity",
        elapsedMs: 10,
        width: 588,
        height: 1298,
        sha256: "sha-stuck-jiggle",
        ocrEngine: "apple-vision",
        blocks: [
          makeBlock(1, "编辑", [0.06, 0.05, 0.2, 0.09]),
          makeBlock(2, "完成", [0.8, 0.05, 0.94, 0.09]),
          ...newspaperHomePage2,
        ],
        cards: [],
        humanGate: null,
      }),
      tap: async (opts) => {
        if (typeof opts.y === "number" && opts.y >= 0.14) {
          stuckJiggleIconTaps += 1;
        }
        return { ok: true };
      },
      swipe: async () => {
        stuckJiggleSwipes += 1;
        return { ok: true };
      },
    };
    const stuckNav = createPhoneNavigator({
      driver: stuckJiggleDriver,
      sleep: async () => {},
      settleMs: 0,
      launchSettleMs: 0,
      searchSettleMs: 0,
    });
    const stuckDisc = await stuckNav.discoverApps({ strategy: "homescreen", platforms: ["boss"] });
    assert.equal(stuckJiggleSwipes, 0, "must NEVER swipe when Home Screen remains in Jiggle Mode");
    assert.equal(stuckJiggleIconTaps, 0, "must NEVER tap app icons when Home Screen remains in Jiggle Mode");
    assert.ok(stuckDisc.trace.some((t) => t.action === "jiggle_freeze_guard"));
  });

  it("recovers '猎聘' via Spotlight CJK paste retry + VLM Home-Screen grounding, rejects hallucinated tax/shopping icons, and self-heals stuck detail/search pages", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "phone-use-p25-vlm-"));
    const samplePng = path.join(tmpDir, "screen.png");
    await fs.writeFile(samplePng, Buffer.from("89504e470d0a1a0a", "hex"));

    try {
      // 1. PhoneVisionAdvisor unit test: local Ollama vision + anti-hallucination guard + CAPTCHA/write-CTA safety
      let vlmMode: "home" | "detail_recover" | "captcha" | "forbidden_cta" = "home";
      const mockVlmFetch: typeof globalThis.fetch = async (input) => {
        const url = String(input);
        if (url.endsWith("/api/tags")) {
          return new Response(
            JSON.stringify({
              models: [{ name: "gemma4:e2b-it-qat", capabilities: ["completion", "vision"] }],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (vlmMode === "home") {
          // Slot 3 has OCR '个人所得税' (must be rejected!), Slot 8 genuinely has 猎聘!
          return new Response(
            JSON.stringify({
              message: {
                content: JSON.stringify({
                  jiggleMode: false,
                  found: [
                    { slot: 3, platform: "zhaopin", label: "个人所得税", confidence: 0.9 },
                    { slot: 8, platform: "liepin", label: "猎聘", confidence: 0.94 },
                  ],
                }),
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (vlmMode === "captcha") {
          return new Response(
            JSON.stringify({
              message: {
                content: JSON.stringify({
                  screenState: "human_gate",
                  humanGateReason: "captcha",
                  action: "pause_human",
                  reason: "检测到图形滑块验证",
                }),
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (vlmMode === "forbidden_cta") {
          // Attempt to tap forbidden CTA '立即沟通' at (0.5, 0.92) -> MUST be blocked by safety filter!
          return new Response(
            JSON.stringify({
              message: {
                content: JSON.stringify({
                  screenState: "target_app_job_detail",
                  action: "tap_point",
                  x: 0.5,
                  y: 0.92,
                  reason: "bad tap on apply button",
                }),
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            message: {
              content: JSON.stringify({
                screenState: "target_app_job_detail",
                humanGateReason: null,
                action: "tap_candidate",
                candidateId: 91,
                reason: "点击左上角返回箭头回到岗位列表",
              }),
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      };

      const advisor = createPhoneVisionAdvisor({ fetch: mockVlmFetch });
      const health = await advisor.checkHealth();
      assert.equal(health.available, true);
      assert.equal(health.modelName, "gemma4:e2b-it-qat");

      const homeBlocksWithTaxApp: PhoneOcrBlock[] = [
        // Slot 3 is at (0.616, 0.148) -> '个人所得税'
        makeBlock(1, "个人所得税", [0.55, 0.16, 0.68, 0.19]),
      ];
      const located = await advisor.locateAppsOnScreen({
        imagePath: samplePng,
        blocks: homeBlocksWithTaxApp,
        targetPlatforms: ["zhaopin", "liepin"],
        context: "home_screen",
      });
      assert.equal(located.ok, true);
      assert.equal(
        located.icons.some((i) => i.platform === "zhaopin"),
        false,
        "must reject hallucinated recruitment match over '个人所得税' slot",
      );
      assert.equal(located.icons.find((i) => i.platform === "liepin")?.slot, 8);

      // Verify VLM safety blocks forbidden write CTA coordinates and pauses on CAPTCHA
      vlmMode = "forbidden_cta";
      const blockedDiag = await advisor.diagnoseStuckScreen({
        imagePath: samplePng,
        blocks: [makeBlock(1, "立即沟通", [0.15, 0.88, 0.85, 0.96])],
        platform: "boss",
        goal: "exit_detail",
      });
      assert.equal(blockedDiag.action.kind, "none", "VLM must NEVER be allowed to tap 立即沟通");

      vlmMode = "captcha";
      const captchaDiag = await advisor.diagnoseStuckScreen({
        imagePath: samplePng,
        blocks: [],
        platform: "boss",
        goal: "reach_job_list",
      });
      assert.equal(captchaDiag.action.kind, "pause_human");

      // 2. End-to-end Screenshot 2 reproduction:
      //    'liepin' Pinyin commit misses in Spotlight (no '获取' button) -> retries CJK '猎聘' paste + VLM Home Sweep -> finds 猎聘!
      vlmMode = "home";
      let spOpen = false;
      let spQuery = "";
      let spMode = "";
      let pinyinCommitted = false;
      const typeHistory: Array<{ text: string; mode?: string }> = [];

      const liepinDriver: PhoneDriver = {
        getStatus: async () => ({
          ok: true,
          platform: "darwin",
          activeDeviceType: "ios-continuity",
          appleVisionAvailable: true,
          opencvAvailable: true,
          ready: true,
          permissions: { screenRecording: "granted", accessibility: "granted" },
          iosWindowFound: true,
          androidDevices: [],
        }),
        snapshotOnly: async () => ({ ok: true, imagePath: samplePng, sha256: "sha-lp" }),
        observe: async () => {
          if (spOpen) {
            if (spQuery === "liepin" && !pinyinCommitted) {
              return {
                ok: true,
                deviceType: "ios-continuity",
                elapsedMs: 15,
                width: 588,
                height: 1298,
                sha256: "sha-lp-pinyin",
                imagePath: samplePng,
                ocrEngine: "apple-vision",
                blocks: [
                  makeBlock(1, "1 猎聘", [0.06, 0.85, 0.36, 0.89]),
                  makeBlock(2, "liepin", [0.16, 0.9, 0.46, 0.94]),
                ],
                cards: [],
                humanGate: null,
              };
            }
            if (spQuery === "liepin" && pinyinCommitted) {
              // Non-authoritative Spotlight miss (only '建议' + '在 App 中搜索', NO '获取'!)
              return {
                ok: true,
                deviceType: "ios-continuity",
                elapsedMs: 15,
                width: 588,
                height: 1298,
                sha256: "sha-lp-miss",
                imagePath: samplePng,
                ocrEngine: "apple-vision",
                blocks: [
                  makeBlock(1, "建议", [0.06, 0.16, 0.2, 0.19]),
                  makeBlock(2, "在 App 中搜索", [0.06, 0.36, 0.38, 0.39]),
                  makeBlock(3, "搜索", [0.12, 0.9, 0.3, 0.94]),
                ],
                cards: [],
                humanGate: null,
              };
            }
            if (spQuery === "猎聘" && spMode === "paste") {
              //Suppose Universal Clipboard is off so Spotlight stays non-authoritative -> triggers VLM Home Sweep!
              return {
                ok: true,
                deviceType: "ios-continuity",
                elapsedMs: 15,
                width: 588,
                height: 1298,
                sha256: "sha-lp-cjk-off",
                imagePath: samplePng,
                ocrEngine: "apple-vision",
                blocks: [
                  makeBlock(1, "建议", [0.06, 0.16, 0.2, 0.19]),
                  makeBlock(2, "搜索", [0.12, 0.9, 0.3, 0.94]),
                ],
                cards: [],
                humanGate: null,
              };
            }
            return {
              ok: true,
              deviceType: "ios-continuity",
              elapsedMs: 15,
              width: 588,
              height: 1298,
              sha256: "sha-sp-open",
              imagePath: samplePng,
              ocrEngine: "apple-vision",
              blocks: [
                makeBlock(1, "搜索", [0.14, 0.08, 0.5, 0.11]),
                makeBlock(2, "取消", [0.82, 0.08, 0.94, 0.11]),
              ],
              cards: [],
              humanGate: null,
            };
          }
          // Home screen where 猎聘 icon label was obscured by wallpaper, so VLM spots slot #8!
          return {
            ok: true,
            deviceType: "ios-continuity",
            elapsedMs: 15,
            width: 588,
            height: 1298,
            sha256: "sha-home-vlm",
            imagePath: samplePng,
            ocrEngine: "apple-vision",
            blocks: [
              makeBlock(1, "微信", [0.08, 0.15, 0.2, 0.18]),
              makeBlock(2, "支付宝", [0.32, 0.15, 0.48, 0.18]),
              makeBlock(3, "个人所得税", [0.55, 0.16, 0.68, 0.19]),
              makeBlock(4, "设置", [0.8, 0.15, 0.92, 0.18]),
              makeBlock(5, "相册", [0.08, 0.4, 0.2, 0.43]),
              makeBlock(6, "日历", [0.32, 0.4, 0.44, 0.43]),
            ],
            cards: [],
            humanGate: null,
          };
        },
        tap: async () => ({ ok: true }),
        tapByText: async () => ({ ok: true }),
        swipe: async () => ({ ok: true }),
        type: async (opts) => {
          typeHistory.push({ text: opts.text, ...(opts.mode ? { mode: opts.mode } : {}) });
          spQuery = opts.text;
          spMode = opts.mode ?? "";
          pinyinCommitted = false;
          return { ok: true };
        },
        key: async (opts) => {
          if (opts.key === "spotlight") spOpen = true;
          if (opts.key === "home") spOpen = false;
          if (opts.key === "enter") pinyinCommitted = true;
          return { ok: true };
        },
        close: async () => {},
      };

      const navWithVlm = createPhoneNavigator({
        driver: liepinDriver,
        visionAdvisor: advisor,
        sleep: async () => {},
        settleMs: 0,
        launchSettleMs: 0,
        searchSettleMs: 0,
      });
      const disc = await navWithVlm.discoverApps({ strategy: "auto", platforms: ["liepin"] });
      assert.equal(disc.ok, true);
      assert.ok(
        typeHistory.some((t) => t.text === "猎聘" && t.mode === "paste"),
        "must retry Spotlight with exact Chinese name '猎聘' when ASCII Pinyin commit fails",
      );
      assert.equal(disc.apps[0]?.installState, "installed", "must find 猎聘 via Home Screen + VLM instead of false 未安装");
      assert.equal(disc.apps[0]?.discoveryMethod, "homescreen-vlm");

      // 3. Collector stuck on BOSS直聘 job detail page where edge-swipe 'back' fails -> taps top-left '<' chevron [0.065, 0.072] and collects!
      let stuckInDetail = true;
      const detailTaps: Array<[number, number]> = [];
      const stuckDetailDriver: PhoneDriver = {
        ...liepinDriver,
        observe: async (opts) => {
          const blocks = stuckInDetail
            ? [
                makeBlock(1, "BOSS直聘", [0.38, 0.03, 0.62, 0.055]),
                makeBlock(2, "C#/.NET开发工程师 (外企)", [0.06, 0.14, 0.68, 0.18]),
                makeBlock(3, "14-19K·13薪", [0.7, 0.14, 0.94, 0.18]),
                makeBlock(4, "职位详情", [0.06, 0.36, 0.28, 0.39]),
                makeBlock(5, "立即沟通", [0.12, 0.88, 0.88, 0.95]),
              ]
            : REAL_BOSS_SCREENSHOT_BLOCKS;
          return {
            ok: true,
            deviceType: "ios-continuity",
            elapsedMs: 15,
            width: 588,
            height: 1298,
            sha256: stuckInDetail ? "sha-detail" : SAMPLE_SHA256,
            imagePath: samplePng,
            ocrEngine: "apple-vision",
            blocks,
            cards:
              !stuckInDetail && opts?.platform
                ? parsePhoneJobCards(opts.platform, undefined, blocks, SAMPLE_SHA256, "2026-12-01T06:05:00.000Z")
                : [],
            humanGate: null,
          };
        },
        key: async () => {
          // Simulate iOS modal/detail page where left-edge 'back' swipe does NOT exit!
          return { ok: true };
        },
        tap: async (opts) => {
          if (typeof opts.x === "number" && typeof opts.y === "number") {
            detailTaps.push([opts.x, opts.y]);
            if (opts.x < 0.15 && opts.y < 0.12) {
              stuckInDetail = false;
            }
          }
          return { ok: true };
        },
      };

      const collector = createPhoneJobCollector({
        driver: stuckDetailDriver,
        visionAdvisor: advisor,
        sleep: async () => {},
        readingDelayMs: () => 0,
        stabilityPollDelayMs: 0,
        detailSettleDelayMs: 0,
      });
      const started = await collector.startCollection("owner-p25", {
        platform: "boss",
        maxJobs: 4,
        autoNavigate: true,
        autoRun: false,
      });
      const afterStep = await collector.stepCollection("owner-p25", started.session.sessionId);
      assert.equal(afterStep.session.status, "completed");
      assert.equal(afterStep.session.jobs.length, 4);
      assert.ok(
        detailTaps.some(([x, y]) => x < 0.15 && y < 0.12),
        "must tap top-left '<' back chevron when edge-swipe fails to exit detail page",
      );
      await collector.close();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("runDiscoverApps emits failure trace entries on device unavailability or initial observe failure, and Swift canonicalRealPath uses safe buffer lifetime", async () => {
    const swiftPath = new URL("../../desktop/src/native/iphone-mirror-helper.swift", import.meta.url);
    const swiftSrc = await fs.readFile(swiftPath, "utf8");
    const realpathBlockMatch = swiftSrc.match(/private func canonicalRealPath[\s\S]{0,400}\n\}/);
    assert.ok(realpathBlockMatch, "canonicalRealPath helper must exist in iphone-mirror-helper.swift");
    assert.match(realpathBlockMatch[0], /withUnsafeMutableBufferPointer/);
    assert.doesNotMatch(realpathBlockMatch[0], /realpath\(\s*rawPath\s*,\s*&buf\s*\)/);

    const noDeviceDriver: PhoneDriver = {
      getStatus: async () => ({
        ok: true,
        platform: "darwin",
        activeDeviceType: null,
        appleVisionAvailable: true,
        opencvAvailable: true,
        ready: false,
        permissions: { screenRecording: "granted", accessibility: "granted" },
        iosWindowFound: false,
        androidDevices: [],
      }),
      snapshotOnly: async () => ({ ok: false, error: "no_active_phone_device" }),
      observe: async () => ({
        ok: false,
        error: "no_active_phone_device",
        elapsedMs: 1,
        width: 0,
        height: 0,
        sha256: "",
        ocrEngine: "none",
        blocks: [],
        cards: [],
        humanGate: null,
      }),
      tap: async () => ({ ok: false, error: "no_active_phone_device" }),
      tapByText: async () => ({ ok: false, error: "no_active_phone_device" }),
      swipe: async () => ({ ok: false, error: "no_active_phone_device" }),
      type: async () => ({ ok: false, error: "no_active_phone_device" }),
      key: async () => ({ ok: false, error: "no_active_phone_device" }),
      close: async () => {},
    };
    const navNoDevice = createPhoneNavigator({ driver: noDeviceDriver, sleep: async () => {}, settleMs: 0 });
    const noDevRes = await navNoDevice.discoverApps({ strategy: "auto" });
    assert.equal(noDevRes.ok, false);
    assert.equal(noDevRes.error, "no_active_phone_device");
    assert.equal(noDevRes.trace.length, 1);
    assert.equal(noDevRes.trace[0]?.ok, false);
    assert.match(noDevRes.trace[0]?.detail ?? "", /no_active_phone_device/);

    const observeErrDriver: PhoneDriver = {
      ...noDeviceDriver,
      getStatus: async () => ({
        ok: true,
        platform: "darwin",
        activeDeviceType: "ios-continuity",
        appleVisionAvailable: true,
        opencvAvailable: true,
        ready: true,
        permissions: { screenRecording: "granted", accessibility: "granted" },
        iosWindowFound: true,
        androidDevices: [],
      }),
      observe: async () => ({
        ok: false,
        deviceType: "ios-continuity",
        error: "path_outside_sandbox",
        elapsedMs: 2,
        width: 0,
        height: 0,
        sha256: "",
        ocrEngine: "apple-vision",
        blocks: [],
        cards: [],
        humanGate: null,
      }),
    };
    const navObsErr = createPhoneNavigator({ driver: observeErrDriver, sleep: async () => {}, settleMs: 0 });
    const obsErrRes = await navObsErr.discoverApps({ strategy: "auto" });
    assert.equal(obsErrRes.ok, false);
    assert.equal(obsErrRes.error, "path_outside_sandbox");
    assert.equal(obsErrRes.trace.length, 1);
    assert.equal(obsErrRes.trace[0]?.ok, false);
    assert.match(obsErrRes.trace[0]?.detail ?? "", /首次识屏失败：path_outside_sandbox/);
  });

  it("allApps collector collects sequentially across installed apps, skips uninstalled/failed apps, and auto-discovers when queue is uncached", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "phone-allapps-test-"));
    try {
      const samplePng = path.join(tmpDir, "frame.png");
      await fs.writeFile(samplePng, Buffer.from("89504e470d0a1a0a", "hex"));

      let activePlat: PhonePlatform | null = null;
      const launchedPlatforms: PhonePlatform[] = [];
      const makeJobCard = (plat: PhonePlatform, idx: number) => ({
        id: `${plat}-job-${idx}`,
        platform: plat,
        platformName: plat === "boss" ? ("BOSS直聘" as const) : ("猎聘" as const),
        title: `${plat.toUpperCase()} 全栈开发 ${idx}`,
        company: `${plat}-company-${idx}`,
        salaryText: "30-50K",
        tags: ["TypeScript"],
        cardText: `${plat} job ${idx}`,
        screenshotHash: SAMPLE_SHA256,
        capturedAt: "2026-12-09T03:30:00.000Z",
      });

      const multiDriver: PhoneDriver = {
        getStatus: async () => ({
          ok: true,
          platform: "darwin",
          activeDeviceType: "ios-continuity",
          appleVisionAvailable: true,
          opencvAvailable: true,
          ready: true,
          permissions: { screenRecording: "granted", accessibility: "granted" },
          iosWindowFound: true,
          androidDevices: [],
          discoveredApps: [
            { platform: "boss", platformName: "BOSS直聘", installState: "installed", active: false, discoveryMethod: "ios-spotlight", checkedAt: "2026-12-09T03:00:00.000Z" },
            { platform: "liepin", platformName: "猎聘", installState: "installed", active: false, discoveryMethod: "ios-spotlight", checkedAt: "2026-12-09T03:00:00.000Z" },
          ],
        }),
        snapshotOnly: async () => ({ ok: true, imagePath: samplePng, sha256: SAMPLE_SHA256 }),
        observe: async (opts) => {
          if (!activePlat) {
            return {
              ok: true,
              deviceType: "ios-continuity",
              elapsedMs: 10,
              width: 588,
              height: 1298,
              sha256: SAMPLE_SHA256,
              imagePath: samplePng,
              ocrEngine: "apple-vision",
              blocks: [makeBlock(1, "设置", [0.1, 0.2, 0.2, 0.25]), makeBlock(2, "相册", [0.3, 0.2, 0.4, 0.25]), makeBlock(3, "日历", [0.5, 0.2, 0.6, 0.25])],
              cards: [],
              humanGate: null,
            };
          }
          const jobs = opts?.platform === activePlat ? [makeJobCard(activePlat, 1), makeJobCard(activePlat, 2), makeJobCard(activePlat, 3)] : [];
          const blocks = activePlat === "boss"
            ? [
                makeBlock(1, "BOSS直聘", [0.35, 0.03, 0.65, 0.06]),
                makeBlock(2, "推荐", [0.08, 0.09, 0.18, 0.11]),
                makeBlock(3, "职位", [0.08, 0.92, 0.18, 0.96]),
                makeBlock(4, "消息", [0.58, 0.92, 0.68, 0.96]),
                makeBlock(5, "25-40K", [0.7, 0.2, 0.9, 0.24]),
              ]
            : [
                makeBlock(1, "猎聘", [0.35, 0.03, 0.65, 0.06]),
                makeBlock(2, "职位", [0.08, 0.09, 0.18, 0.11]),
                makeBlock(3, "消息", [0.58, 0.92, 0.68, 0.96]),
                makeBlock(4, "我的", [0.82, 0.92, 0.92, 0.96]),
                makeBlock(5, "30-45K", [0.7, 0.2, 0.9, 0.24]),
              ];
          return {
            ok: true,
            deviceType: "ios-continuity",
            elapsedMs: 10,
            width: 588,
            height: 1298,
            sha256: `${activePlat}-${SAMPLE_SHA256}`.slice(0, 64),
            imagePath: samplePng,
            ocrEngine: "apple-vision",
            blocks,
            cards: jobs,
            humanGate: null,
          };
        },
        tap: async () => ({ ok: true }),
        tapByText: async () => ({ ok: true }),
        swipe: async () => ({ ok: true }),
        type: async () => ({ ok: true }),
        key: async () => ({ ok: true }),
        close: async () => {},
      };

      const fakeNavigator: ReturnType<typeof createPhoneNavigator> = {
        discoverApps: async () => ({
          ok: true,
          deviceType: "ios-continuity",
          strategy: "auto",
          elapsedMs: 5,
          activePlatform: null,
          screenState: "home_screen",
          humanGate: null,
          trace: [],
          apps: [
            { platform: "boss", platformName: "BOSS直聘", installState: "installed", active: false, discoveryMethod: "ios-spotlight", checkedAt: "2026-12-09T03:00:00.000Z" },
            { platform: "liepin", platformName: "猎聘", installState: "installed", active: false, discoveryMethod: "ios-spotlight", checkedAt: "2026-12-09T03:00:00.000Z" },
          ],
        }),
        launchApp: async ({ platform }) => {
          launchedPlatforms.push(platform);
          if (platform === "51job") {
            return {
              ok: false,
              platform,
              platformName: "51JOB",
              installed: false,
              launched: false,
              screenState: "home_screen",
              humanGate: null,
              error: "app_not_installed",
              message: "手机未安装 51JOB",
              trace: [],
            };
          }
          activePlat = platform;
          return {
            ok: true,
            platform,
            platformName: platform === "boss" ? "BOSS直聘" : "猎聘",
            installed: true,
            launched: true,
            screenState: "target_app_job_list",
            humanGate: null,
            trace: [],
          };
        },
        searchJobs: async ({ platform, keyword }) => ({
          ok: true,
          platform,
          keyword,
          screenState: "target_app_job_list",
          cards: [],
          humanGate: null,
          trace: [],
        }),
      };

      const collector = createPhoneJobCollector({
        driver: multiDriver,
        navigator: fakeNavigator,
        sleep: async () => {},
        readingDelayMs: () => 0,
        stabilityPollDelayMs: 0,
        detailSettleDelayMs: 0,
      });

      // 1. Sequential collection across boss -> 51job (skipped) -> liepin
      const started = await collector.startCollection("owner-allapps", {
        platform: "boss",
        allApps: true,
        platforms: ["boss", "51job", "liepin"],
        maxJobs: 9,
        maxScrolls: 1,
        autoNavigate: true,
        autoRun: false,
      });
      assert.equal(started.session.allApps, true);
      assert.deepEqual(started.session.targetPlatforms, ["boss", "51job", "liepin"]);
      assert.equal(started.session.perPlatformMaxJobs, 5);

      // Step 1: collects 3 jobs from boss and hits scroll/quota -> advances to 51job after step completes
      let step = await collector.stepCollection("owner-allapps", started.session.sessionId);
      assert.equal(step.session.jobs.length, 3);
      assert.equal(step.session.platform, "boss");
      step = await collector.stepCollection("owner-allapps", started.session.sessionId);
      // 3 + quota: reaches 5? On step 2 boss adds 0 new (same dedupKeys) so wait: use maxJobs=6 across ["boss", "51job", "liepin"]?
      // Better: let's step until completed (max 15 steps)
      let guard = 0;
      while (step.session.status === "running" && guard < 18) {
        step = await collector.stepCollection("owner-allapps", started.session.sessionId);
        guard += 1;
      }
      assert.equal(step.session.status, "completed");
      assert.deepEqual(launchedPlatforms, ["boss", "51job", "liepin"]);
      assert.deepEqual(step.session.completedPlatforms, ["boss", "liepin"]);
      assert.equal(step.session.skippedPlatforms?.[0]?.platform, "51job");
      assert.equal(step.session.jobs.filter((j) => j.platform === "boss").length, 3);
      assert.equal(step.session.jobs.filter((j) => j.platform === "liepin").length, 3);

      // 2. Auto-discover fallback when `platforms` is omitted & driver cache is empty
      activePlat = null;
      launchedPlatforms.length = 0;
      const noCacheDriver: PhoneDriver = {
        ...multiDriver,
        getStatus: async () => ({
          ok: true,
          platform: "darwin",
          activeDeviceType: "ios-continuity",
          appleVisionAvailable: true,
          opencvAvailable: true,
          ready: true,
          permissions: { screenRecording: "granted", accessibility: "granted" },
          iosWindowFound: true,
          androidDevices: [],
        }),
      };
      const autoDiscCollector = createPhoneJobCollector({
        driver: noCacheDriver,
        navigator: fakeNavigator,
        sleep: async () => {},
        readingDelayMs: () => 0,
        stabilityPollDelayMs: 0,
        detailSettleDelayMs: 0,
      });
      const autoStarted = await autoDiscCollector.startCollection("owner-auto-disc", {
        platform: "boss",
        allApps: true,
        maxJobs: 6,
        autoNavigate: true,
        autoRun: false,
      });
      assert.equal(autoStarted.session.phase, "discovering");
      const autoStep = await autoDiscCollector.stepCollection("owner-auto-disc", autoStarted.session.sessionId);
      assert.deepEqual(autoStep.session.targetPlatforms, ["boss", "liepin"]);
      assert.equal(autoStep.session.jobs.length, 3);

      await collector.close();
      await autoDiscCollector.close();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
