"use client";

import { useState } from "react";
import { ScrollFadeViewport } from "@021/frontend-engine-ui/controls";
import styles from "./page.module.css";

const entries = ["更新深层嵌套内容", "观察底部渐隐随内容移动", "调整边缘尺寸和背景色"];

export function ScrollContentExample() {
  const [expanded, setExpanded] = useState(false);

  return <div className={styles.scrollExample}>
    <button className={styles.expandButton} type="button" onClick={() => setExpanded(value => !value)} aria-expanded={expanded}>
      {expanded ? "收起嵌套内容" : "展开嵌套内容"}
    </button>
    <ScrollFadeViewport data-testid="scroll-fade-demo" className={styles.scrollDemo} viewportClassName={styles.scrollViewport} contentClassName={styles.scrollContent}>
      {entries.map((entry, index) => <article className={styles.scrollEntry} key={entry}>
        <span>0{index + 1}</span>
        <div className={styles.scrollEntryContent}><p>{entry}</p>{expanded ? <div className={styles.nestedScrollContent}><p>深层内容更新时不需要重新挂载滚动视口。</p><small>内容由使用方提供，组件会观察任意嵌套层级的变化。</small></div> : null}</div>
        <b>↗</b>
      </article>)}
    </ScrollFadeViewport>
  </div>;
}
