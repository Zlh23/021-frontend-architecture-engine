const fallbackColor = "#8290a0";
const externalColor = "#a95ab8";
const palette = Array.from({ length: 12 }, (_, index) => `var(--color-distribution-${index + 1})`);
const idPart = value => encodeURIComponent(value);
const nameCollator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });
const sortByName = items => [...items].sort((left, right) => nameCollator.compare(left.name, right.name));

export const algorithmBExampleSearch = Object.freeze({ spacing: 18, seed: 90_210, population: 512, generations: 6, finalists: 8, maxRuntimeMs: 600_000 });

function peerColor(graph, environmentId, external) {
  if (external) return externalColor;
  const index = sortByName(graph.environments).findIndex(item => item.id === environmentId);
  return index < 0 ? fallbackColor : palette[index % palette.length];
}

function environmentGraph(graph, environmentId, measureNodeSize) {
  const environment = graph.environments.find(item => item.id === environmentId);
  if (!environment) return { nodes: [], edges: [] };
  const localDomains = sortByName(graph.domains.filter(domain => domain.environmentId === environmentId));
  const drafts = new Map();
  const edgesBySource = new Map();
  const usedInputs = new Set();
  const addNode = draft => drafts.set(draft.id, draft);
  for (const domain of localDomains) addNode({ id: `domain:${domain.id}`, label: domain.name, color: domain.accent || fallbackColor, containerGroupId: environmentId, outputs: [], inputs: [] });
  const getPeer = (peerId, external) => {
    const id = `${external ? "peer-external-environment" : "peer-environment"}:${peerId}`;
    if (!drafts.has(id)) {
      const peer = external ? graph.externalEnvironments.find(item => item.id === peerId) : graph.environments.find(item => item.id === peerId);
      addNode({ id, label: peer?.name || peerId, color: peerColor(graph, peerId, external), outputs: [], inputs: [] });
    }
    return drafts.get(id);
  };
  const addOutput = (owner, key, label) => {
    const id = `out:${idPart(owner.id)}:${idPart(key)}`;
    if (!owner.outputs.some(port => port.id === id)) owner.outputs.push({ id, label });
    return id;
  };
  const addInput = (owner, key) => {
    const id = `in:${idPart(owner.id)}:${idPart(key)}`;
    if (!usedInputs.has(id)) { usedInputs.add(id); owner.inputs.push(id); }
    return id;
  };
  const addEdge = (sourcePortId, targetPortId, id, label, bidirectional = false) => {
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
  const nodes = [...drafts.values()].map(draft => {
    const size = measureNodeSize(draft.label, draft.outputs.map(port => port.label), draft.inputs.length);
    const groups = [];
    if (draft.outputs.length) groups.push({ id: `outputs:${idPart(draft.id)}`, portIds: draft.outputs.map(port => port.id), portLabels: Object.fromEntries(draft.outputs.map(port => [port.id, port.label])), order: "variable", direction: "output" });
    if (draft.inputs.length) groups.push({ id: `inputs:${idPart(draft.id)}`, portIds: draft.inputs, order: "variable", direction: "input" });
    return { id: draft.id, label: draft.label, color: draft.color, width: size.width, height: size.height, groups, ...(draft.containerGroupId ? { containerGroupId: draft.containerGroupId } : {}) };
  });
  const edges = [...edgesBySource.values()].flatMap(sourceEdges => {
    const uniqueTargets = [...new Map(sourceEdges.map(edge => [edge.targetPortId, edge])).values()];
    if (uniqueTargets.length <= 1) return uniqueTargets;
    const first = uniqueTargets[0];
    return [{ id: `fanout:${first.id}`, ...(first.label ? { label: first.label } : {}), ...(first.bidirectional ? { bidirectional: true } : {}), sourcePortId: first.sourcePortId, targetPortIds: uniqueTargets.map(edge => edge.targetPortId) }];
  });
  return { nodes, edges, containerGroups: [{ id: environmentId, label: environment.name }] };
}

function withoutOptionalPeers(graph, labels, measureNodeSize) {
  const removedNodes = new Set(graph.nodes.filter(node => labels.includes(node.label || "")).map(node => node.id));
  const removedPorts = new Set(graph.nodes.filter(node => removedNodes.has(node.id)).flatMap(node => node.groups.flatMap(group => group.portIds)));
  const orphanedInputs = new Set();
  const edges = [];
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
  const nodes = graph.nodes.filter(node => !removedNodes.has(node.id)).map(node => {
    const groups = node.groups.map(group => ({ ...group, portIds: group.portIds.filter(port => !orphanedInputs.has(port)) })).filter(group => group.portIds.length > 0);
    const outputLabels = groups.filter(group => group.direction === "output").flatMap(group => group.portIds.map(port => group.portLabels?.[port] || port));
    const inputCount = groups.filter(group => group.direction === "input").reduce((count, group) => count + group.portIds.length, 0);
    const size = measureNodeSize(node.label || node.id, outputLabels, inputCount);
    return { ...node, groups, width: size.width, height: size.height };
  });
  return { ...graph, nodes, edges };
}

function moducutBackendFixtureGraph(fixture, measureNodeSize) {
  const localDomains = fixture.domains.map(domain => ({ ...domain, environmentId: fixture.sourceEnvironment.id, accent: domain.color }));
  const peerDomain = { id: "web-frontend", name: "WebFrontend", environmentId: fixture.peerEnvironment.id, accent: fallbackColor };
  const interfaces = fixture.interfaces.map(item => ({ interfaceId: item.id, title: item.title, definitionDomainId: item.provider }));
  const communications = fixture.interfaces.flatMap(item => item.callers.map(callerDomainId => ({
    id: `${item.id}:${callerDomainId}`,
    interfaceId: item.id,
    title: item.title,
    definitionDomainId: item.provider,
    callerDomainId,
  })));
  const graph = {
    environments: [fixture.sourceEnvironment, fixture.peerEnvironment],
    domains: [...localDomains, peerDomain],
    interfaces,
    communications,
    callbackRelations: [],
    externalEnvironments: [],
  };
  return environmentGraph(graph, fixture.sourceEnvironment.id, measureNodeSize);
}

export function buildAlgorithmBExamples(graph, measureNodeSize, moducutFixture, capturedBackend, denseBackend) {
  const backend = environmentGraph(graph, "backend", measureNodeSize);
  const frontend = environmentGraph(graph, "frontend", measureNodeSize);
  const projectExamples = [
    { id: "backend", label: "Backend · 019 历史样例（9 条关系）", graph: backend },
    { id: "backend-core", label: "Backend 核心关系 · 019 Superwork", graph: withoutOptionalPeers(backend, ["GitHub 历史版本服务", "可选 Embedding 服务"], measureNodeSize) },
    { id: "backend-github-only", label: "Backend · 仅 GitHub 服务", graph: withoutOptionalPeers(backend, ["可选 Embedding 服务"], measureNodeSize) },
    { id: "backend-embedding-only", label: "Backend · 仅 Embedding 服务", graph: withoutOptionalPeers(backend, ["GitHub 历史版本服务"], measureNodeSize) },
    { id: "frontend", label: "Frontend · 019 Superwork", graph: frontend },
    { id: "frontend-core", label: "Frontend 核心关系 · 019 Superwork", graph: withoutOptionalPeers(frontend, ["021 FAE"], measureNodeSize) },
  ];
  const moducutBackend = moducutBackendFixtureGraph(moducutFixture, measureNodeSize);
  return [
    { id: "superwork-backend-live", label: "019 Superwork · Backend 实际输入（10 条关系）", graph: capturedBackend },
    ...projectExamples,
    ...(denseBackend ? [{ id: "moducut-windows-backend", label: "024 ModuCut · Windows Backend（7 节点收缩）", graph: denseBackend }] : []),
    { id: "moducut-backend-route-failure", label: "024 ModuCut · Windows Backend 路由复现", graph: moducutBackend },
    ...buildRandomAlgorithmBExamples(measureNodeSize),
  ];
}

function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function buildRandomExample(index, seed, measureNodeSize) {
  const random = seededRandom(seed);
  const integer = (minimum, maximum) => minimum + Math.floor(random() * (maximum - minimum + 1));
  const nodeCount = integer(5, 8);
  const ids = Array.from({ length: nodeCount }, (_, nodeIndex) => `random-${String(index).padStart(2, "0")}-node-${nodeIndex}`);
  const order = [...ids];
  for (let cursor = order.length - 1; cursor > 0; cursor -= 1) {
    const swap = integer(0, cursor);
    [order[cursor], order[swap]] = [order[swap], order[cursor]];
  }

  const links = [];
  const pairs = new Set();
  const addLink = (source, targets = [ids[integer(0, nodeCount - 1)]], fanout = false) => {
    const uniqueTargets = [...new Set(targets)].filter(target => target !== source);
    if (!uniqueTargets.length || uniqueTargets.some(target => pairs.has(`${source}|${target}`))) return false;
    for (const target of uniqueTargets) pairs.add(`${source}|${target}`);
    links.push({ source, targets: uniqueTargets, fanout });
    return true;
  };

  // A randomized spanning path gives every sample a connected backbone.
  for (let position = 0; position < order.length - 1; position += 1) addLink(order[position], [order[position + 1]]);
  const desiredRelationshipCount = integer(nodeCount - 1, nodeCount + 1);
  let attempts = 0;
  while (links.length < desiredRelationshipCount && attempts < nodeCount * nodeCount * 2) {
    attempts += 1;
    const source = ids[integer(0, nodeCount - 1)];
    const target = ids[integer(0, nodeCount - 1)];
    addLink(source, [target]);
  }

  // Some seeds introduce a true one-to-many relation and others introduce a
  // cycle, so the collection does not reduce to differently sized DAG chains.
  if (index % 2 === 0) {
    const link = links[integer(0, links.length - 1)];
    const candidates = ids.filter(id => id !== link.source && !pairs.has(`${link.source}|${id}`));
    if (candidates.length) {
      const target = candidates[integer(0, candidates.length - 1)];
      pairs.add(`${link.source}|${target}`);
      link.targets.push(target);
      link.fanout = true;
    }
  }
  if (index % 3 === 0) {
    if (links.length >= desiredRelationshipCount) {
      const removed = links.pop();
      for (const target of removed.targets) pairs.delete(`${removed.source}|${target}`);
    }
    for (let position = order.length - 1; position > 1; position -= 1) {
      if (addLink(order[position], [order[0]])) break;
    }
  }

  const groups = new Set();
  const shuffledIds = [...ids];
  for (let cursor = shuffledIds.length - 1; cursor > 0; cursor -= 1) {
    const swap = integer(0, cursor);
    [shuffledIds[cursor], shuffledIds[swap]] = [shuffledIds[swap], shuffledIds[cursor]];
  }
  const groupSize = integer(2, Math.max(2, nodeCount - 2));
  for (const nodeId of shuffledIds.slice(0, groupSize)) groups.add(nodeId);

  const outgoing = new Map(ids.map(id => [id, []]));
  const incoming = new Map(ids.map(id => [id, []]));
  const edges = links.map((link, linkIndex) => {
    const sourcePortId = `random-${index}-out-${linkIndex}`;
    outgoing.get(link.source).push({ id: sourcePortId, label: `通道 ${String.fromCharCode(65 + (linkIndex % 26))}` });
    const targetPortIds = link.targets.map((target, targetIndex) => {
      const targetPortId = `random-${index}-in-${linkIndex}-${targetIndex}`;
      incoming.get(target).push(targetPortId);
      return targetPortId;
    });
    return { id: `random-${index}-edge-${linkIndex}`, ...(link.fanout ? { label: "分发" } : {}), sourcePortId, ...(targetPortIds.length > 1 ? { targetPortIds } : { targetPortId: targetPortIds[0] }) };
  });

  const nodeNames = ["Gateway", "Index", "Queue", "Worker", "Store", "Relay", "Parser", "Cache", "Router"];
  const nodes = ids.map((id, nodeIndex) => {
    const outputPorts = outgoing.get(id);
    const inputPorts = incoming.get(id);
    const nodeLabel = `N${nodeIndex} ${nodeNames[(nodeIndex + index) % nodeNames.length]}`;
    const size = measureNodeSize(nodeLabel, outputPorts.map(port => port.label), inputPorts.length);
    const nodeGroups = [];
    if (outputPorts.length) nodeGroups.push({ id: `${id}-outputs`, portIds: outputPorts.map(port => port.id), portLabels: Object.fromEntries(outputPorts.map(port => [port.id, port.label])), order: "variable", direction: "output" });
    if (inputPorts.length) nodeGroups.push({ id: `${id}-inputs`, portIds: inputPorts, order: "variable", direction: "input" });
    return {
      id,
      label: nodeLabel,
      color: palette[(seed + nodeIndex * 7) % palette.length],
      width: size.width,
      height: size.height,
      groups: nodeGroups,
      ...(groups.has(id) ? { containerGroupId: `random-${index}-group` } : {}),
    };
  });
  const graph = {
    nodes,
    edges,
    containerGroups: [{ id: `random-${index}-group`, label: `随机分组 ${index}` }],
  };
  return { id: `random-${String(index).padStart(2, "0")}`, label: `随机样本 ${String(index).padStart(2, "0")} · ${nodes.length} Nodes / ${links.length} 条关系`, graph };
}

export function buildRandomAlgorithmBExamples(measureNodeSize) {
  return Array.from({ length: 6 }, (_, index) => buildRandomExample(index + 1, 0x0210a000 + (index + 1) * 7919, measureNodeSize));
}
