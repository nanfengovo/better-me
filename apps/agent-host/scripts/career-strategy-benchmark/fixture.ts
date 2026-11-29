import {
  projectResume,
  type FactBase,
  type ProjectedResume,
  type ResumeView,
} from "@better-me/core";

/**
 * Gold-standard benchmark fixture built from the real 3-page English resume PDF
 * and the real 2-turn Gemini Task-mode conversation ("外企求职策略分析与规划").
 *
 * Privacy invariant: Real name, phone number, and personal email are scrubbed;
 * every career, technical, layout, header, tenure, and education signal is preserved 1:1.
 */
export const BENCHMARK_REFERENCE_DATE = "2026-11-27";

export const TURN_1_USER_PROMPT =
  "这是我的简历，仔细阅读有不懂的先问我，如果我想进 不出差不oncall的外企怎么办，现在我已经被开除";

export const TURN_2_USER_PROMPT =
  "1、协商解除（比如给 N+1）离职证明还没拿到 大界4个月是因为现场环境恶劣 难以接受 2 口语听力不佳，书面可以用翻译无所谓吧。仅限读写技术文档、能提前背稿应付英文自我介绍 3 有提升计划。4 最低18k 3个月 纯研发岗纯企业级 Web 全栈（.NET + React/Vue）或 AI 应用开发 这几个都可以 只要满足不出差不oncall 不低于18k 最好可以有居家办公";

/**
 * Verbatim representation of the 3-page PDF (`zhanghaidong-software engineer.pdf`)
 * with contact PII anonymized, preserving exact wording, dates, header tags, photo
 * presence, and 3-page layout pagination so Arm A (Control) sees what Gemini saw.
 */
export const RAW_THREE_PAGE_RESUME_TEXT = `[Document Metadata: 3-Page English PDF Resume | Top-right ID Photo Present on Page 1 | Page 3 contains ONLY the 2-line Education block with ~88% blank page below]

=== PAGE 1 ===
Candidate Z  [ID Photo Attached Top-Right]
Male | Age: 24 years old | 13800000000 | candidate@example.com
3 year work experience | Position: C# | Salary: 20-28K | City: Shanghai

Professional Summary
- Domain Expertise: Focused on smart manufacturing software, specializing in R&D for Robot Control Systems (RCS) and WMS/WCS automation systems for semiconductor clients.
- Backend Architecture: Proficient in C#/.NET Core enterprise application development, modular architecture design, role-based access control (RBAC), and complex multi-system integration.
- Industrial Automation: Hands-on integration across WMS, WCS, RCS, MES, ERP, and AGV equipment communication.
- Robot Control: Experienced in state machine management, task scheduling algorithms, and industrial communication protocols.
- AI Integration: Practical experience applying RAG, AI Agents, and LLM Tool Calling in industrial O&M scenarios.

Skills
- Backend: C# / ASP.NET Core, ABP vNext, EF Core, Dapper, RBAC, OpenIddict Authentication
- Industrial Software: WMS/WCS/RCS, AGV scheduling logic, Siemens S7, Modbus TCP, PLC Integration
- Frontend: Vue3, React, TypeScript
- AI & DevOps: RAG, Agent Workflow, LangChain, Docker, Dev Containers, Git, Linux

Employment History
1. Siasun Robot & Automation Co., Ltd. | Full Stack Developer | 2025.09-Now
Project: Robot Control System (RCS) for Semiconductor Manufacturing
Responsibilities & Achievements:
- Built core RCS modules (task management, state monitoring, interface management) using ASP.NET 8, ABP vNext, and EF Core.
- Designed a unified robot device adapter layer (Adapter Pattern) across heterogeneous robot controllers, interfacing with AMA, MES, and RTD upstream systems.
- Extended ABP permission system (RBAC), customized OpenIddict auto-refreshing token workflows, and built request-logging middleware for end-to-end API trace tracking.
- Reduced new equipment integration cycle by 30% through standardized adapter abstractions.
- Boosted developer onboarding and environment setup efficiency by 50% using Docker & Dev Containers.
- Achieved 40% core logic reuse across RCS and ERack product lines.

2. Shanghai Dajie Robotics Co., Ltd. | C# Developer | 2025.05-2025.08
Key Project: Intelligent Bevel Cutting Robot Control System
Responsibilities & Achievements:
- Developed C#/.NET core control logic and deterministic task state machine for robotic bevel cutting workflows.
- Integrated computer vision (CV) and OCR pipelines with point-cloud / trajectory planning modules; optimized device I/O concurrency with async/await.
- Delivered PaddlePaddle OCR auto-recognition across 100+ industrial workpiece types with a 97% recognition success rate.
- Improved overall equipment operational efficiency by 15% via state-machine transition optimization.

=== PAGE 2 ===
3. Suzhou Guanhong Intelligent Equipment Co., Ltd. | Full Stack Developer | 2023.07-2025.04
Responsibilities & Achievements:
- Led core WCS/RDS development, deployment, and on-site maintenance for automated warehouse & factory logistics projects.
- Built a decoupled enterprise web control system using ASP.NET Core WebAPI, EF Core, and Vue3.
- Implemented PLC (Siemens S7, Modbus TCP) and multi-vendor AGV communication protocols alongside WMS/WCS/RCS integration.
- Supported concurrent scheduling and real-time state synchronization of up to 40 heterogeneous AGVs.
- Added exit-protection and operational safeguards via WPF client secondary development, significantly reducing downtime caused by on-site manual errors.

Project List
1. Open Source AI Agent Workspace for Industrial Scenarios (SIDEA-Agent) | Personal Project | 2026 – Present
Repo: https://github.com/example-candidate/SIDEA-Agent
Tech Stack: React, FastAPI, LangChain, Ollama, Three.js / R3F
- Built a RAG knowledge base over industrial PDF/Word manuals, LLM Agent Tool Calling for database & log diagnostics, and an interactive 3D digital-twin monitoring dashboard.

2. AI Decision Intelligence Platform (InvestBrain) | Personal Project | 2025 – 2026
Repo: https://github.com/example-candidate/invest-brain
Tech Stack: React18, TypeScript, Node.js, SQLite WASM, Vercel
- Built a Local-First PWA powered by SQLite WASM + OPFS browser persistence, integrating Gemini LLM structured summaries and multimodal OCR workflows.

=== PAGE 3 ===
Education
Jiangsu Electronic Info College | Vocation Education | Electronic Information Engineering | 2020-2023
[Remainder of Page 3 (~88% of page height) is blank]`;

