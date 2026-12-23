import type { ReactNode } from "react";
import styles from "./Disclosure.module.css";

export type DisclosureProps = { title: ReactNode; children: ReactNode; defaultOpen?: boolean; className?: string };

export function Disclosure({ title, children, defaultOpen = false, className = "" }: DisclosureProps) {
  return <details className={`${styles.root} ${className}`.trim()} open={defaultOpen}>
    <summary>{title}<span aria-hidden="true" className={styles.chevron}>⌄</span></summary>
    <div className={styles.content}>{children}</div>
  </details>;
}
