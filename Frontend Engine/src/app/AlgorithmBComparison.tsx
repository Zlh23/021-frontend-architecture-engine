"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FreePortGraphCanvas, freePortLayoutSnapshotKey, type FreePortLayoutResult } from "@021/frontend-engine-ui";
import { ALGORITHM_B_EXAMPLE_SEARCH, algorithmBExamples } from "./algorithmBExamples";
import { requestAlgorithmBLayout, type BackendLayout } from "./algorithmBJobClient";
import { AlgorithmStageTimings } from "./AlgorithmStageTimings";
import styles from "./page.module.css";

type Run = { exampleId: string; backend: BackendLayout };

function Metrics({ result, elapsed, elapsedLabel, workMeta, showGpu = false }: { result: FreePortLayoutResult; elapsed?: number; elapsedLabel?: string; workMeta?: BackendLayout; showGpu?: boolean }) {
  const layout = result.optimized;
  const routerMetrics = workMeta?.routerMetrics?.routeCandidateCalls ? workMeta.routerMetrics : undefined;
  const widthError = layout.graphBounds.width - 720, heightError = layout.graphBounds.height - 360;
  return <dl className={styles.algorithmBMetrics}>
    <div><dt>交叉</dt><dd>{layout.crossings}</dd></div>
    <div><dt>占地</dt><dd>{Math.round(layout.graphBounds.width)} × {Math.round(layout.graphBounds.height)}</dd></div>
    <div><dt>相对 720 × 360 偏差</dt><dd>宽 {widthError >= 0 ? "+" : "−"}{Math.round(Math.abs(widthError))} · 高 {heightError >= 0 ? "+" : "−"}{Math.round(Math.abs(heightError))}</dd></div>
    <div><dt>面积</dt><dd>{Math.round(layout.graphBounds.width * layout.graphBounds.height).toLocaleString()}</dd></div>
    <div><dt>总线长</dt><dd>{Math.round(layout.totalLength ?? 0).toLocaleString()}</dd></div>
    <div><dt>转折</dt><dd>{layout.quality?.bends ?? "—"}</dd></div>
    {elapsedLabel || elapsed !== undefined ? <div><dt>总耗时</dt><dd>{elapsedLabel || `${((elapsed ?? 0) / 1000).toFixed(2)} 秒`}</dd></div> : null}
    {layout.geometryChecks ? <>
      <div><dt>节点间距</dt><dd>{layout.geometryChecks.pairwiseClear ? "通过" : "失败"}</dd></div>
      <div><dt>连线避开 Node</dt><dd>{layout.geometryChecks.routesClearOfNodes === false ? "失败" : "通过"}</dd></div>
      <div><dt>连线间距</dt><dd>{layout.geometryChecks.laneClean ? "通过" : "失败"}</dd></div>
      <div><dt>平行路线重叠</dt><dd>{layout.geometryChecks.noParallelRouteOverlap === false ? "失败" : "无"}</dd></div>
      <div><dt>每对路线交点</dt><dd>{layout.geometryChecks.atMostOneIntersectionPerPair === false ? "超过一个" : "至多一个"}</dd></div>
      <div><dt>端口文字 / 正交</dt><dd>{layout.geometryChecks.portLabelsClean ? "通过" : "失败"} / {layout.geometryChecks.orthogonal ? "通过" : "失败"}</dd></div>
      <div><dt>Group 边界</dt><dd>{layout.geometryChecks.groupBoundaryClean === false ? "失败" : "通过"}</dd></div>
      <div><dt>外部 Node 留在 Group 外</dt><dd>{layout.geometryChecks.nodesOutsideGroups === false ? "失败" : "通过"}</dd></div>
      {layout.geometryChecks.laneClean ? null : <div><dt>线距违规 ID</dt><dd>{layout.geometryFailureIds?.lane.join("、") || "—"}</dd></div>}
      {layout.geometryChecks.routesClearOfNodes === false ? <div><dt>穿过 Node 的路线 ID</dt><dd>{layout.geometryFailureIds?.node?.join("、") || "—"}</dd></div> : null}
      {layout.geometryChecks.orthogonal ? null : <div><dt>非正交路线 ID</dt><dd>{layout.geometryFailureIds?.orthogonal.join("、") || "—"}</dd></div>}
    </> : null}
    {workMeta ? <>
      {showGpu ? <>
        <div><dt>候选评分器</dt><dd>{workMeta.gpuDevice}</dd></div>
        <div><dt>候选 / 精确验收</dt><dd>{workMeta.gpuCandidates.toLocaleString()} / {workMeta.exactCandidates.toLocaleString()}</dd></div>
        <div><dt>候选评分耗时</dt><dd>{(workMeta.gpuElapsedMs / 1000).toFixed(2)} 秒</dd></div>
      </> : <div><dt>精确候选</dt><dd>{workMeta.exactCandidates.toLocaleString()}</dd></div>}
      <div><dt>CPU 路由候选调用</dt><dd>{routerMetrics?.routeCandidateCalls.toLocaleString() ?? "此缓存未记录"}</dd></div>
      <div><dt>联合提案评分次数 / 累计耗时</dt><dd>{routerMetrics ? `${routerMetrics.jointProposalRankEvaluations.toLocaleString()} / ${(routerMetrics.jointProposalRankElapsedUs / 1e6).toFixed(2)} 秒` : "—"}</dd></div>
      <div><dt>目标端口 / 网格寻路</dt><dd>{routerMetrics ? `${routerMetrics.routeTargets.toLocaleString()} / ${routerMetrics.routeGridSearches.toLocaleString()}` : "—"}</dd></div>
      <div><dt>A* 展开状态 / 回退寻路</dt><dd>{routerMetrics ? `${routerMetrics.astarExpandedStates.toLocaleString()} / ${routerMetrics.fallbackSearches.toLocaleString()}` : "—"}</dd></div>
      <div><dt>障碍检查 / 线段对 / 精确关系检查</dt><dd>{routerMetrics ? `${routerMetrics.obstacleSegmentChecks.toLocaleString()} / ${routerMetrics.segmentPairChecks.toLocaleString()} / ${routerMetrics.segmentRelationChecks?.toLocaleString() ?? "—"}` : "—"}</dd></div>
      <div><dt>路由候选耗时</dt><dd>{routerMetrics ? `${(routerMetrics.routeCandidateElapsedUs / 1e6).toFixed(2)} 秒` : "—"}</dd></div>
      <div><dt>几何准备 / 寻路 / 路线校验</dt><dd>{routerMetrics ? `${(routerMetrics.geometryElapsedUs / 1e6).toFixed(2)} / ${(routerMetrics.routeSearchElapsedUs / 1e6).toFixed(2)} / ${(routerMetrics.validationElapsedUs / 1e6).toFixed(2)} 秒` : "—"}</dd></div>
      <div><dt>硬几何验收</dt><dd>{workMeta.hardValid ? "通过" : "未通过"}</dd></div>
    </> : null}
  </dl>;
}