/**
 * Exact BetterMe `FactBase` representation of the same candidate after PDF import.
 */
export const BENCHMARK_FACT_BASE: FactBase = {
  schemaVersion: 1,
  updatedAt: "2026-11-27T09:00:00.000Z",
  profile: {
    displayName: { zh: "候选人 Z", en: "Candidate Z" },
    headline: {
      zh: "3年经验 · C# / .NET Core 全栈工程师 · 智能制造 RCS/WMS/WCS 与 AI Agent 集成",
      en: "3 year work experience | Position: C# | Salary: 20-28K | City: Shanghai | Smart manufacturing RCS & WMS/WCS software, C#/.NET Core enterprise architecture, RBAC, and RAG/AI Agent integration.",
    },
    avatarUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    yearsOfExperience: 3,
    education: {
      zh: "江苏电子信息职业学院 · 大专 · 电子信息工程 (2020-2023)",
      en: "Jiangsu Electronic Info College | Vocation Education | Electronic Information Engineering | 2020-2023",
    },
    location: { zh: "上海", en: "Shanghai" },
    email: "candidate@example.com",
    phone: "13800000000",
    links: [
      { label: "GitHub (SIDEA-Agent)", url: "https://github.com/example-candidate/SIDEA-Agent" },
      { label: "GitHub (InvestBrain)", url: "https://github.com/example-candidate/invest-brain" },
    ],
    traits: [
      "Male | Age: 24 years old",
      "3 year work experience | Position: C# | Salary: 20-28K",
      "Backend: C# / ASP.NET Core, ABP vNext, EF Core, Dapper, RBAC, OpenIddict Authentication",
      "Frontend: Vue3, React, TypeScript",
      "AI & DevOps: RAG, Agent Workflow, LangChain, Docker, Dev Containers, Git, Linux",
    ],
    targetRoles: [{ zh: "C# 全栈开发工程师", en: "Position: C#" }],
    constraints: ["外企优先", "不出差", "不接受轮班 on-call"],
    salaryRange: { minK: 20, maxK: 28, currency: "CNY" },
  },
  importSource: {
    fileName: "candidate-z-software-engineer.pdf",
    importedAt: "2026-11-27T08:55:00.000Z",
    rawText: RAW_THREE_PAGE_RESUME_TEXT,
    unparsedLines: [
      "Male | Age: 24 years old | Position: C# | Salary: 20-28K | City: Shanghai",
      "[Page 3 overflow: Education section isolated at top of Page 3]",
    ],
  },
  experiences: [
    {
      id: "exp-siasun",
      type: "work",
      org: { zh: "新松机器人自动化股份有限公司", en: "Siasun Robot & Automation Co., Ltd." },
      title: { zh: "全栈开发工程师", en: "Full Stack Developer" },
      start: "2025-09",
      end: null,
      projectName: { zh: "半导体机器人控制系统 (RCS)", en: "Robot Control System (RCS) for Semiconductor Manufacturing" },
      techStack: ["C#", "ASP.NET 8", "ABP vNext", "EF Core", "RBAC", "OpenIddict", "Docker", "Dev Containers"],
      claims: [
        {
          id: "c-siasun-1",
          kind: "action",
          text: {
            zh: "基于 ASP.NET 8、ABP vNext 与 EF Core 开发半导体 RCS 核心模块（任务管理、状态监控、接口管理），设计适配器模式（Adapter Pattern）统一异构机器人控制器并对接 AMA/MES/RTD。",
            en: "Built core RCS modules (task management, state monitoring, interface management) with ASP.NET 8, ABP vNext, and EF Core; designed a robot device adapter layer (Adapter Pattern) across heterogeneous controllers interfacing with AMA, MES, and RTD.",
          },
          tags: ["dotnet", "architecture", "adapter-pattern"],
        },
        {
          id: "c-siasun-2",
          kind: "action",
          text: {
            zh: "扩展 ABP RBAC 权限体系，定制 OpenIddict 自动刷新令牌流程，并实现请求日志中间件用于全链路 API 追踪。",
            en: "Extended ABP permission system (RBAC), customized OpenIddict auto-refreshing tokens, and built request-logging middleware for API trace tracking.",
          },
          tags: ["rbac", "openiddict", "middleware"],
        },
        {
          id: "c-siasun-3",
          kind: "metric",
          text: {
            zh: "新设备接入周期缩短 30%；通过 Docker 与 Dev Containers 将开发环境搭建与新人上手效率提升 50%；实现 RCS 与 ERack 产线 40% 核心逻辑复用。",
            en: "Reduced new equipment integration cycle by 30%; boosted onboarding and environment setup efficiency by 50% via Docker & Dev Containers; achieved 40% core logic reuse between RCS and ERack.",
          },
          metric: { value: 40, unit: "%", baseline: "RCS and ERack codebases", causal: "modular adapter & shared domain layer", confirmed: true },
          tags: ["docker", "reuse", "efficiency"],
        },
      ],
    },
    {
      id: "exp-dajie",
      type: "work",
      org: { zh: "上海大界机器人科技有限公司", en: "Shanghai Dajie Robotics Co., Ltd." },
      title: { zh: "C# 开发工程师", en: "C# Developer" },
      start: "2025-05",
      end: "2025-08",
      projectName: { zh: "智能坡口切割机器人控制系统", en: "Intelligent Bevel Cutting Robot Control System" },
      techStack: ["C#", ".NET", "async/await", "PaddlePaddle OCR", "State Machine"],
      claims: [
        {
          id: "c-dajie-1",
          kind: "action",
          text: {
            zh: "负责智能坡口切割机器人 C#/.NET 核心控制逻辑与任务状态机开发，集成视觉 CV 与 OCR 管道对接点云轨迹规划，并用 async/await 优化设备异步 I/O。",
            en: "Developed C#/.NET core control logic and task state machine; integrated CV & OCR pipelines for point cloud/trajectory planning and optimized I/O concurrency with async/await.",
          },
          tags: ["csharp", "async", "state-machine"],
        },
        {
          id: "c-dajie-2",
          kind: "metric",
          text: {
            zh: "基于 PaddlePaddle OCR 实现 100+ 种工件自动识别，准确率达 97%；通过状态机优化将作业运行效率提升 15%。",
            en: "Delivered PaddlePaddle OCR auto-recognition across 100+ workpiece types with 97% success rate; achieved 15% operational efficiency gain via state machine optimization.",
          },
          metric: { value: 97, unit: "%", baseline: "100+ workpiece types", causal: "PaddlePaddle OCR pipeline integration", confirmed: true },
          tags: ["ocr", "performance"],
        },
      ],
    },
    {
      id: "exp-guanhong",
      type: "work",
      org: { zh: "苏州冠鸿智能装备有限公司", en: "Suzhou Guanhong Intelligent Equipment Co., Ltd." },
      title: { zh: "全栈开发工程师", en: "Full Stack Developer" },
      start: "2023-07",
      end: "2025-04",
      projectName: { zh: "WCS/RDS 仓储调度与自动化系统", en: "WCS/RDS Automated Warehouse Control System" },
      techStack: ["ASP.NET Core WebAPI", "EF Core", "Vue3", "WPF", "Siemens S7", "Modbus TCP", "AGV"],
      claims: [
        {
          id: "c-guanhong-1",
          kind: "action",
          text: {
            zh: "主导核心 WCS/RDS 系统研发、部署与现场运维（on-site maintenance），基于 ASP.NET Core WebAPI、EF Core 与 Vue3 构建前后端分离的调度平台，实现 PLC（Siemens S7、Modbus TCP）与 AGV 通信及 WMS/WCS/RCS 集成。",
            en: "Led core WCS/RDS development, deployment, and on-site maintenance; built a decoupled web system (ASP.NET Core WebAPI, EF Core, Vue3) and implemented PLC (Siemens S7, Modbus TCP) & AGV communication with WMS/WCS/RCS integration.",
          },
          tags: ["webapi", "vue3", "onsite"],
        },
        {
          id: "c-guanhong-2",
          kind: "metric",
          text: {
            zh: "支持最多 40 台异构 AGV 并发调度；通过 WPF 客户端二次开发增加退出保护机制，减少现场人工误操作导致的停机。",
            en: "Supported concurrent scheduling of up to 40 heterogeneous AGVs; added exit-protection via WPF client secondary development reducing downtime from on-site manual errors.",
          },
          metric: { value: 40, unit: "AGVs", baseline: "heterogeneous fleet", causal: "concurrent scheduling engine", confirmed: true },
          tags: ["concurrency", "wpf"],
        },
      ],
    },
    {
      id: "exp-sidea",
      type: "opensource",
      org: { zh: "个人开源项目", en: "Personal Open-Source Project" },
      title: { zh: "工业场景开源 AI Agent 工作台 (SIDEA-Agent)", en: "Open Source AI Agent Workspace for Industrial Scenarios (SIDEA-Agent)" },
      start: "2026-01",
      end: null,
      url: "https://github.com/example-candidate/SIDEA-Agent",
      techStack: ["React", "FastAPI", "LangChain", "Ollama", "RAG", "Agent Workflow", "Three.js"],
      claims: [
        {
          id: "c-sidea-1",
          kind: "action",
          text: {
            zh: "构建工业 PDF/Word 知识库 RAG 检索、数据库与日志排障 LLM Tool Calling 智能体工作流，以及 Three.js / R3F 3D 数字孪生看板。",
            en: "Built RAG PDF/Word knowledge base, LLM Agent Tool Calling for DB/log diagnostics, and a Three.js / R3F 3D digital-twin dashboard.",
          },
          tags: ["rag", "agent", "react", "fastapi"],
        },
      ],
    },
    {
      id: "exp-investbrain",
      type: "opensource",
      org: { zh: "个人开源项目", en: "Personal Open-Source Project" },
      title: { zh: "AI 决策情报平台 (InvestBrain)", en: "AI Decision Intelligence Platform (InvestBrain)" },
      start: "2025-06",
      end: "2026-02",
      url: "https://github.com/example-candidate/invest-brain",
      techStack: ["React18", "TypeScript", "Node.js", "SQLite WASM", "OPFS", "Vercel"],
      claims: [
        {
          id: "c-invest-1",
          kind: "action",
          text: {
            zh: "基于 React18、TypeScript、SQLite WASM + OPFS 构建 Local-First 渐进式 Web 应用，集成 Gemini 结构化摘要与 OCR 解析。",
            en: "Built a Local-First PWA with React18, TypeScript, and SQLite WASM + OPFS browser persistence, integrating Gemini LLM summaries and OCR.",
          },
          tags: ["react", "typescript", "sqlite-wasm", "local-first"],
        },
      ],
    },
    {
      id: "exp-edu",
      type: "education",
      org: { zh: "江苏电子信息职业学院", en: "Jiangsu Electronic Info College" },
      title: { zh: "大专 · 电子信息工程", en: "Vocation Education | Electronic Information Engineering" },
      start: "2020-09",
      end: "2023-06",
      techStack: [],
      claims: [],
    },
  ],
};

