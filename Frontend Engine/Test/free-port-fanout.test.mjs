import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { registerHooks } from "node:module";
import ts from "typescript";

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith(".ts")) return nextLoad(url, context);
    const source = readFileSync(fileURLToPath(url), "utf8");
    return {
      format: "module",
      shortCircuit: true,
      source: ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText,
    };
  },
});

const { countFreePortTreeBends, DEFAULT_FREE_PORT_SPACING, deriveFreePortJunctions, freePortFanoutSingletonPartitions, freePortNodeOverlaps, freePortRouteSpacingPreference, isBetterFreePortFanoutScore, layoutFreePortGraph, measureFreePortNodeSize, resolveFreePortGraph } = await import("../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/freePortLayout.ts");
const { countOrthogonalRouteCrossings } = await import("../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/portOrdering.ts");
const { projectWorkbenchDemo } = await import("../src/app/projectWorkbenchDemo.ts");

const fanoutGraph = {
  nodes: [
    { id: "publisher", width: 136, height: 54, groups: [{ id: "publisher-out", portIds: ["events-out"], portLabels: { "events-out": "Events" }, order: "fixed", direction: "output" }] },
    { id: "email", width: 136, height: 54, containerGroupId: "event-env", groups: [{ id: "email-in", portIds: ["email-events"], order: "fixed", direction: "input" }] },
    { id: "push", width: 136, height: 54, containerGroupId: "event-env", groups: [{ id: "push-in", portIds: ["push-events"], order: "fixed", direction: "input" }] },
    { id: "audit", width: 136, height: 54, containerGroupId: "event-env", groups: [
      { id: "audit-in", portIds: ["audit-events"], order: "fixed", direction: "input" },
      { id: "audit-out", portIds: ["audit-view"], order: "fixed", direction: "output" },
    ] },
    { id: "view", width: 136, height: 54, groups: [{ id: "view-in", portIds: ["view-audit"], order: "fixed", direction: "input" }] },
  ],
  containerGroups: [{ id: "event-env", label: "Event Environment" }],
  edges: [
    { id: "publish-events", label: "Events", sourcePortId: "events-out", targetPortIds: ["email-events", "push-events", "audit-events"] },
    { id: "audit-view", sourcePortId: "audit-view", targetPortId: "view-audit" },
  ],
};

function makeDemoGraph(nodes, edgeSpecs, containerGroups = []) {
  const incoming = new Map(), outgoing = new Map();
  const edges = edgeSpecs.map(([id, source, targets]) => {
    const sourcePortId = `${id}:source-port`;
    const targetPortIds = targets.map(target => `${id}:${target}:target-port`);
    outgoing.set(source, [...(outgoing.get(source) ?? []), sourcePortId]);
    targets.forEach((target, index) => incoming.set(target, [...(incoming.get(target) ?? []), targetPortIds[index]]));
    return { id, sourcePortId, ...(targetPortIds.length === 1 ? { targetPortId: targetPortIds[0] } : { targetPortIds }) };
  });
  const graphNodes = nodes.map(({ id, label, containerGroupId }) => {
    const inputPorts = incoming.get(id) ?? [], outputPorts = outgoing.get(id) ?? [];
    const size = measureFreePortNodeSize(label, outputPorts.map(() => "Events"), inputPorts.length);
    return {
      id, label, ...size, containerGroupId,
      groups: [
        ...(inputPorts.length ? [{ id: `${id}:inputs`, portIds: [...inputPorts].reverse(), order: "variable", direction: "input" }] : []),
        ...(outputPorts.length ? [{ id: `${id}:outputs`, portIds: outputPorts, order: "variable", direction: "output" }] : []),
      ],
    };
  });
  return { nodes: graphNodes, edges, ...(containerGroups.length ? { containerGroups } : {}) };
}

const projectWorkbenchGraph = projectWorkbenchDemo.graph;

