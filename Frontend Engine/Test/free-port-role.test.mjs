import assert from "node:assert/strict";
import test from "node:test";
import { layoutFreePortGraph, resolveFreePortPortRole } from "../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/freePortLayout.ts";

test("FreePort role resolution preserves unconnected declarations and real caller routes", () => {
  const graph = {
    nodes: [
      { id: "nextjs-host", width: 150, height: 54, groups: [{ id: "nextjs-host-caller", portIds: ["nextjs-host"], order: "fixed", direction: "output" }] },
      { id: "architecture-engine", width: 180, height: 70, groups: [
        { id: "architecture-engine-caller-port", portIds: ["free-port-graph-canvas"], order: "fixed" },
        { id: "architecture-engine-unconnected-port", portIds: ["graph-layout-api"], order: "fixed" },
      ] },
    ],
    edges: [{ id: "nextjs-host-to-free-port-graph-canvas", sourcePortId: "nextjs-host", targetPortId: "free-port-graph-canvas" }],
  };
  const originalEdges = structuredClone(graph.edges);

  assert.equal(resolveFreePortPortRole(graph, "graph-layout-api"), "unconnected");
  assert.equal(resolveFreePortPortRole(graph, "nextjs-host"), "output");
  assert.equal(resolveFreePortPortRole(graph, "free-port-graph-canvas"), "input");
  const detachedInput = { nodes: [{ id: "architecture-engine", width: 180, height: 54,
    groups: [{ id: "declared-input", portIds: ["free-port-graph-canvas"], order: "fixed", direction: "input" }] }], edges: [] };
  assert.equal(resolveFreePortPortRole(detachedInput, "free-port-graph-canvas"), "input", "a declared group direction remains valid without an edge");
  assert.deepEqual(graph.edges, originalEdges, "resolving Port roles never creates or edits relationships");

  const layout = layoutFreePortGraph(graph, { width: 640, height: 360 });
  assert.ok(layout.optimized.ports["free-port-graph-canvas"], "the connected ArchitectureEngine Port receives geometry");
  assert.ok(layout.optimized.ports["graph-layout-api"], "the unconnected ArchitectureEngine Port receives geometry");
  assert.deepEqual(layout.optimized.routes.map(route => route.id), ["nextjs-host-to-free-port-graph-canvas"], "only the real caller relationship is routed");
  assert.deepEqual(graph.edges, originalEdges, "layout keeps the original relationship list unchanged");
});
