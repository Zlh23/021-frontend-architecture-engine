"use client";

import { useState } from "react";
import { GraphCanvas, type GraphInputNode, type GraphLayoutRequest, type GraphNodeBounds, type GraphNodeRenderPhase } from "@021/frontend-engine-ui";
import type { ElkNode } from "elkjs";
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
  </section>;
}