test("Node-edge anchor groups reserve enough node space for route-lane spacing", () => {
  const graph = {
    nodes: [
      { id: "source", width: 80, height: 48, groups: [] },
      { id: "target-a", width: 80, height: 48, groups: [] },
      { id: "target-b", width: 80, height: 48, groups: [] },
      { id: "target-c", width: 80, height: 48, groups: [] },
    ],
    edges: [
      { id: "edge-a", sourceNodeId: "source", targetNodeId: "target-a" },
      { id: "edge-b", sourceNodeId: "source", targetNodeId: "target-b" },
      { id: "edge-c", sourceNodeId: "source", targetNodeId: "target-c" },
    ],
  };
  const resolved = resolveFreePortGraph(graph);
  const source = resolved.nodes.find(node => node.id === "source");
  const anchorCount = source.groups.filter(group => group.id.startsWith("__node-edge-anchor__:")).reduce((sum, group) => sum + group.portIds.length, 0);
  const requiredAnchorExtent = (anchorCount + 1) * DEFAULT_FREE_PORT_SPACING;

  assert.equal(anchorCount, 3);
  assert.ok(source.height >= requiredAnchorExtent);
  assert.ok(source.width >= requiredAnchorExtent);
});

const eventDistributionGraph = makeDemoGraph([
  { id: "publisher", label: "Publisher" }, { id: "event-bus", label: "Event Bus", containerGroupId: "event-environment" },
  { id: "email-worker", label: "Email Worker", containerGroupId: "event-environment" }, { id: "push-worker", label: "Push Worker", containerGroupId: "event-environment" },
  { id: "audit-log", label: "Audit Log", containerGroupId: "event-environment" }, { id: "activity-view", label: "Activity View" },
], [
  ["broadcast-event", "publisher", ["event-bus", "email-worker", "push-worker"]], ["write-audit", "event-bus", ["audit-log"]],
  ["email-activity", "email-worker", ["activity-view"]], ["push-activity", "push-worker", ["activity-view"]],
  ["audit-activity", "audit-log", ["activity-view"]],
], [{ id: "event-environment", label: "Event Environment" }]);

test("FreePort fanout exposes both real split points while keeping one logical route and exact targets", () => {
  const graph = structuredClone(fanoutGraph);
  const layout = layoutFreePortGraph(graph, { width: 980, height: 600 }).optimized;
  const fanout = layout.routes.find(route => route.id === "publish-events");

  assert.ok(fanout);
  assert.deepEqual(layout.routes.map(route => route.id).sort(), ["audit-view", "publish-events"]);
  assert.ok(fanout.sections.filter(section => section.role === "trunk").length >= 1);
  assert.equal(fanout.sections.filter(section => section.role === "branch").length, 3);
  assert.equal(fanout.junctions.length, 2);
  assert.deepEqual(fanout.junctions, deriveFreePortJunctions(fanout.sections));
  assert.deepEqual(fanout.sections.filter(section => section.role === "branch").map(section => section.targetPortId).sort(), ["audit-events", "email-events", "push-events"]);
  assert.deepEqual(fanout.sections.find(section => section.role === "trunk").points[0], layout.ports["events-out"]);
  for (const section of fanout.sections.filter(section => section.role === "branch")) {
    assert.deepEqual(section.points.at(-1), layout.ports[section.targetPortId]);
  }
  const clearance = 18;
  for (const section of fanout.sections) for (let segmentIndex = 1; segmentIndex < section.points.length; segmentIndex += 1) {
    const a = section.points[segmentIndex - 1], b = section.points[segmentIndex];
    for (const [nodeId, box] of Object.entries(layout.bounds)) {
      if (section.id.endsWith(":trunk") && segmentIndex === 1 && nodeId === "publisher") continue;
      if (section.role === "branch" && segmentIndex === section.points.length - 1
        && fanoutGraph.nodes.find(node => node.groups.some(group => group.portIds.includes(section.targetPortId)))?.id === nodeId) continue;
      const left = box.x - clearance, right = box.x + box.width + clearance;
      const top = box.y - clearance, bottom = box.y + box.height + clearance;
      const blocked = Math.abs(a.y - b.y) < 0.01
        ? a.y > top && a.y < bottom && Math.max(Math.min(a.x, b.x), left) < Math.min(Math.max(a.x, b.x), right) - 0.01
        : a.x > left && a.x < right && Math.max(Math.min(a.y, b.y), top) < Math.min(Math.max(a.y, b.y), bottom) - 0.01;
      assert.equal(blocked, false, `${section.id} violates node clearance around ${nodeId}`);
    }
  }
  assert.equal(layout.crossings, 0, "the bounded fixture keeps fanout and ordinary relationships free of crossings");
  assert.ok(Number.isFinite(layout.crossings));
  assert.equal(layout.routes.filter(route => route.id === "publish-events").length, 1, "the fanout label and logical relationship are represented once");
});

