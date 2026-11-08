"use client";

import { useCallback, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import styles from "./ResizableSplit.module.css";

export type ResizableSplitProps = {
  first: ReactNode;
  second: ReactNode;
  direction?: "horizontal" | "vertical";
  size?: number;
  defaultSize?: number;
  minFirst?: number;
  minSecond?: number;
  dividerSize?: number;
  label?: string;
  onSizeChange?: (size: number) => void;
  className?: string;
  firstClassName?: string;
  secondClassName?: string;
  dividerClassName?: string;
  style?: CSSProperties;
};

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function ResizableSplit({
  first,
  second,
  direction = "horizontal",
  size,
  defaultSize = 0.5,
  minFirst = 180,
  minSecond = 220,
  dividerSize = 10,
  label = "Resize panels",
  onSizeChange,
  className = "",
  firstClassName = "",
  secondClassName = "",
  dividerClassName = "",
  style,
}: ResizableSplitProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const pointerId = useRef<number | null>(null);
  const [internalSize, setInternalSize] = useState(clamp(defaultSize, 0, 1));
  const currentSize = size ?? internalSize;
  const isHorizontal = direction === "horizontal";

  const bounds = useCallback(() => {
    const rect = rootRef.current?.getBoundingClientRect();
    const extent = rect ? (isHorizontal ? rect.width : rect.height) - dividerSize : 0;
    const min = extent > 0 ? Math.min(minFirst / extent, 0.5) : 0;
    const max = extent > 0 ? 1 - Math.min(minSecond / extent, 0.5) : 1;
    return { rect, extent: Math.max(0, extent), min, max };
  }, [dividerSize, isHorizontal, minFirst, minSecond]);

  const commit = useCallback((next: number) => {
    const { min, max } = bounds();
    const normalized = clamp(next, min, max);
    if (size === undefined) setInternalSize(normalized);
    onSizeChange?.(normalized);
  }, [bounds, onSizeChange, size]);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    pointerId.current = event.pointerId;
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (pointerId.current !== event.pointerId) return;
    const { rect, extent } = bounds();
    if (!rect || extent <= 0) return;
    const coordinate = isHorizontal ? event.clientX - rect.left : event.clientY - rect.top;
    commit((coordinate - dividerSize / 2) / extent);
  };

  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    pointerId.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const decrease = isHorizontal ? event.key === "ArrowLeft" : event.key === "ArrowUp";
    const increase = isHorizontal ? event.key === "ArrowRight" : event.key === "ArrowDown";
    const { min, max } = bounds();
    if (decrease) commit(currentSize - 0.02);
    else if (increase) commit(currentSize + 0.02);
    else if (event.key === "Home") commit(min);
    else if (event.key === "End") commit(max);
    else return;
    event.preventDefault();
  };

  const gridStyle = {
    ...style,
    [isHorizontal ? "gridTemplateColumns" : "gridTemplateRows"]: `minmax(0, ${currentSize}fr) ${dividerSize}px minmax(0, ${1 - currentSize}fr)`,
  } as CSSProperties;

  return <div ref={rootRef} className={`${styles.root} ${isHorizontal ? styles.horizontal : styles.vertical} ${className}`.trim()} style={gridStyle}>
    <div className={`${styles.pane} ${firstClassName}`.trim()}>{first}</div>
    <div
      className={`${styles.divider} ${dividerClassName}`.trim()}
      role="separator"
      aria-label={label}
      aria-orientation={isHorizontal ? "vertical" : "horizontal"}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(currentSize * 100)}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    ><span className={styles.grip} aria-hidden="true" /></div>
    <div className={`${styles.pane} ${secondClassName}`.trim()}>{second}</div>
  </div>;
}
