import { AlgorithmBComparison } from "../../AlgorithmBComparison";
import styles from "../../page.module.css";

export default function FanoutRenderAcceptancePage() {
  return <main className={styles.page}>
    <header className={styles.header}>
      <div className={styles.brand}><span className={styles.mark}>021</span><div><strong>FreePort Layout</strong><small>Algorithm B route rendering</small></div></div>
      <div className={styles.headerMeta}>Algorithm B · 分叉渲染验收</div>
    </header>
    <section className={styles.algorithmBPageIntro}>
      <span className={styles.sectionIndex}>FREEPORT / REAL FAN-OUT SCENARIO</span>
      <h1>真实 Environment 图。<em>真实分叉关系。</em></h1>
      <p>使用 024 ModuCut 的 Windows Backend Environment 作为真实场景，展示多个 Interface 一对多连接在完整布局中的分叉点、共享主干和颜色渐变。页面读取 Algorithm B 后端保存的布局；如需重新计算，可以使用下方按钮。</p>
    </section>
    <AlgorithmBComparison initialExampleId="moducut-backend-route-failure" />
  </main>;
}
