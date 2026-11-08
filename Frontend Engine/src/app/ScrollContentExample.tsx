"use client";

import { useState } from "react";
import { ScrollFadeViewport } from "@021/frontend-engine-ui";
import styles from "./page.module.css";

const entries = ["Update a deeply nested item", "Watch the bottom fade move with content", "Override the edge size and background"];

export function ScrollContentExample() {
  const [expanded, setExpanded] = useState(false);

  return <div className={styles.scrollExample}>
    <button className={styles.expandButton} type="button" onClick={() => setExpanded(value => !value)} aria-expanded={expanded}>
      {expanded ? "Collapse nested content" : "Add nested content"}
    </button>
    <ScrollFadeViewport data-testid="scroll-fade-demo" className={styles.scrollDemo} viewportClassName={styles.scrollViewport} contentClassName={styles.scrollContent}>
      {entries.map((entry, index) => <article className={styles.scrollEntry} key={entry}>
        <span>0{index + 1}</span>
        <div className={styles.scrollEntryContent}><p>{entry}</p>{expanded ? <div className={styles.nestedScrollContent}><p>Nested details update without remounting the viewport.</p><small>Consumer-owned content, observed at any depth.</small></div> : null}</div>
        <b>↗</b>
      </article>)}
    </ScrollFadeViewport>
  </div>;
}
