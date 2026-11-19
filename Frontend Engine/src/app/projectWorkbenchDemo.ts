import { measureFreePortNodeSize, type FreePortGraph } from "../ArchitectureEngine/packages/frontend-engine-ui/src/graph/freePortLayout.ts";

type ProjectWorkbenchDemo = {
  id: string;
  title: string;
  topology: string;
  nodes: Array<{ id: string; label: string; color: string }>;
  graph: FreePortGraph;
};

const nodeSpecs = [
  { id: "project-data", label: "Project Data", color: "#8dd3c7", declaredPorts: [{ id: "project-data:unconnected-api", label: "Unconnected API" }] },
  { id: "project-validation", label: "Validation", color: "#fb8072" },
  { id: "workspace", label: "Workspace", color: "#ffffb3" },
  { id: "project-agent", label: "Project Agent", color: "#bc80bd" },
  { id: "test-index", label: "Test Index", color: "#80b1d3" },
  { id: "frontend", label: "Frontend", color: "#bebada" },
  { id: "test-runner", label: "Test Runner", color: "#fdb462" },
];

const edgeSpecs = [
  ["snapshot-workspace", "project-data", "workspace", "Snapshot"],
  ["context-agent", "project-data", "project-agent", "Task"],
  ["roadmap-index", "project-data", "test-index", "Roadmap"],
  ["report-workspace", "project-validation", "workspace", "Report"],
  ["history-index", "project-validation", "test-index", "History"],
  ["workspace-view", "workspace", "frontend", "Workspace"],
  ["agent-conversation", "project-agent", "frontend", "Conversation"],
  ["agent-run", "project-agent", "test-runner", "Run"],
  ["index-selection", "test-index", "test-runner", "Select"],
  ["workspace-test-control", "workspace", "test-runner", "Control"],
  ["agent-status", "project-agent", "test-runner", "Agent"],
] as const;

function createGraph(): FreePortGraph {
  const labels: Record<string, string> = Object.fromEntries(nodeSpecs.map(node => [node.id, node.label]));
  for (const node of nodeSpecs) for (const port of node.declaredPorts ?? []) labels[port.id] = port.label;
  const incoming = new Map<string, string[]>(), outgoing = new Map<string, string[]>();
  const edges = edgeSpecs.map(([id, source, target, label]) => {
    const sourcePortId = `${id}:source-port`, targetPortId = `${id}:${target}:target-port`;
    labels[sourcePortId] = label;
    labels[targetPortId] = `${nodeSpecs.find(node => node.id === target)!.label} Interface`;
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
  title: "Project workbench",
  topology: "Shared data, agent, workspace, and test services",
  nodes: nodeSpecs.map(({ id, label, color }) => ({ id, label, color })),
  graph: createGraph(),
};
