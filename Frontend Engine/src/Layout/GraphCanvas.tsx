"use client";

import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode, type WheelEvent as ReactWheelEvent } from "react";
import type { ElkExtendedEdge, ElkNode } from "elkjs";
import { createGraphLayoutClient, graphLayoutCacheKey, type GraphLayoutRequest, type GraphLayoutResult } from "../Algorithms/graph/graphLayoutClient";
import { clampGraphViewTransform, edgePath, findSharedRouteJunctions, graphFitScale, graphZoomAtPoint, type GraphViewTransform } from "../Algorithms/graph/layoutGeometry";
import styles from "./GraphCanvas.module.css";

export type GraphNodeBounds = { x: number; y: number; width: number; height: number };
export type GraphCanvasHandle = {
  fitView(): void;
  setZoom(zoom: number): void;
  panBy(x: number, y: number): void;
};
export type GraphNodeRenderPhase = "background" | "content";
export type GraphCanvasProps = {
  request: GraphLayoutRequest;
  renderNode?: (node: ElkNode, bounds: GraphNodeBounds, phase: GraphNodeRenderPhase) => ReactNode;
  renderEdge?: (edge: ElkExtendedEdge, path: string, index: number) => ReactNode;
  className?: string;
  viewportClassName?: string;
  controlsClassName?: string;
  buttonClassName?: string;
  svgClassName?: string;
  nodeClassName?: string;
  edgeClassName?: string;
  forkClassName?: string;
  style?: CSSProperties;
  ariaLabel?: string;
  graphKey?: string;
  showControls?: boolean;
  interactiveElementSelector?: string;
  minZoomRatio?: number;
  maxZoomRatio?: number;
  minimumVisibleEdge?: number;
  onViewChange?: (view: GraphViewTransform) => void;
  onLayout?: (result: GraphLayoutResult) => void;
};

type PositionedNode = { node: ElkNode; bounds: GraphNodeBounds };
type PositionedEdge = { edge: ElkExtendedEdge; origin: { x: number; y: number } };

function positionedNodes(layout: ElkNode): PositionedNode[] {
  const output: PositionedNode[] = [];
  const visit = (node: ElkNode, parentX: number, parentY: number, includeNode: boolean) => {
    const x = parentX + (node.x || 0), y = parentY + (node.y || 0);
    if (includeNode && node.id && Number.isFinite(node.width) && Number.isFinite(node.height)) output.push({ node, bounds: { x, y, width: node.width || 0, height: node.height || 0 } });
    for (const child of node.children || []) visit(child, x, y, true);
  };
  visit(layout, 0, 0, false);
  return output;
}

function positionedEdges(layout: ElkNode): PositionedEdge[] {
  const output: PositionedEdge[] = [];
  const visit = (node: ElkNode, parentX: number, parentY: number) => {
    const origin = { x: parentX + (node.x || 0), y: parentY + (node.y || 0) };
    for (const edge of node.edges || []) output.push({ edge, origin });
    for (const child of node.children || []) visit(child, origin.x, origin.y);
  };
  visit(layout, 0, 0);
  return output;
}

function requestForViewport(request: GraphLayoutRequest, viewport: { width: number; height: number }): GraphLayoutRequest {
  const aspectRatio = String(viewport.width / Math.max(1, viewport.height));
  return {
    ...request,
    viewport,
    candidates: request.candidates.map(candidate => ({
      ...candidate,
      layoutOptions: candidate.layoutOptions ? { ...candidate.layoutOptions, "elk.aspectRatio": aspectRatio } : { "elk.aspectRatio": aspectRatio },
    })),
  };
}

function graphIdentity(request: GraphLayoutRequest, explicitKey?: string): string {
  if (explicitKey !== undefined) return explicitKey;
  const nodeIdentity = (node: ElkNode): unknown => [node.id, (node.edges || []).map(edge => [edge.id, edge.sources, edge.targets]), (node.children || []).map(nodeIdentity)];
  return JSON.stringify([request.mode, request.candidates.map(nodeIdentity)]);
}

