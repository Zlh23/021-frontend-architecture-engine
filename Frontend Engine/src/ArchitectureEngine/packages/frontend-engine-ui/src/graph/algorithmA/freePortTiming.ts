export type LayoutTimingStep = {
  sequence: number;
  operation: string;
  name: string;
  durationMs: number;
  wallMs: number;
  scoringMs: number;
};

export type LayoutTimingAggregate = {
  name: string;
  calls: number;
  totalMs: number;
  averageMs: number;
  maxMs: number;
};

export type LayoutTimingReport = {
  wallMs: number;
  unattributedMs: number;
  steps: LayoutTimingStep[];
  aggregates: LayoutTimingAggregate[];
  scoring: { calls: number; cacheHits: number; cacheMisses: number; totalMs: number; averageMs: number; maxMs: number };
  note: string;
};

type Collector = {
  startedAt: number;
  nextSequence: number;
  activeStep: boolean;
  mergedWorkerTiming: boolean;
  scoring: LayoutTimingReport["scoring"];
  steps: LayoutTimingStep[];
  aggregates: Map<string, LayoutTimingAggregate>;
};

let active: Collector | null = null;

function canonicalOperation(name: string): string {
  return name
    .replace(/^初始种子 \d+ · 适配画布并消解节点重叠$/, "初始种子适配画布并消解节点重叠")
    .replace(/^(?:种子 \d+|Output \S+ 侧重启 round \d+) · Node \S+ 位移候选 step (\d+) round (\d+)$/, "Node 位移候选 · step $1 · round $2")
    .replace(/^(?:种子 \d+|Output \S+ 侧重启 round \d+) · Port 组 \S+ 顺序候选 step \d+ pass \d+$/, "可变 Port 组顺序候选")
    .replace(/^(?:种子 \d+|Output \S+ 侧重启 round \d+) · Node \S+ 共享 Port 顺序候选$/, "共享 Node Port 顺序候选")
    .replace(/^(?:种子 \d+|Output \S+ 侧重启 round \d+) · Node \S+ 输入输出方向组合$/, "Node 输入输出方向组合")
    .replace(/^(?:种子 \d+|Output \S+ 侧重启 round \d+) · Node 交换 \S+ ↔ \S+ step (\d+)$/, "Node 交换候选 · step $1")
    .replace(/^(?:种子 \d+|Output \S+ 侧重启 round \d+) · 完整路线 Port 组 \S+ 顺序候选 pass \d+$/, "完整路线 Port 组顺序候选")
    .replace(/^(?:种子 \d+|Output \S+ 侧重启 round \d+) · 完整路线 Node \S+ 共享 Port 顺序候选 pass \d+$/, "完整路线共享 Node Port 顺序候选")
    .replace(/^(?:种子 \d+|Output \S+ 侧重启 round \d+) · 完整路线 Node \S+ 输入输出方向组合 pass \d+$/, "完整路线 Node 输入输出方向组合")
    .replace(/^联合搜索 depth (\d+) · (\w+) · .*$/, "联合搜索 depth $1 · $2 候选")
    .replace(/^联合搜索终选方案 \d+ · 精确复评$/, "联合搜索终选方案精确复评")
    .replace(/^压缩候选评分 \d+$/, "压缩候选评分")
    .replace(/^横向重塑候选 \d+$/, "横向重塑候选")
    .replace(/^硬约束检查与修复尝试 \d+$/, "硬约束检查与修复尝试");
}