test("three branches leaving one geometric point produce exactly one junction marker", () => {
  const point = { x: 20, y: 30 };
  const sections = [
    { id: "trunk", role: "trunk", points: [{ x: 0, y: 30 }, point] },
    { id: "branch-a", role: "branch", points: [point, { x: 40, y: 30 }] },
    { id: "branch-b", role: "branch", points: [point, { x: 20, y: 10 }] },
    { id: "branch-c", role: "branch", points: [point, { x: 20, y: 50 }] },
  ];
  assert.deepEqual(deriveFreePortJunctions(sections), [point]);
});

test("fanout scoring prefers fewer turns over shorter geometry and zero crossings first", () => {
  const longerFewerTurns = { crossings: 0, bends: 2, topology: 1, spacingPreference: 140, length: 400 };
  const shorterMoreTurns = { crossings: 0, bends: 3, topology: 0, spacingPreference: 0, length: 20 };
  assert.equal(isBetterFreePortFanoutScore(longerFewerTurns, shorterMoreTurns), true);
  assert.equal(isBetterFreePortFanoutScore({ ...longerFewerTurns, crossings: 1 }, shorterMoreTurns), false,
    "a crossing cannot be traded for fewer bends");
  assert.equal(isBetterFreePortFanoutScore(
    { crossings: 1, bends: 8, topology: 1, spacingPreference: 100 },
    { crossings: 2, bends: 1, topology: 0, spacingPreference: 0 },
  ), true, "when zero crossings are unavailable, a one-crossing fallback beats two crossings");
  const groupingOne = { crossings: 0, bends: 5, topology: 1 };
  const groupingTwo = { crossings: 0, bends: 3, topology: 2 };
  assert.equal(isBetterFreePortFanoutScore(groupingTwo, groupingOne), true,
    "a different singleton partition can win when its complete tree has fewer turns");
  assert.equal(isBetterFreePortFanoutScore(
    { crossings: 0, bends: 2, topology: 1, spacingPreference: 30 },
    { crossings: 0, bends: 2, topology: 0, spacingPreference: 0 },
  ), false, "topology readability precedes route clearance preference");
});

test("three-target fanout evaluates each singleton partition", () => {
  assert.deepEqual(freePortFanoutSingletonPartitions(3), [
    { singleton: 0, pair: [1, 2] },
    { singleton: 1, pair: [0, 2] },
    { singleton: 2, pair: [0, 1] },
  ]);
  assert.deepEqual(freePortFanoutSingletonPartitions(4), [], "the bounded tree search is intentionally limited to three targets");
});

test("route spacing preference is soft and measured without rejecting routes", () => {
  const closeParallel = { id: "parallel", points: [{ x: 0, y: 0 }, { x: 40, y: 0 }] };
  const nearbyParallel = { id: "nearby", points: [{ x: 0, y: 10 }, { x: 40, y: 10 }] };
  const crossing = { id: "crossing", points: [{ x: 20, y: -20 }, { x: 20, y: 20 }] };
  assert.ok(freePortRouteSpacingPreference(closeParallel, [nearbyParallel], 18) > 0);
  assert.equal(freePortRouteSpacingPreference(closeParallel, [crossing], 18), 0,
    "crossings are handled by the higher priority crossing objective");
});

