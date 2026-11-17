import assert from "node:assert/strict";
import test from "node:test";
import { countLayeredGraphPortCrossings, countOrthogonalRouteCrossings, optimizeLayeredPortOrder, placeLayeredPortGraph, routeLayeredPortGraph } from "../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/portOrdering.ts";
import { DEFAULT_FREE_PORT_SPACING, freePortNodeOverlaps, layoutFreePortGraph, measureFreePortNodeSize } from "../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/freePortLayout.ts";

const specs = [
  ["snapshot-workspace", "project-data", "workspace"],
  ["context-agent", "project-data", "project-agent"],
  ["roadmap-index", "project-data", "test-index"],
  ["report-workspace", "project-validation", "workspace"],
  ["history-index", "project-validation", "test-index"],
  ["workspace-view", "workspace", "frontend"],
  ["agent-conversation", "project-agent", "frontend"],
  ["agent-run", "project-agent", "test-runner"],
  ["index-selection", "test-index", "test-runner"],
  ["workspace-test-control", "workspace", "test-runner"],
  ["agent-status", "project-agent", "test-runner"],
];
const layers = [["project-data", "project-validation"], ["test-index", "project-agent", "workspace"], ["frontend", "test-runner"]];
const nodes = layers.flatMap((ids, layer) => ids.map(id => ({ id, layer, width: 188, height: 130, groups: [] })));
const incoming = new Map(), outgoing = new Map();
const edges = specs.map(([id, sourceNode, targetNode]) => {
  const sourcePortId = `${id}:out`, targetPortId = `${id}:in`;
  outgoing.set(sourceNode, [...(outgoing.get(sourceNode) ?? []), sourcePortId]);
  incoming.set(targetNode, [...(incoming.get(targetNode) ?? []), targetPortId]);
  return { id, sourcePortId, targetPortId };
});
for (const node of nodes) {
  const inPorts = incoming.get(node.id) ?? [], outPorts = outgoing.get(node.id) ?? [];
  if (inPorts.length) node.groups.push({ id: `${node.id}:in`, portIds: node.id === "test-runner" ? inPorts : [...inPorts].reverse(), order: node.id === "test-runner" ? "fixed" : "variable" });
  if (outPorts.length) node.groups.push({ id: `${node.id}:out`, portIds: node.id === "project-data" ? outPorts : [...outPorts].reverse(), order: node.id === "project-data" ? "fixed" : "variable" });
}
const graph = { layers, nodes, edges };
const input = { layers: layers.map(layer => [...layer]), groups: Object.fromEntries(nodes.flatMap(node => node.groups.map(group => [group.id, [...group.portIds]]))) };

test("multi-layer port-wide sweeps improve the same seven-component topology", () => {
  const optimized = optimizeLayeredPortOrder(graph, 8);
  assert.equal(graph.layers.length, 3);
  assert.equal(graph.nodes.length, 7);
  assert.equal(graph.edges.length, 11);
  assert.ok(nodes.some(node => node.groups.some(group => group.portIds.length > 1)));
  assert.equal(countLayeredGraphPortCrossings(graph, input), 17);
  assert.equal(optimized.crossings, 8);
  assert.ok(optimized.sweepScores.length >= 4);
  assert.ok(optimized.sweepScores.includes(8));
  assert.notDeepEqual(optimized.layers, input.layers, "component order should change in at least one layer");
  assert.ok(nodes.some(node => node.groups.some(group => group.order === "variable"
    && JSON.stringify(optimized.groups[group.id]) !== JSON.stringify(input.groups[group.id]))), "a variable boundary-Port group should reorder");
  assert.deepEqual(optimized.groups["project-data:out"], input.groups["project-data:out"], "fixed Port group order must be preserved");
  assert.deepEqual(optimized.groups["test-runner:in"], input.groups["test-runner:in"], "fixed input Port group order must be preserved");
});

test("fixed-size cards, boundary anchors, complete edge IDs and orthogonal routes agree", () => {
  const optimized = optimizeLayeredPortOrder(graph, 8);
  const actualRouteCrossings = [];
  for (const state of [input, optimized]) {
    const geometry = placeLayeredPortGraph(graph, state, { width: 1120, height: 540, nodeGap: 30, layerGap: 148, portGap: 21, inset: 24 });
    const routes = routeLayeredPortGraph(graph, geometry, 18);
    const ownerOf = portId => nodes.find(node => node.groups.some(group => group.portIds.includes(portId))).id;
    assert.equal(routes.length, edges.length);
    assert.deepEqual(new Set(routes.map(route => route.id)), new Set(edges.map(edge => edge.id)));
    for (const node of nodes) assert.deepEqual([geometry.nodeBounds[node.id].width, geometry.nodeBounds[node.id].height], [188, 130]);
    for (const edge of edges) {
      const route = routes.find(item => item.id === edge.id);
      assert.deepEqual(route.points[0], geometry.ports[edge.sourcePortId]);
      assert.deepEqual(route.points.at(-1), geometry.ports[edge.targetPortId]);
      assert.equal(route.points[0].x, geometry.nodeBounds[ownerOf(edge.sourcePortId)].x + 188);
      assert.equal(route.points.at(-1).x, geometry.nodeBounds[ownerOf(edge.targetPortId)].x);
      for (let index = 1; index < route.points.length; index += 1) {
        const previous = route.points[index - 1], current = route.points[index];
        assert.ok(previous.x === current.x || previous.y === current.y, `edge ${edge.id} must be orthogonal`);
      }
    }
    actualRouteCrossings.push(countOrthogonalRouteCrossings(routes));
  }
  assert.deepEqual(actualRouteCrossings, [21, 12], "the route metric must be measured from rendered orthogonal segments");
});

