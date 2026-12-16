import { componentLayers } from "../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/algorithmGpu/componentPlacement.ts";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { buildAlgorithmBExamples, algorithmBExampleSearch } from "../src/app/algorithmBExamples.shared.mjs";
import { measureFreePortNodeSize } from "../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/freePortCore/freePortNodeSize.mjs";
import { layoutFreePortGraphGpu } from "../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/algorithmGpu/freePortLayoutGpu.ts";
import { scoreFreePortCandidatesOnNode } from "../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/algorithmGpu/freePortLayoutNodeScorer.ts";
import { topologyPlacements } from "../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/algorithmGpu/topologySearch.ts";

const load = async name => JSON.parse(await readFile(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8"));
const examples = buildAlgorithmBExamples(await load("project-graph-019"), measureFreePortNodeSize, await load("moducut-backend-route-failure"), await load("superwork-backend-019"));

test("structured candidates cover cyclic and disconnected nodes without moving fixed ports", () => {
  const graph = structuredClone(examples.find(item => item.id === "random-03").graph);
  graph.nodes.push({ id: "isolated", width: 120, height: 64, groups: [] });
  for (const n of graph.nodes) for (const g of n.groups) g.order = "fixed";
  const original = structuredClone(graph);
  const placements = [...topologyPlacements(graph, 18)];
  assert.ok(placements.length > 1);
  for (const { positions, orders } of placements) for (const node of graph.nodes) {
    assert.ok(Number.isFinite(positions[node.id].x) && Number.isFinite(positions[node.id].y));
    for (const group of node.groups) assert.deepEqual(orders[group.id], group.portIds);
  }
  assert.deepEqual(graph, original);
});

test("Frontend keeps all fanout targets and reduces bends without crossings", async () => {
  const { graph } = examples.find(item => item.id === "frontend");
  const run = await layoutFreePortGraphGpu(graph, { ...algorithmBExampleSearch, candidateScorer: scoreFreePortCandidatesOnNode });
  const layout = run.result.optimized;
  assert.ok(run.hardValid && layout.geometryChecks.ok);
  assert.equal(layout.crossings, 0);
  assert.ok(layout.quality.bends <= 9);
  assert.equal(layout.routes.length, graph.edges.length);
  for (const edge of graph.edges.filter(item => item.targetPortIds)) {
    const route = layout.routes.find(r => r.id === edge.id);
    assert.equal(route.sections.filter(s => s.role === "trunk").length, 1);
    assert.deepEqual(route.sections.filter(s => s.role === "branch").map(s => s.targetPortId).sort(), [...edge.targetPortIds].sort());
  }
});

test("live 019 Backend routes both directions and all peer edges before population search", async () => {
  const graph = await load("superwork-backend-019");
  assert.deepEqual(examples.find(item => item.id === "superwork-backend-live").graph, graph);
  assert.equal(graph.nodes.length, 8);
  assert.equal(graph.edges.length, 10);
  assert.ok(graph.edges.some(e => e.id === "domain-call:task-test-status:project-data"));
  const original = structuredClone(graph);
  let feasibleBeforeScoring = false;
  const run = await layoutFreePortGraphGpu(graph, {
    ...algorithmBExampleSearch,
    onIncumbent: event => {
      if (event.gpuCandidates === 0 && event.result.optimized.geometryChecks.ok) feasibleBeforeScoring = true;
    },
    candidateScorer: input => {
      assert.ok(feasibleBeforeScoring, "the cycle must be routable without random perturbations");
      return scoreFreePortCandidatesOnNode(input);
    },
  });
  assert.deepEqual(graph, original);
  assert.ok(run.hardValid && feasibleBeforeScoring);
  const layout = run.result.optimized;
  assert.equal(layout.crossings, 0);
  assert.equal(layout.routes.length, graph.edges.length);
  for (const edge of graph.edges) {
    const line = layout.routes.find(r => r.id === edge.id);
    assert.deepEqual(line.points[0], layout.ports[edge.sourcePortId]);
    assert.deepEqual(line.points.at(-1), layout.ports[edge.targetPortId]);
  }
});

test("a cycle occupies one rank between its upstream and downstream components", () => {
  const [a,b,c,d,e] = Array.from("abcde", id => ({ id }));
  const links = new Map([[a,new Set([b])],[b,new Set([c])],[c,new Set([d])],[d,new Set([b,e])],[e,new Set()]]);
  const result = componentLayers([e,d,c,b,a], links);
  assert.ok(result.cyclic);
  assert.deepEqual(result.layers.map(layer => layer.map(n => n.id).sort()), [["a"],["b","c","d"],["e"]]);
});
