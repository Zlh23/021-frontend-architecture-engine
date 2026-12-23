"use client";

import { useState } from "react";
import { FreePortGraphCanvas } from "@021/frontend-engine-ui/free-port-graph-canvas";
import { GraphCanvas, type GraphNodeBounds, type GraphNodeRenderPhase } from "@021/frontend-engine-ui/graph-canvas";
import { measureFreePortNodeSize, type FreePortGraph, type GraphInputNode, type GraphLayoutRequest } from "@021/frontend-engine-ui/algorithms";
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
    id: "event-distribution", title: "事件分发", topology: "一个接口向三个端口扇出，普通关系共用同一画布",
    containerGroups: [{ id: "event-environment", label: "事件环境" }],
    targetPortLabels: {
      "broadcast-event:event-bus": "事件总线订阅",
      "broadcast-event:email-worker": "邮件事件",
      "broadcast-event:push-worker": "推送通知",
    },
    nodes: [
      { id: "publisher", label: "事件发布者", color: "#8dd3c7" }, { id: "event-bus", label: "事件总线", color: "#ffffb3", containerGroupId: "event-environment" },
      { id: "email-worker", label: "邮件处理器", color: "#fb8072", containerGroupId: "event-environment" }, { id: "push-worker", label: "推送处理器", color: "#80b1d3", containerGroupId: "event-environment" },
      { id: "audit-log", label: "审计日志", color: "#bc80bd", containerGroupId: "event-environment" }, { id: "activity-view", label: "动态视图", color: "#bebada" },
    ],
    edges: [
      ["broadcast-event", "publisher", ["event-bus", "email-worker", "push-worker"], "事件"],
      ["write-audit", "event-bus", "audit-log", "审计"],
      ["email-activity", "email-worker", "activity-view", "动态"], ["push-activity", "push-worker", "activity-view", "动态"],
      ["audit-activity", "audit-log", "activity-view", "事件"],
    ],
  },
  {
    id: "data-pipeline", title: "数据流水线", topology: "外部数据源和分析客户端连接紧凑的数据环境",
    containerGroups: [{ id: "data-environment", label: "数据环境" }],
    nodes: [
      { id: "source-api", label: "数据源 API", color: "#8dd3c7" },
      { id: "ingest", label: "数据接入", color: "#ffffb3", containerGroupId: "data-environment" },
      { id: "transform", label: "数据转换", color: "#fb8072", containerGroupId: "data-environment" },
      { id: "warehouse", label: "数据仓库", color: "#80b1d3", containerGroupId: "data-environment" },
      { id: "bi-client", label: "分析客户端", color: "#bebada" },
    ],
    edges: [
      ["source-ingest", "source-api", "ingest", "记录"], ["ingest-transform", "ingest", "transform", "批次"],
      ["transform-warehouse", "transform", "warehouse", "清洗数据"], ["warehouse-bi", "warehouse", "bi-client", "查询"],
    ],
  },
  {
    id: "release-automation", title: "发布自动化", topology: "由构建环境包围的交付流水线",
    containerGroups: [{ id: "release-environment", label: "发布环境" }],
    nodes: [
      { id: "git-host", label: "Git 仓库", color: "#8dd3c7" },
      { id: "vcs-adapter", label: "版本控制适配器", color: "#ffffb3", containerGroupId: "release-environment" },
      { id: "build-worker", label: "构建任务", color: "#fb8072", containerGroupId: "release-environment" },
      { id: "artifact-store", label: "构建产物库", color: "#fdb462", containerGroupId: "release-environment" },
      { id: "deploy-target", label: "部署目标", color: "#bebada" },
    ],
    edges: [
      ["git-vcs", "git-host", "vcs-adapter", "推送"], ["vcs-worker", "vcs-adapter", "build-worker", "提交"],
      ["worker-artifact", "build-worker", "artifact-store", "打包"], ["artifact-deploy", "artifact-store", "deploy-target", "发布"],
    ],
  },
  {
    id: "checkout-flow", title: "结账流程", topology: "网关向多个服务分发请求，再共同完成支付",
    nodes: [
      { id: "storefront", label: "商城前端", color: "#8dd3c7" }, { id: "gateway", label: "API 网关", color: "#ffffb3" },
      { id: "identity", label: "身份服务", color: "#bc80bd" }, { id: "catalog", label: "商品目录", color: "#80b1d3" },
      { id: "pricing", label: "价格服务", color: "#fb8072" }, { id: "payments", label: "支付服务", color: "#fdb462" },
    ],
    edges: [
      ["storefront-api", "storefront", "gateway", "接口请求"], ["gateway-identity", "gateway", "identity", "身份验证"],
      ["gateway-catalog", "gateway", "catalog", "浏览商品"], ["catalog-pricing", "catalog", "pricing", "价格"],
      ["identity-payments", "identity", "payments", "客户信息"], ["pricing-payments", "pricing", "payments", "支付金额"],
    ],
  },
];

