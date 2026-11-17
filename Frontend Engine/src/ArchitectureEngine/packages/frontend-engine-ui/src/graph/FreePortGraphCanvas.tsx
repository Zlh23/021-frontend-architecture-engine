"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type WheelEvent as ReactWheelEvent } from "react";
import type { PortPoint } from "./portOrdering.ts";
import { DEFAULT_FREE_PORT_SPACING, type FreePortBounds, type FreePortEdge, type FreePortGraph, type FreePortGroup, type FreePortLayout, type FreePortLayoutResult, type FreePortNode, type FreePortSide } from "./freePortLayout.ts";
import { calculateFreePortLayoutInWorker } from "./freePortLayoutClient.ts";
import { clampGraphViewTransform, graphFitScale, graphZoomAtPoint, type GraphViewTransform } from "./layoutGeometry.ts";
import styles from "./FreePortGraphCanvas.module.css";

export type FreePortNodeRenderContext = { node: FreePortNode; bounds: FreePortBounds; label: string; color: string; phase: "background" | "content" };
export type FreePortPortRenderContext = { node: FreePortNode; group: FreePortGroup; portId: string; label: string; color: string; role: "input" | "output"; side: FreePortSide; point: PortPoint };
export type FreePortGroupRenderContext = { group: NonNullable<FreePortGraph["containerGroups"]>[number]; bounds: FreePortBounds; phase: "background" | "content" };
export type FreePortEdgeRenderContext = { edge: FreePortEdge; route: FreePortLayout["routes"][number]; sourceNode: FreePortNode; targetNode: FreePortNode; sourceLabel: string; targetLabel: string; color: string; path: string };
export type FreePortGraphCanvasProps = {
  graph: FreePortGraph;
  layoutSize?: { width: number; height: number };
  spacing?: number;
  labels?: Record<string, string>;
  nodeColors?: Record<string, string>;
  title?: string;
  description?: string;
  eyebrow?: string;
  demoId?: string;
  ariaLabel?: string;
  className?: string;
  viewportClassName?: string;
  svgClassName?: string;
  buttonClassName?: string;
  style?: CSSProperties;
  showControls?: boolean;
  renderNode?: (context: FreePortNodeRenderContext) => ReactNode;
  renderPort?: (context: FreePortPortRenderContext) => ReactNode;
  renderGroup?: (context: FreePortGroupRenderContext) => ReactNode;
  renderEdge?: (context: FreePortEdgeRenderContext) => ReactNode;
  onNodeClick?: (node: FreePortNode) => void;
  onPortClick?: (context: FreePortPortRenderContext) => void;
  onGroupClick?: (group: NonNullable<FreePortGraph["containerGroups"]>[number]) => void;
  onEdgeClick?: (edge: FreePortEdge) => void;
  onLayout?: (result: FreePortLayoutResult) => void;
  onViewChange?: (view: GraphViewTransform) => void;
};

type Knockout = { key: string; x: number; y: number; width: number; height: number };
const frameBackground = "var(--fe-free-port-canvas-background, #101920)";
const pointerTargetSelector = "[data-free-port-interactive], button, a, input, select, textarea, [tabindex]:not([tabindex='-1'])";
const graphIdentity = new WeakMap<FreePortGraph, number>();
let nextGraphIdentity = 0;

function graphRevision(graph: FreePortGraph): number {
  let identity = graphIdentity.get(graph);
  if (identity === undefined) { identity = ++nextGraphIdentity; graphIdentity.set(graph, identity); }
  return identity;
}

