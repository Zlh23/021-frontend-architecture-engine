import { Suspense } from "react";
import { AlgorithmBComparison } from "../AlgorithmBComparison";
import styles from "../page.module.css";

type ExampleQuery = { searchParams: Promise<{ example?: string | string[] }> };

async function SelectedExample({ searchParams }: ExampleQuery) {
  const { example } = await searchParams;
  const id = typeof example === "string" ? example : undefined;
  return <AlgorithmBComparison key={id} initialExampleId={id} />;
}

export default function AlgorithmBPage({ searchParams }: ExampleQuery) {
  return <main className={`${styles.page} ${styles.layoutGallery}`}>
    <header className={styles.header}>
      <div className={styles.brand}><span className={styles.mark}>021</span><div><strong>FreePort Layout</strong><small>Algorithm B v28 · Node.js</small></div></div>
      <div className={styles.headerMeta}>节点布局预览</div>
    </header>
    <Suspense fallback={null}><SelectedExample searchParams={searchParams} /></Suspense>
  </main>;
}