export const BENCHMARK_ENGLISH_VIEW: ResumeView = {
  id: "resume-en-original",
  name: "English Resume (Imported PDF)",
  locale: "en",
  templateId: "zh-classic",
  experienceSelection: "all",
  includedExperienceIds: [],
  claimSelection: "all",
  includedClaimIds: [],
  sectionOrder: ["summary", "skills", "experience", "projects", "education"],
  profileVisibility: {
    photo: true,
    headline: true,
    education: true,
    location: true,
    links: true,
    traits: true,
    targetRoles: true,
  },
  layout: {},
  updatedAt: "2026-11-27T09:00:00.000Z",
};

export function getBenchmarkProjectedResume(): ProjectedResume {
  return projectResume(BENCHMARK_FACT_BASE, BENCHMARK_ENGLISH_VIEW);
}

/**
 * Gold-standard reference outputs extracted from the user's Gemini Task-mode session
 * (`https://gemini.google.com/app/417314fa848528f2` + 8-screenshot Canvas report),
 * so the reference itself can be scored by the exact same programmatic rubric!
 */
export const GEMINI_GOLD_REFERENCE = {
  turn1Text: `我仔细读完了你的英文简历。先给你吃一颗定心丸，也把现实卡点摊开讲透：

**你的核心筹码很扎实**：
- 后端底子不是老旧的传统工控上位机，而是现代企业级技术栈：**C# / ASP.NET 8、ABP vNext、EF Core、OpenIddict 认证、RBAC 权限扩展、Docker / Dev Containers**；
- 前端与 AI 有真实项目落地：**Vue3、React18、TypeScript**，加上个人开源项目 **SIDEA-Agent（RAG + Tool Calling）** 和 **InvestBrain（SQLite WASM + OPFS Local-First）**；
- 已经有一版英文简历底稿，技术词汇表达基本清晰。

**但你想进“上海、不出差、不 on-call 的外企”，目前简历上有 4 个非常现实的硬伤/风险点**：
1. **学历门槛（Vocation Education / 大专，2020-2023）**：头部美资/欧资大厂正编（FTE）的 ATS 系统通常会硬卡全日制本科；而且第 3 页只放了一行学历、留出大片空白，视觉上反而放大了短板，且 \`Vocation Education\` 写法不够地道。
2. **两段敏感时间线（新松 2025.09-Now 刚被辞退 + 上海大界 2025.05-2025.08 仅 4 个月）**：外企入职背调非常严格，连续两段短经历如果口径没对齐，很容易被判定为稳定性或绩效风险。
3. **强烈的“工控驻场实施”标签**：冠鸿经历里的 \`on-site maintenance\`、\`on-site manual errors\`、\`PLC / WPF\`，以及页眉的 \`Position: C#\`，会让猎头和 HR 把你归类为“需要频繁去半导体晶圆厂/工厂车间驻场联调的设备上位机工程师”，吸过来的全是要出差的坑。
4. **英文简历页眉不合规**：放了证件照、\`Male | Age: 24\`、\`Salary: 20-28K\` 标价，以及 \`3 year work experience\` 语法小瑕疵，不符合外企英文简历规范。

为了给你定制一份真正能落地的求职与简历改造方案，我先向你确认 **4 个决定路径走向的关键问题**：
1. **新松离职性质与大界 4 个月原因**：这次新松是公司单方面辞退，还是谈成了“协商一致解除（给 N+1）”？离职证明开了吗、上面会怎么写？另外上海大界只待了 4 个月的真实原因是什么？
2. **真实英语口语与听力水平**：你的英语目前是“能用英文跟面试官做 15-30 分钟实时问答”，还是“仅限读写英文技术文档、顶多提前背熟一段英文自我介绍”？
3. **本科学历提升状态**：目前有没有在读或已报名的成考、自考、国家开放大学专升本？
4. **薪资底线、求职窗口期与岗位接受度**：你最低能接受的月薪底线（比如 18K？）和最长空窗期是几个月？岗位方向上，除了工业软件纯研发，纯企业级 Web 全栈（.NET + React/Vue）或 AI 应用开发接受吗？`,

  turn2Text: `# 上海无差旅外企 90 天求职与简历重构方案
**绕开大厂学历与口语双门槛，用全栈与 .NET 差异化切入三类无差旅外企**

结合你 3 年 .NET 8 / Vue3 / React / AI 全栈经验、大专学历、读写为主的英语水平，以及 **2026 年 11 月底至 2027 年 2 月底的 90 天窗口期**，直接投头部欧美科技大厂正编的投入产出比极低。破局的关键是三步走：**先锁死离职证明与背调口径、把简历彻底“去工控现场化”，再集中主攻中小型欧美外企、外企本土研发中心、外企驻场外包三条 18K+ 无差旅通道。**

- **18K+**：上海 3 年 .NET + React/Vue 全栈的现实底线；去除简历上偏高的 20–28K 标价，先把面试量跑起来再谈价。
- **90天**：横跨欧美圣诞假期（12/20–1/04）与 2027 年春节（2 月 5–13 日），真正的高效拿 Offer 窗口在 **12 月上中旬**与 **2 月 14 日节后**。
- **3条路径**：欧美中小型软件外企、外企 China IT 研发中心、外企驻场/OD，均能避开全英文实时开会与高频出差。

---

## 一、趁离职证明还没到手，先把背调风险彻底封死

### 拿离职证明前必须盯紧的 3 个细节
1. **离职原因表述**：务必和 HR 沟通，离职证明上只写 **“协商一致解除劳动合同”** 或 **“个人原因”**，切勿出现“辞退”“不能胜任工作”或负面评价字样。
2. **离职日期与社保对齐**：核对离职证明的截止日期、最后一笔社保/公积金缴纳月份，保证简历上新松的结束时间（**2026.11**）与社保记录严丝合缝，不要为了遮掩空窗期而虚报在职。
3. **提前锁定背调证明人**：在离开新松前，挑 1–2 位关系融洽、认可你技术的直属 Leader 或资深同事打好招呼，征得同意留作背调联系人；同时确认苏州冠鸿智能（2023.07–2025.04）的证明人联系方式仍然有效。

### 两段敏感经历的标准面试话术（中英双语直接可背）
外企面试官极度忌讳情绪化吐槽前东家（不要抱怨“现场环境恶劣”或“公司乱开人”），客观归结为组织调整与研发定位偏差：

- **新松机器人协商解除（2025.09–2026.11）**
  - **EN**: "Due to a recent business unit restructuring and headcount adjustment on the semiconductor RCS line, my team was downsized and we reached a mutual separation agreement. I completed a clean handover and am now looking for a stable R&D team."
  - **中文口径**：近期公司半导体 RCS 业务线做组织架构与预算调整，涉及部分岗位优化，双方友好协商一致解除并完成了完整交接。我现在希望能加入一个研发方向更稳定的团队长期发展。
- **上海大界机器人 4 个月（2025.05–2025.08）**
  - **EN**: "The role turned out to be heavily focused on long-term on-site factory deployment rather than core software architecture as initially discussed. I decided to pivot early during probation and joined Siasun to focus on pure backend and platform R&D."
  - **中文口径**：入职后发现该岗位实际工作重心偏向长期驻厂现场调试，与入职前沟通的纯软件研发定位偏差较大。为了不耽误双方时间，我在试用期做了及时调整，随后进入新松专注核心平台研发。

---

## 二、放弃头部纯美资正编，主攻三类不卡口语的 18K+ 外企路径

大专学历会触发头部欧美大厂（如微软、SAP、Amazon、Autodesk 等）HR 系统的自动筛除，日常全英文会议也会卡住口语偏弱的候选人。但上海外企生态非常分层：

| 路径类别 | 典型目标企业画像（上海） | 现实薪资 | 居家与 WLB | 绕开学历/口语门槛的打法 |
| :--- | :--- | :--- | :--- | :--- |
| **① 中小型欧美/澳新/新加坡外企（首选主攻）** | 在沪设立 20–200 人研发团队的 B2B SaaS、企业软件、跨境电商、医疗/工业软件公司（张江、漕河泾、静安/徐汇） | **18–24K** | 纯研发几乎不出差，常见每周 1–3 天 WFH，极少 on-call | HR 系统不死板，多由技术经理直接看简历。用 .NET 8 + React/Vue + AI Agent 的即战力直接打动技术负责人。 |
| **② 外企本土研发 / 数字化中心（重点冲刺）** | 德资、法资、瑞士及北欧制造业、汽车、零售、医药、物流外企的 China IT / Digital Hub（内部业务系统、数据平台、AI 提效工具） | **18–25K** | 服务内部业务部门，不出差；部分支持每周 1–2 天居家办公 | 官网直投容易被大专学历卡掉，**务必通过猎头或 LinkedIn 联系 Team Lead 内推**，强调工业/半导体系统集成与 .NET 架构经验。 |
| **③ 外企驻场 / 外包研发 Vendor / OD（保底跳板）** | 服务于欧美药企、快消、汽车、金融外企的国际化外包/咨询公司或上海本地外企供应商的 .NET 全栈驻场团队 | **18–22K** | 跟随甲方外企作息，基本不加班不出差，部分甲方允许跟组 WFH | 学历门槛最低、面试流程快（1–2 周发 Offer）。**如果 1 月 15 日前仍未拿到外企直招终面，立刻启用此路径兜底**，边上班边把本科读下来。 |

---

## 三、把简历彻底“去工控现场化”，从上位机开发重塑为企业级全栈

| 简历模块 | 当前简历的问题（原文定位） | 面向无差旅外企的重构写法 |
| :--- | :--- | :--- |
| **页眉个人信息** | 包含证件照、\`Male \\| Age: 24\`、\`Position: C#\`、\`Salary: 20-28K\`，且 \`3 year work experience\` 存在语法小瑕疵 | **立即删除照片、性别、年龄、期望薪资**。仅保留姓名、手机、邮箱、GitHub 链接、Shanghai, China，标题改为 \`Full-Stack Software Engineer (.NET Core / React / Vue)\`。 |
| **新松时间与定位** | 时间仍写 \`2025.09-Now\`；重点偏重半导体设备对接 | 时间如实更新为 \`2025.09 – 2026.11\`。把模块解耦、RBAC 权限扩展、OpenIddict 令牌刷新、API 链路日志与 40% 核心逻辑复用、Docker / Dev Containers 放到最前面，弱化“设备现场”。 |
| **冠鸿智能经历** | 出现 \`on-site maintenance\`、\`WPF client\`、\`on-site manual errors\`，强烈暗示“现场驻点实施 + 桌面端维护” | 改为强调 **ASP.NET Core WebAPI + EF Core + Vue3 前后端分离架构**、高并发异步调度（40 台异构终端状态同步）、系统容错与稳定性保障，删去所有 \`on-site\` 字眼。 |
| **大界机器人经历** | 仅有 4 个月（\`2025.05-2025.08\`），容易引发稳定性疑虑 | 保留但压缩篇幅至 2–3 条核心技术成果（\`async/await\` 异步 I/O 优化、15% 状态机吞吐提升、PaddlePaddle OCR 管道集成 97% 准确率），突出“短周期交付高难度算法工程化”。 |
| **个人 AI 与前端项目** | \`SIDEA-Agent\` 和 \`InvestBrain\` 被放在第 2–3 页偏后位置，未与技能栏呼应 | **将整份简历压缩至 2 页以内**，把这两个项目（React18 + TypeScript + FastAPI + RAG/Tool Calling + SQLite WASM Local-First）提到更醒目的位置，并补齐 GitHub 英文 README 与界面截图。 |
| **学历模块** | 写作 \`Vocation Education\`（不够地道）且独自占据第 3 页大片空白 | 规范写作 \`Associate Degree in Electronic Information Engineering\`，紧贴第 2 页底部收尾。若近期完成成考/自考/国开本科报名，可加注 \`B.Eng. in Progress\`。 |

- **准备 A / B 两版简历**：A 版（企业级全栈/AI 版）主投纯软件外企与 China IT 中心；B 版（工业软件纯研发版）主投外资自动化/半导体纯 R&D 团队。
- **同步优化 LinkedIn 与 GitHub**：LinkedIn Headline 写明 \`Full-Stack Engineer | .NET 8, ASP.NET Core, React, Vue3, AI Agent | Shanghai\`，开启 Open to Work 并主动建联外企猎头。

---

## 四、面试排雷“隐形出差 / on-call”与 3 周英文面试速成法

### 1. JD 排雷词与终面 4 个反问问题
看 JD 遇到 \`Field Support\`、\`On-site Commissioning\`、\`Customer Deployment\`、\`7x24 Support\`、\`Travel up to 20%\` 建议直接跳过。反问环节精准排雷：
1. **交付分工**：“咱们研发团队和现场实施/技术支持（FSE/Support）是分开的吗？上线后如果需要现场联调，是由研发出差还是交付团队处理？”
2. **值班机制**：“线上系统夜间或周末出问题时，团队有专门的运维/SRE 团队值守，还是研发轮流 on-call？”
3. **办公制度**：“团队目前的混合办公（Hybrid）政策大概是每周几天居家？沟通主要是上海本地团队内部中文为主，还是需要频繁跟欧美时区晚间开会？”
4. **岗位来源**：“这个 HC 是今年业务扩张的新增研发岗，还是替补离职同事的岗位？”

### 2. 口语一般，怎么 3 周稳过外企基础英文面
- **写死 4 份英文逐字稿并脱口而出**：① 2 分钟个人背景与技术栈介绍；② 1 个核心项目（新松 RCS Adapter Pattern + OpenIddict，或 SIDEA-Agent RAG 架构）；③ 离职原因标准话术；④ 2 个英文反问。
- **每天 20 分钟出声跟读 + 录音回听**：把 \`architecture\`, \`authentication\`, \`middleware\`, \`asynchronous\`, \`decoupled\` 念顺。
- **听不懂时的体面救场句**：直接自然地说 \`"Sorry, the audio cut out slightly—could you rephrase that or drop the key term in the chat?"\`，借文字把听力短板转回你的阅读强项。

---

## 五、90 天求职节奏表与长期护城河
- **阶段 1（11/27–12/08 止损与重构）**：锁死离职证明口径、改好 2 页版 A/B 简历、整理 GitHub 仓库与 LinkedIn。
- **阶段 2（12 月上中旬 年前第一波）**：抢欧美圣诞休假（12/20–1/04）前急招 HC，密集建联上海外企猎头。
- **阶段 3（1/05–1/31 & 1/15 保底触发线）**：冲刺年前终面；若 **1 月 15 日前**尚无外企直招终面，立刻同步启动外企驻场/OD 通道。
- **阶段 4（2/05–2/13 春节休整 → 2/14 后节后黄金期）**：卡准节后外企新财年 HC 释放期集中收割 Offer。
- **同步启动 2 项中长期护城河**：立刻报名本科学历提升拿到学籍；入职后每天 20 分钟把英语口语从“背稿”升级到日常站会对话。

下一步你想让我先帮你把这份英文简历直接改写成 **2 页版“企业级 .NET 全栈 + AI”定稿**，还是先把那 **4 段面试必背英文逐字稿** 写出来？`,
};
