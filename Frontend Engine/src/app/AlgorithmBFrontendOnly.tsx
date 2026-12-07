"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FreePortGraphCanvas, freePortLayoutSnapshotKey, type FreePortLayoutResult } from "@021/frontend-engine-ui";
import { DEFAULT_FREE_PORT_SPACING } from "../ArchitectureEngine/packages/frontend-engine-ui/src/graph/algorithmA/freePortGraph.ts";
import { algorithmBExamples } from "./algorithmBExamples";
import { requestAlgorithmBLayout, type BackendLayout } from "./algorithmBJobClient";
import styles from "./algorithmBFrontendOnly.module.css";

const SEARCH = { spacing: DEFAULT_FREE_PORT_SPACING, seed: 90210, population: 512, generations: 6, finalists: 8 } as const;

export function AlgorithmBFrontendOnly() {
  const [selected, setSelected] = useState(algorithmBExamples[0].id);
  const [resultState, setResultState] = useState<{ exampleId: string; value: BackendLayout } | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [jobMeta, setJobMeta] = useState<{ hash: string; cacheHit: boolean } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const example = useMemo(() => algorithmBExamples.find(item => item.id === selected) || algorithmBExamples[0], [selected]);
  const snapshotKey = useMemo(() => freePortLayoutSnapshotKey(example.graph), [example]);

  const calculate = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    setError(null);
    setProgress(null);
    setResultState(null);
    setJobMeta(null);
    try {
      setProgress("正在查询后端哈希缓存…");
      const value = await requestAlgorithmBLayout({ contractVersion: 1, graph: example.graph, options: SEARCH }, controller.signal,
        (message, hash, cacheHit) => { setProgress(message); if (hash) setJobMeta({ hash, cacheHit: Boolean(cacheHit) }); });
      if (!controller.signal.aborted) setResultState({ exampleId: example.id, value });
      setProgress(null);
    } catch (reason) {
      if (!controller.signal.aborted && !(reason instanceof DOMException && reason.name === "AbortError")) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (!controller.signal.aborted) setRunning(false);
    }
  }, [example]);

  useEffect(() => {
    if (!algorithmBExamples.some(item => item.id === selected)) setSelected(algorithmBExamples[0].id);
  }, [selected]);

  useEffect(() => {
    void calculate();
    return () => { abortRef.current?.abort(); abortRef.current = null; };
  }, [calculate]);

  const visible = resultState?.exampleId === selected ? resultState.value : null;
  const layout = visible?.result.optimized;
  const snapshot = visible ? { key: snapshotKey, result: visible.result } : null;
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

  return <section className={styles.root}>
    <header className={styles.toolbar}>
      <div>
        <span className={styles.eyebrow}>021 FREEPORT / ALGORITHM B / RUST BACKEND</span>
        <h2>Algorithm B Rust 后端验收</h2>
        <p>使用同一组 019 Environment 图和版本化布局请求，由 Rust 服务运行 wgpu 候选搜索与精确布线；前端只提交输入并渲染服务端布局快照。</p>
      </div>
      <div className={styles.actions}>
        <label>019 Environment
          <select value={example.id} onChange={event => setSelected(event.target.value as typeof example.id)} disabled={running}>
            {algorithmBExamples.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
        <button type="button" onClick={() => void calculate()} disabled={running}>{running ? "后端处理中…" : "读取 / 生成布局"}</button>
      </div>
    </header>

    <div className={styles.contract}>
      <span>种子 <b>{SEARCH.seed}</b></span><span>GPU 候选 <b>{SEARCH.population.toLocaleString()} × {SEARCH.generations} 代</b></span>
      <span>精确路由决赛数 <b>{SEARCH.finalists} / 代</b></span><span>执行位置 <b>Rust 后端 + wgpu</b></span>
      <span>HTTP 布局请求 <b>同源 API → Rust</b></span>
    </div>

    {running ? <p className={styles.status} role="status" aria-live="polite">
      {progress || "正在连接 Algorithm B Rust 后端…"}
    </p> : null}
    {error ? <p className={styles.error} role="alert">前端 Algorithm B 运行失败：{error}</p> : null}

    <section className={styles.result}>
      <header><strong>{example.label}</strong><span>视口目标 720 × 360 · 画布不限尺寸　{jobMeta ? `${jobMeta.cacheHit ? "本地缓存" : "后台生成并落盘"} · ${jobMeta.hash.slice(0, 12)}` : ""}　{layout ? (visible!.hardValid ? "几何检查：全部通过" : "当前最佳布局：仍有几何目标待改进") : running ? "等待布局" : "尚无结果"}</span></header>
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
          <div><dt>耗时</dt><dd>{(visible!.elapsedMs / 1000).toFixed(2)} 秒</dd></div>
          <div><dt>GPU 评分器</dt><dd>{visible!.gpuDevice}</dd></div>
          <div><dt>GPU 计算</dt><dd>{(visible!.gpuElapsedMs / 1000).toFixed(3)} 秒</dd></div>
          <div><dt>候选总数</dt><dd>{visible!.gpuCandidates.toLocaleString()}</dd></div>
          <div><dt>精确路由检查</dt><dd>{visible!.exactCandidates.toLocaleString()}</dd></div>
        </dl>
        {!visible!.hardValid || layout.geometryChecks?.withinTargetBounds === false ? <p className={styles.status}>已展示本轮搜索到的最佳完整布线结果；待改进：{[...pendingChecks, ...(layout.geometryChecks?.withinTargetBounds === false ? ["720 × 360 尺寸软目标"] : [])].join("、") || "—"}。这些是优化目标，不会丢弃整张图。</p> : null}
        <FreePortGraphCanvas graph={example.graph} layoutSnapshot={snapshot} ariaLabel={`${example.label} · Rust 后端 Algorithm B`} />
      </> : <div className={styles.placeholder}>{error ? "搜索预算内没有找到可完整布线的候选。" : "Rust 后端返回布局后会在此显示。"}</div>}
    </section>
    <footer className={styles.footnote}>该页面将结果来源标为 Rust 后端；只有通过实际服务请求的布局结果才会显示。</footer>
  </section>;
}
