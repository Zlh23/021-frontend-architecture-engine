"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FreePortGraphCanvas, freePortLayoutSnapshotKey, type FreePortLayoutResult } from "@021/frontend-engine-ui";
import { DEFAULT_FREE_PORT_SPACING } from "../ArchitectureEngine/packages/frontend-engine-ui/src/graph/algorithmA/freePortGraph.ts";
import { algorithmBExamples } from "./algorithmBExamples";
import { requestAlgorithmBLayout, type BackendLayout } from "./algorithmBJobClient";
import styles from "./page.module.css";

type Run = { exampleId: string; backend: BackendLayout };

function Metrics({ result, elapsed, gpuMeta }: { result: FreePortLayoutResult; elapsed?: number; gpuMeta?: BackendLayout }) {
  const layout = result.optimized;
  const widthError = layout.graphBounds.width - 600, heightError = layout.graphBounds.height - 400;
  return <dl className={styles.algorithmBMetrics}>
    <div><dt>交叉</dt><dd>{layout.crossings}</dd></div>
    <div><dt>占地</dt><dd>{Math.round(layout.graphBounds.width)} × {Math.round(layout.graphBounds.height)}</dd></div>
    <div><dt>相对 600 × 400 偏差</dt><dd>宽 {widthError >= 0 ? "+" : "−"}{Math.round(Math.abs(widthError))} · 高 {heightError >= 0 ? "+" : "−"}{Math.round(Math.abs(heightError))}</dd></div>
    <div><dt>面积</dt><dd>{Math.round(layout.graphBounds.width * layout.graphBounds.height).toLocaleString()}</dd></div>
    <div><dt>总线长</dt><dd>{Math.round(layout.totalLength ?? 0).toLocaleString()}</dd></div>
    <div><dt>转折</dt><dd>{layout.quality?.bends ?? "—"}</dd></div>
    <div><dt>总耗时</dt><dd>{elapsed === undefined ? "历史快照（未记录）" : `${(elapsed / 1000).toFixed(2)} 秒`}</dd></div>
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
    {gpuMeta ? <><div><dt>GPU</dt><dd>{gpuMeta.gpuDevice}</dd></div><div><dt>GPU 候选 / 精确复核</dt><dd>{gpuMeta.gpuCandidates} / {gpuMeta.exactCandidates}</dd></div><div><dt>GPU 计算耗时</dt><dd>{(gpuMeta.gpuElapsedMs / 1000).toFixed(2)} 秒</dd></div><div><dt>硬几何验收</dt><dd>{gpuMeta.hardValid ? "通过" : "未通过"}</dd></div></> : null}
  </dl>;
}

export function AlgorithmBComparison() {
  const [selected, setSelected] = useState(algorithmBExamples[0].id);
  const [runResult, setRunResult] = useState<Run | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const example = useMemo(() => algorithmBExamples.find(item => item.id === selected)!, [selected]);
  const snapshotKey = useMemo(() => freePortLayoutSnapshotKey(example.graph), [example]);

  useEffect(() => { setRunResult(null); setError(null); setProgress(null); }, [selected]);
  const run = useCallback(async () => {
    abortRef.current?.abort(); const controller = new AbortController(); abortRef.current = controller;
    setRunResult(null); setRunning(true); setError(null); setProgress("Rust 后端正在使用 GPU 搜索候选，并进行精确正交路由验收…");
    try {
      const payload = await requestAlgorithmBLayout({ contractVersion: 1, graph: example.graph, options: { spacing: DEFAULT_FREE_PORT_SPACING, seed: 90210, population: 512, generations: 6, finalists: 8 } }, controller.signal, message => setProgress(message));
      if (controller.signal.aborted) return;
      setRunResult({ exampleId: example.id, backend: payload }); setProgress(null);
    } catch (reason) {
      if (controller.signal.aborted) return;
      setError(reason instanceof Error ? reason.message : String(reason)); setProgress(null);
    } finally { if (!controller.signal.aborted) setRunning(false); }
  }, [example]);

  useEffect(() => { void run(); return () => { abortRef.current?.abort(); abortRef.current = null; }; }, [run]);
  // Do not render the previous environment's snapshot against the newly
  // selected graph during the render before the clearing effect runs.
  const visibleRun = runResult?.exampleId === selected ? runResult : null;
  const backendSnapshot = visibleRun ? { key: snapshotKey, result: visibleRun.backend.result } : null;
  return <article className={`${styles.graphCard} ${styles.algorithmBCard}`}>
    <header className={styles.algorithmBHeader}>
      <div><span>FREEPORT LAYOUT / ALGORITHM B</span><h3>GPU 原生布局算法</h3>
        <p>Algorithm B 是 FreePort 图的唯一布局算法。它在 WebGL2 GPU 上批量搜索节点位置，再用精确正交路由器联合检查端口分配、路线与 Group 几何；随后继续搜索紧凑布局。它只接受完整硬约束通过且交叉不增加的候选。没有硬件 GPU 时明确报错，不回退到另一套布局算法。</p>
      </div>
      <div className={styles.algorithmBControls}>
        <label>019 环境<select value={selected} onChange={event => setSelected(event.target.value as typeof selected)} disabled={running}>{algorithmBExamples.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
        <button type="button" onClick={run} disabled={running}>{running ? "Algorithm B 正在搜索…" : "重新计算布局"}</button>
      </div>
    </header>
    {running && progress ? <p className={styles.algorithmBNotice}>{progress}</p> : null}
    {error ? <p className={styles.algorithmBError} role="alert">{error}</p> : null}
    {visibleRun ? <div className={styles.algorithmBResults}>
      <section className={styles.algorithmBCandidate}><header><strong>Algorithm B · Rust 后端布局</strong><span>{visibleRun.backend.gpuCandidates} GPU 候选</span></header><p className={styles.algorithmBNotice}>GPU：{visibleRun.backend.gpuDevice} · Rust 服务端执行 GPU 候选搜索与 CPU 精确路由，前端只读取布局快照。</p><Metrics result={visibleRun.backend.result} elapsed={visibleRun.backend.elapsedMs} gpuMeta={visibleRun.backend} /><FreePortGraphCanvas graph={example.graph} layoutSnapshot={backendSnapshot} ariaLabel={`${example.label} Algorithm B layout`} /></section>
    </div> : null}
  </article>;
}
