import { measureFreePortNodeSize, type FreePortGraph } from "../Algorithms/graph/freePortLayout.ts";

type ProjectWorkbenchDemo = {
  id: string;
  title: string;
  topology: string;
  nodes: Array<{ id: string; label: string; color: string }>;
  graph: FreePortGraph;
};

const nodeSpecs = [
  { id: "project-data", label: "项目数据", color: "#8dd3c7", declaredPorts: [{ id: "project-data:unconnected-api", label: "未连接 API" }] },
  { id: "project-validation", label: "项目校验", color: "#fb8072" },
  { id: "workspace", label: "工作区", color: "#ffffb3" },
  { id: "project-agent", label: "项目代理", color: "#bc80bd" },
  { id: "test-index", label: "测试索引", color: "#80b1d3" },
  { id: "frontend", label: "前端", color: "#bebada" },
  { id: "test-runner", label: "测试运行器", color: "#fdb462" },
];

const edgeSpecs = [
  ["snapshot-workspace", "project-data", "workspace", "项目快照"],
  ["context-agent", "project-data", "project-agent", "任务上下文"],
  ["roadmap-index", "project-data", "test-index", "路线图"],
  ["report-workspace", "project-validation", "workspace", "测试报告"],
  ["history-index", "project-validation", "test-index", "测试历史"],
  ["workspace-view", "workspace", "frontend", "工作区界面"],
  ["agent-conversation", "project-agent", "frontend", "对话"],
  ["agent-run", "project-agent", "test-runner", "执行测试"],
  ["index-selection", "test-index", "test-runner", "选择测试"],
  ["workspace-test-control", "workspace", "test-runner", "控制测试"],
  ["agent-status", "project-agent", "test-runner", "代理状态"],
] as const;

function createGraph(): FreePortGraph {
  const labels: Record<string, string> = Object.fromEntries(nodeSpecs.map(node => [node.id, node.label]));
  for (const node of nodeSpecs) for (const port of node.declaredPorts ?? []) labels[port.id] = port.label;
  const incoming = new Map<string, string[]>(), outgoing = new Map<string, string[]>();
  const edges = edgeSpecs.map(([id, source, target, label]) => {
    const sourcePortId = `${id}:source-port`, targetPortId = `${id}:${target}:target-port`;
    labels[sourcePortId] = label;
    labels[targetPortId] = `${nodeSpecs.find(node => node.id === target)!.label} 接口`;
    outgoing.set(source, [...(outgoing.get(source) ?? []), sourcePortId]);
    incoming.set(target, [...(incoming.get(target) ?? []), targetPortId]);
    return { id, label, sourcePortId, targetPortId };
  });
  const nodes = nodeSpecs.map(({ id, label, declaredPorts = [] }) => {
    const inPorts = incoming.get(id) ?? [], outPorts = outgoing.get(id) ?? [];
    const groups: FreePortGraph["nodes"][number]["groups"] = [];
    if (inPorts.length) groups.push({ id: `${id}:incoming-group`, portIds: [...inPorts].reverse(), portLabels: Object.fromEntries(inPorts.map(portId => [portId, labels[portId]])), order: "variable", direction: "input" });
    if (outPorts.length) groups.push({ id: `${id}:outgoing-group`, portIds: [...outPorts], portLabels: Object.fromEntries(outPorts.map(portId => [portId, labels[portId]])), order: "variable", direction: "output" });
    if (declaredPorts.length) groups.push({ id: `${id}:declared-group`, portIds: declaredPorts.map(port => port.id), portLabels: Object.fromEntries(declaredPorts.map(port => [port.id, port.label])), order: "fixed" });
    return { id, label, color: nodeSpecs.find(node => node.id === id)!.color, ...measureFreePortNodeSize(label, outPorts.map(portId => labels[portId]), inPorts.length), groups };
  });
  return { nodes, edges };
}

export const projectWorkbenchDemo: ProjectWorkbenchDemo = {
  id: "project-workbench",
  title: "项目工作台",
  topology: "共享项目数据、代理、工作区与测试服务",
  nodes: nodeSpecs.map(({ id, label, color }) => ({ id, label, color })),
  graph: createGraph(),
};
