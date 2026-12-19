"use client";

import { type HTMLAttributes } from "react";
import styles from "./Splitter.module.css";

export type SplitterProps = Omit<HTMLAttributes<HTMLDivElement>, "role" | "aria-orientation" | "aria-valuenow" | "aria-valuemin" | "aria-valuemax"> & {
  orientation: "vertical" | "horizontal";
  label: string;
  valueNow?: number;
  valueMin?: number;
  valueMax?: number;
  showGrip?: boolean;
};

export function Splitter({
  orientation,
  label,
  valueNow,
  valueMin,
  valueMax,
  showGrip = true,
  className = "",
  tabIndex = 0,
  ...props
}: SplitterProps) {
  return <div
    {...props}
    className={`${styles.root} ${orientation === "vertical" ? styles.vertical : styles.horizontal} ${className}`.trim()}
    data-orientation={orientation}
    role="separator"
    aria-label={label}
    aria-orientation={orientation}
    aria-valuenow={valueNow}
    aria-valuemin={valueMin}
    aria-valuemax={valueMax}
    tabIndex={tabIndex}
  >
    {showGrip && <span className={styles.grip} data-fe-splitter-grip="" aria-hidden="true" />}
  </div>;
}
