"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FreePortGraphCanvas } from "@021/frontend-engine-ui/free-port-graph-canvas";
import { freePortLayoutSnapshotKey, type FreePortLayoutResult } from "@021/frontend-engine-ui/algorithms";
import { ALGORITHM_B_EXAMPLE_SEARCH, algorithmBExamples } from "./algorithmBExamples";
import { requestAlgorithmBLayout, type BackendLayout } from "./algorithmBJobClient";
import { AlgorithmStageTimings } from "./AlgorithmStageTimings";
import styles from "./page.module.css";

type Run = { exampleId: string; backend: BackendLayout };

function SearchDetails({ report }: { report?: BackendLayout["diagnostics"] }) {
  if (!report || !report.height || !report.tight || !report.operators || !report.blocked || !report.routerRejects || !report.seedCandidates || !report.remaining) {
    return <section><h4>v28 联合搜索</h4><p>此布局缓存没有完整的当前版本搜索诊断；布局与几何验收结果仍可查看。</p></section>;
  }
  const labels = { swap:"交换", insert:"插入", reverse:"反转", negotiate:"协商布线", compress:"联合压缩", portOrder:"共享接收端同时换序", portSide:"冲突端口换边", height:"关键高度链重排", routeConflict:"全图冲突重布" };
  return <section style={{overflowWrap:"anywhere",lineHeight:1.7}}>
    <h4>v28 联合搜索</h4>
    <p>{report.stop} · 尝试 {report.structures} 种排列 · 协商 {report.rounds} 轮 · 累计复用 {report.reused} 次路由</p>
    <p>当前排列中已收紧的间距约束　横向 {report.tight.x} 组 · 纵向 {report.tight.y} 组</p>
    <p>节点高度 {report.height.current}px；相邻垂直节点约束：</p>
    <ul>{report.height.chain.map((item,index)=><li key={`${item}-${index}`}>{item}</li>)}</ul>
    <p>改善次数 / 尝试次数　{Object.entries(report.operators).map(([key,v]) =>
      labels[key as keyof typeof labels]+" "+v.wins+"/"+v.attempts).join("　")}</p>
    <p>邻域候选未采用原因　{Object.entries(report.blocked).map(([key,v])=>key+" "+v).join("　") || "无"}</p>
    <p>精确路由拒绝　{Object.entries(report.routerRejects).sort((a,b)=>b[1]-a[1]).slice(0,6).map(([key,v])=>key+" "+v).join("　") || "无"}</p>
    <p>结构种子候选　{report.seedCandidates.map(item=>`#${item.index} ${item.valid?"可行":"拒绝"} ${item.width.toFixed(0)}×${item.height.toFixed(0)} / ${item.crossings} 交叉`).join("；") || "无完整候选"}</p>
    {report.remaining.length>0 && <details><summary>剩余交叉涉及的连线</summary>
      <ul>{report.remaining.map((pair,index)=><li key={`${pair}-${index}`}>{pair}</li>)}</ul></details>}
  </section>;
}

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
      <div><dt>连线避开节点</dt><dd>{layout.geometryChecks.routesClearOfNodes === false ? "失败" : "通过"}</dd></div>
      <div><dt>连线间距</dt><dd>{layout.geometryChecks.laneClean ? "通过" : "失败"}</dd></div>
      <div><dt>平行路线重叠</dt><dd>{layout.geometryChecks.noParallelRouteOverlap === undefined ? "—" : layout.geometryChecks.noParallelRouteOverlap ? "无" : "失败"}</dd></div>
      <div><dt>每对路线交点</dt><dd>{layout.geometryChecks.atMostOneIntersectionPerPair === undefined ? "—" : layout.geometryChecks.atMostOneIntersectionPerPair ? "至多一个" : "超过一个"}</dd></div>
      <div><dt>端口文字 / 正交</dt><dd>{layout.geometryChecks.portLabelsClean ? "通过" : "失败"} / {layout.geometryChecks.orthogonal ? "通过" : "失败"}</dd></div>
      <div><dt>分组边界</dt><dd>{layout.geometryChecks.groupBoundaryClean === false ? "失败" : "通过"}</dd></div>
      <div><dt>外部节点留在分组外</dt><dd>{layout.geometryChecks.nodesOutsideGroups === false ? "失败" : "通过"}</dd></div>
      {layout.geometryChecks.laneClean ? null : <div><dt>线距违规 ID</dt><dd>{layout.geometryFailureIds?.lane.join("、") || "—"}</dd></div>}
      {layout.geometryChecks.routesClearOfNodes === false ? <div><dt>穿过节点的路线编号</dt><dd>{layout.geometryFailureIds?.node?.join("、") || "—"}</dd></div> : null}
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
    setRunningExampleId(exampleId); setErrorState(null); setProgressState({ exampleId, message: "布局后端正在执行候选评分与正交连线路径验收…" });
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
  const index = algorithmBExamples.indexOf(example);
  const count = algorithmBExamples.length;
  const layout = visibleRun?.backend.result.optimized;
  function choose(id: string) {
    if (id === selected) return;
    abortRef.current?.abort();
    setSelected(id);
    if (window.location.pathname === "/algorithm-b") {
      const url = new URL(window.location.href);
      url.searchParams.set("example", id);
      window.history.replaceState(null, "", url);
    }
  }
  const backendSnapshot = visibleRun ? { key: snapshotKey, result: visibleRun.backend.result } : null;
  return <article className={`${styles.graphCard} ${styles.algorithmBCard}`}>
    <header className={styles.algorithmBHeader}>
      <div><span>示例 {index + 1} / {count}</span><h3>{example.label}</h3></div>
      <div className={styles.algorithmBControls}>
        <button type="button" onClick={() => choose(algorithmBExamples[(index + count - 1) % count].id)}>上一张</button>
        <select aria-label="布局示例" value={selected} onChange={event => choose(event.target.value)}>
          {algorithmBExamples.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
        <button type="button" onClick={() => choose(algorithmBExamples[(index + 1) % count].id)}>下一张</button>
        <button type="button" onClick={run} disabled={running}>{running ? "计算中…" : "重新加载"}</button>
      </div>
    </header>
    {running && progress ? <p className={styles.algorithmBNotice}>{progress}</p> : null}
    {error ? <p className={styles.algorithmBError} role="alert">{error}</p> : null}
    {visibleRun && layout ? <section className={styles.algorithmBCandidate}>
      <div className={styles.algorithmBGraph}>
        <FreePortGraphCanvas key={selected} graph={example.graph} layoutSnapshot={backendSnapshot} ariaLabel={`${example.label} 布局图`} />
      </div>
      <div className={styles.layoutSummary}>
        <span>{example.graph.nodes.length} 个节点</span><span>{example.graph.edges.length} 条关系</span>
        <span>{layout.crossings} 处交叉</span><span>{layout.quality?.bends} 个折弯</span>
        <span>总线长 {layout.totalLength?.toLocaleString()} px</span>
        <strong>{visibleRun.backend.hardValid ? "几何验收通过" : "几何验收失败"}</strong>
      </div>
      <details className={styles.layoutDetails}>
        <summary>查看搜索诊断、验收明细与计算耗时</summary>
        <Metrics result={visibleRun.backend.result} elapsed={visibleRun.backend.elapsedMs} workMeta={visibleRun.backend} showGpu />
        <SearchDetails report={visibleRun.backend.diagnostics} />
        {visibleRun.backend.stageTimings?.length ? <AlgorithmStageTimings stages={visibleRun.backend.stageTimings} /> : null}
      </details>
    </section> : null}
  </article>;
}