export function beginLayoutTiming(): () => LayoutTimingReport {
  if (active) throw new Error("A layout timing collector is already active in this worker.");
  const collector: Collector = {
    startedAt: performance.now(),
    nextSequence: 0,
    activeStep: false,
    mergedWorkerTiming: false,
    scoring: { calls: 0, cacheHits: 0, cacheMisses: 0, totalMs: 0, averageMs: 0, maxMs: 0 },
    steps: [],
    aggregates: new Map(),
  };
  active = collector;
  return () => {
    if (active !== collector) throw new Error("Layout timing collector ownership changed before finish.");
    if (collector.activeStep) throw new Error("Cannot finish layout timing while a step is active.");
    active = null;
    collector.scoring.averageMs = collector.scoring.calls
      ? collector.scoring.totalMs / collector.scoring.calls : 0;
    for (const aggregate of collector.aggregates.values()) {
      aggregate.averageMs = aggregate.calls ? aggregate.totalMs / aggregate.calls : 0;
    }
    const wallMs = performance.now() - collector.startedAt;
    const attributedMs = collector.scoring.totalMs
      + collector.steps.reduce((total, step) => total + step.durationMs, 0);
    return {
      wallMs: Math.round(wallMs * 100) / 100,
      unattributedMs: Math.round(Math.max(0, wallMs - attributedMs) * 100) / 100,
      steps: collector.steps,
      aggregates: [...collector.aggregates.values()].sort((a, b) => b.totalMs - a.totalMs || a.name.localeCompare(b.name)),
      scoring: collector.scoring,
      note: collector.mergedWorkerTiming
        ? "步骤记录为平铺、互不嵌套的调用；步骤 durationMs 已扣除同期评分/布线耗时。并行 Worker 的步骤与评分时长按 CPU 工作量累加，可能大于墙钟耗时；Worker 步骤按种子分组展示，sequence 不代表跨线程的实际先后顺序。unattributedMs 在并行耗时超过墙钟耗时时为 0。"
        : "步骤记录为平铺、互不嵌套的调用；步骤 durationMs 已扣除同期评分/布线耗时。评分单独累计，避免重复计时。unattributedMs 是未包入具体操作记录的其余开销。sequence 表示执行顺序。",
    };
  };
}

export function recordLayoutScoringCall(durationMs: number, cacheHit: boolean): void {
  if (!active) return;
  const row = active.scoring;
  row.calls += 1;
  if (cacheHit) row.cacheHits += 1;
  else row.cacheMisses += 1;
  row.totalMs += durationMs;
  row.maxMs = Math.max(row.maxMs, durationMs);
}

export function beginAtomicLayoutStep(name: string, operation?: string): () => void {
  const collector = active;
  if (!collector) return () => {};
  if (collector.activeStep) throw new Error(`Layout timing steps cannot nest (attempted "${name}").`);
  collector.activeStep = true;
  const startedAt = performance.now();
  const operationName = operation ?? canonicalOperation(name);
  const scoringBefore = collector.scoring.totalMs;
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    const wallMs = performance.now() - startedAt;
    const scoringMs = collector.scoring.totalMs - scoringBefore;
    const durationMs = Math.max(0, wallMs - scoringMs);
    const rounded = (value: number) => Math.round(value * 100) / 100;
    collector.steps.push({
      sequence: collector.nextSequence++,
      operation: operationName,
      name,
      durationMs: rounded(durationMs),
      wallMs: rounded(wallMs),
      scoringMs: rounded(scoringMs),
    });
    const aggregate = collector.aggregates.get(operationName) ?? { name: operationName, calls: 0, totalMs: 0, averageMs: 0, maxMs: 0 };
    aggregate.calls += 1;
    aggregate.totalMs += durationMs;
    aggregate.maxMs = Math.max(aggregate.maxMs, durationMs);
    collector.aggregates.set(operationName, aggregate);
    collector.activeStep = false;
  };
}

export function measureAtomicLayoutStep<T>(name: string, action: () => T, operation?: string): T {
  const stop = beginAtomicLayoutStep(name, operation);
  try {
    return action();
  } finally {
    stop();
  }
}

/** Merge worker CPU timings into the active parent report. Worker durations are
 * summed work and can exceed wall time when workers overlap. */
export function mergeExternalLayoutTiming(report: LayoutTimingReport, label = "Worker"): void {
  if (!active) return;
  const collector = active;
  collector.mergedWorkerTiming = true;
  for (const step of report.steps) {
    collector.steps.push({
      ...step,
      sequence: collector.nextSequence++,
      name: `${label} · ${step.name}`,
    });
  }
  for (const aggregate of report.aggregates) {
    const current = collector.aggregates.get(aggregate.name) ?? {
      name: aggregate.name, calls: 0, totalMs: 0, averageMs: 0, maxMs: 0,
    };
    current.calls += aggregate.calls;
    current.totalMs += aggregate.totalMs;
    current.maxMs = Math.max(current.maxMs, aggregate.maxMs);
    current.averageMs = current.calls ? current.totalMs / current.calls : 0;
    collector.aggregates.set(aggregate.name, current);
  }
  collector.scoring.calls += report.scoring.calls;
  collector.scoring.cacheHits += report.scoring.cacheHits;
  collector.scoring.cacheMisses += report.scoring.cacheMisses;
  collector.scoring.totalMs += report.scoring.totalMs;
  collector.scoring.maxMs = Math.max(collector.scoring.maxMs, report.scoring.maxMs);
}
