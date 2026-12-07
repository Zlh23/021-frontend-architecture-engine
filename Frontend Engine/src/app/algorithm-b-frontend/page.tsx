import { AlgorithmBFrontendOnly } from "../AlgorithmBFrontendOnly";
import styles from "../page.module.css";

export default function AlgorithmBFrontendOnlyPage() {
  return <main className={styles.page}>
    <header className={styles.header}>
      <div className={styles.brand}><span className={styles.mark}>021</span><div><strong>FreePort Layout</strong><small>Algorithm B Rust backend</small></div></div>
      <div className={styles.headerMeta}>Algorithm B · Rust 后端执行</div>
    </header>
    <section className={styles.algorithmBPageIntro}>
      <span className={styles.sectionIndex}>FREEPORT LAYOUT / ALGORITHM B / RUST BACKEND</span>
      <h1>Algorithm B. <em>Rust backend execution.</em></h1>
      <p>Submit the 019 Environment graph to the Rust backend, where wgpu scores GPU candidates and Rust performs exact orthogonal routing and geometry acceptance. The browser renders only the returned layout snapshot.</p>
    </section>
    <AlgorithmBFrontendOnly />
  </main>;
}