function boundaryKnockouts(bounds: FreePortBounds, routes: FreePortLayout["routes"], cornerRadius = 7): Knockout[] {
  const right = bounds.x + bounds.width, bottom = bounds.y + bounds.height;
  const lineWidth = 1.5, extra = 4, thickness = lineWidth + extra, cornerInset = cornerRadius + lineWidth;
  const intersections = new Map<string, Knockout>();
  const add = (axis: "vertical" | "horizontal", border: number, along: number) => {
    const key = `${axis}:${border.toFixed(2)}:${along.toFixed(2)}`, sizeAlong = lineWidth + extra;
    intersections.set(key, axis === "vertical"
      ? { key, x: border - thickness / 2, y: along - sizeAlong / 2, width: thickness, height: sizeAlong }
      : { key, x: along - sizeAlong / 2, y: border - thickness / 2, width: sizeAlong, height: thickness });
  };
  for (const route of routes) for (let index = 1; index < route.points.length; index += 1) {
    const start = route.points[index - 1], end = route.points[index];
    if (Math.abs(start.y - end.y) < 0.01) {
      if (start.y <= bounds.y + cornerInset || start.y >= bottom - cornerInset) continue;
      for (const border of [bounds.x, right]) if (Math.min(start.x, end.x) <= border + 0.01 && Math.max(start.x, end.x) >= border - 0.01 && Math.abs(start.x - end.x) > 0.01) add("vertical", border, start.y);
    } else if (Math.abs(start.x - end.x) < 0.01) {
      if (start.x <= bounds.x + cornerInset || start.x >= right - cornerInset) continue;
      for (const border of [bounds.y, bottom]) if (Math.min(start.y, end.y) <= border + 0.01 && Math.max(start.y, end.y) >= border - 0.01 && Math.abs(start.y - end.y) > 0.01) add("horizontal", border, start.x);
    }
  }
  return [...intersections.values()];
}

function roundedHexagon(bounds: FreePortBounds, y: number, label: string, side: FreePortSide) {
  const height = 13, width = Math.min(bounds.width - 20, Math.max(40, label.length * 6.2 + 18));
  const centerX = bounds.x + bounds.width / 2, left = centerX - width / 2, right = centerX + width / 2;
  const top = y - height / 2, bottom = y + height / 2, cut = Math.min(13, width * 0.2);
  const vertices = [{ x: left, y }, { x: left + cut, y: top }, { x: right - cut, y: top }, { x: right, y }, { x: right - cut, y: bottom }, { x: left + cut, y: bottom }];
  const radius = 2.5;
  const rounded = vertices.map((vertex, index) => {
    const previous = vertices[(index + vertices.length - 1) % vertices.length], next = vertices[(index + 1) % vertices.length];
    const beforeScale = Math.min(radius / Math.hypot(vertex.x - previous.x, vertex.y - previous.y), 0.45);
    const afterScale = Math.min(radius / Math.hypot(next.x - vertex.x, next.y - vertex.y), 0.45);
    return { before: { x: vertex.x + (previous.x - vertex.x) * beforeScale, y: vertex.y + (previous.y - vertex.y) * beforeScale }, after: { x: vertex.x + (next.x - vertex.x) * afterScale, y: vertex.y + (next.y - vertex.y) * afterScale } };
  });
  const path = [`M ${rounded[0].before.x} ${rounded[0].before.y}`];
  for (let index = 0; index < vertices.length; index += 1) {
    path.push(`Q ${vertices[index].x} ${vertices[index].y} ${rounded[index].after.x} ${rounded[index].after.y}`);
    path.push(`L ${rounded[(index + 1) % vertices.length].before.x} ${rounded[(index + 1) % vertices.length].before.y}`);
  }
  path.push("Z");
  return { path: path.join(" "), centerX, tip: side === "east" ? { x: right, y } : side === "west" ? { x: left, y } : side === "south" ? { x: centerX, y: bottom } : { x: centerX, y: top } };
}

function inputArrow(point: PortPoint, side: FreePortSide): string {
  const half = 4, depth = 7;
  if (side === "east") return `${point.x},${point.y} ${point.x + depth},${point.y - half} ${point.x + depth},${point.y + half}`;
  if (side === "west") return `${point.x},${point.y} ${point.x - depth},${point.y - half} ${point.x - depth},${point.y + half}`;
  if (side === "south") return `${point.x},${point.y} ${point.x - half},${point.y + depth} ${point.x + half},${point.y + depth}`;
  return `${point.x},${point.y} ${point.x - half},${point.y - depth} ${point.x + half},${point.y - depth}`;
}

