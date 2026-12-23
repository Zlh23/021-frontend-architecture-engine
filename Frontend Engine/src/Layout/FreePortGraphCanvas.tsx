"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from "react";
import type { PortPoint } from "../Algorithms/graph/freePortCore/routeGeometry.ts";
import { DEFAULT_FREE_PORT_SPACING, FREE_PORT_LAYOUT_ALGORITHM, FREE_PORT_NODE_BADGE_FONT_SIZE, FREE_PORT_NODE_LABEL_FONT_SIZE, FREE_PORT_OUTPUT_LABEL_FONT_SIZE, FREE_PORT_OUTPUT_LABEL_HEIGHT, freePortEdgeTargets, freePortLayoutSnapshotKey, freePortNodeBadgeDiameter, isFreePortNodeEdge, measureFreePortTextWidth, resolveFreePortGraph, resolveFreePortPortRole, type FreePortBounds, type FreePortGraph, type FreePortLayout, type FreePortLayoutResult, type FreePortLayoutSnapshot, type FreePortPortEdge, type FreePortSide } from "../Algorithms/graph/freePortLayout.ts";
import { buildFreePortRouteRenderPlan } from "../Algorithms/graph/freePortCore/routeTreeRendering.ts";
import type { GpuLayoutProgress } from "../Algorithms/graph/algorithmGpu/freePortLayoutGpu.ts";
import { calculateFreePortLayoutInWorker } from "../Algorithms/graph/freePortLayoutClient.ts";
import { clampGraphViewTransform, graphFitScale, graphZoomAtPoint, type GraphViewTransform } from "../Algorithms/graph/layoutGeometry.ts";
import styles from "./FreePortGraphCanvas.module.css";

export type FreePortGraphCanvasProps = {
  graph: FreePortGraph;
  /** Host styling hook for frame and interaction controls. */
  className?: string;
  /** Scoped semantic color overrides such as --fe-free-port-background or --domain-accent. */
  style?: CSSProperties;
  /** A persisted Algorithm B result. Stale snapshots are ignored. */
  layoutSnapshot?: FreePortLayoutSnapshot | null;
  /** Prevent local computation while the host waits for a backend-generated snapshot. */
  layoutSnapshotLoading?: boolean;
  /** Host-provided backend queue/running/failure status shown while no snapshot is available. */
  layoutSnapshotStatusMessage?: string;
  layoutSnapshotFailed?: boolean;
  /** Optional algorithm identity for externally computed/persisted snapshots. */
  layoutAlgorithmId?: string;
  /** Algorithm label used by the loading state for an external snapshot. */
  layoutAlgorithmLabel?: string;
  /** Optional visible background grid, in layout pixels. */
  backgroundGridSize?: number;
  ariaLabel?: string;
  onSelect?: (selection: FreePortGraphSelection) => void;
  onLayout?: (result: FreePortLayoutResult, snapshot: FreePortLayoutSnapshot) => void;
};
export type FreePortGraphSelection = { kind: "node" | "port"; id: string };

type Knockout = { key: string; x: number; y: number; width: number; height: number };
const pointerTargetSelector = "[data-free-port-interactive], button, a, input, select, textarea, [tabindex]:not([tabindex='-1'])";
type GraphCopyAction = "image" | "data" | "both";
const svgStyleProperties = ["color", "fill", "fill-opacity", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "stroke-dasharray", "stroke-dashoffset", "stop-color", "stop-opacity", "opacity", "font-family", "font-size", "font-weight", "text-anchor", "dominant-baseline", "vector-effect"];

function standaloneSvgColor(value: string): string {
  const rgb = value.match(/^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)/i);
  const srgb = value.match(/^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/i);
  const channels = rgb ? rgb.slice(1, 4).map(Number) : srgb ? srgb.slice(1, 4).map(channel => Number(channel) * 255) : null;
  return channels ? `#${channels.map(channel => Math.max(0, Math.min(255, Math.round(channel))).toString(16).padStart(2, "0")).join("")}` : value;
}

