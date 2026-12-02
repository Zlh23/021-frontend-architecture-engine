"use client";

import { useState } from "react";
import { FreePortGraphCanvas, GraphCanvas, measureFreePortNodeSize, type FreePortGraph, type GraphInputNode, type GraphLayoutRequest, type GraphNodeBounds, type GraphNodeRenderPhase } from "@021/frontend-engine-ui";
import type { ElkNode } from "elkjs";
import { projectWorkbenchDemo } from "./projectWorkbenchDemo";
import styles from "./page.module.css";

const projectNodes = [
  { id: "environment:workspace", width: 154, height: 58 },
  { id: "environment:identity", width: 142, height: 58 },
  { id: "environment:catalog", width: 142, height: 58 },
  { id: "external-environment:mail", width: 142, height: 58 },
  { id: "environment:analytics", width: 154, height: 58 },
];

function projectRequest(viewport: { width: number; height: number }): GraphLayoutRequest {
  const variants = [
    { direction: "RIGHT", placement: "BRANDES_KOEPF", spacing: 1 },
    { direction: "DOWN", placement: "BRANDES_KOEPF", spacing: 1 },
    { direction: "RIGHT", placement: "NETWORK_SIMPLEX", spacing: 0.82 },
    { direction: "DOWN", placement: "NETWORK_SIMPLEX", spacing: 0.82 },
  ];
  return {
    mode: "project",
    viewport,
    options: { strategy: "layered-relationship-map", candidateCount: variants.length },
    candidates: variants.map(variant => ({
      id: "project-graph",
      layoutOptions: {
        "elk.algorithm": "layered",
        "elk.direction": variant.direction,
        "elk.aspectRatio": String(viewport.width / Math.max(1, viewport.height)),
        "elk.edgeRouting": "ORTHOGONAL",
        "elk.spacing.nodeNode": String(Math.round(48 * variant.spacing)),
        "elk.spacing.edgeEdge": "12",
        "elk.spacing.edgeNode": "16",
        "elk.layered.spacing.nodeNodeBetweenLayers": String(Math.round(78 * variant.spacing)),
        "elk.layered.crossingMinimization.strategy": "LAYER_SWEEP",
        "elk.layered.thoroughness": "8",
        "elk.layered.nodePlacement.strategy": variant.placement,
      },
      children: projectNodes.map(node => ({ ...node } as ElkNode)),
      edges: [
        { id: "uses-identity", sources: ["environment:workspace"], targets: ["environment:identity"] },
        { id: "browses-catalog", sources: ["environment:workspace"], targets: ["environment:catalog"] },
        { id: "sends-notice", sources: ["environment:workspace"], targets: ["external-environment:mail"] },
        { id: "reports-usage", sources: ["environment:workspace"], targets: ["environment:analytics"] },
        { id: "catalog-analytics", sources: ["environment:catalog"], targets: ["environment:analytics"] },
      ],
    })),
  };
}

