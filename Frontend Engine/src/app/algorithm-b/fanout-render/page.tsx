import { FanoutRenderingExample } from "../../FanoutRenderingExample";
import styles from "../../page.module.css";

export default function FanoutRenderAcceptancePage() {
  return <main className={styles.page}>
    <header className={styles.header}>
      <div className={styles.brand}><span className={styles.mark}>021</span><div><strong>FreePort Layout</strong><small>Algorithm B route rendering</small></div></div>
      <div className={styles.headerMeta}>Algorithm B · 分叉渲染验收</div>
    </header>
    <section className={styles.algorithmBPageIntro}>
      <span className={styles.sectionIndex}>FREEPORT / FAN-OUT RENDERING</span>
      <h1>Shared trunks. <em>Real branch points.</em></h1>
      <p>这是固定几何的渲染验收样本，不触发耗时布局搜索。查看源颜色主干、两处分叉圆点，以及每条分支从分叉点开始的渐变。</p>
    </section>
    <FanoutRenderingExample />
  </main>;
}
