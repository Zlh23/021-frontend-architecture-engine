"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { calculateFreePortLayoutCInWorker, FreePortGraphCanvas, freePortLayoutGpuCKey, freePortLayoutSnapshotKey, type AlgorithmCProgress, type AlgorithmCResult, type FreePortLayoutResult } from "@021/frontend-engine-ui";
import { DEFAULT_FREE_PORT_SPACING } from "../ArchitectureEngine/packages/frontend-engine-ui/src/graph/algorithmA/freePortGraph.ts";
import { algorithmBExamples } from "./algorithmBExamples";
import styles from "./algorithmC.module.css";

type Results = { exampleId: string; baseline?: AlgorithmCResult; directions?: AlgorithmCResult };
const SEARCH = { spacing: DEFAULT_FREE_PORT_SPACING, seed: 90210, population: 1024, generations: 32, finalists: 32 } as const;

function Metrics({ title, result, cacheKey }: { title: string; result: AlgorithmCResult; cacheKey: string }) {
  const layout = result.result.optimized;
  return <div className={styles.metrics}>
    <strong>{title}</strong>
    <span>交叉 <b>{layout.crossings}</b></span>
    <span>占地 <b>{Math.round(layout.graphBounds.width)} × {Math.round(layout.graphBounds.height)}</b></span>
    <span>面积 <b>{Math.round(layout.graphBounds.width * layout.graphBounds.height).toLocaleString()}</b></span>
    <span>线长 <b>{Math.round(layout.totalLength ?? 0).toLocaleString()}</b></span>
    <span>转折 <b>{layout.quality?.bends ?? "—"}</b></span>
    <span>总时间 <b>{(result.elapsedMs / 1000).toFixed(2)} 秒</b></span>
    <span>GPU 执行器 <b>{result.gpuDevice}</b></span>
    <span>GPU 计算 <b>{result.gpuComputeMs.toFixed(1)} ms</b></span>
    <span>CPU 精确路由 <b>{result.exactRouteMs.toFixed(1)} ms</b></span>
    <span>精确复核 <b>{result.exactCandidates}</b></span>
    <span>硬约束 <b>{layout.geometryChecks?.ok ? "通过" : "失败"}</b></span>
    <span className={styles.cacheKey}>缓存键 <code>{cacheKey}</code></span>
  </div>;
}

export function AlgorithmCComparison() {
  const [selected, setSelected] = useState(algorithmBExamples[0].id);
  const [results, setResults] = useState<Results | null>(null);
  const [baselineProgress, setBaselineProgress] = useState<AlgorithmCProgress | null>(null);
  const [directionProgress, setDirectionProgress] = useState<AlgorithmCProgress | null>(null);
  const [stage, setStage] = useState<"idle" | "baseline" | "directions">("idle");
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const example = useMemo(() => algorithmBExamples.find(item => item.id === selected)!, [selected]);
  const rendererKey = useMemo(() => freePortLayoutSnapshotKey(example.graph), [example]);
  const baselineKey = useMemo(() => freePortLayoutGpuCKey(example.graph, SEARCH), [example]);
  const directionKey = useMemo(() => freePortLayoutGpuCKey(example.graph, { ...SEARCH, searchPortDirections: true }), [example]);

  const runComparison = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController(); abortRef.current = controller;
    setResults(null); setError(null); setBaselineProgress(null); setDirectionProgress(null); setStage("baseline");
    try {
      const baseline = await calculateFreePortLayoutCInWorker(example.graph, SEARCH, controller.signal, setBaselineProgress);
      if (controller.signal.aborted) return;
      setResults({ exampleId: example.id, baseline }); setStage("directions");
      const directions = await calculateFreePortLayoutCInWorker(example.graph, { ...SEARCH, searchPortDirections: true }, controller.signal, setDirectionProgress);
      if (!controller.signal.aborted) setResults({ exampleId: example.id, baseline, directions });
    } catch (reason) {
      if (!controller.signal.aborted && !(reason instanceof DOMException && reason.name === "AbortError")) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (!controller.signal.aborted) setStage("idle");
    }
  }, [example]);

  useEffect(() => { void runComparison(); return () => { abortRef.current?.abort(); abortRef.current = null; }; }, [runComparison]);
  const visible = results?.exampleId === selected ? results : null;
  const baselineSnapshot = visible?.baseline ? { key: rendererKey, result: visible.baseline.result } : null;
  const directionSnapshot = visible?.directions ? { key: rendererKey, result: visible.directions.result } : null;
  const currentProgress = stage === "baseline" ? baselineProgress : directionProgress;
  const status = stage === "idle" ? "" : currentProgress
    ? `${stage === "baseline" ? "C v2 基线" : "C 方向变量实验"}：第 ${currentProgress.generation}/${currentProgress.generations} 轮 · GPU 候选 ${currentProgress.gpuCandidates} · 精确复核 ${currentProgress.exactCandidates}`
    : `${stage === "baseline" ? "运行 C v2 基线" : "运行 Port 方向变量实验"}…`;

  return <section className={styles.card}>
    <header className={styles.toolbar}>
      <div><span className={styles.eyebrow}>FREEPORT LAYOUT / ALGORITHM C ABLATION</span><h2>Port 出入方向是否值得独立搜索？</h2><p>固定 C v2 的图、种子、Node/Port 顺序搜索、GPU 代理评分和精确验收预算；实验版只额外增加合法的 Port 方向状态变量。两次在同一张图上顺序运行，避免争抢 GPU。Algorithm B 不参与，也不修改。</p></div>
      <div className={styles.actions}><label>019 环境<select value={selected} onChange={event => setSelected(event.target.value as typeof selected)} disabled={stage !== "idle"}>{algorithmBExamples.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label><button type="button" onClick={() => void runComparison()} disabled={stage !== "idle"}>{stage === "idle" ? "重新运行对照" : "计算中…"}</button></div>
    </header>
    {status ? <p className={styles.status} aria-live="polite">{status}</p> : null}
    {error ? <p className={styles.error} role="alert">{error}</p> : null}
    {visible ? <div className={styles.compare}>
      {visible.baseline ? <article className={styles.panel}><Metrics title="C v2 · 固定基线" result={visible.baseline} cacheKey={baselineKey} /><FreePortGraphCanvas graph={example.graph} layoutSnapshot={baselineSnapshot} ariaLabel={`${example.label} Algorithm C v2 baseline`} /></article> : <article className={styles.panel}><div className={styles.cUnavailable}><strong>C v2 基线尚未完成</strong><p>{status || error || "等待布局结果。"}</p></div></article>}
      {visible.directions ? <article className={styles.panel}><Metrics title="C · 独立 Port 方向变量" result={visible.directions} cacheKey={directionKey} /><FreePortGraphCanvas graph={example.graph} layoutSnapshot={directionSnapshot} ariaLabel={`${example.label} Algorithm C independent Port directions`} /></article> : <article className={styles.panel}><div className={styles.cUnavailable}><strong>{error ? "方向变量实验未通过验收" : "方向变量实验尚未完成"}</strong><p>{error || (stage === "directions" ? status : "基线完成后，将运行同预算的方向变量实验。")}</p></div></article>}
    </div> : null}
    <footer className={styles.footnote}>对照条件：同一 Backend 输入、seed 90210、1,024 个并行候选、32 代、32 次精确验收。实验版只增加方向变量；方向变量在 GPU 代理评分和 CPU 精确路由中一致，输出方向不会被 CPU 额外修补。面积、线长、转折和时间都与零交叉/硬约束一起观察。</footer>
  </section>;
}