function environmentRequest(viewport: { width: number; height: number }): GraphLayoutRequest {
  const frame = (): ElkNode => ({
    id: "environment-frame",
    width: 450,
    height: 340,
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "RIGHT",
      "elk.edgeRouting": "ORTHOGONAL",
      "elk.padding": "[top=40,left=18,bottom=18,right=18]",
      "elk.spacing.nodeNode": "24",
      "elk.layered.spacing.nodeNodeBetweenLayers": "30",
      "elk.layered.crossingMinimization.strategy": "LAYER_SWEEP",
      "elk.layered.thoroughness": "8",
    },
    children: [
      { id: "domain:workspace", width: 148, height: 186, graphPortSlots: [
        { id: "workspace-slot-1", x: 10, y: 24, side: "right" }, { id: "workspace-slot-2", x: 10, y: 64, side: "right" },
        { id: "workspace-slot-3", x: 10, y: 104, side: "right" }, { id: "workspace-slot-4", x: 10, y: 144, side: "right" },
      ], children: [
        { id: "interface:workspace-api", width: 112, height: 34, x: 10, y: 24, graphBoundary: true, graphPortConstraint: { side: "right", slotId: "workspace-slot-1", reorderGroup: "workspace" } } as GraphInputNode,
        { id: "interface:preferences-api", width: 112, height: 34, x: 10, y: 64, graphPortConstraint: { side: "right", slotId: "workspace-slot-2", reorderGroup: "workspace" } } as GraphInputNode,
        { id: "interface:workspace-activity-api", width: 112, height: 34, x: 10, y: 104, graphPortConstraint: { side: "right", slotId: "workspace-slot-3", reorderGroup: "workspace" } } as GraphInputNode,
        { id: "interface:settings-api", width: 112, height: 34, x: 10, y: 144, graphPortConstraint: { side: "right", slotId: "workspace-slot-4", reorderGroup: "workspace" } } as GraphInputNode,
      ] } as GraphInputNode,
      { id: "domain:identity", width: 138, height: 72, graphPortSlots: [{ id: "identity-slot-1", x: 10, y: 28, side: "right" }], children: [
        { id: "interface:identity-api", width: 112, height: 34, x: 10, y: 28, graphPortConstraint: { side: "right", slotId: "identity-slot-1" } } as GraphInputNode,
      ] } as GraphInputNode,
      { id: "domain:activity", width: 138, height: 72, graphPortSlots: [{ id: "activity-slot-1", x: 10, y: 28, side: "right" }], children: [
        { id: "interface:activity-api", width: 112, height: 34, x: 10, y: 28, graphPortConstraint: { side: "right", slotId: "activity-slot-1" } } as GraphInputNode,
      ] } as GraphInputNode,
    ],
    edges: [
      { id: "identity-call", sources: ["interface:identity-api"], targets: ["domain:workspace"] },
      { id: "activity-call", sources: ["interface:workspace-api"], targets: ["domain:activity"] },
    ],
  });
  const candidates: GraphInputNode[] = ["RIGHT", "DOWN"].map(direction => ({
    id: "environment-graph",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": direction,
      "elk.aspectRatio": String(viewport.width / Math.max(1, viewport.height)),
      "elk.hierarchyHandling": "INCLUDE_CHILDREN",
      "elk.edgeRouting": "ORTHOGONAL",
      "elk.padding": "[top=16,left=16,bottom=16,right=16]",
      "elk.spacing.nodeNode": "24",
      "elk.layered.spacing.nodeNodeBetweenLayers": "30",
      "elk.layered.crossingMinimization.strategy": "LAYER_SWEEP",
      "elk.layered.thoroughness": "8",
    },
    children: [
      { id: "peer-environment:notifications", width: 176, height: 96, graphPortSlots: [{ id: "notice-slot-1", x: 26, y: 40, side: "right" }],
        layoutOptions: { "elk.algorithm": "layered", "elk.direction": "DOWN", "elk.padding": "[top=32,left=14,bottom=14,right=14]", "elk.spacing.nodeNode": "18" },
        children: [{ id: "interface:notice-api", width: 136, height: 38, x: 26, y: 40, graphBoundary: true, graphPortConstraint: { side: "right", slotId: "notice-slot-1" } } as GraphInputNode] },
      frame(),
    ],
    edges: [{ id: "boundary-link:notice-api", sources: ["interface:notice-api"], targets: ["domain:workspace"] }],
  }));
  return { mode: "environment", viewport, candidates, options: {
    strategy: "environment-obstacle-routing",
    candidateCount: candidates.length,
  } };
}

type PortDemoSpec = {
  id: string;
  title: string;
  topology: string;
  containerGroups?: Array<{ id: string; label: string }>;
  targetPortLabels?: Record<string, string>;
  nodes: Array<{ id: string; label: string; color: string; containerGroupId?: string; declaredPorts?: Array<{ id: string; label: string }> }>;
  edges: Array<[id: string, source: string, target: string | string[], label: string]>;
};
type PortDemo = PortDemoSpec & { graph: FreePortGraph };

