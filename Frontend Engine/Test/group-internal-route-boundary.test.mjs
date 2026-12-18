import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { algorithmBExampleSearch } from "../src/app/algorithmBExamples.shared.mjs";
import { layoutFreePortGraphGpu } from "../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/algorithmGpu/freePortLayoutGpu.ts";
import { scoreFreePortCandidatesOnNode } from "../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/algorithmGpu/freePortLayoutNodeScorer.ts";
import { indexGraph } from "../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/freePortCore/freePortGeometry.ts";
import { routeSectionsAvoidUnlinkedContainerGroups } from "../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/freePortCore/freePortRouting.ts";

const graph = {
  nodes: [
    { id: "a", width: 80, height: 50, containerGroupId: "g", groups: [{ id: "a-out", portIds: ["a-out"], direction: "output", order: "fixed" }] },
    { id: "b", width: 80, height: 50, containerGroupId: "g", groups: [{ id: "b-in", portIds: ["b-in"], direction: "input", order: "fixed" }] },
  ],
  edges: [{ id: "inside", sourcePortId: "a-out", targetPortId: "b-in" }],
  containerGroups: [{ id: "g", label: "Group" }],
};
const edge = graph.edges[0];
const groupBounds = { g: { x: 0, y: 0, width: 300, height: 200 } };
const index = indexGraph(graph, 18);
const section = points => [{ id: "inside", role: "trunk", points }];

test("internal Group routes are contained and cannot touch or cross the frame", () => {
  assert.equal(routeSectionsAvoidUnlinkedContainerGroups(
    section([{ x: 60, y: 80 }, { x: 240, y: 80 }]), edge, index, groupBounds,
  ), true, "a route fully within the Group is valid");

  assert.equal(routeSectionsAvoidUnlinkedContainerGroups(
    section([{ x: 60, y: 80 }, { x: 0, y: 80 }, { x: 0, y: 120 }, { x: 240, y: 120 }]), edge, index, groupBounds,
  ), false, "a route touching or following the Group boundary is invalid");

  assert.equal(routeSectionsAvoidUnlinkedContainerGroups(
    section([{ x: 60, y: 80 }, { x: -10, y: 80 }, { x: 240, y: 80 }]), edge, index, groupBounds,
  ), false, "a route crossing outside its Group is invalid");
});

test("Cursor Bridge debug graph routes every internal relation inside its Group", async () => {
  const input = JSON.parse(await readFile(new URL("./fixtures/cursor-bridge-group-boundary.json", import.meta.url), "utf8"));
  const run = await layoutFreePortGraphGpu(input, { ...algorithmBExampleSearch, candidateScorer: scoreFreePortCandidatesOnNode });
  const layout = run.result.optimized;
  assert.ok(run.hardValid && layout.geometryChecks.ok);
  assert.equal(layout.routes.length, input.edges.length);
  assert.equal(layout.crossings, 0);
  const owner = new Map(input.nodes.flatMap(node => node.groups.flatMap(group => group.portIds.map(portId => [portId, node.containerGroupId]))));
  for (const edge of input.edges) {
    const endpoints = [edge.sourcePortId, edge.targetPortId].map(portId => owner.get(portId));
    if (!endpoints[0] || !endpoints.every(groupId => groupId === endpoints[0])) continue;
    const frame = layout.containerGroupBounds[endpoints[0]];
    const route = layout.routes.find(item => item.id === edge.id);
    const points = (route.sections ?? [{ points: route.points }]).flatMap(section => section.points);
    assert.ok(points.every(point => point.x > frame.x + 0.01 && point.x < frame.x + frame.width - 0.01
      && point.y > frame.y + 0.01 && point.y < frame.y + frame.height - 0.01), `${edge.id} leaves or touches its Group frame`);
  }
});
