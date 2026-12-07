export type BilingualConcept = {
  readonly id: string;
  readonly en: readonly string[];
  readonly zh: readonly string[];
};

export type BilingualAliasPhrase = {
  readonly phrase: string;
  readonly tokens: readonly string[];
};

export type BilingualBridge = {
  readonly id: string;
  readonly direction: "en_to_zh" | "zh_to_en";
  readonly triggerTokens: ReadonlySet<string>;
  readonly targetAliases: readonly BilingualAliasPhrase[];
};

export type BilingualQueryExpansion = {
  readonly bridges: readonly BilingualBridge[];
  readonly bridgeQueryText: string;
};

/**
 * Deterministic, local-only bilingual engineering & MNC career concept lexicon.
 * No network calls, model invocations, or external dictionary files.
 */
export const BILINGUAL_CONCEPTS: readonly BilingualConcept[] = [
  // Distributed systems, reliability & consistency
  {
    id: "idempotency",
    en: ["idempotent", "idempotency", "deduplication", "deduplicate", "dedup"],
    zh: ["幂等", "幂等性", "防重", "去重"],
  },
  {
    id: "graceful_degradation",
    en: ["graceful degradation", "degradation", "degrade", "fallback"],
    zh: ["服务降级", "优雅降级", "降级", "兜底", "回退"],
  },
  {
    id: "circuit_breaker",
    en: ["circuit breaker", "circuit-breaker", "circuit breaking"],
    zh: ["服务熔断", "熔断器", "断路器", "熔断"],
  },
  {
    id: "rate_limiting",
    en: ["rate limit", "rate limiting", "rate-limit", "rate limiter", "throttling", "throttle", "token bucket", "leaky bucket", "sliding window", "backpressure"],
    zh: ["限流", "速率限制", "节流", "令牌桶", "漏桶", "滑动窗口", "背压", "反压"],
  },
  {
    id: "graceful_shutdown",
    en: ["graceful shutdown", "connection draining", "drain"],
    zh: ["优雅停机", "平滑停机", "优雅退出", "流量排空"],
  },
  {
    id: "distributed_lock",
    en: ["distributed lock", "distributedlock", "redlock", "mutex", "optimistic lock", "optimistic concurrency", "pessimistic lock", "cas"],
    zh: ["分布式锁", "互斥锁", "乐观锁", "并发控制", "悲观锁"],
  },
  {
    id: "distributed_consistency",
    en: ["eventual consistency", "strong consistency", "two-phase commit", "2pc", "saga", "transactional outbox", "outbox pattern", "compensating transaction", "distributed transaction"],
    zh: ["最终一致性", "强一致性", "两阶段提交", "事务消息", "本地消息表", "发件箱模式", "补偿事务", "分布式事务"],
  },
  {
    id: "high_availability",
    en: ["high availability", "highly available", "failover", "active-active", "multi-region", "disaster recovery", "fault tolerance", "fault-tolerant", "resilience", "resilient", "sla"],
    zh: ["高可用", "故障转移", "主备切换", "异地多活", "同城双活", "容灾", "容错", "系统韧性"],
  },
  {
    id: "concurrency_latency",
    en: ["high concurrency", "concurrency", "concurrent", "throughput", "low latency", "tail latency", "thread pool", "async", "non-blocking"],
    zh: ["高并发", "并发", "吞吐量", "低延迟", "长尾延迟", "线程池", "异步", "非阻塞"],
  },

  // Caching & messaging
  {
    id: "cache_anomalies",
    en: ["cache stampede", "cache breakdown", "cache penetration", "cache avalanche", "thundering herd", "bloom filter", "hot key", "hotkey"],
    zh: ["缓存击穿", "缓存穿透", "缓存雪崩", "惊群效应", "布隆过滤器", "热点键", "热键", "互斥重建"],
  },
  {
    id: "caching_lifecycle",
    en: ["cache", "caching", "cache invalidation", "eviction", "lru", "ttl", "cache warmup", "warm-up", "prewarm"],
    zh: ["缓存", "缓存一致性", "缓存失效", "淘汰策略", "过期时间", "缓存预热", "预热"],
  },
  {
    id: "message_queue",
    en: ["message queue", "message broker", "event-driven", "event driven", "pub/sub", "publish-subscribe", "consumer", "consumers", "producer"],
    zh: ["消息队列", "消息中间件", "事件驱动", "发布订阅", "消息消费", "消费者", "生产者"],
  },
  {
    id: "dead_letter_retry",
    en: ["dead letter", "dead-letter", "dlq", "exponential backoff", "retry", "retries", "message backlog", "replay", "replayed", "replaying"],
    zh: ["死信队列", "死信", "指数退避", "重试机制", "失败重试", "消息堆积", "消息积压", "重放"],
  },

  // Databases, storage & search
  {
    id: "query_optimization",
    en: ["slow query", "query optimization", "execution plan", "explain plan", "index tuning", "covering index", "composite index", "full table scan"],
    zh: ["慢查询", "查询优化", "执行计划", "索引优化", "覆盖索引", "联合索引", "复合索引", "全表扫描"],
  },
  {
    id: "sharding_replication",
    en: ["sharding", "partitioning", "read-write splitting", "read replica", "replication", "schema migration", "zero-downtime migration", "data migration"],
    zh: ["分库分表", "数据分片", "表分区", "读写分离", "只读副本", "主从复制", "主从同步", "平滑迁移", "数据迁移"],
  },
  {
    id: "transactions_deadlock",
    en: ["transaction", "transactions", "deadlock", "isolation level", "mvcc", "write-ahead log", "wal"],
    zh: ["数据库事务", "事务", "死锁", "隔离级别", "多版本并发", "预写日志"],
  },
  {
    id: "search_retrieval",
    en: ["full-text search", "inverted index", "lexical search", "vector search", "semantic search", "embedding", "embeddings", "rerank", "reranking", "hybrid search", "recall"],
    zh: ["全文检索", "倒排索引", "词法检索", "向量检索", "语义检索", "词嵌入", "向量化", "重排", "混合检索", "召回率", "召回"],
  },

  // Architecture, microservices & security
  {
    id: "microservices_gateway",
    en: ["microservice", "microservices", "service mesh", "api gateway", "service discovery", "load balancing", "load balancer", "reverse proxy", "rpc"],
    zh: ["微服务", "服务网格", "网关", "服务发现", "注册中心", "负载均衡", "反向代理", "远程调用"],
  },
  {
    id: "domain_architecture",
    en: ["domain-driven", "bounded context", "aggregate root", "clean architecture", "hexagonal architecture", "decoupling", "decouple", "modular", "monorepo", "state machine"],
    zh: ["领域驱动", "限界上下文", "聚合根", "整洁架构", "六边形架构", "解耦", "模块化", "状态机"],
  },
  {
    id: "realtime_streaming",
    en: ["streaming", "real-time", "realtime", "server-sent events", "long polling", "bidirectional", "heartbeat", "reconnection"],
    zh: ["流式传输", "流式", "实时推送", "实时通信", "长轮询", "双向通信", "心跳检测", "断线重连"],
  },
  {
    id: "security_multitenancy",
    en: ["multi-tenant", "multi-tenancy", "tenant isolation", "authentication", "authorization", "rbac", "least privilege", "audit log", "redaction", "desensitization", "pii"],
    zh: ["多租户", "租户隔离", "身份认证", "权限控制", "角色权限", "最小权限", "审计日志", "数据脱敏", "隐私脱敏"],
  },

  // Cloud, DevOps, observability & quality
  {
    id: "ci_cd_release",
    en: ["continuous integration", "continuous delivery", "canary", "blue-green", "rolling update", "rollback", "containerization", "orchestration"],
    zh: ["持续集成", "持续交付", "灰度发布", "金丝雀发布", "蓝绿部署", "滚动更新", "版本回滚", "回滚", "容器化", "容器编排"],
  },
  {
    id: "observability_sre",
    en: ["observability", "distributed tracing", "telemetry", "metrics", "alerting", "profiling", "memory leak", "flame graph", "root cause", "troubleshooting", "postmortem", "on-call"],
    zh: ["可观测性", "链路追踪", "遥测", "监控指标", "监控告警", "性能剖析", "内存泄漏", "火焰图", "根因分析", "根因定位", "排障", "故障复盘", "值班"],
  },
  {
    id: "testing_verification",
    en: ["unit test", "unit testing", "integration test", "end-to-end", "regression test", "smoke test", "benchmark", "static analysis"],
    zh: ["单元测试", "集成测试", "端到端测试", "回归测试", "冒烟测试", "基准测试", "静态分析", "静态检查"],
  },

  // Frontend, desktop & graphics
  {
    id: "frontend_performance",
    en: ["virtual list", "virtual scroll", "windowing", "lazy loading", "code splitting", "bundle size", "first contentful paint", "layout shift", "hydration", "responsive", "accessibility", "dark mode", "internationalization", "i18n", "bilingual"],
    zh: ["虚拟列表", "虚拟滚动", "窗口化", "懒加载", "按需加载", "代码分割", "包体积", "首屏渲染", "首屏", "布局偏移", "水合", "响应式适配", "无障碍", "暗黑模式", "深色模式", "国际化", "中英双语", "双语"],
  },
  {
    id: "spatial_mapping",
    en: ["isochrone", "geocoding", "spatial index", "viewport", "frame rate"],
    zh: ["等时圈", "地理编码", "逆地理编码", "空间索引", "视口", "帧率"],
  },

  // AI, LLM & Agent engineering
  {
    id: "agent_grounding",
    en: ["hallucination", "grounding", "anti-fabrication", "prompt injection", "sandbox", "human-in-the-loop", "context window", "token budget", "tool calling", "function calling", "structured output", "evaluation", "evals"],
    zh: ["模型幻觉", "幻觉", "防编造", "事实守卫", "提示词注入", "安全沙箱", "沙箱隔离", "人在回路", "人工确认", "上下文窗口", "额度预算", "工具调用", "结构化输出", "基准评测"],
  },

  // Industrial automation, robotics & IoT
  {
    id: "industrial_dispatch",
    en: ["fleet management", "dispatching", "task scheduling", "scheduler", "path planning", "collision avoidance", "traffic control", "upper computer", "serial port"],
    zh: ["车队管理", "调度系统", "任务调度", "路径规划", "避障", "交通管制", "上位机", "工控", "串口通信"],
  },

  // MNC behavioral, leadership & delivery
  {
    id: "ownership_collaboration",
    en: ["end-to-end ownership", "ownership", "cross-functional", "cross-team", "stakeholder", "stakeholders", "mentoring", "code review", "legacy refactoring", "refactoring", "bottleneck", "performance tuning", "performance optimization"],
    zh: ["端到端负责", "主人翁意识", "跨团队协作", "跨部门协作", "干系人", "导师带教", "代码评审", "遗留系统重构", "重构", "性能瓶颈", "性能调优", "性能优化"],
  },
];

