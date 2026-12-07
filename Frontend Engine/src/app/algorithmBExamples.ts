import fixture from "../../Test/fixtures/project-graph-019.json";
import { measureFreePortNodeSize, type FreePortGraph, type FreePortPortEdge } from "@021/frontend-engine-ui";

type EnvironmentId = "frontend" | "backend";
type ExampleId = EnvironmentId | "backend-core" | "frontend-core";
type ProjectGraph = Omit<typeof fixture, "callbackRelations"> & { callbackRelations: Array<{ id: string; domainIds: [string, string]; callbacks: string[] }> };
type AlgorithmBExample = { id: ExampleId; label: string; graph: FreePortGraph };

const fallbackColor = "#8290a0";
const externalColor = "#a95ab8";
// These fixture graphs render outside the workspace theme that defines
// --color-distribution-*; keep peer Environment strokes valid in this page.
const palette = ["#79a8f5", "#55c6b2", "#e79a55", "#df718b", "#a888eb", "#61bad7", "#d1bd5e", "#82c96d", "#dc83c4", "#7e9ce8", "#d28c64", "#67b8a0"];
const idPart = (value: string) => encodeURIComponent(value);
const nameCollator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });
const sortByName = <T extends { name: string }>(items: T[]) => [...items].sort((left, right) => nameCollator.compare(left.name, right.name));

function peerColor(graph: ProjectGraph, environmentId: string, external: boolean): string {
  if (external) return externalColor;
  const index = sortByName(graph.environments).findIndex(item => item.id === environmentId);
  return index < 0 ? fallbackColor : palette[index % palette.length];
}