const portDemoSpecs: PortDemoSpec[] = [
  {
    id: "event-distribution", title: "Event distribution", topology: "One real Interface fans out to three real Ports; ordinary relations share the canvas",
    containerGroups: [{ id: "event-environment", label: "Event Environment" }],
    targetPortLabels: {
      "broadcast-event:event-bus": "Event Bus Subscription",
      "broadcast-event:email-worker": "Email Events",
      "broadcast-event:push-worker": "Push Notifications",
    },
    nodes: [
      { id: "publisher", label: "Publisher", color: "#8dd3c7" }, { id: "event-bus", label: "Event Bus", color: "#ffffb3", containerGroupId: "event-environment" },
      { id: "email-worker", label: "Email Worker", color: "#fb8072", containerGroupId: "event-environment" }, { id: "push-worker", label: "Push Worker", color: "#80b1d3", containerGroupId: "event-environment" },
      { id: "audit-log", label: "Audit Log", color: "#bc80bd", containerGroupId: "event-environment" }, { id: "activity-view", label: "Activity View", color: "#bebada" },
    ],
    edges: [
      ["broadcast-event", "publisher", ["event-bus", "email-worker", "push-worker"], "Events"],
      ["write-audit", "event-bus", "audit-log", "Audit"],
      ["email-activity", "email-worker", "activity-view", "Activity"], ["push-activity", "push-worker", "activity-view", "Activity"],
      ["audit-activity", "audit-log", "activity-view", "Events"],
    ],
  },
  {
    id: "data-pipeline", title: "Data pipeline", topology: "External source and BI client around a compact data environment",
    containerGroups: [{ id: "data-environment", label: "Data Environment" }],
    nodes: [
      { id: "source-api", label: "Source API", color: "#8dd3c7" },
      { id: "ingest", label: "Ingest", color: "#ffffb3", containerGroupId: "data-environment" },
      { id: "transform", label: "Transform", color: "#fb8072", containerGroupId: "data-environment" },
      { id: "warehouse", label: "Warehouse", color: "#80b1d3", containerGroupId: "data-environment" },
      { id: "bi-client", label: "BI Client", color: "#bebada" },
    ],
    edges: [
      ["source-ingest", "source-api", "ingest", "Records"], ["ingest-transform", "ingest", "transform", "Batch"],
      ["transform-warehouse", "transform", "warehouse", "Clean data"], ["warehouse-bi", "warehouse", "bi-client", "Query"],
    ],
  },
  {
    id: "release-automation", title: "Release automation", topology: "A delivery chain enclosed by its build environment",
    containerGroups: [{ id: "release-environment", label: "Release Environment" }],
    nodes: [
      { id: "git-host", label: "Git Host", color: "#8dd3c7" },
      { id: "vcs-adapter", label: "VCS Adapter", color: "#ffffb3", containerGroupId: "release-environment" },
      { id: "build-worker", label: "Build Worker", color: "#fb8072", containerGroupId: "release-environment" },
      { id: "artifact-store", label: "Artifact Store", color: "#fdb462", containerGroupId: "release-environment" },
      { id: "deploy-target", label: "Deploy Target", color: "#bebada" },
    ],
    edges: [
      ["git-vcs", "git-host", "vcs-adapter", "Push"], ["vcs-worker", "vcs-adapter", "build-worker", "Commit"],
      ["worker-artifact", "build-worker", "artifact-store", "Package"], ["artifact-deploy", "artifact-store", "deploy-target", "Release"],
    ],
  },
  {
    id: "checkout-flow", title: "Checkout flow", topology: "Gateway fan-out with multiple services feeding payment",
    nodes: [
      { id: "storefront", label: "Storefront", color: "#8dd3c7" }, { id: "gateway", label: "API Gateway", color: "#ffffb3" },
      { id: "identity", label: "Identity", color: "#bc80bd" }, { id: "catalog", label: "Catalog", color: "#80b1d3" },
      { id: "pricing", label: "Pricing", color: "#fb8072" }, { id: "payments", label: "Payments", color: "#fdb462" },
    ],
    edges: [
      ["storefront-api", "storefront", "gateway", "API"], ["gateway-identity", "gateway", "identity", "Identity"],
      ["gateway-catalog", "gateway", "catalog", "Browse"], ["catalog-pricing", "catalog", "pricing", "Price"],
      ["identity-payments", "identity", "payments", "Customer"], ["pricing-payments", "pricing", "payments", "Total"],
    ],
  },
];