function createPortDemo(spec: PortDemoSpec): PortDemo {
  const labels = Object.fromEntries(spec.nodes.map(node => [node.id, node.label]));
  for (const node of spec.nodes) for (const port of node.declaredPorts ?? []) labels[port.id] = port.label;
  const incoming = new Map<string, string[]>(), outgoing = new Map<string, string[]>();
  const edges = spec.edges.map(([id, source, target, label]) => {
    const sourcePortId = `${id}:source-port`, targetNodes = Array.isArray(target) ? target : [target];
    const targetPortIds = targetNodes.map(targetNode => `${id}:${targetNode}:target-port`);
    labels[sourcePortId] = label;
    targetNodes.forEach((targetNode, index) => {
      labels[targetPortIds[index]] = spec.targetPortLabels?.[`${id}:${targetNode}`]
        || `${spec.nodes.find(node => node.id === targetNode)?.label || targetNode} 接口`;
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
  "environment:workspace": "工作区",
  "environment:identity": "身份服务",
  "environment:catalog": "素材目录",
  "external-environment:mail": "邮件服务",
  "environment:analytics": "使用情况分析",
};
const environmentLabels: Record<string, string> = {
  "environment-frame": "工作区环境",
  "peer-environment:notifications": "通知服务",
  "domain:workspace": "工作区领域",
  "domain:identity": "身份领域",
  "domain:activity": "动态领域",
  "interface:workspace-api": "工作区 API",
  "interface:preferences-api": "偏好设置 API",
  "interface:workspace-activity-api": "工作区动态 API",
  "interface:settings-api": "设置 API",
  "interface:identity-api": "身份 API",
  "interface:activity-api": "动态 API",
  "interface:notice-api": "通知 API",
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
      role={project ? "button" : undefined} tabIndex={project ? 0 : undefined} aria-label={project ? `选择${label}` : undefined}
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
          dy={labelLines.length === 1 ? 0 : index === 0 ? "-0.5em" : "1.1em"}>{line}</tspan>)}
      </text> : null}
    </g>;
  };
}

export function GraphExamples({ showPortExample = true, showGraphs = true, showHeading = true }: { showPortExample?: boolean; showGraphs?: boolean; showHeading?: boolean }) {
  const [selectedProjectNode, setSelectedProjectNode] = useState("environment:workspace");
  const [selectedFreePortItem, setSelectedFreePortItem] = useState("无");
  const selectedPortDemo = portDemos[0];
  const viewport = { width: 720, height: 420 };
  return <section className={styles.graphExamples} aria-label="关系图演示">
    {showHeading ? <div className={styles.graphExampleHeader}><span className={styles.sectionIndex}>图布局演示 / 03</span><h2>展示不同层级的关系图</h2>
      <p>图结构与布局能力保持可复用；使用方提供节点标签、内容、颜色与视觉规则。</p></div>
      : null}
    {showGraphs ? <div className={styles.graphGrid}>
      <article className={styles.graphCard}><div><span>项目关系</span><h3>系统与依赖</h3></div>
        <p className={styles.graphHelp}>拖动平移 · 滚轮或 +/- 缩放 · 点击适配或按 0 重新居中</p>
        <GraphCanvas request={projectRequest(viewport)} className={styles.projectGraph} ariaLabel="项目关系图"
          renderNode={nodeRenderer(projectLabels, true, selectedProjectNode, setSelectedProjectNode)} />
        <p className={styles.graphSelection} aria-live="polite">当前选择：{projectLabels[selectedProjectNode] || selectedProjectNode}</p>
      </article>
      <article className={styles.graphCard}><div><span>环境结构</span><h3>领域、接口与外部服务</h3></div>
        <p className={styles.graphHelp}>拖动平移 · 滚轮或 +/- 缩放 · 点击适配或按 0 重新居中</p>
        <GraphCanvas request={environmentRequest(viewport)} className={styles.environmentGraph} ariaLabel="环境依赖图"
          renderNode={nodeRenderer(environmentLabels)} />
      </article>
    </div> : null}
    {showPortExample ? <article className={`${styles.graphCard} ${styles.boundaryPortCard}`}>
      <div><span>自由二维图布局 / 端口感知布线</span><h3>项目工作台端口布局</h3></div>
      <p className={styles.graphHelp}>使用项目工作台这一张代表性图观察 GPU 布局结果、端口位置和分叉连线。</p>
      <div className={styles.portOrderCompare}>
        <div className={styles.portOrderPanel}><header><strong>{selectedPortDemo.title}</strong><span>{selectedPortDemo.topology}</span></header><FreePortGraphCanvas graph={selectedPortDemo.graph} ariaLabel={`${selectedPortDemo.title}自由端口图`}
          onSelect={({ kind, id }) => {
            const label = kind === "node"
              ? selectedPortDemo.graph.nodes.find(node => node.id === id)?.label || id
              : selectedPortDemo.graph.nodes.flatMap(node => node.groups).find(group => group.portIds.includes(id))?.portLabels?.[id] || id;
            setSelectedFreePortItem(`${kind === "node" ? "节点" : "端口"}：${label}`);
          }} />
        </div>
      </div>
      <p className={styles.graphSelection} aria-live="polite">当前选择：{selectedFreePortItem}</p>
    </article> : null}
  </section>;
}