function routePath(points: PortPoint[]): string { return points.map((point, index) => `${index ? "L" : "M"} ${point.x} ${point.y}`).join(" "); }

export function FreePortGraphCanvas({
  graph, layoutSize, spacing = DEFAULT_FREE_PORT_SPACING, labels = {}, nodeColors = {}, title, description, eyebrow = "FREE PORT GRAPH", demoId, ariaLabel = title || "Free port relationship graph",
  className = "", viewportClassName = "", svgClassName = "", buttonClassName = "", style, showControls = true,
  renderNode, renderPort, renderGroup, renderEdge, onNodeClick, onPortClick, onGroupClick, onEdgeClick, onLayout, onViewChange,
}: FreePortGraphCanvasProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [resultState, setResultState] = useState<{ key: string; result: FreePortLayoutResult } | null>(null);
  const [errorState, setErrorState] = useState<{ key: string; error: string } | null>(null);
  const [elapsedState, setElapsedState] = useState<{ key: string; milliseconds: number } | null>(null);
  const [view, setView] = useState<GraphViewTransform>({ zoom: 1, panX: 0, panY: 0 });
  const viewRef = useRef(view), pointerRef = useRef<{ id: number; x: number; y: number } | null>(null);
  const measuredViewportRef = useRef(viewport);
  const onLayoutRef = useRef(onLayout), onViewChangeRef = useRef(onViewChange), interactedRef = useRef(false);
  const requestedWidth = layoutSize?.width ?? viewport.width, requestedHeight = layoutSize?.height ?? viewport.height;
  const requestKey = useMemo(() => `${graphRevision(graph)}:${requestedWidth}:${requestedHeight}:${spacing}`, [graph, requestedWidth, requestedHeight, spacing]);
  const currentResult = resultState?.key === requestKey ? resultState.result : null;
  const currentError = errorState?.key === requestKey ? errorState.error : null;
  const elapsed = elapsedState?.key === requestKey ? elapsedState.milliseconds : null;
  const layout = currentResult?.optimized;
  useEffect(() => { onLayoutRef.current = onLayout; }, [onLayout]);
  useEffect(() => { onViewChangeRef.current = onViewChange; }, [onViewChange]);
  useEffect(() => { measuredViewportRef.current = viewport; }, [viewport]);

  useEffect(() => {
    const element = viewportRef.current;
    if (!element) return;
    const observer = new ResizeObserver(entries => {
      const rect = entries[0]?.contentRect;
      if (rect) setViewport({ width: Math.max(1, Math.round(rect.width)), height: Math.max(1, Math.round(rect.height)) });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!requestedWidth || !requestedHeight) return;
    const controller = new AbortController(), started = performance.now();
    void calculateFreePortLayoutInWorker(graph, { width: requestedWidth, height: requestedHeight, spacing }, controller.signal).then(next => {
      if (controller.signal.aborted) return;
      setResultState({ key: requestKey, result: next }); setElapsedState({ key: requestKey, milliseconds: performance.now() - started }); onLayoutRef.current?.(next);
      const measured = measuredViewportRef.current;
      const fit = Math.min(graphFitScale(next.optimized.graphBounds, measured.width && measured.height ? measured : { width: requestedWidth, height: requestedHeight }), 1);
      const fitted = { zoom: fit, panX: 0, panY: 0 };
      interactedRef.current = false; setView(fitted); viewRef.current = fitted;
    }).catch(reason => {
      if (!controller.signal.aborted && !(reason instanceof DOMException && reason.name === "AbortError")) setErrorState({ key: requestKey, error: reason instanceof Error ? reason.message : String(reason) });
    });
    return () => controller.abort();
  }, [graph, requestedWidth, requestedHeight, spacing, requestKey]);

  useEffect(() => {
    if (!layout || !viewport.width || !viewport.height || interactedRef.current) return;
    const fitted = { zoom: Math.min(graphFitScale(layout.graphBounds, viewport), 1), panX: 0, panY: 0 };
    viewRef.current = fitted; setView(fitted);
  }, [layout, viewport]);

  const viewSize = useMemo(() => viewport.width && viewport.height ? viewport : { width: requestedWidth, height: requestedHeight }, [requestedHeight, requestedWidth, viewport]);
  const fitScale = layout ? Math.min(graphFitScale(layout.graphBounds, viewSize), 1) : 1;
  const minimumZoom = Math.max(0.05, fitScale * 0.35), maximumZoom = Math.max(minimumZoom, fitScale * 4);
  const updateView = useCallback((next: GraphViewTransform) => { interactedRef.current = true; viewRef.current = next; setView(next); onViewChangeRef.current?.(next); }, []);
  const fitView = useCallback(() => { if (layout) updateView({ zoom: fitScale, panX: 0, panY: 0 }); }, [fitScale, layout, updateView]);
  const zoomAt = useCallback((zoom: number, point = { x: viewSize.width / 2, y: viewSize.height / 2 }) => {
    if (!layout) return;
    updateView(graphZoomAtPoint(viewRef.current, zoom, point, layout.graphBounds, viewSize, minimumZoom, maximumZoom));
  }, [layout, maximumZoom, minimumZoom, updateView, viewSize]);
  const crossings = layout?.crossings ?? 0;

  const nodeById = useMemo(() => new Map(graph.nodes.map(node => [node.id, node])), [graph.nodes]);
  const nodeByPort = useMemo(() => new Map(graph.nodes.flatMap(node => node.groups.flatMap(group => group.portIds.map(portId => [portId, node.id] as const)))), [graph.nodes]);
  const edgeByPort = useMemo(() => new Map<string, { edge: FreePortEdge; role: "input" | "output" }>(graph.edges.flatMap(edge => [[edge.sourcePortId, { edge, role: "output" as const }], [edge.targetPortId, { edge, role: "input" as const }]])), [graph.edges]);
  const groupByPort = useMemo(() => new Map(graph.nodes.flatMap(node => node.groups.flatMap(group => group.portIds.map(portId => [portId, { node, group }] as const)))), [graph.nodes]);
  const routes = layout?.routes ?? [];
  const routeEdge = useMemo(() => new Map(graph.edges.map(edge => [edge.id, edge])), [graph.edges]);
  const groupKnockouts = graph.containerGroups?.flatMap(group => {
    const bounds = layout?.containerGroupBounds[group.id];
    return bounds ? boundaryKnockouts(bounds, routes, 8).map(item => ({ groupId: group.id, ...item })) : [];
  }) ?? [];
  const nodeKnockouts = graph.nodes.flatMap(node => {
    const bounds = layout?.bounds[node.id];
    return bounds ? boundaryKnockouts(bounds, routes).map(item => ({ nodeId: node.id, ...item })) : [];
  });
  const gradientIds = new Map(routes.map((route, index) => [route.id, `fe-free-port-${index}-${route.id.replace(/[^a-zA-Z0-9_-]/g, "-")}`]));

  const portContext = (portId: string): FreePortPortRenderContext => {
    const owner = groupByPort.get(portId)!, role = edgeByPort.get(portId)!.role;
    return { node: owner.node, group: owner.group, portId, label: labels[portId] || portId, color: nodeColors[owner.node.id] || "#8dd3c7", role, side: layout!.portSides[portId], point: layout!.ports[portId] };
  };
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const interactive = (event.target as Element).closest(pointerTargetSelector);
    if (!layout || event.button !== 0 || (interactive && interactive !== event.currentTarget)) return;
    pointerRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pointer = pointerRef.current;
    if (!pointer || pointer.id !== event.pointerId || !layout) return;
    pointer.x = event.clientX; pointer.y = event.clientY;
    updateView(clampGraphViewTransform({ ...viewRef.current, panX: viewRef.current.panX + event.movementX, panY: viewRef.current.panY + event.movementY }, layout.graphBounds, viewSize, minimumZoom, maximumZoom));
  };
  const onPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => { if (pointerRef.current?.id === event.pointerId) pointerRef.current = null; };
  const onWheel = (event: ReactWheelEvent<HTMLDivElement>) => { if (!layout) return; event.preventDefault(); const rect = event.currentTarget.getBoundingClientRect(); zoomAt(viewRef.current.zoom * Math.exp(-event.deltaY * 0.0015), { x: event.clientX - rect.left, y: event.clientY - rect.top }); };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const interactive = (event.target as Element).closest(pointerTargetSelector);
    if (!layout || (interactive && interactive !== event.currentTarget)) return;
    if (event.key === "0" || event.key === "Home") { event.preventDefault(); fitView(); }
    else if (event.key === "+" || event.key === "=") { event.preventDefault(); zoomAt(viewRef.current.zoom * 1.2); }
    else if (event.key === "-") { event.preventDefault(); zoomAt(viewRef.current.zoom / 1.2); }
    else if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) {
      event.preventDefault(); const amount = event.shiftKey ? 80 : 32;
      const dx = event.key === "ArrowLeft" ? amount : event.key === "ArrowRight" ? -amount : 0;
      const dy = event.key === "ArrowUp" ? amount : event.key === "ArrowDown" ? -amount : 0;
      updateView(clampGraphViewTransform({ ...viewRef.current, panX: viewRef.current.panX + dx, panY: viewRef.current.panY + dy }, layout.graphBounds, viewSize, minimumZoom, maximumZoom));
    }
  };

  const svgStyle: CSSProperties | undefined = layout ? {
    width: layout.graphBounds.width, height: layout.graphBounds.height,
    transform: `translate3d(${(viewSize.width - layout.graphBounds.width * view.zoom) / 2 + view.panX}px, ${(viewSize.height - layout.graphBounds.height * view.zoom) / 2 + view.panY}px, 0) scale(${view.zoom})`,
  } : undefined;
  return <section className={`${styles.root} ${className}`} style={style} data-free-port-canvas-state={layout ? "ready" : currentError ? "error" : "loading"} data-layout-execution="worker" data-demo-id={demoId}>
    {(title || description) && <header className={styles.header}>
      <div className={styles.heading}>{eyebrow && <span className={styles.eyebrow}>{eyebrow}</span>}{title && <strong className={styles.title}>{title}</strong>}{description && <span className={styles.description}>{description}</span>}
        <small className={styles.timing} data-layout-duration-ms={elapsed ?? undefined}>布局计算耗时：{elapsed === null ? layout ? "—" : "计算中" : elapsed < 1000 ? `${Math.round(elapsed)} ms` : `${(elapsed / 1000).toFixed(2)} s`}</small>
      </div>
      <output className={styles.crossings} data-crossing-count={crossings} aria-label={`${crossings} orthogonal route crossings`}>{crossings}<small>route crossings</small></output>
    </header>}
    {showControls && <div className={styles.controls} data-free-port-controls="">
      <button type="button" className={`${styles.button} ${buttonClassName}`} aria-label="Fit graph" onClick={fitView}>Fit</button>
      <button type="button" className={`${styles.button} ${buttonClassName}`} aria-label="Zoom out" onClick={() => zoomAt(viewRef.current.zoom / 1.2)}>−</button>
      <span className={styles.zoom} aria-live="polite" data-free-port-zoom="">{Math.round(view.zoom * 100)}%</span>
      <button type="button" className={`${styles.button} ${buttonClassName}`} aria-label="Zoom in" onClick={() => zoomAt(viewRef.current.zoom * 1.2)}>+</button>
    </div>}
    <div ref={viewportRef} className={`${styles.viewport} ${viewportClassName}`} role="application" aria-label={ariaLabel} tabIndex={0} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerEnd} onPointerCancel={onPointerEnd} onWheel={onWheel} onKeyDown={onKeyDown} data-free-port-viewport="">
      {!layout && <div className={styles.status} data-state={currentError ? "error" : "loading"} role={currentError ? "alert" : "status"}>{currentError ? `布局失败：${currentError}` : "正在计算布局…"}</div>}
      {layout && <svg className={`${styles.svg} ${svgClassName}`} style={svgStyle} viewBox={`${layout.graphBounds.x} ${layout.graphBounds.y} ${layout.graphBounds.width} ${layout.graphBounds.height}`} role="presentation" data-free-port-svg="">
        <rect x={layout.graphBounds.x} y={layout.graphBounds.y} width={layout.graphBounds.width} height={layout.graphBounds.height} fill={frameBackground} />
        {graph.containerGroups?.map(group => {
          const bounds = layout.containerGroupBounds[group.id]; if (!bounds) return null;
          const context: FreePortGroupRenderContext = { group, bounds, phase: "background" };
          return <g key={`group-bg:${group.id}`} data-container-group-id={group.id} onClick={() => onGroupClick?.(group)}>
            {renderGroup?.(context) ?? <rect x={bounds.x} y={bounds.y} width={bounds.width} height={bounds.height} rx="8" fill="var(--fe-free-port-group-background, #172129)" fillOpacity=".86" stroke="var(--fe-free-port-group-border, #627b89)" strokeWidth="1.5" />}
          </g>;
        })}
        <defs>{routes.map(route => {
          const edge = routeEdge.get(route.id); if (!edge) return null;
          const sourceId = nodeByPort.get(edge.sourcePortId)!, targetId = nodeByPort.get(edge.targetPortId)!;
          const source = roundedHexagon(layout.bounds[sourceId], layout.ports[edge.sourcePortId].y, labels[edge.sourcePortId] || edge.sourcePortId, layout.portSides[edge.sourcePortId]).tip;
          const target = route.points.at(-1)!;
          return <linearGradient key={route.id} id={gradientIds.get(route.id)} gradientUnits="userSpaceOnUse" x1={source.x} y1={source.y} x2={target.x} y2={target.y}>
            <stop offset="0%" stopColor={nodeColors[sourceId] || "#8dd3c7"} /><stop offset="100%" stopColor={nodeColors[targetId] || "#bebada"} />
          </linearGradient>;
        })}</defs>
        {graph.nodes.map(node => {
          const bounds = layout.bounds[node.id], color = nodeColors[node.id] || "#8dd3c7";
          const context: FreePortNodeRenderContext = { node, bounds, label: labels[node.id] || node.id, color, phase: "background" };
          return <g key={`node-bg:${node.id}`} data-component-id={node.id}>{renderNode?.(context) ?? <rect x={bounds.x} y={bounds.y} width={bounds.width} height={bounds.height} rx="7" fill="var(--fe-free-port-node-background, #17222c)" stroke={color} strokeWidth="1.2" />}</g>;
        })}
        {groupKnockouts.map(item => <rect key={`group-cut:${item.groupId}:${item.key}`} data-frame-border-knockout={item.groupId} x={item.x} y={item.y} width={item.width} height={item.height} fill={frameBackground} />)}
        {nodeKnockouts.map(item => <rect key={`node-cut:${item.nodeId}:${item.key}`} data-node-border-knockout={item.nodeId} x={item.x} y={item.y} width={item.width} height={item.height} fill={frameBackground} />)}
        {routes.map(route => {
          const edge = routeEdge.get(route.id); if (!edge) return null;
          const sourceId = nodeByPort.get(edge.sourcePortId)!, targetId = nodeByPort.get(edge.targetPortId)!;
          const sourcePortLabel = labels[edge.sourcePortId] || edge.sourcePortId;
          const sourceTip = roundedHexagon(layout.bounds[sourceId], layout.ports[edge.sourcePortId].y, sourcePortLabel, layout.portSides[edge.sourcePortId]).tip;
          const points = [sourceTip, ...route.points], path = routePath(points);
          const context: FreePortEdgeRenderContext = { edge, route, sourceNode: nodeById.get(sourceId)!, targetNode: nodeById.get(targetId)!, sourceLabel: labels[edge.sourcePortId] || edge.sourcePortId, targetLabel: labels[edge.targetPortId] || edge.targetPortId, color: nodeColors[sourceId] || "#8dd3c7", path };
          return <g key={route.id} data-edge-id={route.id} data-free-port-edge-id={route.id} role={onEdgeClick ? "button" : undefined} tabIndex={onEdgeClick ? 0 : undefined} aria-label={onEdgeClick ? `Select relationship ${edge.id}` : undefined} onClick={() => onEdgeClick?.(edge)} onKeyDown={event => { if (onEdgeClick && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); onEdgeClick(edge); } }}>
            {renderEdge?.(context) ?? <path className={styles.edge} d={path} stroke={`url(#${gradientIds.get(route.id)})`} data-port-edge-id={route.id} data-route-points={points.map(point => `${point.x},${point.y}`).join(" ")} />}
          </g>;
        })}
        {graph.containerGroups?.map(group => {
          const bounds = layout.containerGroupBounds[group.id]; if (!bounds) return null;
          const context: FreePortGroupRenderContext = { group, bounds, phase: "content" };
          return <g key={`group-content:${group.id}`} className={styles.group} data-free-port-group-id={group.id} data-free-port-interactive="" onClick={() => onGroupClick?.(group)}>
            {renderGroup?.(context) ?? <text className={styles.groupLabel} x={bounds.x + 10} y={bounds.y + 13} dominantBaseline="middle">{group.label}</text>}
          </g>;
        })}
        {graph.nodes.map(node => {
          const bounds = layout.bounds[node.id], color = nodeColors[node.id] || "#8dd3c7", nodeLabel = labels[node.id] || node.id;
          const ports = node.groups.flatMap(group => (layout.portOrders[group.id] || group.portIds).map(portId => ({ group, portId })));
          const hasOutput = ports.some(({ portId }) => edgeByPort.get(portId)?.role === "output");
          const nodeContext: FreePortNodeRenderContext = { node, bounds, label: nodeLabel, color, phase: "content" };
          return <g key={`node-content:${node.id}`} className={styles.node} data-component-id={node.id} data-free-port-node-id={node.id} data-free-port-interactive="" role={onNodeClick ? "button" : undefined} tabIndex={onNodeClick ? 0 : undefined} aria-label={onNodeClick ? `Select ${nodeLabel}` : undefined} onClick={() => onNodeClick?.(node)} onKeyDown={event => { if (onNodeClick && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); onNodeClick(node); } }}>
            {renderNode?.(nodeContext) ?? <>
              <rect x={bounds.x} y={bounds.y} width={bounds.width} height={bounds.height} rx="7" fill="none" stroke={color} strokeWidth="1.2" />
              <text x={bounds.x + bounds.width / 2} y={hasOutput ? bounds.y + 15 : bounds.y + bounds.height / 2 + 4} fill="var(--fe-free-port-node-label, #cbd5e1)" textAnchor="middle" fontSize="12" fontWeight="600">{nodeLabel}</text>
            </>}
            {ports.map(({ group, portId }, order) => {
              const context = portContext(portId), role = edgeByPort.get(portId)?.role ?? "input";
              const hex = roundedHexagon(bounds, context.point.y, context.label, context.side);
              return <g key={portId} className={styles.port} data-port-id={portId} data-port-direction={role} data-port-side={context.side} data-port-order={order} data-port-group={group.id} data-free-port-interactive="" role={onPortClick ? "button" : undefined} tabIndex={onPortClick ? 0 : undefined} aria-label={onPortClick ? `Select ${context.label} Port` : undefined} onClick={event => { event.stopPropagation(); onPortClick?.(context); }} onKeyDown={event => { if (onPortClick && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); event.stopPropagation(); onPortClick(context); } }}>
                {renderPort?.(context) ?? (role === "output" ? <><path d={hex.path} fill="var(--fe-free-port-port-background, #202832)" stroke={context.color} strokeWidth="1" data-port-anchor-x={context.point.x} data-port-anchor-y={context.point.y} /><text x={hex.centerX} y={context.point.y} textAnchor="middle" dominantBaseline="central" fill="var(--fe-free-port-port-label, #d4dce6)" fontSize="9.5" fontWeight="600">{context.label}</text></> : <polygon points={inputArrow(context.point, context.side)} fill="var(--fe-free-port-input-background, #14181e)" stroke={context.color} strokeWidth="1.2" data-port-anchor-x={context.point.x} data-port-anchor-y={context.point.y} />)}
              </g>;
            })}
          </g>;
        })}
      </svg>}
    </div>
  </section>;
}
