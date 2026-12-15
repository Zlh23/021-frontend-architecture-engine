import { AlgorithmBComparison } from "../../AlgorithmBComparison";
import styles from "../../page.module.css";

export default function ModuCutRouteReproductionPage() {
  return <main className={styles.page}>
    <header className={styles.header}>
      <div className={styles.brand}><span className={styles.mark}>021</span><div><strong>FreePort Layout</strong><small>GPU-native Algorithm B</small></div></div>
      <div className={styles.headerMeta}>Algorithm B · ModuCut 路由复现</div>
    </header>
    <section className={styles.algorithmBPageIntro}>
      <span className={styles.sectionIndex}>REGRESSION / 024 MODUCUT</span>
      <h1>ModuCut Backend <em>route reproduction.</em></h1>
      <p>复现 024 提供的 Windows Backend Environment 图，检查所有关系、硬线距约束与允许的交叉如何在 021 Algorithm B 中展示。</p>
    </section>
    <AlgorithmBComparison initialExampleId="moducut-backend-route-failure" />
  </main>;
}