export function AlgorithmBComparison({ initialExampleId }: { initialExampleId?: string }) {
  const [selected, setSelected] = useState(() => algorithmBExamples.some(item => item.id === initialExampleId)
    ? initialExampleId!
    : algorithmBExamples[0].id);
  const [runResult, setRunResult] = useState<Run | null>(null);
  const [errorState, setErrorState] = useState<{ exampleId: string; message: string } | null>(null);
  const [runningExampleId, setRunningExampleId] = useState<string | null>(null);
  const [progressState, setProgressState] = useState<{ exampleId: string; message: string } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const example = useMemo(() => algorithmBExamples.find(item => item.id === selected)!, [selected]);
  const snapshotKey = useMemo(() => freePortLayoutSnapshotKey(example.graph), [example]);
  const running = runningExampleId === selected;
  const error = errorState?.exampleId === selected ? errorState.message : null;
  const progress = progressState?.exampleId === selected ? progressState.message : null;
  const run = useCallback(async () => {
    abortRef.current?.abort(); const controller = new AbortController(); abortRef.current = controller;
    const exampleId = example.id;
    setRunningExampleId(exampleId); setErrorState(null); setProgressState({ exampleId, message: "Node.js 后端正在执行候选评分与精确正交路由验收…" });
    try {
      const request = { contractVersion: 1, graph: example.graph, options: ALGORITHM_B_EXAMPLE_SEARCH };
      const progressHandler = (message: string) => setProgressState({ exampleId, message });
      const payload = await requestAlgorithmBLayout(request, controller.signal, progressHandler);
      if (controller.signal.aborted) return;
      setRunResult({ exampleId, backend: payload }); setProgressState(null);
    } catch (reason) {
      if (controller.signal.aborted) return;
      setErrorState({ exampleId, message: reason instanceof Error ? reason.message : String(reason) }); setProgressState(null);
    } finally { if (!controller.signal.aborted) setRunningExampleId(current => current === exampleId ? null : current); }
  }, [example]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void run(); }, 0);
    return () => {
      window.clearTimeout(timer);
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [run]);
  // Do not render the previous environment's snapshot against the newly
  // selected graph during the render before the clearing effect runs.
  const visibleRun = runResult?.exampleId === selected ? runResult : null;
  const backendSnapshot = visibleRun ? { key: snapshotKey, result: visibleRun.backend.result } : null;
  return <article className={`${styles.graphCard} ${styles.algorithmBCard}`}>
    <header className={styles.algorithmBHeader}>
      <div><span>FREEPORT LAYOUT / ALGORITHM B</span><h3>Node.js 候选搜索与精确路由</h3>
        <p>Algorithm B 在 Node.js Worker 中生成和筛选节点位置候选，再由共享的 TypeScript 精确路由器检查完整布局。</p>
      </div>
      <div className={styles.algorithmBControls}>
        <label>019 环境<select value={selected} onChange={event => setSelected(event.target.value as typeof selected)} disabled={running}>{algorithmBExamples.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
        <button type="button" onClick={run} disabled={running}>{running ? "Algorithm B 正在搜索…" : "重新计算布局"}</button>
      </div>
    </header>
    {running && progress ? <p className={styles.algorithmBNotice}>{progress}</p> : null}
    {error ? <p className={styles.algorithmBError} role="alert">{error}</p> : null}
    {visibleRun ? <div className={styles.algorithmBResults}>
      <section className={styles.algorithmBCandidate}>
        <header><strong>Algorithm B · Node.js 后端布局</strong><span>{visibleRun.backend.gpuCandidates.toLocaleString()} 候选</span></header>
        <p className={styles.algorithmBNotice}>候选评分：{visibleRun.backend.gpuDevice} · Node.js 服务端负责任务、队列与缓存；候选评分和精确路由均在后台 Worker 中执行，前端只读取布局快照。</p>
        <Metrics result={visibleRun.backend.result} elapsed={visibleRun.backend.elapsedMs} workMeta={visibleRun.backend} showGpu />
        <div className={styles.algorithmBDetailGrid}>
          <div className={styles.algorithmBGraph}>
            <FreePortGraphCanvas graph={example.graph} layoutSnapshot={backendSnapshot} ariaLabel={`${example.label} Algorithm B layout`} />
          </div>
          <aside className={styles.algorithmBTimings} aria-label="布局计算步骤与耗时">
            <AlgorithmStageTimings stages={visibleRun.backend.stageTimings} />
          </aside>
        </div>
      </section>
    </div> : null}
  </article>;
}
