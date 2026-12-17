import assert from "node:assert/strict";
import test from "node:test";
import { decomposeJdText, alignJdWithResume } from "../dist/index.js";

test("技术要求与经验只在标题边界拆分，不截断正文或丢失原文定位", () => {
  const raw = "技术要求与经验：\n熟悉 Redis。\n【技术要求与经验】熟悉 MySQL。\n技术要求与经验应与项目相符。\n熟悉 Kafka。";
  const { hardRequirements } = decomposeJdText(raw);
  assert.deepEqual(hardRequirements.map(item => item.originalQuote), [
    "熟悉 Redis。", "熟悉 MySQL。", "技术要求与经验应与项目相符。", "熟悉 Kafka。"
  ]);
  assert.equal(hardRequirements[2].id, "req-at-" + raw.indexOf("技术要求与经验应"));
  assert.equal(hardRequirements[3].id, "req-3", "恢复正文不应占用后续条目的原有编号");
  for (const item of hardRequirements) {
    assert.equal(raw.slice(item.sourceSpan.start, item.sourceSpan.end), item.originalQuote);
  }
});

test("E2E闭环验证: 合成候选人履历 × 合成工业软件JD", () => {
  // 1. 合成目标职位 JD 原文（100% 虚构公司与园区，无真实个人信息）
  const jdRaw = `岗位1：
主要职责：
• 负责工厂MES制造执行系统相关配套软件开发与维护，涵盖上位机客户端开发与设备嵌入式程序开发，对接生产车间各类自动化设备，实现设备数据采集，通讯交互，工艺控制，生产联动等核心功能。
• 独立完成软件需求分析，方案设计，代码开发，单元测试，BUG修复及版本迭代优化，输出规范的开发文档，接口文档和技术手册，保障软件稳定落地运行。
• 负责车间工控设备，传感器，PLC,工控机等硬件的通讯对接，解决设备与MES系统的数据互通，数据同步，异常报错等技术问题，保障生产流程顺畅。
• 参与MES系统现场调试、部署、试运行工作、配合项目团队完成生产场景落地，收集现场使用问题，持续优化软件性能，交互体验和运行稳定性。
• 跟进智能制造行业新技术，新方案，优化现有代码架构和开发流程，提升团队开发效率与产品稳定性，配合完成部门技术迭代升级工作。

任职资格：
教育背景
• 计算机、软件工程、自动化、电子信息相关专业本科及以上学历
技术要求与经验：
• 3年及以上C#/.NET工业自动化、上位机或MES系统开发经验
• 熟练掌握C#语言、.NET Core/.NET 8及WPF或WinForms客户端开发
• 深入理解工控通讯协议，如西门子S7、Modbus TCP/RTU、OPC UA、串口及TCP/IP网络通讯
• 熟悉SQL Server、MySQL等关系型数据库及Redis缓存，具备良好的SQL编写与性能优化能力
• 有AGV/AMR调度系统(RCS)、智能仓储(WCS/WMS)或现场软硬件调试经验者优先
• 具备良好的团队协作与抗压能力，能配合现场实施与技术攻关`;

  // 2. 合成候选人履历投影 (100% 虚构测试人物，验证学历门槛防编造与技术栈证据链)
  const candidateResume = {
    locale: "zh-CN",
    templateId: "default",
    skills: [
      "C#", ".NET 8", "ASP.NET Core", "WPF", "WinForms",
      "西门子 S7", "Modbus TCP", "Modbus RTU", "OPC UA", "TCP/IP", "串口通讯",
      "RCS", "WCS", "WMS", "AGV/AMR调度", "MES对接", "工控机上位机",
      "ABP vNext", "EF Core", "Dapper", "SQL Server", "MySQL", "Redis"
    ],
    educationSummary: "合成测试理工职业学院 · 电子信息工程技术 · 大专 (2021.09 - 2024.06)",
    profile: {
      displayName: "林明远",
      headline: "3年经验 | C# 软件工程师 | 工业自动化与调度系统",
      education: "合成测试理工职业学院 · 大专 · 电子信息工程技术",
      location: "合成测试市",
      links: [],
      targetRoles: ["C# 软件工程师", "上位机软件工程师", "MES系统开发工程师"],
      traits: ["工业协议互联", "上位机高并发", "软硬件现场调试"]
    },
    experiences: [
      {
        id: "exp-synth-1",
        type: "work",
        org: "星河智能装备有限公司（合成测试）",
        title: "软件开发工程师 (全栈开发)",
        start: "2024-09",
        end: null,
        techStack: ["C#", ".NET 8", "ABP vNext", "WPF", "Vue3", "Modbus TCP", "西门子 S7", "SQL Server", "Redis"],
        claims: [
          {
            id: "claim-s1-1",
            kind: "achievement",
            text: "负责合成示例工厂RCS机器人控制系统上位机开发，对接车间西门子S7与Modbus TCP协议PLC及工控机，采集100+台设备传感器状态与生产工艺数据，实现毫秒级数据同步与设备生产联动控制。",
            tags: ["上位机", "工控协议", "PLC", "数据采集"]
          },
          {
            id: "claim-s1-2",
            kind: "achievement",
            text: "主导设计多AGV/AMR交通管制与动态避障算法，通过Redis分布式锁与状态机机制解决死锁卡顿，提升车间综合调度流转效率达25%，并在生产现场完成稳定部署运行。",
            tags: ["AGV调度", "高并发", "性能优化"]
          },
          {
            id: "claim-s1-3",
            kind: "responsibility",
            text: "主导编写完整的上位机软件架构设计说明书、PLC接口通讯协议规范与现场调试技术手册，独立完成单元测试与异常容错排查，保障软件系统零致命故障交付。",
            tags: ["文档规范", "单元测试", "系统稳定性"]
          }
        ]
      },
      {
        id: "exp-synth-2",
        type: "work",
        org: "启航工业软件有限公司（合成测试）",
        title: "后端开发工程师",
        start: "2024-03",
        end: "2024-08",
        techStack: ["C#", ".NET 8", "WPF", "Dapper", "MySQL", "OpenCV", "串口通讯", "TCP/IP"],
        claims: [
          {
            id: "claim-s2-1",
            kind: "achievement",
            text: "基于C# .NET 8与WPF开发钢结构激光切割机器人上位机人机交互系统，完成工控机与激光传感器、工控PLC硬件对接，实现实时工控指令下发与切割轨迹闭环控制。",
            tags: ["上位机", "WPF", "工控硬件", "PLC"]
          },
          {
            id: "claim-s2-2",
            kind: "responsibility",
            text: "深入车间一线参与软硬件系统现场调试部署与试运行，解决多工位传感器电磁干扰导致的偶发通讯丢包问题，建立通信心跳检测与断线自动重连机制。",
            tags: ["现场调试", "软硬件通讯", "容错机制"]
          }
        ]
      }
    ]
  };

  // --- 步骤 1: 运行 JD 原句确定性拆解 ---
  const decomposed = decomposeJdText(jdRaw, {
    title: "软件工程师",
    company: "海蓝精密仪器有限公司（合成测试）",
    location: "合成高新园区"
  });

  assert.ok(decomposed.responsibilities.length >= 5, "应成功拆解出至少5项核心职责");
  assert.equal(decomposed.hardRequirements.length, 6, "技术要求与经验是小标题，不应计入硬性要求");
  assert.ok(decomposed.preferredQualifications.length >= 1, "应识别出加分优先项 (AGV/RCS)");
  assert.ok(decomposed.detectedTechStack.includes("C#"), "技术栈必须识别出 C#");
  assert.ok(decomposed.detectedTechStack.includes("PLC"), "技术栈必须识别出 PLC");
  assert.ok(decomposed.detectedTechStack.includes("Modbus"), "技术栈必须识别出 Modbus");

  // --- 步骤 2: 运行 3 柱证据链对齐与防编造核验 ---
  const original = structuredClone(candidateResume);
  const report = alignJdWithResume(decomposed, candidateResume);
  const findItem = (result, prefix) => {
    const item = result.alignments.find(row => row.jdItem.summary.startsWith(prefix));
    assert.ok(item, `找不到 JD 原句：${prefix}`);
    return item;
  };

  // 标签不等于经历。强匹配必须指向该条要求对应的原句。
  assert.equal(report.metrics.verifiedCount, 2);
  for (const [prefix, id] of [["独立完成软件需求分析", "claim-s1-3"], ["熟练掌握C#", "claim-s2-1"]]) {
    const item = findItem(report, prefix);
    assert.equal(item.status, "verified_match");
    assert.equal(item.matchedClaimId, id);
  }
  for (const item of report.alignments.filter(row => row.status === "weak_expression")) {
    if (item.suggestedText) assert.equal(item.suggestedText, item.currentResumeText, "确定性检索不得自行改写经历");
  }

  // 断言客观缺口与防编造铁律：学历为大专，JD要求本科，绝不能造假篡改为本科，必须标记为 gap
  const educationGap = report.alignments.find(
    a => a.jdItem.category === "education" && a.status === "gap"
  );
  assert.ok(educationGap, "防编造铁律：必须将本科学历门槛与大专现状识别为客观 gap，严禁虚构造假");
  assert.match(educationGap.rationale, /不篡改学历/, "门槛缺口中必须明确防编造提示");
  assert.match(educationGap.rationale, /不补写未提供的年限、领域或交付成果/, "缺口提示不能鼓励补写不存在的经验");

  // 断言面试防守策略
  assert.ok(report.defenseQuestions.length > 0, "必须生成针对弱项或缺口的面试防守追问");

  // --- 步骤 3：同一岗位补入四条独立的合成经历，不能把回显的原句当成新证据 ---
  const additionalEvidence = [
    ["负责工厂MES", "claim-mes", "负责工厂 MES 上位机及嵌入式程序开发，实现数据采集、工艺控制和生产联动。", /MES/],
    ["负责车间工控设备", "claim-device", "负责工控机与 PLC、传感器通讯对接，排查 MES 数据同步异常。", /MES/],
    ["深入理解工控", "claim-protocol", "对接工控设备，使用西门子 S7、Modbus TCP/RTU、OPC UA、串口和 TCP/IP 通讯。", /OPC UA/],
    ["熟悉SQL Server", "claim-db", "负责 SQL Server、MySQL 查询性能优化和 Redis 缓存异常排查。", /MySQL/],
  ];
  const enriched = structuredClone(candidateResume);
  for (const [, id, text] of additionalEvidence) {
    enriched.experiences[0].claims.push({ id, kind: "action", text, tags: [] });
  }
  const updated = alignJdWithResume(decomposed, enriched);
  for (const [prefix, id, text, missing] of additionalEvidence) {
    const before = findItem(report, prefix);
    assert.equal(before.status, "weak_expression");
    assert.match(before.rationale, missing);
    const after = findItem(updated, prefix);
    assert.equal(after.status, "verified_match");
    assert.equal(after.matchedClaimId, id);
    assert.equal(after.currentResumeText, text);
  }
  assert.equal(updated.metrics.verifiedCount, 6, "只有四项补齐了证据");
  for (const result of [report, updated]) {
    const tenure = findItem(result, "3年及以上");
    assert.equal(tenure.status, "weak_expression");
    assert.match(tenure.rationale, /年限/);
    assert.equal(findItem(result, "计算机、软件工程").status, "gap");
  }
  assert.deepEqual(candidateResume, original, "不得改写候选人原始履历");
});
