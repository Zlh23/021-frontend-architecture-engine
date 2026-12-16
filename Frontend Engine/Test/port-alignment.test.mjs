import assert from "node:assert/strict";
import test from "node:test";
import { refinePortAlignment } from "../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/algorithmGpu/portAlignment.ts";
import { routeGpuCandidateWithPortSides } from "../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/algorithmGpu/gpuFinalRouter.ts";

function node(id, direction) {
  return { id, width: 140, height: 70, groups: [{ id: id + "-group", portIds: [id], direction, order: "fixed" }] };
}
const graph = {
  nodes: [node("a", "output"), node("b", "input")],
  edges: [{ id: "ab", sourcePortId: "a", targetPortId: "b" }],
};
const positions = { a: { x: 0, y: 0 }, b: { x: 320, y: 5.237 } };
const cost = c => c.crossings * 10000 + c.length + c.bends * 18;

for (const side of ["east", "west"]) {
  test(`aligns fractional port offsets with source facing ${side} without changing input`, () => {
    const seed = routeGpuCandidateWithPortSides(graph, positions, 18, {}, { a: side, b: "west" });
    assert.ok(seed?.hard.ok && seed.bends > 0);
    const original = structuredClone(seed.positions);
    const { candidate, evaluated } = refinePortAlignment(graph, seed, 18, cost, 96, () => false);
    assert.deepEqual(seed.positions, original);
    assert.ok(evaluated > 0 && evaluated <= 96);
    assert.ok(candidate.hard.ok && candidate.routesClearOfNodes && candidate.nodesOutsideGroups);
    assert.equal(candidate.geometry.sides.a, "east");
    assert.equal(candidate.bends, 0);
    assert.ok(cost(candidate) < cost(seed));
  });
}

test("alignment respects evaluation limits, deadlines and the incumbent score", () => {
  const seed = routeGpuCandidateWithPortSides(graph, positions, 18);
  for (const [limit, expired] of [[0, false], [96, true], [1, false]]) {
    const result = refinePortAlignment(graph, seed, 18, () => 1, limit, () => expired);
    assert.equal(result.evaluated, expired ? 0 : limit);
    assert.equal(result.candidate, seed);
  }
});