function escapeRegex(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

type CompiledConcept = {
  readonly id: string;
  readonly enMatchers: ReadonlyArray<{ readonly phrase: string; readonly regex: RegExp }>;
  readonly zhPhrases: readonly string[];
  readonly enRaw: readonly string[];
  readonly zhRaw: readonly string[];
};

const compiledConcepts: readonly CompiledConcept[] = BILINGUAL_CONCEPTS.map(concept => ({
  id: concept.id,
  enMatchers: concept.en.map(phrase => {
    const normalized = phrase.normalize("NFKC").toLowerCase();
    const pattern = normalized
      .split(/[\s_-]+/)
      .filter(Boolean)
      .map(escapeRegex)
      .join("[\\s_-]+");
    return {
      phrase: normalized,
      regex: new RegExp(`(?<![a-z0-9])${pattern}(?![a-z0-9])`, "g"),
    };
  }),
  zhPhrases: concept.zh.map(phrase => phrase.normalize("NFKC").toLowerCase()),
  enRaw: concept.en,
  zhRaw: concept.zh,
}));

function buildTargetAliases(phrases: readonly string[], tokenize: (text: string) => string[]): BilingualAliasPhrase[] {
  const seen = new Set<string>();
  const aliases: BilingualAliasPhrase[] = [];
  for (const raw of phrases) {
    const variants = raw.includes("-") ? [raw, raw.replace(/-/g, " ")] : [raw];
    for (const variant of variants) {
      const tokens = [...new Set(tokenize(variant))];
      if (tokens.length === 0) continue;
      const key = tokens.join("\0");
      if (seen.has(key)) continue;
      seen.add(key);
      aliases.push({ phrase: variant, tokens });
    }
  }
  return aliases;
}

const EXPANSION_CACHE_MAX = 256;
const expansionCache = new Map<string, BilingualQueryExpansion>();

/**
 * Expand English JD / interview terms into Chinese equivalents and Chinese task
 * queries into English equivalents, activating only unilateral (cross-lingual) bridges.
 */
export function expandBilingualQuery(
  query: string,
  tokenize: (text: string) => string[],
): BilingualQueryExpansion {
  const cached = expansionCache.get(query);
  if (cached) return cached;

  const normalized = query.normalize("NFKC").toLowerCase();
  const hasAscii = /[a-z]/.test(normalized);
  const hasHan = /\p{Script=Han}/u.test(normalized);
  if (!hasAscii && !hasHan) {
    const empty: BilingualQueryExpansion = { bridges: [], bridgeQueryText: "" };
    return empty;
  }

  const bridges: BilingualBridge[] = [];
  const bridgeTextParts: string[] = [];

  for (const concept of compiledConcepts) {
    const matchedEnSpans: string[] = [];
    if (hasAscii) {
      for (const m of concept.enMatchers) {
        m.regex.lastIndex = 0;
        let hit: RegExpExecArray | null;
        while ((hit = m.regex.exec(normalized)) !== null) {
          matchedEnSpans.push(hit[0]);
        }
      }
    }
    const matchedZh = hasHan
      ? concept.zhPhrases.filter(p => normalized.includes(p))
      : [];

    if (matchedEnSpans.length > 0 && matchedZh.length === 0) {
      const triggerTokens = new Set(tokenize(matchedEnSpans.join(" ")));
      const targetAliases = buildTargetAliases(concept.zhRaw, tokenize);
      if (triggerTokens.size > 0 && targetAliases.length > 0) {
        bridges.push({ id: concept.id, direction: "en_to_zh", triggerTokens, targetAliases });
        bridgeTextParts.push(...concept.zhRaw);
      }
    } else if (matchedZh.length > 0 && matchedEnSpans.length === 0) {
      const triggerTokens = new Set(tokenize(matchedZh.join(" ")));
      const targetAliases = buildTargetAliases(concept.enRaw, tokenize);
      if (triggerTokens.size > 0 && targetAliases.length > 0) {
        bridges.push({ id: concept.id, direction: "zh_to_en", triggerTokens, targetAliases });
        bridgeTextParts.push(...concept.enRaw);
      }
    }
  }

  const result: BilingualQueryExpansion = {
    bridges,
    bridgeQueryText: bridgeTextParts.join(" "),
  };

  if (query.length <= 16_384) {
    if (expansionCache.size >= EXPANSION_CACHE_MAX) {
      const oldest = expansionCache.keys().next().value;
      if (oldest !== undefined) expansionCache.delete(oldest);
    }
    expansionCache.set(query, result);
  }
  return result;
}
