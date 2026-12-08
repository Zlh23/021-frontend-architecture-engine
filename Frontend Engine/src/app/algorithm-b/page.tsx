import { AlgorithmBComparison } from "../AlgorithmBComparison";
import styles from "../page.module.css";

export default function AlgorithmBPage() {
  return <main className={styles.page}>
    <header className={styles.header}>
      <div className={styles.brand}><span className={styles.mark}>021</span><div><strong>FreePort Layout</strong><small>GPU-native Algorithm B</small></div></div>
      <div className={styles.headerMeta}>Algorithm B · 唯一布局算法</div>
    </header>
    <section className={styles.algorithmBPageIntro}>
      <span className={styles.sectionIndex}>FREEPORT LAYOUT / ALGORITHM B</span>
      <h1>One layout engine. <em>GPU-native B.</em></h1>
      <p>用 019 的 Backend 与 Frontend 真实环境图展示 Algorithm B 的布局结果、几何目标缺口和实际耗时。Node.js 候选评分与精确路由共同组成同一套算法；预算内找到的最佳完整布线会保留展示，只有搜索预算耗尽且没有完整布线候选时才报告失败。</p>
    </section>
    <AlgorithmBComparison />
  </main>;
}