function createPortDemo(spec: PortDemoSpec): PortDemo {
  const labels = Object.fromEntries(spec.nodes.map(node => [node.id, node.label]));
  for (const node of spec.nodes) for (const port of node.declaredPorts ?? []) labels[port.id] = port.label;
  const nodeColors = Object.fromEntries(spec.nodes.map(node => [node.id, node.color]));
  const incoming = new Map<string, string[]>(), outgoing = new Map<string, string[]>();
  const edges = spec.edges.map(([id, source, target, label]) => {
    const sourcePortId = `${id}:source-port`, targetNodes = Array.isArray(target) ? target : [target];
    const targetPortIds = targetNodes.map(targetNode => `${id}:${targetNode}:target-port`);
    labels[sourcePortId] = label;
    targetNodes.forEach((targetNode, index) => {
      labels[targetPortIds[index]] = spec.targetPortLabels?.[`${id}:${targetNode}`]
        || `${spec.nodes.find(node => node.id === targetNode)?.label || targetNode} Interface`;
    });
    outgoing.set(source, [...(outgoing.get(source) ?? []), sourcePortId]);
    targetNodes.forEach((targetNode, index) => incoming.set(targetNode, [...(incoming.get(targetNode) ?? []), targetPortIds[index]]));
    return targetPortIds.length === 1
      ? { id, label, sourcePortId, targetPortId: targetPortIds[0] }
      : { id, label, sourcePortId, targetPortIds };
  });
  const nodes = spec.nodes.map(({ id, label, containerGroupId, declaredPorts = [] }) => {
    const inPorts = incoming.get(id) ?? [], outPorts = outgoing.get(id) ?? [];
    const groups: FreePortGraph["nodes"][number]["groups"] = [];
    if (inPorts.length) groups.push({ id: `${id}:incoming-group`, portIds: [...inPorts].reverse(), portLabels: Object.fromEntries(inPorts.map(portId => [portId, labels[portId]])), order: "variable", direction: "input" });
    if (outPorts.length) groups.push({ id: `${id}:outgoing-group`, portIds: [...outPorts], portLabels: Object.fromEntries(outPorts.map(portId => [portId, labels[portId]])), order: "variable", direction: "output" });
    if (declaredPorts.length) groups.push({ id: `${id}:declared-group`, portIds: declaredPorts.map(port => port.id), portLabels: Object.fromEntries(declaredPorts.map(port => [port.id, port.label])), order: "fixed" });
    return { id, label, color: spec.nodes.find(node => node.id === id)?.color, containerGroupId, ...measureFreePortNodeSize(label, outPorts.map(portId => labels[portId]), inPorts.length), groups };
  });
  return { ...spec, graph: { nodes, edges, containerGroups: spec.containerGroups } };
}

const portDemos = [projectWorkbenchDemo, ...portDemoSpecs.map(createPortDemo)];

const projectLabels: Record<string, string> = {
  "environment:workspace": "Workspace",
  "environment:identity": "Identity",
  "environment:catalog": "Catalog",
  "external-environment:mail": "Mail provider",
  "environment:analytics": "Analytics",
};
const environmentLabels: Record<string, string> = {
  "environment-frame": "Workspace environment",
  "peer-environment:notifications": "Notification service",
  "domain:workspace": "Workspace domain",
  "domain:identity": "Identity domain",
  "domain:activity": "Activity domain",
  "interface:workspace-api": "Workspace API",
  "interface:preferences-api": "Preferences API",
  "interface:workspace-activity-api": "Workspace Activity API",
  "interface:settings-api": "Settings API",
  "interface:identity-api": "Identity API",
  "interface:activity-api": "Activity API",
  "interface:notice-api": "Notice API",
};

function wrapPortLabel(label: string, maximumCharacters = 14): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of label.split(/\s+/).filter(Boolean)) {
    if (line && `${line} ${word}`.length > maximumCharacters) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines;
}

function nodeRenderer(labels: Record<string, string>, project = false, selectedNode = "", onSelect: (id: string) => void = () => {}) {
  return function GraphNodeRenderer(node: ElkNode, rect: GraphNodeBounds, phase: GraphNodeRenderPhase) {
    const id = node.id || "";
    const isFrame = id === "environment-frame";
    const isDomain = id.startsWith("domain:");
    const isInterface = id.startsWith("interface:");
    const isPeer = id.startsWith("peer-environment:");
    const isExternal = id.startsWith("external-environment:");
    const portConstraint = (node as GraphInputNode).graphPortConstraint;
    const color = isExternal || isPeer ? "#9956b6" : isDomain ? "#258b80" : isInterface ? "#d18b17" : project ? "#3178bf" : "#54677e";
    const label = labels[id] || id;
    const labelLines = isInterface ? wrapPortLabel(label) : [label];
    const fill = isFrame ? "#edf5f7" : isInterface ? "#fff7e7" : "#ffffff";
    const selected = selectedNode === id;
    if (phase === "background") {
      return <rect data-graph-node-background-rect={id} x={rect.x} y={rect.y} width={rect.width} height={rect.height}
        rx={isFrame ? 10 : 7} fill={selected ? "#dff4ff" : fill} />;
    }
    return <g className={styles.graphNode} data-graph-node-id={id}
      data-graph-port-side={portConstraint?.side} data-graph-port-slot-id={portConstraint?.slotId}
      data-graph-interactive={project ? "" : undefined}
      role={project ? "button" : undefined} tabIndex={project ? 0 : undefined} aria-label={project ? `Select ${label}` : undefined}
      aria-pressed={project ? selected : undefined} onClick={project ? () => onSelect(id) : undefined}
      onKeyDown={project ? event => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onSelect(id); }
      } : undefined}>
      <rect x={rect.x} y={rect.y} width={rect.width} height={rect.height} rx={isFrame ? 10 : 7}
        fill="none" stroke={selected ? "#54b5df" : color} strokeWidth={selected ? 3 : isFrame ? 2 : 1.6} strokeDasharray={isExternal ? "5 4" : undefined} />
      {label ? <text data-graph-node-label={id} aria-label={label} x={rect.x + rect.width / 2}
        y={rect.y + (isFrame ? 18 : isDomain ? 14 : rect.height / 2)} textAnchor="middle" dominantBaseline="middle"
        fill={color} fontSize={isFrame ? 14 : 12} fontWeight={isFrame || isDomain ? 650 : 500}>
        {labelLines.map((line, index) => <tspan key={`${id}:line:${index}`} x={rect.x + rect.width / 2}
          dy={labelLines.length === 1 ? 0 : index === 0 ? "-0.55em" : "1.1em"}>{line}</tspan>)}
      </text> : null}
    </g>;
  };
}