test("invalid layer gaps and ungrouped boundary Ports are rejected", () => {
  const longEdge = { ...graph, edges: [...edges, { id: "long", sourcePortId: "snapshot-workspace:out", targetPortId: "workspace-view:in" }] };
  assert.throws(() => optimizeLayeredPortOrder(longEdge), /adjacent layers/);
  const missingPort = { ...graph, edges: [...edges, { id: "unknown", sourcePortId: "missing:out", targetPortId: "workspace-view:in" }] };
  assert.throws(() => optimizeLayeredPortOrder(missingPort), /unknown boundary Port/);
});

test("route intersections count T-junctions at bends and merge a short visual jog", () => {
  const routes = [
    { id: "through", points: [{ x: 0, y: 5 }, { x: 10, y: 5 }] },
    { id: "bent", points: [{ x: 5, y: 0 }, { x: 5, y: 5 }, { x: 7, y: 5 }, { x: 7, y: 10 }] },
  ];
  assert.equal(countOrthogonalRouteCrossings(routes), 1, "the two close contacts are one visible route-pair intersection");
  assert.equal(countOrthogonalRouteCrossings([
    { id: "a", points: [{ x: 0, y: 0 }, { x: 5, y: 0 }] },
    { id: "b", points: [{ x: 5, y: 0 }, { x: 5, y: 5 }] },
  ]), 0, "a shared route endpoint is a join rather than a crossing");
});

test("oversized free-position cards report crossings from their emitted routes", () => {
  const ids = ["project-data", "project-validation", "workspace", "project-agent", "test-index", "frontend", "test-runner"];
  const freeNodes = ids.map(id => ({ id, width: 224, height: 154, groups: [] }));
  const byId = new Map(freeNodes.map(node => [node.id, node]));
  const freeEdges = specs.map(([id, source, target]) => ({ id, sourcePortId: `${id}:source`, targetPortId: `${id}:target`, source, target }));
  const incoming = new Map(), outgoing = new Map();
  for (const edge of freeEdges) {
    outgoing.set(edge.source, [...(outgoing.get(edge.source) ?? []), `${edge.id}:source`]);
    incoming.set(edge.target, [...(incoming.get(edge.target) ?? []), `${edge.id}:target`]);
  }
  for (const node of freeNodes) {
    const inPorts = incoming.get(node.id) ?? [], outPorts = outgoing.get(node.id) ?? [];
    if (inPorts.length) byId.get(node.id).groups.push({ id: `${node.id}:in`, portIds: [...inPorts].reverse(), order: "variable" });
    if (outPorts.length) byId.get(node.id).groups.push({ id: `${node.id}:out`, portIds: outPorts, order: "variable" });
  }
  const graph = { nodes: freeNodes, edges: freeEdges.map(({ id, sourcePortId, targetPortId }) => ({ id, sourcePortId, targetPortId })) };
  const result = layoutFreePortGraph(graph, { width: 1120, height: 660 });
  assert.equal(result.initial.crossings, countOrthogonalRouteCrossings(result.initial.routes));
  assert.equal(result.optimized.crossings, countOrthogonalRouteCrossings(result.optimized.routes));
  assert.ok(result.optimized.crossings < result.initial.crossings);
  assert.equal(freePortNodeOverlaps(graph, result.optimized), 0);
  assert.equal(result.optimized.routes.length, graph.edges.length);
});

