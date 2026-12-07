import { AlgorithmCComparison } from "../AlgorithmCComparison";
import styles from "../page.module.css";

export default function AlgorithmCPage() {
  return <main className={styles.page}>
    <header className={styles.header}>
      <div className={styles.brand}><span className={styles.mark}>021</span><div><strong>FreePort Layout</strong><small>Independent GPU search experiments</small></div></div>
      <div className={styles.headerMeta}>Algorithm C · GPU 搜索消融实验</div>
    </header>
    <section className={styles.algorithmBPageIntro}>
      <span className={styles.sectionIndex}>FREEPORT LAYOUT / C PORT-DIRECTION ABLATION</span>
      <h1>Algorithm C. <em>Port direction search.</em></h1>
      <p>Compare the C v2 baseline with an isolated variant that searches each Port direction independently. The graph, seed, candidate budget, ordering search, GPU score, and exact validation budget are held constant.</p>
    </section>
    <AlgorithmCComparison />
  </main>;
}