export const GraphCanvas = forwardRef<GraphCanvasHandle, GraphCanvasProps>(function GraphCanvas({
  request, renderNode, renderEdge, className = "", viewportClassName = "", controlsClassName = "", buttonClassName = "", svgClassName = "", nodeClassName = "", edgeClassName = "", forkClassName = "", style,
  ariaLabel = "Relationship graph", graphKey, showControls = true,
  interactiveElementSelector = "[data-graph-interactive], [role='button'], [role='link'], [tabindex]:not([tabindex='-1']), button, a, input, select, textarea, [contenteditable='true']",
  minZoomRatio = 0.35, maxZoomRatio = 4, minimumVisibleEdge = 48, onViewChange, onLayout,
}, ref) {
  const clientRef = useRef<ReturnType<typeof createGraphLayoutClient> | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [requestViewport, setRequestViewport] = useState({ width: 0, height: 0 });
  const [result, setResult] = useState<GraphLayoutResult | null>(null);
  const [error, setError] = useState<{ key: string; message: string } | null>(null);
  const [view, setView] = useState<GraphViewTransform>({ zoom: 1, panX: 0, panY: 0 });
  const viewRef = useRef(view);
  const hasMeasuredRef = useRef(false);
  const measuredRequest = useMemo(() => requestViewport.width > 0 && requestViewport.height > 0 ? requestForViewport(request, requestViewport) : null, [request, requestViewport]);
  const requestKey = useMemo(() => measuredRequest ? graphLayoutCacheKey(measuredRequest) : "", [measuredRequest]);
  const generation = useRef(0);
  const onLayoutRef = useRef(onLayout);
  const onViewChangeRef = useRef(onViewChange);
  const priorFit = useRef(0);
  const identityRef = useRef("");
  const pointerRef = useRef<{ id: number; x: number; y: number } | null>(null);
  useEffect(() => { onLayoutRef.current = onLayout; }, [onLayout]);
  useEffect(() => { onViewChangeRef.current = onViewChange; }, [onViewChange]);

  useEffect(() => {
    const element = viewportRef.current;
    if (!element) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let nextSize = { width: 0, height: 0 };
    const observer = new ResizeObserver(entries => {
      const rect = entries[0]?.contentRect;
      if (!rect) return;
      nextSize = { width: Math.max(1, Math.round(rect.width)), height: Math.max(1, Math.round(rect.height)) };
      const firstMeasurement = !hasMeasuredRef.current;
      hasMeasuredRef.current = true;
      setViewport(nextSize);
      if (firstMeasurement) setRequestViewport(nextSize);
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => setRequestViewport(nextSize), 220);
    });
    observer.observe(element);
    return () => { observer.disconnect(); if (timer) clearTimeout(timer); };
  }, []);

  useEffect(() => {
    const client = createGraphLayoutClient();
    clientRef.current = client;
    return () => { clientRef.current = null; client.destroy(); };
  }, []);

  useEffect(() => {
    const client = clientRef.current;
    if (!client || !measuredRequest) return;
    const controller = new AbortController();
    const current = ++generation.current;
    void client.layout(measuredRequest, controller.signal).then(next => {
      if (controller.signal.aborted || generation.current !== current) return;
      setResult(next);
      onLayoutRef.current?.(next);
    }).catch(reason => {
      if (controller.signal.aborted || generation.current !== current) return;
      if (reason instanceof DOMException && reason.name === "AbortError") return;
      setError({ key: requestKey, message: reason instanceof Error ? reason.message : String(reason) });
    });
    return () => controller.abort();
  }, [measuredRequest, requestKey]);

  const currentResult = result?.cacheKey === requestKey ? result : null;
  const layout = currentResult?.status === "success" ? currentResult.graph : undefined;
  const nodes = layout ? positionedNodes(layout) : [];
  const edges = layout ? positionedEdges(layout) : [];
  const forks = layout ? findSharedRouteJunctions(layout) : [];
  const currentError = error?.key === requestKey ? error.message : null;
  const infeasible = currentResult?.status === "infeasible" ? currentResult : null;
  const fitScale = layout && viewport.width && viewport.height ? graphFitScale(layout, viewport) : 1;
  const minimumZoom = Math.max(0.05, fitScale * minZoomRatio);
  const maximumZoom = Math.max(minimumZoom, fitScale * maxZoomRatio);
  const updateView = useCallback((next: GraphViewTransform) => {
    viewRef.current = next;
    setView(next);
    onViewChangeRef.current?.(next);
  }, []);
  const fitView = useCallback(() => {
    if (!layout || !viewport.width || !viewport.height) return;
    priorFit.current = fitScale;
    updateView({ zoom: fitScale, panX: 0, panY: 0 });
  }, [fitScale, layout, updateView, viewport]);
  const setZoom = useCallback((zoom: number) => {
    if (!layout || !viewport.width || !viewport.height) return;
    const center = { x: viewport.width / 2, y: viewport.height / 2 };
    updateView(graphZoomAtPoint(view, zoom, center, layout, viewport, minimumZoom, maximumZoom, minimumVisibleEdge));
  }, [layout, maximumZoom, minimumVisibleEdge, minimumZoom, updateView, view, viewport]);
  const panBy = useCallback((x: number, y: number) => {
    if (!layout || !viewport.width || !viewport.height) return;
    updateView(clampGraphViewTransform({ ...view, panX: view.panX + x, panY: view.panY + y }, layout, viewport, minimumZoom, maximumZoom, minimumVisibleEdge));
  }, [layout, maximumZoom, minimumVisibleEdge, minimumZoom, updateView, view, viewport]);
  useImperativeHandle(ref, () => ({ fitView, setZoom, panBy }), [fitView, panBy, setZoom]);

  useEffect(() => {
    if (!layout || !fitScale || !viewport.width || !viewport.height) return;
    let next = { zoom: fitScale, panX: 0, panY: 0 };
    const identity = graphIdentity(request, graphKey);
    if (identityRef.current === identity && priorFit.current > 0) {
      const ratio = fitScale / priorFit.current;
      const previous = viewRef.current;
      next = clampGraphViewTransform({ zoom: previous.zoom * ratio, panX: previous.panX, panY: previous.panY }, layout, viewport, fitScale * minZoomRatio, fitScale * maxZoomRatio, minimumVisibleEdge);
    } else identityRef.current = identity;
    priorFit.current = fitScale;
    const frame = requestAnimationFrame(() => updateView(next));
    return () => cancelAnimationFrame(frame);
  }, [fitScale, graphKey, layout, maxZoomRatio, minZoomRatio, minimumVisibleEdge, request, updateView, viewport]);

  const handleWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    if (!layout) return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    const point = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    const factor = Math.exp(-event.deltaY * 0.0015);
    updateView(graphZoomAtPoint(view, view.zoom * factor, point, layout, viewport, minimumZoom, maximumZoom, minimumVisibleEdge));
  };
  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.target instanceof Element && event.target.closest(interactiveElementSelector)) return;
    const step = event.shiftKey ? 64 : 24;
    if (event.key === "+" || event.key === "=") { event.preventDefault(); setZoom(view.zoom * 1.2); }
    else if (event.key === "-") { event.preventDefault(); setZoom(view.zoom / 1.2); }
    else if (event.key === "0" || event.key === "Home") { event.preventDefault(); fitView(); }
    else if (event.key === "ArrowLeft") { event.preventDefault(); panBy(step, 0); }
    else if (event.key === "ArrowRight") { event.preventDefault(); panBy(-step, 0); }
    else if (event.key === "ArrowUp") { event.preventDefault(); panBy(0, step); }
    else if (event.key === "ArrowDown") { event.preventDefault(); panBy(0, -step); }
  };
  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const target = event.target as Element;
    if (target.closest(interactiveElementSelector)) return;
    if (target !== event.currentTarget && !target.closest("[data-graph-canvas-background]")) return;
    pointerRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pointer = pointerRef.current;
    if (!pointer || pointer.id !== event.pointerId) return;
    const dx = event.clientX - pointer.x, dy = event.clientY - pointer.y;
    pointerRef.current = { ...pointer, x: event.clientX, y: event.clientY };
    panBy(dx, dy);
  };
  const releasePointer = (event: ReactPointerEvent<HTMLDivElement>) => { if (pointerRef.current?.id === event.pointerId) pointerRef.current = null; };
  const transform = layout ? `translate3d(${(viewport.width - (layout.width || 1) * view.zoom) / 2 + view.panX}px, ${(viewport.height - (layout.height || 1) * view.zoom) / 2 + view.panY}px, 0) scale(${view.zoom})` : undefined;

  return <div className={`${styles.root} ${className}`.trim()} style={style} data-layout-state={currentError || infeasible ? "error" : layout ? "ready" : "loading"}>
    {showControls ? <div className={`${styles.controls} ${controlsClassName}`.trim()} role="group" aria-label="Graph view controls">
      <button type="button" className={`${styles.button} ${buttonClassName}`.trim()} onClick={fitView} aria-label="Fit graph to view" title="Fit graph to view (0 or Home)">Fit</button>
      <button type="button" className={`${styles.button} ${buttonClassName}`.trim()} onClick={() => setZoom(view.zoom / 1.2)} aria-label="Zoom out" title="Zoom out">−</button>
      <output className={styles.zoomValue} aria-live="polite" aria-label="Zoom level">{Math.round((fitScale ? view.zoom / fitScale : 1) * 100)}%</output>
      <button type="button" className={`${styles.button} ${buttonClassName}`.trim()} onClick={() => setZoom(view.zoom * 1.2)} aria-label="Zoom in" title="Zoom in">+</button>
    </div> : null}
    {currentError ? <div className={styles.status} role="alert">{currentError}</div> : null}
    {infeasible ? <div className={styles.status} role="alert" data-layout-status="infeasible">
      No verified Environment layout was found in the bounded search. Conflicting relationships: {infeasible.conflicts.length ? infeasible.conflicts.join(", ") : "none identified"}.
    </div> : null}
    {!layout && !currentError && !infeasible ? <div className={styles.status} role="status">{viewport.width ? "Calculating graph layout…" : "Measuring graph viewport…"}</div> : null}
    {currentResult?.diagnostics.length ? <ul className={styles.diagnostics} role="note" aria-label="Layout diagnostics">{currentResult.diagnostics.map((item, index) => <li key={`${index}:${item.code}:${item.message}`}>{item.message}</li>)}</ul> : null}
    <div ref={viewportRef} className={`${styles.viewport} ${viewportClassName}`.trim()} role="region" aria-label={`${ariaLabel} viewport`} tabIndex={0} onKeyDown={handleKeyDown} onWheel={handleWheel}
      onPointerDown={handlePointerDown} onPointerMove={handlePointerMove} onPointerUp={releasePointer} onPointerCancel={releasePointer}>
      {layout ? <svg className={`${styles.svg} ${svgClassName}`.trim()} style={{ width: layout.width || 1, height: layout.height || 1, transform }} viewBox={`0 0 ${Math.max(1, layout.width || 1)} ${Math.max(1, layout.height || 1)}`} role="group" aria-label={ariaLabel}>
        <rect data-graph-canvas-background="" x="0" y="0" width={Math.max(1, layout.width || 1)} height={Math.max(1, layout.height || 1)} fill="transparent" pointerEvents="all" />
        <g data-graph-layer="background">
          {nodes.map(({ node, bounds }) => <g key={`${node.id}:background`} data-graph-node-background={node.id}>
            {renderNode ? renderNode(node, bounds, "background") : <rect className={styles.nodeBackground} x={bounds.x} y={bounds.y} width={bounds.width} height={bounds.height} rx={5} />}
          </g>)}
        </g>
        <g data-graph-layer="routes">
          {edges.flatMap(({ edge, origin }) => edgePath(edge, origin).map((path, index) => renderEdge
            ? <g key={`${edge.id || "edge"}:${index}`} data-graph-edge-id={edge.id} data-graph-edge-path-index={index}>{renderEdge(edge, path, index)}</g>
            : <path key={`${edge.id || "edge"}:${index}`} data-graph-edge-id={edge.id} data-graph-edge-path-index={index} className={`${styles.edge} ${edgeClassName}`.trim()} d={path} />))}
          {forks.map(fork => <circle key={fork.id} className={`${styles.fork} ${forkClassName}`.trim()} cx={fork.point.x} cy={fork.point.y} r="4.5" aria-label="Shared route junction" />)}
        </g>
        <g data-graph-layer="foreground">
          {nodes.map(({ node, bounds }) => <g key={node.id} className={nodeClassName} data-graph-node-foreground={node.id}>{renderNode ? renderNode(node, bounds, "content") : <>
            <rect className={styles.node} x={bounds.x} y={bounds.y} width={bounds.width} height={bounds.height} rx={5} />
            <text className={styles.label} x={bounds.x + bounds.width / 2} y={bounds.y + bounds.height / 2} textAnchor="middle" dominantBaseline="middle">{node.id}</text>
          </>}</g>)}
        </g>
      </svg> : null}
    </div>
  </div>;
});