export function GraphExamples() {
  const [selectedProjectNode, setSelectedProjectNode] = useState("environment:workspace");
  const [selectedFreePortItem, setSelectedFreePortItem] = useState("None");
  const [selectedPortDemoId, setSelectedPortDemoId] = useState(portDemos[0].id);
  const selectedPortDemo = portDemos.find(demo => demo.id === selectedPortDemoId) ?? portDemos[0];
  const viewport = { width: 720, height: 420 };
  return <section className={styles.graphExamples} aria-label="Relationship graph examples">
    <div className={styles.graphExampleHeader}><span className={styles.sectionIndex}>PLAYGROUND / 03</span><h2>Relationships at two scales</h2>
      <p>Keep graph structure and layout reusable. Your project supplies labels, node content, colors, and the visual rules.</p></div>
    <div className={styles.graphGrid}>
      <article className={styles.graphCard}><div><span>PROJECT RELATIONSHIPS</span><h3>Systems and dependencies</h3></div>
        <p className={styles.graphHelp}>Drag to pan · scroll or use +/- to zoom · Fit or press 0 to recenter</p>
        <GraphCanvas request={projectRequest(viewport)} className={styles.projectGraph} ariaLabel="Project relationship graph"
          renderNode={nodeRenderer(projectLabels, true, selectedProjectNode, setSelectedProjectNode)} />
        <p className={styles.graphSelection} aria-live="polite">Selected: {projectLabels[selectedProjectNode] || selectedProjectNode}</p>
      </article>
      <article className={styles.graphCard}><div><span>ENVIRONMENT DETAIL</span><h3>Domains, interfaces, and peers</h3></div>
        <p className={styles.graphHelp}>Drag to pan · scroll or use +/- to zoom · Fit or press 0 to recenter</p>
        <GraphCanvas request={environmentRequest(viewport)} className={styles.environmentGraph} ariaLabel="Environment dependency graph"
          renderNode={nodeRenderer(environmentLabels)} />
      </article>
    </div>
    <article className={`${styles.graphCard} ${styles.boundaryPortCard}`}>
      <div><span>FREE 2D COMPONENT LAYOUT / PORT-AWARE ROUTING</span><h3>Different graphs, optimized layouts</h3></div>
      <p className={styles.graphHelp}>每个示例都由唯一的 GPU Algorithm B 计算。选择一个图后再运行，切换示例会终止当前 Worker，避免同时执行多张耗时较长的布局。</p>
      <label className={styles.portDemoSelector}><span>布局示例</span><select value={selectedPortDemo.id} onChange={event => { setSelectedPortDemoId(event.target.value); setSelectedFreePortItem("None"); }}>
        {portDemos.map(demo => <option key={demo.id} value={demo.id}>{demo.title}</option>)}
      </select></label>
      <div className={styles.portOrderCompare}>
        <div key={selectedPortDemo.id} className={styles.portOrderPanel}><header><strong>{selectedPortDemo.title}</strong><span>{selectedPortDemo.topology}</span></header><FreePortGraphCanvas graph={selectedPortDemo.graph} ariaLabel={`${selectedPortDemo.title} free-port graph`}
          onSelect={({ kind, id }) => {
            const label = kind === "node"
              ? selectedPortDemo.graph.nodes.find(node => node.id === id)?.label || id
              : selectedPortDemo.graph.nodes.flatMap(node => node.groups).find(group => group.portIds.includes(id))?.portLabels?.[id] || id;
            setSelectedFreePortItem(`${kind === "node" ? "Node" : "Port"}: ${label}`);
          }} />
        </div>
      </div>
      <p className={styles.graphSelection} aria-live="polite">Free-port selection: {selectedFreePortItem}</p>
    </article>
  </section>;
}