test("GraphExamples Project workbench is zero-crossing at its 720x360 canvas", () => {
  assert.equal(projectWorkbenchDemo.id, "project-workbench");
  assert.equal(projectWorkbenchGraph.nodes.length, 7);
  assert.equal(projectWorkbenchGraph.edges.length, 11);
  const declaredPort = projectWorkbenchGraph.nodes.find(node => node.id === "project-data")?.groups
    .flatMap(group => group.portIds.map(portId => ({ group, portId })))
    .find(({ portId }) => portId === "project-data:unconnected-api");
  assert.ok(declaredPort, "the Project Data Unconnected API Port remains part of the page graph");
  assert.equal(declaredPort.group.portLabels[declaredPort.portId], "Unconnected API");
  assert.equal(declaredPort.group.order, "fixed");
  assert.equal(declaredPort.group.direction, undefined, "the unconnected declaration is not assigned a connected-edge role");

  const project = layoutFreePortGraph(structuredClone(projectWorkbenchGraph), { width: 720, height: 360 }).optimized;
  assert.equal(project.routes.length, projectWorkbenchGraph.edges.length);
  assert.equal(project.crossings, 0);
  assert.equal(countOrthogonalRouteCrossings(project.routes), project.crossings,
    "the independent orthogonal route counter agrees with the layout scorer");
  assert.equal(freePortNodeOverlaps(projectWorkbenchGraph, project), 0, "node cards remain separated");
  for (let left = 0; left < projectWorkbenchGraph.nodes.length; left += 1) for (let right = left + 1; right < projectWorkbenchGraph.nodes.length; right += 1) {
    const first = project.bounds[projectWorkbenchGraph.nodes[left].id], second = project.bounds[projectWorkbenchGraph.nodes[right].id];
    const gapX = Math.max(0, first.x - second.x - second.width, second.x - first.x - first.width);
    const gapY = Math.max(0, first.y - second.y - second.height, second.y - first.y - first.height);
    assert.ok(gapX >= 18 || gapY >= 18, "node cards preserve the 18px clearance");
  }
  const ownerOfPort = portId => projectWorkbenchGraph.nodes.find(node => node.groups.some(group => group.portIds.includes(portId))).id;
  for (const edge of projectWorkbenchGraph.edges) {
    const route = project.routes.find(candidate => candidate.id === edge.id);
    const source = project.ports[edge.sourcePortId], target = project.ports[edge.targetPortId];
    assert.deepEqual(route.points[0], source);
    assert.deepEqual(route.points.at(-1), target);
    const sourceSide = project.portSides[edge.sourcePortId];
    const targetSide = project.portSides[edge.targetPortId];
    const first = route.points[1], beforeTarget = route.points.at(-2);
    assert.ok(sourceSide === "east" ? first.x >= source.x : sourceSide === "west" ? first.x <= source.x
      : sourceSide === "north" ? first.y <= source.y : first.y >= source.y, `${edge.id} leaves its source Port legally`);
    assert.ok(targetSide === "east" ? beforeTarget.x >= target.x : targetSide === "west" ? beforeTarget.x <= target.x
      : targetSide === "north" ? beforeTarget.y <= target.y : beforeTarget.y >= target.y, `${edge.id} enters its target Port legally`);
    for (let segmentIndex = 1; segmentIndex < route.points.length; segmentIndex += 1) {
      const from = route.points[segmentIndex - 1], to = route.points[segmentIndex];
      for (const node of projectWorkbenchGraph.nodes) {
        const terminal = (segmentIndex === 1 && node.id === ownerOfPort(edge.sourcePortId))
          || (segmentIndex === route.points.length - 1 && node.id === ownerOfPort(edge.targetPortId));
        if (terminal) continue;
        const bounds = project.bounds[node.id];
        const left = bounds.x - 18, right = bounds.x + bounds.width + 18;
        const top = bounds.y - 18, bottom = bounds.y + bounds.height + 18;
        const blocked = Math.abs(from.y - to.y) < 0.01
          ? from.y > top && from.y < bottom && Math.max(Math.min(from.x, to.x), left) < Math.min(Math.max(from.x, to.x), right) - 0.01
          : from.x > left && from.x < right && Math.max(Math.min(from.y, to.y), top) < Math.min(Math.max(from.y, to.y), bottom) - 0.01;
        assert.equal(blocked, false, `${edge.id} preserves node clearance around ${node.id}`);
      }
    }
  }
  for (const route of project.routes) for (let index = 1; index < route.points.length; index += 1) {
    const from = route.points[index - 1], to = route.points[index];
    assert.ok(Math.abs(from.x - to.x) < 0.01 || Math.abs(from.y - to.y) < 0.01, `${route.id} remains orthogonal`);
  }

  const event = layoutFreePortGraph(structuredClone(eventDistributionGraph), { width: 1280, height: 820 }).optimized;
  assert.ok(Number.isFinite(event.crossings));
  const fanout = event.routes.find(route => route.id === "broadcast-event");
  assert.equal(fanout.sections.filter(section => section.role === "branch").length, 3);
  assert.ok(fanout.junctions.length >= 1 && fanout.junctions.length <= 2);
  assert.deepEqual(fanout.junctions, deriveFreePortJunctions(fanout.sections));
});

