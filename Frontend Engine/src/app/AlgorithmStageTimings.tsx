import styles from "./algorithmStageTimings.module.css";

type StageTiming = {
  order: number;
  stage: string;
  elapsedMs: number;
  operations: number;
};

export function AlgorithmStageTimings({ stages }: { stages?: StageTiming[] }) {
  if (!stages?.length) {
    return <section className={styles.panel}>
      <h4>布局计算步骤</h4>
      <p>这个缓存结果没有分阶段计时；清除当前图的缓存并重算后会记录。</p>
    </section>;
  }

  const longest = Math.max(...stages.map(stage => stage.elapsedMs), 1);
  const total = stages.reduce((sum, stage) => sum + stage.elapsedMs, 0);
  const displayStageName = (name: string) => name.replace("候选 GPU 评分", "批量候选评分");
  return <section className={styles.panel}>
    <header><h4>布局计算步骤</h4><span>{stages.length} 步 · 阶段累计 {(total / 1000).toFixed(2)} 秒</span></header>
    <ol className={styles.list}>
      {stages.map(stage => <li key={`${stage.order}:${stage.stage}`}>
        <span className={styles.order}>{String(stage.order).padStart(2, "0")}</span>
        <span className={styles.name}>{displayStageName(stage.stage)}<small>{stage.operations.toLocaleString()} 次操作</small></span>
        <span className={styles.track}><i style={{ width: `${Math.max(1, stage.elapsedMs / longest * 100)}%` }} /></span>
        <strong>{stage.elapsedMs >= 1000 ? `${(stage.elapsedMs / 1000).toFixed(2)} 秒` : `${stage.elapsedMs.toFixed(1)} 毫秒`}</strong>
      </li>)}
    </ol>
    <p className={styles.note}>阶段累计时间可能因并行或计时边界与端到端总耗时略有差异；总耗时以布局结果中的总耗时为准。</p>
  </section>;
}
