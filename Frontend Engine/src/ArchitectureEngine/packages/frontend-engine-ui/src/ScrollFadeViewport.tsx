"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef, type HTMLAttributes, type ReactNode, type UIEvent } from "react";
import styles from "./ScrollFadeViewport.module.css";

export type ScrollFadeViewportProps = Omit<HTMLAttributes<HTMLDivElement>, "children" | "className" | "onScroll" | "ref"> & {
  children: ReactNode;
  className?: string;
  viewportClassName?: string;
  contentClassName?: string;
  edgeClassName?: string;
  topEdgeClassName?: string;
  bottomEdgeClassName?: string;
  onScroll?: (event: UIEvent<HTMLDivElement>) => void;
};

export const ScrollFadeViewport = forwardRef<HTMLDivElement, ScrollFadeViewportProps>(function ScrollFadeViewport(
  { children, className = "", viewportClassName = "", contentClassName = "", edgeClassName = "", topEdgeClassName = "", bottomEdgeClassName = "", onScroll, ...props },
  forwardedRef,
) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const regionRef = useRef<HTMLDivElement>(null);
  useImperativeHandle(forwardedRef, () => viewportRef.current as HTMLDivElement, []);

  useEffect(() => {
    const viewport = viewportRef.current;
    const region = regionRef.current;
    if (!viewport || !region) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const max = viewport.scrollHeight - viewport.clientHeight;
      const overflowY = window.getComputedStyle(viewport).overflowY;
      const canScroll = (overflowY === "auto" || overflowY === "scroll") && max > 1;
      region.dataset.edgeTop = String(canScroll && viewport.scrollTop > 1);
      region.dataset.edgeBottom = String(canScroll && viewport.scrollTop < max - 1);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    const observer = new ResizeObserver(schedule);
    const observeContentTree = () => {
      observer.observe(viewport);
      viewport.querySelectorAll("*").forEach(element => observer.observe(element));
    };
    const mutations = new MutationObserver(() => {
      observeContentTree();
      schedule();
    });
    observeContentTree();
    mutations.observe(viewport, { subtree: true, childList: true, characterData: true, attributes: true });
    viewport.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", schedule);
    update();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      mutations.disconnect();
      viewport.removeEventListener("scroll", update);
      window.removeEventListener("resize", schedule);
    };
  }, []);

  return <div ref={regionRef} className={`${styles.region} ${className}`.trim()} data-edge-top="false" data-edge-bottom="false">
    <div {...props} ref={viewportRef} className={`${styles.viewport} ${viewportClassName}`.trim()} onScroll={event => onScroll?.(event)}>
      <div className={contentClassName}>{children}</div>
    </div>
    <span className={`${styles.edge} ${styles.top} ${edgeClassName} ${topEdgeClassName}`.trim()} aria-hidden="true" />
    <span className={`${styles.edge} ${styles.bottom} ${edgeClassName} ${bottomEdgeClassName}`.trim()} aria-hidden="true" />
  </div>;
});
