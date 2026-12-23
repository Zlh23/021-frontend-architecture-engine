import type { ReactNode } from "react";
import styles from "./DetailPanel.module.css";

export type DetailPanelProps = { title: ReactNode; eyebrow?: ReactNode; action?: ReactNode; footer?: ReactNode; children: ReactNode; className?: string };

export function DetailPanel({ title, eyebrow, action, footer, children, className = "" }: DetailPanelProps) {
  return <section className={`${styles.panel} ${className}`.trim()}>
    <header className={styles.header}><div className={styles.heading}>{eyebrow ? <span className={styles.eyebrow}>{eyebrow}</span> : null}<h3>{title}</h3></div>{action ? <div className={styles.action}>{action}</div> : null}</header>
    <div className={styles.body}>{children}</div>
    {footer ? <footer className={styles.footer}>{footer}</footer> : null}
  </section>;
}
