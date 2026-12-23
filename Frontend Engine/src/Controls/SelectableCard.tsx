import type { ButtonHTMLAttributes, ReactNode } from "react";
import styles from "./SelectableCard.module.css";

export type SelectableCardProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "title"> & {
  title: ReactNode;
  subtitle?: ReactNode;
  description?: ReactNode;
  selected?: boolean;
};

export function SelectableCard({ title, subtitle, description, selected = false, className = "", ...buttonProps }: SelectableCardProps) {
  return <button {...buttonProps} type={buttonProps.type ?? "button"} aria-pressed={selected} data-state={selected ? "selected" : "idle"} className={`${styles.card} ${selected ? styles.selected : ""} ${className}`.trim()}>
    <span className={styles.title}>{title}</span>
    {subtitle ? <span className={styles.subtitle}>{subtitle}</span> : null}
    {description ? <span className={styles.description}>{description}</span> : null}
  </button>;
}