test("free-position routes keep Ports on node boundaries and never cross node interiors", () => {
  const ids = ["project-data", "project-validation", "workspace", "project-agent", "test-index", "frontend", "test-runner"];
  const labels = { "project-data": "Project Data", "project-validation": "Validation", workspace: "Workspace", "project-agent": "Project Agent", "test-index": "Test Index", frontend: "Frontend", "test-runner": "Test Runner" };
  const edgeLabels = { "snapshot-workspace": "Snapshot", "context-agent": "Task", "roadmap-index": "Roadmap", "report-workspace": "Report", "history-index": "History", "workspace-view": "Workspace", "agent-conversation": "Conversation", "agent-run": "Run", "index-selection": "Select", "workspace-test-control": "Control", "agent-status": "Agent" };
  const freeNodes = ids.map(id => ({ id, width: 0, height: 0, groups: [] }));
  const byId = new Map(freeNodes.map(node => [node.id, node]));
  const freeEdges = specs.map(([id, source, target]) => ({ id, sourcePortId: `${id}:source`, targetPortId: `${id}:target`, source, target }));
  const incoming = new Map(), outgoing = new Map();
  for (const edge of freeEdges) {
    outgoing.set(edge.source, [...(outgoing.get(edge.source) ?? []), `${edge.id}:source`]);
    incoming.set(edge.target, [...(incoming.get(edge.target) ?? []), `${edge.id}:target`]);
  }
  for (const node of freeNodes) {
    const inPorts = incoming.get(node.id) ?? [], outPorts = outgoing.get(node.id) ?? [];
    if (inPorts.length) byId.get(node.id).groups.push({ id: `${node.id}:incoming-group`, portIds: [...inPorts].reverse(), order: "variable", direction: "input" });
    if (outPorts.length) byId.get(node.id).groups.push({ id: `${node.id}:outgoing-group`, portIds: outPorts, order: "variable", direction: "output" });
  }
  for (const edge of freeEdges) labels[edge.sourcePortId] = edgeLabels[edge.id];
  for (const edge of freeEdges) labels[edge.targetPortId] = edgeLabels[edge.id];
  for (const node of freeNodes) {
    const outPorts = node.groups.find(group => group.direction === "output")?.portIds ?? [];
    const size = measureFreePortNodeSize(labels[node.id], outPorts.map(portId => labels[portId]), incoming.get(node.id)?.length ?? 0, DEFAULT_FREE_PORT_SPACING);
    node.width = size.width;
    node.height = size.height;
  }
  const graph = { nodes: freeNodes, edges: freeEdges.map(({ id, sourcePortId, targetPortId }) => ({ id, sourcePortId, targetPortId })) };
  const layouts = layoutFreePortGraph(graph, { width: 1120, height: 660 });
  const layout = layouts.optimized;
  assert.equal(layouts.initial.crossings, countOrthogonalRouteCrossings(layouts.initial.routes), "initial score must agree with the independent route geometry counter");
  assert.equal(layout.crossings, countOrthogonalRouteCrossings(layout.routes), "optimized score must agree with the independent route geometry counter");
  assert.equal(layout.crossings, 0, "the current Playground graph dimensions and explicit Port directions must retain its zero-crossing result");
  assert.equal(layout.improvingNodeSwaps, 0, "no valid pairwise node-position swap may improve the final lexicographic objective");
  assert.equal(layout.improvingPortReorders, 0, "no arbitrary in-group Port reordering may improve the final lexicographic objective");
  assert.ok(freeNodes.flatMap(node => node.groups).some(group => group.order === "variable"
    && JSON.stringify(group.portIds) !== JSON.stringify(layout.portOrders[group.id])), "the route-scored search must reorder at least one variable Port group");
  assert.equal(freePortNodeOverlaps(graph, layout), 0);
  assert.equal(layout.routes.length, graph.edges.length);
  const ownerOf = portId => freeNodes.find(node => node.groups.some(group => group.portIds.includes(portId))).id;
  for (const edge of graph.edges) {
    const route = layout.routes.find(item => item.id === edge.id);
    assert.deepEqual(route.points[0], layout.ports[edge.sourcePortId]);
    assert.deepEqual(route.points.at(-1), layout.ports[edge.targetPortId]);
    for (const portId of [edge.sourcePortId, edge.targetPortId]) {
      const point = layout.ports[portId], box = layout.bounds[ownerOf(portId)];
      assert.ok(Math.abs(point.x - box.x) < 0.01 || Math.abs(point.x - box.x - box.width) < 0.01
        || Math.abs(point.y - box.y) < 0.01 || Math.abs(point.y - box.y - box.height) < 0.01, `${portId} must sit on its owner node boundary`);
    }
    for (let index = 1; index < route.points.length; index += 1) {
      const a = route.points[index - 1], b = route.points[index];
      assert.ok(Math.abs(a.x - b.x) < 0.01 || Math.abs(a.y - b.y) < 0.01, `${edge.id} must remain orthogonal`);
      for (const box of Object.values(layout.bounds)) {
        const crosses = Math.abs(a.y - b.y) < 0.01
          ? a.y > box.y + 0.5 && a.y < box.y + box.height - 0.5 && Math.max(Math.min(a.x, b.x), box.x + 0.5) < Math.min(Math.max(a.x, b.x), box.x + box.width - 0.5)
          : Math.abs(a.x - b.x) < 0.01 && a.x > box.x + 0.5 && a.x < box.x + box.width - 0.5 && Math.max(Math.min(a.y, b.y), box.y + 0.5) < Math.min(Math.max(a.y, b.y), box.y + box.height - 0.5);
        assert.equal(crosses, false, `${edge.id} must not pass through a node interior`);
      }
    }
  }
});
