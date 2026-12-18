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

test("Frontend keeps all fanout targets and stays within the bend budget without crossings", async () => {
  const { graph } = examples.find(item => item.id === "frontend");
  const run = await layoutFreePortGraphGpu(graph, { ...algorithmBExampleSearch, candidateScorer: scoreFreePortCandidatesOnNode });
  const layout = run.result.optimized;
  assert.ok(run.hardValid && layout.geometryChecks.ok);
  assert.equal(layout.crossings, 0);
  // The current Algorithm B search produces 11 bends for this deterministic
  // fixture. Keep that as a regression ceiling while hard geometry and
  // fanout completeness remain the primary correctness checks.
  assert.ok(layout.quality.bends <= 11);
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

test("sequence pairs span rows and columns on both ModuCut inputs", async () => {
  const { sequenceSeeds } = await import("../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/algorithmGpu/adaptiveLayout.ts");
  const { resolveFreePortGraph } = await import("../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/freePortCore/freePortGraph.ts");
  for (const name of ["moducut-backend-route-failure", "moducut-windows-backend"]) {
    const graph = resolveFreePortGraph(name === "moducut-backend-route-failure" ? examples.find(item => item.id === name).graph : await load(name));
    const layouts = [...sequenceSeeds(graph, 18)];
    assert.ok(layouts.length > 1);
    assert.equal(new Set(layouts.map(positions => JSON.stringify(positions))).size, layouts.length,
      "sequence-pair generation should deduplicate equivalent placements");
    for (const positions of layouts) {
      for (const [i, a] of graph.nodes.entries()) for (const b of graph.nodes.slice(i + 1)) {
        const dx = Math.abs(positions[a.id].x - positions[b.id].x);
        const dy = Math.abs(positions[a.id].y - positions[b.id].y);
        assert.ok(dx >= (a.width + b.width) / 2 + 36 || dy >= (a.height + b.height) / 2 + 36);
      }
    }
  }
});

test("incremental routing invalidates moved endpoints and keeps independent lanes", async () => {
  const { resolveFreePortGraph } = await import("../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/freePortCore/freePortGraph.ts");
  const { routeGpuCandidateWithSides } = await import("../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/algorithmGpu/gpuFinalRouter.ts");
  const { compactTracks } = await import("../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/algorithmGpu/jointCompaction.ts");
  const graph = resolveFreePortGraph({
    nodes: Array.from("abcd", id => ({ id, width: 120, height: 64, groups: [] })),
    edges: ["ab","cd"].map(id => ({ id, sourceNodeId:id[0], targetNodeId:id[1] }))
  });
  const positions = { a:{x:0,y:0}, b:{x:400,y:0}, c:{x:0,y:300}, d:{x:400,y:300} };
  const base = routeGpuCandidateWithSides(graph, positions, 18, {});
  assert.ok(base?.hard.ok);
  const context = {base, release:new Set(), history:[], reused:0};
  const next = routeGpuCandidateWithSides(graph, {...positions,b:{x:500,y:0}},18,{},{},"input-order",0,undefined,{},true,context);
  assert.equal(context.reused,1);
  assert.ok(next?.hard.ok);
  const packed = compactTracks(graph,next,18,"x",1);
  assert.ok(packed?.hard.ok && packed.routesClearOfNodes);
  assert.ok(packed.positions.b.x < 500);
  for (const e of graph.edges) {
    const route = packed.routes.find(r => r.id === e.id);
    assert.deepEqual(route.points.at(-1),packed.geometry.ports[e.targetPortId]);
  }
});
