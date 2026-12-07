import { AlgorithmBFrontendOnly } from "../AlgorithmBFrontendOnly";
import styles from "../page.module.css";

export default function AlgorithmBFrontendOnlyPage() {
  return <main className={styles.page}>
    <header className={styles.header}>
      <div className={styles.brand}><span className={styles.mark}>021</span><div><strong>FreePort Layout</strong><small>Algorithm B Node.js backend</small></div></div>
      <div className={styles.headerMeta}>Algorithm B · Node.js 后端执行</div>
    </header>
    <section className={styles.algorithmBPageIntro}>
      <span className={styles.sectionIndex}>FREEPORT LAYOUT / ALGORITHM B / NODE.JS BACKEND</span>
      <h1>Algorithm B. <em>Node.js backend execution.</em></h1>
      <p>The Node.js backend prepares the 019 Environment examples and deterministic random topologies at startup, computes missing layouts in the background, and saves each versioned result. The browser only reads saved snapshots and reports backend progress; it never starts a layout calculation.</p>
    </section>
    <AlgorithmBFrontendOnly />
  </main>;
}