/** Mirrors 019's environment graph adapter over a current, read-only project graph snapshot. */
function environmentGraph(graph: ProjectGraph, environmentId: EnvironmentId): FreePortGraph {
  const environment = graph.environments.find(item => item.id === environmentId);
  if (!environment) return { nodes: [], edges: [] };
  type NodeDraft = { id: string; label: string; color: string; containerGroupId?: string; outputs: Array<{ id: string; label: string }>; inputs: string[] };
  const localDomains = sortByName(graph.domains.filter(domain => domain.environmentId === environmentId));
  const drafts = new Map<string, NodeDraft>();
  const edgesBySource = new Map<string, FreePortPortEdge[]>();
  const usedInputs = new Set<string>();
  const addNode = (draft: NodeDraft) => { drafts.set(draft.id, draft); };
  for (const domain of localDomains) addNode({ id: `domain:${domain.id}`, label: domain.name, color: domain.accent || fallbackColor, containerGroupId: environmentId, outputs: [], inputs: [] });
  const getPeer = (peerId: string, external: boolean) => {
    const id = `${external ? "peer-external-environment" : "peer-environment"}:${peerId}`;
    if (!drafts.has(id)) {
      const peer = external ? graph.externalEnvironments.find(item => item.id === peerId) : graph.environments.find(item => item.id === peerId);
      addNode({ id, label: peer?.name || peerId, color: peerColor(graph, peerId, external), outputs: [], inputs: [] });
    }
    return drafts.get(id)!;
  };
  const addOutput = (owner: NodeDraft, key: string, label: string) => {
    const id = `out:${idPart(owner.id)}:${idPart(key)}`;
    if (!owner.outputs.some(port => port.id === id)) owner.outputs.push({ id, label });
    return id;
  };
  const addInput = (owner: NodeDraft, key: string) => {
    const id = `in:${idPart(owner.id)}:${idPart(key)}`;
    if (!usedInputs.has(id)) { usedInputs.add(id); owner.inputs.push(id); }
    return id;
  };
  const addEdge = (sourcePortId: string, targetPortId: string, id: string, label?: string, bidirectional = false) => {
    const edges = edgesBySource.get(sourcePortId) || [];
    edges.push({ id, ...(label ? { label } : {}), ...(bidirectional ? { bidirectional: true } : {}), sourcePortId, targetPortId });
    edgesBySource.set(sourcePortId, edges);
  };
  for (const iface of graph.interfaces) {
    const owner = iface.definitionDomainId ? drafts.get(`domain:${iface.definitionDomainId}`) : undefined;
    if (!owner) continue;
    const externallyOwned = graph.communications.some(call => call.interfaceId === iface.interfaceId && call.interfaceOwnerExternalEnvironmentId);
    if (!externallyOwned) addOutput(owner, `interface:${iface.interfaceId}`, iface.title);
  }
  for (const call of graph.communications) {
    const caller = call.callerDomainId ? graph.domains.find(domain => domain.id === call.callerDomainId) : undefined;
    const definition = call.definitionDomainId ? graph.domains.find(domain => domain.id === call.definitionDomainId) : undefined;
    const localCaller = caller?.environmentId === environmentId ? drafts.get(`domain:${caller.id}`) : undefined;
    const localDefinition = definition?.environmentId === environmentId ? drafts.get(`domain:${definition.id}`) : undefined;
    if (call.interfaceOwnerExternalEnvironmentId) {
      if (!localCaller) continue;
      const peer = getPeer(call.interfaceOwnerExternalEnvironmentId, true);
      const externalInterface = graph.externalEnvironments.find(item => item.id === call.interfaceOwnerExternalEnvironmentId)?.interfaces.find(item => item.id === call.interfaceId);
      addEdge(addOutput(peer, `provided:${call.interfaceId}`, externalInterface?.title || call.title), addInput(localCaller, `call:${call.id}`), `external-call:${call.id}`, call.title, Boolean(call.bidirectional));
      continue;
    }
    if (!definition || !call.definitionDomainId) continue;
    if (localDefinition) {
      if (!caller && call.callerExternalEnvironmentId) {
        const peer = getPeer(call.callerExternalEnvironmentId, true);
        addEdge(addOutput(localDefinition, `interface:${call.interfaceId}`, call.title), addInput(peer, `boundary:${call.interfaceId}`), `boundary-call:${call.id}`, call.title);
      } else if (caller && caller.id !== definition.id) {
        const target = localCaller || getPeer(caller.environmentId, false);
        addEdge(addOutput(localDefinition, `interface:${call.interfaceId}`, call.title), addInput(target, localCaller ? `call:${call.id}` : `boundary:${call.interfaceId}`), `domain-call:${call.id}`, call.title, Boolean(call.bidirectional));
      }
      continue;
    }
    if (localCaller && caller && caller.id !== definition.id) {
      const peer = getPeer(definition.environmentId, false);
      addEdge(addOutput(peer, `provided:${call.interfaceId}`, call.title), addInput(localCaller, `call:${call.id}`), `boundary-call:${call.id}`, call.title, Boolean(call.bidirectional));
    }
  }
  for (const relation of graph.callbackRelations || []) {
    const [fromId, toId] = relation.domainIds;
    const from = drafts.get(`domain:${fromId}`), to = drafts.get(`domain:${toId}`);
    if (!from || !to || fromId === toId) continue;
    const label = relation.callbacks.length ? relation.callbacks.join("、") : "回调";
    addEdge(addOutput(from, `callback:${relation.id}`, label), addInput(to, `callback:${relation.id}`), `callback:${relation.id}`, label, true);
  }
  const nodes: FreePortGraph["nodes"] = [...drafts.values()].map(draft => {
    const size = measureFreePortNodeSize(draft.label, draft.outputs.map(port => port.label), draft.inputs.length);
    const groups = [];
    if (draft.outputs.length) groups.push({ id: `outputs:${idPart(draft.id)}`, portIds: draft.outputs.map(port => port.id), portLabels: Object.fromEntries(draft.outputs.map(port => [port.id, port.label])), order: "variable" as const, direction: "output" as const });
    if (draft.inputs.length) groups.push({ id: `inputs:${idPart(draft.id)}`, portIds: draft.inputs, order: "variable" as const, direction: "input" as const });
    return { id: draft.id, label: draft.label, color: draft.color, width: size.width, height: size.height, groups, ...(draft.containerGroupId ? { containerGroupId: draft.containerGroupId } : {}) };
  });
  const edges = [...edgesBySource.values()].flatMap(sourceEdges => {
    const uniqueTargets = [...new Map(sourceEdges.map(edge => [edge.targetPortId!, edge])).values()];
    if (uniqueTargets.length <= 1) return uniqueTargets;
    const first = uniqueTargets[0];
    return [{ id: `fanout:${first.id}`, ...(first.label ? { label: first.label } : {}), ...(first.bidirectional ? { bidirectional: true } : {}), sourcePortId: first.sourcePortId, targetPortIds: uniqueTargets.map(edge => edge.targetPortId!) }];
  });
  return { nodes, edges, containerGroups: [{ id: environmentId, label: environment.name }] };
}

