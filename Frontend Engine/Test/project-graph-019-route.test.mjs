import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { layoutFreePortGraphGpu } from "../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/algorithmGpu/freePortLayoutGpu.ts";
import { scoreFreePortCandidatesOnNode } from "../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/algorithmGpu/freePortLayoutNodeScorer.ts";
import { isFreePortNodeEdgeAnchorGroup, resolveFreePortGraph } from "../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/freePortCore/freePortGraph.ts";

const graph = JSON.parse(await readFile(new URL("./fixtures/019-project-graph-failure.json", import.meta.url), "utf8"));

test("019 Project graph budgets visible node space for hidden relation anchors", async () => {
  const routed = resolveFreePortGraph(graph, 18);
  const backend = routed.nodes.find(node => node.id === "environment:backend");
  assert.ok(backend);
  assert.equal(backend.groups.filter(isFreePortNodeEdgeAnchorGroup).reduce((sum, group) => sum + group.portIds.length, 0), 7);
  assert.equal(backend.width, 144);
  assert.equal(backend.height, 144);

  const run = await layoutFreePortGraphGpu(graph, {
    spacing: 18,
    seed: 90_210,
    population: 512,
    generations: 6,
    finalists: 8,
    maxRuntimeMs: 600_000,
    candidateScorer: scoreFreePortCandidatesOnNode,
  });
  const layout = run.result.optimized;
  assert.ok(run.hardValid && layout.geometryChecks.ok);
  assert.equal(layout.routes.length, graph.edges.length);
  assert.equal(layout.crossings, 0);
  assert.equal(layout.geometryChecks.pairwiseClear, true);
  assert.equal(layout.geometryChecks.laneClean, true);
  assert.equal(layout.geometryChecks.orthogonal, true);
});