test("tree turn count merges shared trunk geometry and excludes real junction turns", () => {
  const junction = { x: 20, y: 10 };
  const sections = [
    { id: "trunk", role: "trunk", points: [{ x: 0, y: 10 }, junction] },
    { id: "continuation", role: "trunk", points: [junction, { x: 40, y: 10 }] },
    { id: "branch-a", role: "branch", points: [{ x: 0, y: 10 }, junction, { x: 20, y: 30 }] },
    { id: "branch-b", role: "branch", points: [junction, { x: 40, y: 30 }] },
  ];
  assert.equal(countFreePortTreeBends(sections, [junction]), 0,
    "shared/repeated segments count once and branch angle at the junction is not a turn");
});

test("FreePort rejects unsupported fan-in and malformed multi-target relations", () => {
  const graph = structuredClone(fanoutGraph);
  graph.nodes[0].groups[0].portIds.push("events-out-audit");
  graph.edges[0].targetPortIds = ["email-events", "push-events"];
  graph.edges.push({ id: "second-source", sourcePortId: "events-out-audit", targetPortId: "email-events" });
  assert.throws(() => layoutFreePortGraph(graph, { width: 900, height: 540 }), /reuses a target Port|reuses a source Port/);

  const duplicateTarget = structuredClone(fanoutGraph);
  duplicateTarget.edges[0].targetPortIds = ["email-events", "email-events"];
  assert.throws(() => layoutFreePortGraph(duplicateTarget, { width: 900, height: 540 }), /distinct targets/);
});

test("crossing scorer treats a fanout as one relation and keeps separate relations distinct", () => {
  const fanout = {
    id: "fanout-a",
    points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }],
    sections: [
      { id: "fanout-a:trunk", role: "trunk", points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] },
      { id: "fanout-a:branch-1", role: "branch", points: [{ x: 10, y: 10 }, { x: 20, y: 10 }] },
      { id: "fanout-a:branch-2", role: "branch", points: [{ x: 10, y: 10 }, { x: 10, y: 20 }] },
    ],
    junctions: [{ x: 10, y: 10 }],
  };
  assert.equal(countOrthogonalRouteCrossings([fanout]), 0, "sections within one logical fanout never count as separate relations");
  assert.equal(countOrthogonalRouteCrossings([fanout, { id: "ordinary-b", points: [{ x: 5, y: -5 }, { x: 5, y: 5 }] }]), 1,
    "a distinct logical relationship crossing the fanout trunk remains visible to the scorer");
});