function withoutOptionalPeers(graph: FreePortGraph, labels: string[]): FreePortGraph {
  const removedNodes = new Set(graph.nodes.filter(node => labels.includes(node.label || "")).map(node => node.id));
  const removedPorts = new Set(graph.nodes.filter(node => removedNodes.has(node.id)).flatMap(node => node.groups.flatMap(group => group.portIds)));
  const orphanedInputs = new Set<string>();
  const edges: FreePortPortEdge[] = [];
  for (const edge of graph.edges) {
    if (!("sourcePortId" in edge)) continue;
    const targets = edge.targetPortIds || (edge.targetPortId ? [edge.targetPortId] : []);
    if (removedPorts.has(edge.sourcePortId)) {
      for (const target of targets) if (!removedPorts.has(target)) orphanedInputs.add(target);
      continue;
    }
    const remainingTargets = targets.filter(target => !removedPorts.has(target));
    for (const target of targets) if (!remainingTargets.includes(target)) orphanedInputs.add(target);
    if (!remainingTargets.length) continue;
    const { targetPortId: _targetPortId, targetPortIds: _targetPortIds, ...base } = edge;
    edges.push(remainingTargets.length > 1 ? { ...base, targetPortIds: remainingTargets } : { ...base, targetPortId: remainingTargets[0] });
  }
  // Removing an optional peer also removes the call-side input anchors that
  // existed only to connect to that peer. Keeping those anchors made the core
  // example show input arrows with no relationship line.
  const nodes = graph.nodes.filter(node => !removedNodes.has(node.id)).map(node => {
    const groups = node.groups.map(group => ({
      ...group,
      portIds: group.portIds.filter(port => !orphanedInputs.has(port)),
    })).filter(group => group.portIds.length > 0);
    const outputLabels = groups.filter(group => group.direction === "output")
      .flatMap(group => group.portIds.map(port => group.portLabels?.[port] || port));
    const inputCount = groups.filter(group => group.direction === "input")
      .reduce((count, group) => count + group.portIds.length, 0);
    const size = measureFreePortNodeSize(node.label || node.id, outputLabels, inputCount);
    return { ...node, groups, width: size.width, height: size.height };
  });
  return { ...graph, nodes, edges };
}

export const algorithmBExamples: AlgorithmBExample[] = [
  { id: "backend", label: "Backend · 019 Superwork", graph: environmentGraph(fixture, "backend") },
  { id: "backend-core", label: "Backend 核心关系 · 019 Superwork", graph: withoutOptionalPeers(environmentGraph(fixture, "backend"), ["GitHub 历史版本服务", "可选 Embedding 服务"]) },
  { id: "frontend", label: "Frontend · 019 Superwork", graph: environmentGraph(fixture, "frontend") },
  { id: "frontend-core", label: "Frontend 核心关系 · 019 Superwork", graph: withoutOptionalPeers(environmentGraph(fixture, "frontend"), ["021 FAE"]) },
];