async function renderGraphPng(svg: SVGSVGElement, frameBackground: string): Promise<Blob> {
  const clone = svg.cloneNode(true) as SVGSVGElement;
  const bounds = svg.viewBox.baseVal;
  const scale = Math.min(2, 2400 / Math.max(bounds.width, bounds.height));
  const width = Math.max(1, Math.round(bounds.width * scale)), height = Math.max(1, Math.round(bounds.height * scale));
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("width", String(width)); clone.setAttribute("height", String(height));
  clone.setAttribute("viewBox", `${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`);
  clone.removeAttribute("style");
  const sourceElements = [svg, ...Array.from(svg.querySelectorAll("*"))];
  const cloneElements = [clone, ...Array.from(clone.querySelectorAll("*"))];
  sourceElements.forEach((source, index) => {
    const target = cloneElements[index];
    if (!target) return;
    const computed = getComputedStyle(source);
    for (const property of svgStyleProperties) {
      const value = computed.getPropertyValue(property);
      // Keep explicit SVG presentation attributes intact. In particular, path
      // strokes reference the per-edge gradient IDs and must remain local URLs
      // in the serialized copy instead of computed absolute blob URLs.
      const existing = target.getAttribute(property);
      if (value && (!existing || existing.includes("var("))) target.setAttribute(property, ["fill", "stroke", "stop-color", "color"].includes(property) ? standaloneSvgColor(value) : value);
    }
  });
  const svgBlob = new Blob([new XMLSerializer().serializeToString(clone)], { type: "image/svg+xml;charset=utf-8" });
  const objectUrl = URL.createObjectURL(svgBlob);
  try {
    const image = new Image();
    image.src = objectUrl;
    await image.decode();
    const canvas = document.createElement("canvas"); canvas.width = width; canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("无法创建图像画布");
    context.fillStyle = frameBackground; context.fillRect(0, 0, width, height); context.drawImage(image, 0, 0, width, height);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("无法导出 PNG 图像")), "image/png"));
  } finally { URL.revokeObjectURL(objectUrl); }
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
  for (const route of routes) for (const section of routeSections(route)) for (let index = 1; index < section.points.length; index += 1) {
    const start = section.points[index - 1], end = section.points[index];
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

function roundedHexagon(bounds: FreePortBounds, y: number, label: string, side: FreePortSide, gridUnit?: number) {
  const height = FREE_PORT_OUTPUT_LABEL_HEIGHT;
  const measuredWidth = Math.max(40, measureFreePortTextWidth(label, FREE_PORT_OUTPUT_LABEL_FONT_SIZE) + 18);
  let width = Math.min(bounds.width - 20, measuredWidth);
  if (gridUnit && gridUnit > 0) {
    // The visible label's route tip is a real routing anchor. Snap its width
    // outward, then match the Node's cell parity so both tips remain on-grid.
    const nodeCells = Math.round(bounds.width / gridUnit);
    const maxLabelCells = Math.max(1, nodeCells - 2);
    let labelCells = Math.min(maxLabelCells, Math.max(3, Math.ceil(measuredWidth / gridUnit)));
    if ((labelCells - nodeCells) % 2 !== 0) {
      if (labelCells < maxLabelCells) labelCells += 1;
      else labelCells -= 1;
    }
    width = labelCells * gridUnit;
  }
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

function colorMix(from: string, to: string, amount: number): string {
  if (amount <= 0) return from;
  if (amount >= 1) return to;
  const toPercent = amount * 100;
  return `color-mix(in srgb, ${from} ${100 - toPercent}%, ${to} ${toPercent}%)`;
}

function routePieceColors(
  edge: FreePortPortEdge, piece: { shared: boolean; targetPortId?: string },
  nodeById: Map<string, FreePortGraph["nodes"][number]>, nodeByPort: Map<string, string>,
): { from: string; to: string } {
  const sourceId = nodeByPort.get(edge.sourcePortId) || "";
  const sourceColor = nodeById.get(sourceId)?.color || "#8dd3c7";
  const targets = freePortEdgeTargets(edge);
  const targetColor = (portId: string | undefined) => nodeById.get(nodeByPort.get(portId || "") || "")?.color || "#8dd3c7";
  return { from: sourceColor, to: piece.shared ? sourceColor : targetColor(piece.targetPortId || targets[0]) };
}

function gradientSegments(points: PortPoint[], from: string, to: string) {
  const lengths = points.slice(1).map((point, index) => Math.abs(point.x - points[index].x) + Math.abs(point.y - points[index].y));
  const total = lengths.reduce((sum, length) => sum + length, 0);
  if (total <= 0) return [];
  let distance = 0;
  return lengths.flatMap((length, index) => {
    const start = points[index], end = points[index + 1], fromRatio = distance / total;
    distance += length;
    if (length <= 0.01) return [];
    const toRatio = distance / total;
    return [{ start, end, fromColor: colorMix(from, to, fromRatio), toColor: colorMix(from, to, toRatio) }];
  });
}

function routeSections(route: FreePortLayout["routes"][number]) { return route.sections ?? [{ id: route.id, role: "trunk" as const, points: route.points }]; }

export function FreePortGraphCanvas({
  graph, className, style, layoutSnapshot, layoutSnapshotLoading = false, layoutSnapshotStatusMessage, layoutSnapshotFailed = false, layoutAlgorithmId = FREE_PORT_LAYOUT_ALGORITHM, layoutAlgorithmLabel = "Algorithm B", backgroundGridSize, ariaLabel = "Free port relationship graph", onSelect, onLayout,
}: FreePortGraphCanvasProps) {
  const rootRef = useRef<HTMLElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const copyMenuRef = useRef<HTMLDivElement | null>(null);
  const [copyMenu, setCopyMenu] = useState<{ x: number; y: number } | null>(null);
  const [copyStatus, setCopyStatus] = useState("");
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [resultState, setResultState] = useState<{ key: string; result: FreePortLayoutResult } | null>(null);
  const [errorState, setErrorState] = useState<{ key: string; error: string } | null>(null);
  const [progressState, setProgressState] = useState<{ key: string; progress: GpuLayoutProgress } | null>(null);
  const [view, setView] = useState<GraphViewTransform>({ zoom: 1, panX: 0, panY: 0 });
  const viewRef = useRef(view), pointerRef = useRef<{ id: number; x: number; y: number } | null>(null);
  const measuredViewportRef = useRef(viewport);
  const onLayoutRef = useRef(onLayout), interactedRef = useRef(false);
  const spacing = DEFAULT_FREE_PORT_SPACING;
  const backgroundGridId = `free-port-grid-${useId().replace(/:/g, "")}`;
  const visibleGridSize = Number.isFinite(backgroundGridSize) && (backgroundGridSize ?? 0) > 0 ? backgroundGridSize : undefined;
  const layoutGraph = useMemo(() => resolveFreePortGraph(graph), [graph]);
  const requestKey = useMemo(() => freePortLayoutSnapshotKey(graph), [graph]);
  const snapshotMatches = Boolean(layoutSnapshot && layoutSnapshot.key === requestKey);
  const currentResult = snapshotMatches ? layoutSnapshot!.result : resultState?.key === requestKey ? resultState.result : null;
  const currentError = errorState?.key === requestKey ? errorState.error : null;
  const layout = currentResult?.optimized;
  useEffect(() => { onLayoutRef.current = onLayout; }, [onLayout]);
  useEffect(() => { measuredViewportRef.current = viewport; }, [viewport]);
  useEffect(() => {
    if (!copyMenu) return;
    const closeOutside = (event: PointerEvent) => { if (!copyMenuRef.current?.contains(event.target as Node)) setCopyMenu(null); };
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") setCopyMenu(null); };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => { document.removeEventListener("pointerdown", closeOutside); document.removeEventListener("keydown", closeOnEscape); };
  }, [copyMenu]);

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
    if (snapshotMatches || layoutSnapshotLoading) return;
    const controller = new AbortController();
    // The GPU solver owns Node Edge normalization. Passing the already routed
    // graph here would normalize its private anchor Ports a second time.
    void calculateFreePortLayoutInWorker(graph, { spacing, seed: 90210, population: 512, generations: 6, finalists: 8 }, controller.signal, progress => {
      if (!controller.signal.aborted) setProgressState({ key: requestKey, progress });
    }).then(next => {
      if (controller.signal.aborted) return;
      setResultState({ key: requestKey, result: next }); onLayoutRef.current?.(next, { key: requestKey, result: next });
      const measured = measuredViewportRef.current;
      const fit = Math.min(graphFitScale(next.optimized.graphBounds, measured.width && measured.height ? measured : { width: next.optimized.graphBounds.width, height: next.optimized.graphBounds.height }), 1);
      const fitted = { zoom: fit, panX: 0, panY: 0 };
      interactedRef.current = false; setView(fitted); viewRef.current = fitted;
    }).catch(reason => {
      if (!controller.signal.aborted && !(reason instanceof DOMException && reason.name === "AbortError")) setErrorState({ key: requestKey, error: reason instanceof Error ? reason.message : String(reason) });
    });
    return () => controller.abort();
  }, [graph, spacing, requestKey, snapshotMatches, layoutSnapshotLoading]);

  useEffect(() => {
    if (!layout || !viewport.width || !viewport.height || interactedRef.current) return;
    const fitted = { zoom: Math.min(graphFitScale(layout.graphBounds, viewport), 1), panX: 0, panY: 0 };
    viewRef.current = fitted; setView(fitted);
  }, [layout, viewport]);

  const viewSize = useMemo(() => viewport.width && viewport.height ? viewport : { width: 600, height: 400 }, [viewport]);
  const fitScale = layout ? Math.min(graphFitScale(layout.graphBounds, viewSize), 1) : 1;
  const minimumZoom = Math.max(0.05, fitScale * 0.35), maximumZoom = Math.max(minimumZoom, fitScale * 4);
  const updateView = useCallback((next: GraphViewTransform) => { interactedRef.current = true; viewRef.current = next; setView(next); }, []);
  const fitView = useCallback(() => { if (layout) updateView({ zoom: fitScale, panX: 0, panY: 0 }); }, [fitScale, layout, updateView]);
  const zoomAt = useCallback((zoom: number, point = { x: viewSize.width / 2, y: viewSize.height / 2 }) => {
    if (!layout) return;
    updateView(graphZoomAtPoint(viewRef.current, zoom, point, layout.graphBounds, viewSize, minimumZoom, maximumZoom));
  }, [layout, maximumZoom, minimumZoom, updateView, viewSize]);
  const crossings = layout?.crossings ?? 0;

  const openCopyMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (!layout || !rootRef.current) return;
    const rect = rootRef.current.getBoundingClientRect();
    const menuWidth = 238, menuHeight = 142;
    setCopyStatus("");
    setCopyMenu({ x: Math.max(4, Math.min(event.clientX - rect.left, rect.width - menuWidth - 4)), y: Math.max(4, Math.min(event.clientY - rect.top, rect.height - menuHeight - 4)) });
  };
  const copyGraph = async (action: GraphCopyAction) => {
    const svg = svgRef.current;
    if (!svg || !currentResult) return;
    const payload = JSON.stringify({ format: "free-port-graph-debug/v1", algorithm: layoutAlgorithmId, input: graph, layout: currentResult.optimized, crossings: currentResult.optimized.crossings }, null, 2);
    try {
      if (action === "data") await navigator.clipboard.writeText(payload);
      else {
        const frameBackground = getComputedStyle(rootRef.current ?? svg).getPropertyValue("--fe-free-port-background").trim() || "#101920";
        const image = await renderGraphPng(svg, frameBackground);
        if (action === "image") await navigator.clipboard.write([new ClipboardItem({ "image/png": image })]);
        else await navigator.clipboard.write([new ClipboardItem({ "image/png": image, "text/plain": new Blob([payload], { type: "text/plain" }) })]);
      }
      setCopyStatus(action === "image" ? "已复制图像" : action === "data" ? "已复制图数据" : "已复制图像和图数据");
      window.setTimeout(() => setCopyStatus(""), 2200);
    } catch (error) {
      setCopyStatus(`复制失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const nodeById = useMemo(() => new Map(graph.nodes.map(node => [node.id, node])), [graph.nodes]);
  const nodeByPort = useMemo(() => new Map(layoutGraph.nodes.flatMap(node => node.groups.flatMap(group => group.portIds.map(portId => [portId, node.id] as const)))), [layoutGraph.nodes]);
  const groupByPort = useMemo(() => new Map(layoutGraph.nodes.flatMap(node => node.groups.flatMap(group => group.portIds.map(portId => [portId, { node, group }] as const)))), [layoutGraph.nodes]);
  const routes = useMemo(() => layout?.routes ?? [], [layout]);
  const routeEdge = useMemo(() => new Map(layoutGraph.edges.map(edge => [edge.id, edge])), [layoutGraph.edges]);
  const nodeEdgeIds = useMemo(() => new Set(graph.edges.filter(isFreePortNodeEdge).map(edge => edge.id)), [graph.edges]);
  const routeRenderPlans = useMemo(() => new Map(routes.flatMap(route => {
    const edge = routeEdge.get(route.id);
    if (!edge || !layout) return [];
    const sourceId = nodeByPort.get(edge.sourcePortId) || "";
    const sourceLabel = groupByPort.get(edge.sourcePortId)?.group.portLabels?.[edge.sourcePortId] || edge.label || edge.sourcePortId;
    const source = nodeEdgeIds.has(edge.id) ? layout.ports[edge.sourcePortId]
      : sourceId && layout.bounds[sourceId] && layout.ports[edge.sourcePortId]
        ? roundedHexagon(layout.bounds[sourceId], layout.ports[edge.sourcePortId].y, sourceLabel, layout.portSides[edge.sourcePortId], visibleGridSize).tip
        : undefined;
    if (!source) return [];
    let adjusted = false;
    const sections = routeSections(route).map(section => {
      if (adjusted || section.role !== "trunk") return section;
      adjusted = true;
      return { ...section, points: [source, ...section.points.slice(1)] };
    });
    return [[route.id, buildFreePortRouteRenderPlan({ ...route, sections }, freePortEdgeTargets(edge))] as const];
  })), [routes, routeEdge, layout, nodeByPort, groupByPort, nodeEdgeIds, visibleGridSize]);
  const groupKnockouts = graph.containerGroups?.flatMap(group => {
    const bounds = layout?.containerGroupBounds[group.id];
    return bounds ? boundaryKnockouts(bounds, routes, 8).map(item => ({ groupId: group.id, ...item })) : [];
  }) ?? [];
  const nodeKnockouts = graph.nodes.flatMap(node => {
    const bounds = layout?.bounds[node.id];
    return bounds ? boundaryKnockouts(bounds, routes).map(item => ({ nodeId: node.id, ...item })) : [];
  });
  const gradientId = (routeId: string, sectionIndex: number, segmentIndex: number) => `fe-free-port-${routeId.replace(/[^a-zA-Z0-9_-]/g, "-")}-${sectionIndex}-${segmentIndex}`;

  const selectPort = (portId: string) => onSelect?.({ kind: "port", id: portId });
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
  const visibleError = currentError || (layoutSnapshotFailed ? layoutSnapshotStatusMessage || "后台布局算法 B 失败" : null);
  const currentProgress = progressState?.key === requestKey ? progressState.progress : null;
  return <section ref={rootRef} className={`${styles.root}${className ? ` ${className}` : ""}`} style={style} data-free-port-canvas-state={layout ? "ready" : visibleError ? "error" : "loading"} data-layout-algorithm={currentResult ? layoutAlgorithmId : undefined} data-layout-source={snapshotMatches ? "persisted" : currentResult ? "computed" : undefined} data-layout-execution={snapshotMatches ? "persisted" : layoutSnapshotLoading ? "backend" : "worker"}>
    <output className={styles.crossings} data-crossing-count={crossings} aria-label={`${crossings} orthogonal route crossings`}>{crossings} crossings</output>
    <div className={styles.controls} data-free-port-controls="">
      <button type="button" className={styles.button} aria-label="Fit graph" onClick={fitView}>Fit</button>
      <button type="button" className={styles.button} aria-label="Zoom out" onClick={() => zoomAt(viewRef.current.zoom / 1.2)}>−</button>
      <span className={styles.zoom} aria-live="polite" data-free-port-zoom="">{Math.round(view.zoom * 100)}%</span>
      <button type="button" className={styles.button} aria-label="Zoom in" onClick={() => zoomAt(viewRef.current.zoom * 1.2)}>+</button>
    </div>
    <div ref={viewportRef} className={styles.viewport} role="application" aria-label={ariaLabel} tabIndex={0} onContextMenu={openCopyMenu} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerEnd} onPointerCancel={onPointerEnd} onWheel={onWheel} onKeyDown={onKeyDown} data-free-port-viewport="">
      {!layout && <div className={styles.status} data-state={visibleError ? "error" : "loading"} role={visibleError ? "alert" : "status"}>{visibleError ? `布局失败：${visibleError}` : layoutSnapshotLoading ? layoutSnapshotStatusMessage || "等待后台生成并读取布局…" : currentProgress ? `${layoutAlgorithmLabel} 正在搜索：${currentProgress.stage || "GPU 候选筛选"} · 候选 ${currentProgress.evaluated} · 精确复核 ${currentProgress.checked}` : `${layoutAlgorithmLabel} 正在计算布局…`}</div>}
      {layout && <svg ref={svgRef} className={styles.svg} style={svgStyle} viewBox={`${layout.graphBounds.x} ${layout.graphBounds.y} ${layout.graphBounds.width} ${layout.graphBounds.height}`} role="presentation" data-free-port-svg="">
        {visibleGridSize ? <defs><pattern id={backgroundGridId} width={visibleGridSize} height={visibleGridSize} patternUnits="userSpaceOnUse"><path d={`M ${visibleGridSize} 0 L 0 0 0 ${visibleGridSize}`} fill="none" stroke="#31404a" strokeWidth="0.8" opacity="0.7" /></pattern></defs> : null}
        <rect x={layout.graphBounds.x} y={layout.graphBounds.y} width={layout.graphBounds.width} height={layout.graphBounds.height} fill="var(--fe-free-port-background,#101920)" />
        {visibleGridSize ? <rect x={layout.graphBounds.x} y={layout.graphBounds.y} width={layout.graphBounds.width} height={layout.graphBounds.height} fill={`url(#${backgroundGridId})`} pointerEvents="none" /> : null}
        {graph.containerGroups?.map(group => {
          const bounds = layout.containerGroupBounds[group.id]; if (!bounds) return null;
          return <g key={`group-bg:${group.id}`} data-container-group-id={group.id}>
            <rect x={bounds.x} y={bounds.y} width={bounds.width} height={bounds.height} rx="8" fill="#172129" fillOpacity=".86" stroke="#627b89" strokeWidth="1.5" />
          </g>;
        })}
        <defs>{routes.flatMap(route => {
          const edge = routeEdge.get(route.id), plan = routeRenderPlans.get(route.id); if (!edge || !plan) return [];
          return plan.pieces.flatMap((piece, pieceIndex) => {
            if (piece.shared) return [];
            const colors = routePieceColors(edge, piece, nodeById, nodeByPort);
            return gradientSegments(piece.points, colors.from, colors.to).map((segment, segmentIndex) => <linearGradient key={`${route.id}:${piece.id}:${segmentIndex}`} id={gradientId(route.id, pieceIndex, segmentIndex)} gradientUnits="userSpaceOnUse" x1={segment.start.x} y1={segment.start.y} x2={segment.end.x} y2={segment.end.y}>
              <stop offset="0%" stopColor={segment.fromColor} /><stop offset="100%" stopColor={segment.toColor} />
            </linearGradient>);
          });
        })}</defs>
        {graph.nodes.map(node => {
          const bounds = layout.bounds[node.id], color = node.color || "#8dd3c7";
          return <g key={`node-bg:${node.id}`} data-component-id={node.id}><rect x={bounds.x} y={bounds.y} width={bounds.width} height={bounds.height} rx="7" fill="#17222c" stroke={color} strokeWidth="1.2" /></g>;
        })}
        {groupKnockouts.map(item => <rect key={`group-cut:${item.groupId}:${item.key}`} data-frame-border-knockout={item.groupId} x={item.x} y={item.y} width={item.width} height={item.height} fill="var(--fe-free-port-background,#101920)" />)}
        {nodeKnockouts.map(item => <rect key={`node-cut:${item.nodeId}:${item.key}`} data-node-border-knockout={item.nodeId} x={item.x} y={item.y} width={item.width} height={item.height} fill="var(--fe-free-port-background,#101920)" />)}
        {routes.map(route => {
          const edge = routeEdge.get(route.id), plan = routeRenderPlans.get(route.id); if (!edge || !plan) return null;
          const sections = routeSections(route);
          return <g key={route.id} data-edge-id={route.id} data-free-port-edge-id={route.id} data-bidirectional={edge.bidirectional ? "true" : undefined} data-route-section-count={sections.length} data-route-junction-count={plan.junctions.length}>
            {plan.pieces.flatMap((piece, pieceIndex) => {
              const colors = routePieceColors(edge, piece, nodeById, nodeByPort);
              if (piece.shared) return <path key={`${piece.id}:shared`} className={`${styles.edge} ${styles.sharedTrunk}`} d={routePath(piece.points)} stroke={colors.from} data-shared-trunk="true" data-route-section-id={piece.id} />;
              return gradientSegments(piece.points, colors.from, colors.to).map((segment, segmentIndex) => <path key={`${piece.id}:${segmentIndex}`} className={styles.edge} d={routePath([segment.start, segment.end])} stroke={`url(#${gradientId(route.id, pieceIndex, segmentIndex)})`} data-port-edge-id={pieceIndex === 0 && segmentIndex === 0 ? route.id : undefined} data-route-section-id={piece.id} data-route-points={pieceIndex === 0 && segmentIndex === 0 ? sections.flatMap(item => item.points).map(point => `${point.x},${point.y}`).join(" ") : undefined} />);
            })}
            {plan.junctions.map((junction, index) => {
              const sourceNode = nodeById.get(nodeByPort.get(edge.sourcePortId) || "");
              return <circle key={`${route.id}:junction:${index}`} className={styles.junction} cx={junction.x} cy={junction.y} r="4" style={{ fill: sourceNode?.color || "#8dd3c7" }} data-free-port-junction="" data-edge-id={route.id} aria-label={`${edge.label || route.id} 分叉点`}>
                <title>{edge.label || route.id} 分叉点</title>
              </circle>;
            })}
          </g>;
        })}
        {routes.flatMap(route => {
          const edge = routeEdge.get(route.id);
          if (!edge || !nodeEdgeIds.has(edge.id)) return [];
          return freePortEdgeTargets(edge).map(targetPortId => {
            const point = layout.ports[targetPortId], side = layout.portSides[targetPortId];
            const targetNode = nodeById.get(nodeByPort.get(targetPortId) || "");
            return <polygon key={`${route.id}:node-target:${targetPortId}`} points={inputArrow(point, side)} fill="#17222c" stroke={targetNode?.color || "#8dd3c7"} strokeWidth="1.2" data-node-edge-arrow={route.id} />;
          });
        })}
        {graph.containerGroups?.map(group => {
          const bounds = layout.containerGroupBounds[group.id]; if (!bounds) return null;
          return <g key={`group-content:${group.id}`} className={styles.group} data-free-port-group-id={group.id}>
            <text className={styles.groupLabel} x={bounds.x + 10} y={bounds.y + 13} dominantBaseline="middle">{group.label}</text>
          </g>;
        })}
        {graph.nodes.map(node => {
          const bounds = layout.bounds[node.id], color = node.color || "#8dd3c7", nodeLabel = node.label || node.id;
          const ports = node.groups.flatMap(group => (layout.portOrders[group.id] || group.portIds).map(portId => ({ group, portId })));
          const outputPortCount = ports.filter(({ portId }) => resolveFreePortPortRole(layoutGraph, portId) === "output").length;
          const hasOutput = outputPortCount > 0;
          const badgeDiameter = outputPortCount > 0 ? freePortNodeBadgeDiameter(outputPortCount) : 0;
          const titleCenterX = bounds.x + bounds.width / 2;
          const badgeCenterX = bounds.x + bounds.width - badgeDiameter / 2 - 10;
          const titleY = hasOutput ? bounds.y + 17 : bounds.y + bounds.height / 2 + 5;
          return <g key={`node-content:${node.id}`} className={styles.node} data-component-id={node.id} data-free-port-node-id={node.id} data-output-port-count={outputPortCount} data-free-port-interactive="" role={onSelect ? "button" : undefined} tabIndex={onSelect ? 0 : undefined} aria-label={onSelect ? `Select ${nodeLabel}` : undefined} onClick={() => onSelect?.({ kind: "node", id: node.id })} onKeyDown={event => { if (onSelect && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); onSelect({ kind: "node", id: node.id }); } }}>
            <text x={titleCenterX} y={titleY} fill="#cbd5e1" textAnchor="middle" fontSize={FREE_PORT_NODE_LABEL_FONT_SIZE} fontWeight="600">{nodeLabel}</text>
            {badgeDiameter > 0 && <g className={styles.nodeBadge} data-output-port-badge="" aria-hidden="true" pointerEvents="none">
              <circle cx={badgeCenterX} cy={titleY - FREE_PORT_NODE_LABEL_FONT_SIZE * 0.36} r={badgeDiameter / 2} fill="#202832" stroke={color} strokeWidth="1" />
              <text x={badgeCenterX} y={titleY - FREE_PORT_NODE_LABEL_FONT_SIZE * 0.36} dominantBaseline="central" textAnchor="middle" fill="#d4dce6" fontSize={FREE_PORT_NODE_BADGE_FONT_SIZE} fontWeight="650">{outputPortCount}</text>
            </g>}
            {ports.map(({ group, portId }, order) => {
              const owner = groupByPort.get(portId)!;
              const role = resolveFreePortPortRole(layoutGraph, portId), side = layout.portSides[portId], point = layout.ports[portId];
              const label = group.portLabels?.[portId] || portId, color = owner.node.color || "#8dd3c7";
              const hex = roundedHexagon(bounds, point.y, label, side, visibleGridSize);
              return <g key={portId} className={styles.port} data-port-id={portId} data-port-direction={role} data-port-side={side} data-port-order={order} data-port-group={group.id} data-free-port-interactive="" role={onSelect ? "button" : undefined} tabIndex={onSelect ? 0 : undefined} aria-label={onSelect ? `Select ${label} Port` : undefined} onClick={event => { event.stopPropagation(); selectPort(portId); }} onKeyDown={event => { if (onSelect && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); event.stopPropagation(); selectPort(portId); } }}>
                {role === "input" ? <polygon points={inputArrow(point, side)} fill="#14181e" stroke={color} strokeWidth="1.2" data-port-anchor-x={point.x} data-port-anchor-y={point.y} /> : <><path d={hex.path} fill="#202832" stroke={color} strokeWidth="1" data-port-anchor-x={point.x} data-port-anchor-y={point.y} /><text x={hex.centerX} y={point.y} textAnchor="middle" dominantBaseline="central" fill="#d4dce6" fontSize={FREE_PORT_OUTPUT_LABEL_FONT_SIZE} fontWeight="600">{label}</text></>}
              </g>;
            })}
          </g>;
        })}
        {routes.flatMap(route => {
          const edge = routeEdge.get(route.id);
          if (!edge?.bidirectional) return [];
          const sourceId = nodeByPort.get(edge.sourcePortId);
          if (!sourceId) return [];
          const point = layout.ports[edge.sourcePortId], side = layout.portSides[edge.sourcePortId];
          return [<polygon key={`${route.id}:reverse-arrow:${edge.sourcePortId}`} points={inputArrow(point, side)} fill="#14181e" stroke={nodeById.get(sourceId)?.color || "#8dd3c7"} strokeWidth="1.2" data-bidirectional-arrow={route.id} data-bidirectional-end="source" />];
        })}
      </svg>}
    </div>
    {copyMenu && <div ref={copyMenuRef} className={styles.copyMenu} role="menu" aria-label="复制图表" style={{ left: copyMenu.x, top: copyMenu.y }} onPointerDown={event => event.stopPropagation()}>
      <button type="button" role="menuitem" onClick={() => void copyGraph("image")}>复制图像</button>
      <button type="button" role="menuitem" onClick={() => void copyGraph("data")}>复制图数据 / 代码</button>
      <button type="button" role="menuitem" onClick={() => void copyGraph("both")}>复制图像与图数据</button>
      {copyStatus && <output aria-live="polite">{copyStatus}</output>}
    </div>}
  </section>;
}
