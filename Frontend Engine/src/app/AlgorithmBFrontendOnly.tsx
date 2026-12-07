"use client";

import { useEffect, useMemo, useState } from "react";
import { FreePortGraphCanvas, freePortLayoutSnapshotKey } from "@021/frontend-engine-ui";
import { readAlgorithmBExamples, type AlgorithmBExampleSnapshot } from "./algorithmBExamplesClient";
import { AlgorithmStageTimings } from "./AlgorithmStageTimings";
import styles from "./algorithmBFrontendOnly.module.css";

export function AlgorithmBFrontendOnly() {
  const [selected, setSelected] = useState("");
  const [examples, setExamples] = useState<AlgorithmBExampleSnapshot[]>([]);
  const [error, setError] = useState<string | null>(null);
  const example = examples.find(item => item.id === selected) || examples[0];
  const snapshotKey = useMemo(() => example ? freePortLayoutSnapshotKey(example.graph) : "", [example]);
  const pendingCount = examples.filter(item => item.status === "queued" || item.status === "running").length;
  const visible = example?.status === "completed" ? example.result || null : null;
  const running = example?.status === "queued" || example?.status === "running";

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    let active = true;
    const poll = async () => {
      try {
        const next = await readAlgorithmBExamples(controller.signal);
        if (!active) return;
        setExamples(next);
        setError(null);
        setSelected(current => current && next.some(item => item.id === current) ? current : next[0]?.id || "");
        if (next.some(item => item.status === "queued" || item.status === "running")) timer = window.setTimeout(poll, 1200);
      } catch (reason) {
        if (!active || (reason instanceof DOMException && reason.name === "AbortError")) return;
        setError(reason instanceof Error ? reason.message : String(reason));
        timer = window.setTimeout(poll, 2500);
      }
    };
    void poll();
    return () => { active = false; controller.abort(); if (timer !== undefined) window.clearTimeout(timer); };
  }, []);

  const layout = visible?.result.optimized;
  const routeMetrics = visible?.routerMetrics?.routeCandidateCalls
    ? visible.routerMetrics
    : undefined;
  const snapshot = visible && snapshotKey ? { key: snapshotKey, result: visible.result } : null;
  const pendingChecks = layout ? [
    layout.geometryChecks?.atMostOneIntersectionPerPair === false ? "同一对路线有多个交点" : null,
    layout.geometryChecks?.noParallelRouteOverlap === false ? "路线存在平行重叠" : null,
    layout.quality?.nodeOverlaps ? `Node 间距 ${layout.quality.nodeOverlaps}` : null,
    layout.geometryChecks?.laneClean === false ? "连线间距" : null,
    layout.geometryChecks?.portLabelsClean === false ? "Port 标签净空" : null,
    layout.geometryChecks?.orthogonal === false ? "正交路线" : null,
    layout.geometryChecks?.groupBoundaryClean === false ? "Group 边界净空" : null,
    layout.geometryChecks?.nodesOutsideGroups === false ? "外部 Node 与 Group 净空" : null,
  ].filter((item): item is string => Boolean(item)) : [];

  if (!example) return <section className={styles.root}>
    <p className={error ? styles.error : styles.status} role={error ? "alert" : "status"}>{error ? `读取后端示例失败：${error}` : "正在读取后端预计算的布局示例…"}</p>
  </section>;

  return <section className={styles.root}>
    <header className={styles.toolbar}>
      <div>
        <span className={styles.eyebrow}>021 FREEPORT / ALGORITHM B / NODE.JS BACKEND</span>
        <h2>Algorithm B Node.js 后端验收</h2>
        <p>示例包含 019 真实环境图和固定种子生成的随机拓扑，节点数、关系数与分组各不相同。Node.js 后端启动时自动生成并保存缺失布局；前端只读取状态与快照。</p>
      </div>
      <div className={styles.actions}>
        <label>布局示例
          <select value={example.id} onChange={event => setSelected(event.target.value)}>
            {examples.map(item => <option key={item.id} value={item.id}>{item.label}{item.status === "completed" ? " · 已保存" : item.status === "failed" ? " · 失败" : " · 后端计算中"}</option>)}
          </select>
        </label>
      </div>
    </header>

    <div className={styles.contract}>
      <span>种子 <b>{example.options.seed}</b></span><span>GPU 候选 <b>{example.options.population.toLocaleString()} × {example.options.generations} 代</b></span>
      <span>精确路由决赛数 <b>{example.options.finalists} / 代</b></span><span>执行位置 <b>Node.js Worker + GPU 内核</b></span>
      <span>预计算队列 <b>{pendingCount ? `${pendingCount} 个示例处理中` : "全部示例已完成"}</b></span>
    </div>

    {running ? <p className={styles.status} role="status" aria-live="polite">
      {example.status === "queued" ? "后端预计算队列中；打开页面不会启动布局计算。" : "后端正在预计算此示例；前端只读取状态。"}
    </p> : null}
    {example.status === "failed" ? <p className={styles.error} role="alert">后端预计算失败：{example.error || "未提供错误详情。"}</p> : null}
    {error ? <p className={styles.error} role="alert">前端 Algorithm B 运行失败：{error}</p> : null}

    <section className={styles.result}>
      <header><strong>{example.label}</strong><span>视口目标 720 × 360 · 画布不限尺寸　后端落盘 · {example.hash.slice(0, 12)}　{layout ? (visible!.hardValid ? "几何检查：全部通过" : "当前最佳布局：仍有几何目标待改进") : running ? "等待后端预计算" : "尚无结果"}</span></header>
      {layout ? <>
        <dl className={styles.metrics}>
          <div><dt>交叉</dt><dd>{layout.crossings}</dd></div>
          <div><dt>每对路线最多一个交点</dt><dd>{layout.geometryChecks?.atMostOneIntersectionPerPair === false ? "失败" : "通过"}</dd></div>
          <div><dt>无平行重叠</dt><dd>{layout.geometryChecks?.noParallelRouteOverlap === false ? "失败" : "通过"}</dd></div>
          <div><dt>几何检查</dt><dd>{visible!.hardValid ? "全部通过" : "尚有待改进项"}</dd></div>
          <div><dt>尺寸软目标</dt><dd>{layout.geometryChecks?.withinTargetBounds === false ? "超出 720 × 360" : "达到"}</dd></div>
          <div><dt>占地</dt><dd>{Math.round(layout.graphBounds.width)} × {Math.round(layout.graphBounds.height)}</dd></div>
          <div><dt>线长</dt><dd>{Math.round(layout.totalLength ?? 0).toLocaleString()}</dd></div>
          <div><dt>转折</dt><dd>{layout.quality?.bends ?? "—"}</dd></div>
          <div><dt>综合评分（越低越好）</dt><dd>{layout.quality?.overallScore?.toFixed(3) ?? "—"}</dd></div>
          <div className={styles.scoreBreakdown}><dt>评分构成</dt><dd>{layout.quality?.scoreComponents
            ? `面积 ×${layout.quality.scoreWeights?.area ?? 6}：${layout.quality.scoreComponents.area.toFixed(3)} · 线长 ×${layout.quality.scoreWeights?.lineLength ?? 1}：${layout.quality.scoreComponents.lineLength.toFixed(3)} · 转折 ×${layout.quality.scoreWeights?.bends ?? 0.25}：${layout.quality.scoreComponents.bends.toFixed(3)}（每折 ${layout.quality.bendLengthEquivalentPx ?? 5.5} px）· 超尺寸 ×${layout.quality.scoreWeights?.targetOverflow ?? 2}：${layout.quality.scoreComponents.targetOverflow.toFixed(3)} · 方向偏好 ${layout.quality.scoreComponents.directionPreference.toFixed(3)}`
            : "—"}</dd></div>
          <div><dt>耗时</dt><dd>{(visible!.elapsedMs / 1000).toFixed(2)} 秒</dd></div>
          <div><dt>GPU 评分器</dt><dd>{visible!.gpuDevice}</dd></div>
          <div><dt>GPU 计算</dt><dd>{(visible!.gpuElapsedMs / 1000).toFixed(3)} 秒</dd></div>
          <div><dt>候选总数</dt><dd>{visible!.gpuCandidates.toLocaleString()}</dd></div>
          <div><dt>外层布局提案</dt><dd>{visible!.exactCandidates.toLocaleString()}</dd></div>
          <div><dt>路由候选 / 目标</dt><dd>{routeMetrics ? `${routeMetrics.routeCandidateCalls.toLocaleString()} / ${routeMetrics.routeTargets.toLocaleString()}` : "此缓存未记录"}</dd></div>
          <div><dt>网格寻路 / 直达捷径</dt><dd>{routeMetrics ? `${routeMetrics.routeGridSearches.toLocaleString()} / ${(routeMetrics.directRouteShortcuts ?? 0).toLocaleString()}` : "—"}</dd></div>
          <div><dt>CPU 路由 / 几何 / 校验</dt><dd>{routeMetrics ? `${(routeMetrics.routeSearchElapsedUs / 1e6).toFixed(2)} / ${(routeMetrics.geometryElapsedUs / 1e6).toFixed(2)} / ${(routeMetrics.validationElapsedUs / 1e6).toFixed(2)} 秒` : "—"}</dd></div>
          <div><dt>逐段障碍检查 / 空间索引查询</dt><dd>{routeMetrics ? `${routeMetrics.obstacleSegmentChecks.toLocaleString()} / ${(routeMetrics.obstacleIndexedEdges ?? 0).toLocaleString()}` : "—"}</dd></div>
        </dl>
        <div className={styles.resultGrid}>
          <div className={styles.visualColumn}>
            {!visible!.hardValid || layout.geometryChecks?.withinTargetBounds === false ? <p className={styles.status}>已展示本轮搜索到的最佳完整布线结果；待改进：{[...pendingChecks, ...(layout.geometryChecks?.withinTargetBounds === false ? ["720 × 360 尺寸软目标"] : [])].join("、") || "—"}。这些是优化目标，不会丢弃整张图。</p> : null}
            <div className={styles.graphViewport}>
              <FreePortGraphCanvas graph={example.graph} layoutSnapshot={snapshot} layoutSnapshotLoading={example.status === "queued" || example.status === "running"} layoutSnapshotStatusMessage={example.status === "queued" ? "等待后端预计算…" : "后端正在计算并保存布局…"} layoutSnapshotFailed={example.status === "failed"} ariaLabel={`${example.label} · Node.js 后端 Algorithm B`} />
            </div>
          </div>
          <aside className={styles.timingsColumn} aria-label="布局计算步骤与耗时">
            <AlgorithmStageTimings stages={visible!.stageTimings} />
          </aside>
        </div>
      </> : <div className={styles.placeholder}>{error ? "搜索预算内没有找到可完整布线的候选。" : "Node.js 后端返回布局后会在此显示。"}</div>}
    </section>
    <footer className={styles.footnote}>切换示例与刷新页面只读取后端状态；布局任务由 Node.js 服务在启动时预先入队，并按版本化哈希保存到本地缓存。</footer>
  </section>;
}
