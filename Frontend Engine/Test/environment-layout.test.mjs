import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { calculateGraphLayout } from "../src/Algorithms/graph/graphLayoutEngine.ts";
import { countEnvironmentCrossings, listEnvironmentCrossingPairs, validateEnvironmentLayout } from "../src/Algorithms/graph/environmentLayoutValidator.ts";
import { assembleBoundaryRoutePoints, compareEnvironmentObjectives } from "../src/Algorithms/graph/environmentLayoutSolver.ts";

function simpleRequest() {
  const a = { id: "domain:a", x: 20, y: 40, width: 120, height: 80,
    graphPortSlots: [{ id: "a-slot", x: 8, y: 24, side: "right" }],
    children: [{ id: "interface:a", x: 8, y: 24, width: 80, height: 24,
      graphPortConstraint: { side: "right", slotId: "a-slot" } }] };
  const b = { id: "domain:b", x: 250, y: 40, width: 120, height: 80,
    graphPortSlots: [{ id: "b-slot", x: 8, y: 24, side: "left" }],
    children: [{ id: "interface:b", x: 8, y: 24, width: 80, height: 24,
      graphPortConstraint: { side: "left", slotId: "b-slot" } }] };
  const edge = { id: "relation:a-to-b", sources: ["interface:a"], targets: ["interface:b"], sections: [{
    id: "section:a-to-b", startPoint: { x: 108, y: 76 }, bendPoints: [], endPoint: { x: 258, y: 76 },
  }] };
  const graph = { id: "environment-graph", width: 400, height: 200, children: [{ id: "environment-frame", x: 0, y: 0,
    width: 400, height: 180, children: [a, b], edges: [edge] }], edges: [] };
  return { mode: "environment", viewport: { width: 900, height: 600 }, candidates: [structuredClone(graph)], options: {} };
}

function compactEnvironmentRequest() {
  const workspace = { id: "domain:workspace", width: 148, height: 186,
    graphPortSlots: [24, 64, 104, 144].map((y, index) => ({ id: `workspace-slot-${index + 1}`, x: 10, y, side: "right" })),
    children: ["workspace-api", "preferences-api", "workspace-activity-api", "settings-api"].map((id, index) => ({
      id: `interface:${id}`, width: 112, height: 34, x: 10, y: 24 + index * 40,
      ...(index === 0 ? { graphBoundary: true } : {}),
      graphPortConstraint: { side: "right", slotId: `workspace-slot-${index + 1}`, reorderGroup: "workspace" },
    })) };
  const identity = { id: "domain:identity", width: 138, height: 72, graphPortSlots: [
    { id: "identity-slot-1", x: 10, y: 28, side: "right" },
  ], children: [{ id: "interface:identity-api", width: 112, height: 34, x: 10, y: 28,
    graphPortConstraint: { side: "right", slotId: "identity-slot-1" } }] };
  const activity = { id: "domain:activity", width: 138, height: 72, graphPortSlots: [
    { id: "activity-slot-1", x: 10, y: 28, side: "right" },
  ], children: [{ id: "interface:activity-api", width: 112, height: 34, x: 10, y: 28,
    graphPortConstraint: { side: "right", slotId: "activity-slot-1" } }] };
  const frame = { id: "environment-frame", width: 450, height: 340,
    layoutOptions: { "elk.padding": "[top=40,left=18,bottom=18,right=18]" },
    children: [workspace, identity, activity], edges: [
      { id: "identity-call", sources: ["interface:identity-api"], targets: ["domain:workspace"] },
      { id: "activity-call", sources: ["interface:workspace-api"], targets: ["domain:activity"] },
    ] };
  const peer = { id: "peer-environment:notifications", width: 176, height: 96,
    graphPortSlots: [{ id: "notice-slot-1", x: 26, y: 40, side: "right" }],
    children: [{ id: "interface:notice-api", width: 136, height: 38, x: 26, y: 40, graphBoundary: true,
      graphPortConstraint: { side: "right", slotId: "notice-slot-1" } }] };
  return { mode: "environment", viewport: { width: 720, height: 420 }, options: {},
    candidates: [{ id: "environment-graph", children: [peer, frame], edges: [
      { id: "boundary-link:notice-api", sources: ["interface:notice-api"], targets: ["domain:workspace"] },
    ] }] };
}

function diagnosticsFor(mutator) {
  const request = simpleRequest();
  const graph = structuredClone(request.candidates[0]);
  mutator(graph);
  return validateEnvironmentLayout(request, graph);
}

test("independent Environment verifier accepts a complete fixed-geometry port route", () => {
  const request = simpleRequest();
  assert.deepEqual(validateEnvironmentLayout(request, request.candidates[0]), []);
});

test("unconnected Graph Layout Service remains a nested Domain Port without a fabricated caller", async () => {
  const domain = { id: "domain:architecture-engine", x: 24, y: 48, width: 210, height: 104,
    graphPortSlots: [
      { id: "free-port-slot", x: 10, y: 22, side: "right" },
      { id: "graph-layout-slot", x: 10, y: 62, side: "right" },
    ],
    children: [
      { id: "interface:free-port-graph-canvas", x: 10, y: 22, width: 180, height: 28,
        graphPortConstraint: { side: "right", slotId: "free-port-slot" } },
      { id: "interface:graph-layout-service", x: 10, y: 62, width: 160, height: 28,
        graphPortConstraint: { side: "right", slotId: "graph-layout-slot" } },
    ] };
  const inputFrame = { id: "environment-frame", x: 0, y: 0, width: 360, height: 220, children: [domain], edges: [] };
  const nextJsHost = { id: "peer-external-environment:nextjs-host", x: 420, y: 68, width: 180, height: 84,
    graphPortSlots: [{ id: "nextjs-host-slot", x: 8, y: 28, side: "left" }],
    children: [{ id: "interface:nextjs-host", x: 8, y: 28, width: 160, height: 28, graphBoundary: true,
      graphPortConstraint: { side: "left", slotId: "nextjs-host-slot" } }] };
  const realCallerEdge = { id: "boundary-link:nextjs-host-to-free-port-graph-canvas",
    sources: ["interface:nextjs-host"], targets: ["interface:free-port-graph-canvas"] };
  const graph = { id: "environment-graph", width: 640, height: 300,
    children: [nextJsHost, inputFrame], edges: [realCallerEdge] };
  const request = { mode: "environment", viewport: { width: 900, height: 600 },
    options: { environmentStateBudget: 1, environmentRouteSearchBudget: 10_000 }, candidates: [graph] };

  const result = await calculateGraphLayout(request, "declared-architecture-engine-ports");

  assert.equal(result.status, "success");
  const frame = result.graph.children.find(node => node.id === "environment-frame");
  const outputDomain = frame.children.find(node => node.id === "domain:architecture-engine");
  assert.deepEqual(outputDomain.children.map(node => node.id), [
    "interface:free-port-graph-canvas", "interface:graph-layout-service",
  ]);
  assert.ok(!result.graph.children.some(node => node.id === "interface:graph-layout-service"),
    "an unconnected Interface remains nested inside its declared Domain");
  assert.deepEqual(result.graph.edges.map(edge => ({ id: edge.id, sources: edge.sources, targets: edge.targets })), [
    { id: "boundary-link:nextjs-host-to-free-port-graph-canvas",
      sources: ["interface:nextjs-host"], targets: ["interface:free-port-graph-canvas"] },
  ], "the real nextjs-host caller remains attached to FreePortGraphCanvas");
  assert.ok(result.graph.edges[0].sections?.length, "the real caller relationship retains a rendered route");
  assert.deepEqual(frame.edges, [], "Graph Layout Service has no fabricated caller relationship");
});

test("the solver retains the deidentified legacy Backend golden incumbent with zero crossings", async () => {
  const graph = JSON.parse(await readFile(new URL("./fixtures/environment-zero-crossing-golden.json", import.meta.url), "utf8"));
  const request = { mode: "environment", viewport: { width: 900, height: 600 }, candidates: [graph],
    options: { environmentStateBudget: 1, environmentRouteSearchBudget: 1 } };
  assert.deepEqual(validateEnvironmentLayout(request, graph), []);
  assert.equal(countEnvironmentCrossings(graph), 0);
  assert.deepEqual(listEnvironmentCrossingPairs(graph), []);
  const result = await calculateGraphLayout(request, "neutral-golden-incumbent");
  assert.equal(result.status, "success", result.status === "infeasible" ? JSON.stringify(result.diagnostics) : "");
  assert.deepEqual(result.graph, graph, "the accepted golden incumbent preserves every recovered node rectangle, Port slot, peer lane, junction, and route section");
  assert.deepEqual(validateEnvironmentLayout(request, result.graph), []);
  assert.equal(result.optimization.objective.crossings, 0, "a known valid 0-crossing incumbent cannot be lost to a truncated search");
  const edges = [];
  const collect = node => { edges.push(...(node.edges || [])); for (const child of node.children || []) collect(child); };
  collect(result.graph);
  assert.equal(edges.length, 10);
  assert.ok(edges.every(edge => edge.sections?.length === 1), "all nine historical relations plus the explicit shared trunk retain routes");
  assert.equal(edges.filter(edge => edge.id.startsWith("interface-fanout-trunk:")).length, 1);
  assert.equal(result.optimization.crossingsProvenOptimal, true, "zero equals the global lower bound for crossings");
});

test("seeded-geometry control routes a supplied historic placement without saved sections", async () => {
  const graph = JSON.parse(await readFile(new URL("./fixtures/environment-zero-crossing-golden.json", import.meta.url), "utf8"));
  const clearSections = node => { for (const edge of node.edges || []) edge.sections = []; for (const child of node.children || []) clearSections(child); };
  clearSections(graph);
  const unpositioned = structuredClone(graph);
  const clearContainerPositions = node => {
    if (node.id === "environment-frame" || node.id.startsWith("domain:") || node.id.startsWith("peer-")
      || node.id.startsWith("interface-junction:")) { delete node.x; delete node.y; }
    for (const child of node.children || []) clearContainerPositions(child);
  };
  clearContainerPositions(unpositioned);
  // This is deliberately only a seed-control check. The raw-input-only search
  // below is the acceptance proof for finding the zero-crossing result itself.
  const request = { mode: "environment", viewport: { width: 900, height: 600 }, candidates: [unpositioned, graph],
    options: { environmentStateBudget: 1 } };
  const result = await calculateGraphLayout(request, "neutral-golden-geometry");
  assert.equal(result.status, "success", result.status === "infeasible" ? JSON.stringify(result.diagnostics) : "");
  assert.equal(result.optimization.objective.crossings, 0, "the exact legal baseline geometry remains in the candidate family");
  assert.deepEqual(validateEnvironmentLayout(request, result.graph), []);
  const edges = [];
  const collect = node => { edges.push(...(node.edges || [])); for (const child of node.children || []) collect(child); };
  collect(result.graph);
  assert.equal(edges.length, 10);
  assert.ok(edges.every(edge => edge.sections?.length === 1), "all input relations are routed exactly once, including the shared trunk");
  assert.equal(result.optimization.crossingGap, 0);
});

test("one anonymous raw adapter candidate searches to zero without historical geometry or routes", async () => {
  const graph = JSON.parse(await readFile(new URL("./fixtures/environment-backend-raw-neutral.json", import.meta.url), "utf8"));
  const request = { mode: "environment", viewport: { width: 900, height: 600 }, candidates: [graph],
    // This regression asserts a complete topology-only result, not exhaustive
    // exploration. Keep its routing search bounded so the whole suite fits the
    // project test runner while preserving the same independent hard checks.
    options: { environmentStateBudget: 48 } };
  assert.equal(request.candidates.length, 1, "the solver receives only the raw input candidate");
  const edgesBeforeLayout = [];
  const inspectRaw = node => {
    if (node.id === "environment-frame" || node.id.startsWith("domain:") || node.id.startsWith("peer-")
      || node.id.startsWith("interface-junction:")) assert.equal(node.x === undefined && node.y === undefined, true,
      `${node.id} has no historical position`);
    for (const edge of node.edges || []) { assert.equal(edge.sections, undefined); edgesBeforeLayout.push(edge); }
    for (const child of node.children || []) inspectRaw(child);
  };
  inspectRaw(graph);
  assert.equal(edgesBeforeLayout.length, 10, "the raw topology preserves every adapter relation and the explicit shared trunk");
  const result = await calculateGraphLayout(request, "anonymous-topology-only-backend");
  assert.equal(result.status, "success", result.status === "infeasible" ? JSON.stringify(result.diagnostics) : "");
  assert.deepEqual(validateEnvironmentLayout(request, result.graph), [],
    "fixed Domain/Port geometry, exact endpoints, ownership, and every complete route pass the independent verifier");
  assert.deepEqual(listEnvironmentCrossingPairs(result.graph), []);
  assert.equal(result.optimization.objective.crossings, 0,
    "the search reaches the known zero-crossing score from topology alone, without seeded node coordinates or route sections");
  assert.equal(result.optimization.crossingGap, 0);
  assert.equal(result.optimization.exact, false, "the bounded heuristic does not claim a global optimum for the full layout tuple");
  const edges = [];
  const collect = node => { edges.push(...(node.edges || [])); for (const child of node.children || []) collect(child); };
  collect(result.graph);
  assert.equal(edges.length, 10);
  assert.ok(edges.every(edge => edge.sections?.length === 1), "all ordinary, boundary, fanout trunk, and fanout branch relations retain routes");
});

test("independent verifier rejects missing edges, altered card geometry, wrong ports, and obstacle hits", () => {
  assert.ok(diagnosticsFor(graph => { graph.children[0].edges[0].sections = []; }).some(item => item.code === "missing-route"));
  assert.ok(diagnosticsFor(graph => { graph.children[0].children[0].width += 1; }).some(item => item.code === "fixed-size"));
  assert.ok(diagnosticsFor(graph => { graph.children[0].edges[0].sections[0].startPoint = { x: 28, y: 76 }; }).some(item => item.code === "port-endpoint"));
  assert.ok(diagnosticsFor(graph => { graph.children[0].children[0].x = 170; graph.children[0].edges[0].sections[0].bendPoints = [{ x: 170, y: 76 }]; })
    .some(item => item.code === "obstacle-hit" || item.code === "node-overlap"));
});

test("the custom solver builds complete routes even when input candidates have no sections", async () => {
  const request = simpleRequest();
  request.candidates[0].children[0].edges[0].sections = [];
  const result = await calculateGraphLayout(request);
  assert.equal(result.status, "success", result.status === "infeasible" ? JSON.stringify(result.diagnostics) : "");
  assert.equal(result.graph.children[0].edges[0].sections.length, 1);
  assert.deepEqual(validateEnvironmentLayout(request, result.graph), []);
});

test("the unified search moves fixed-size Domains and reports its bounded objective", async () => {
  const request = simpleRequest();
  const frame = request.candidates[0].children[0];
  const [first, second] = frame.children;
  second.x = first.x + 20;
  request.options.environmentStateBudget = 1;
  const result = await calculateGraphLayout(request);
  assert.equal(result.status, "success", result.status === "infeasible" ? JSON.stringify(result.diagnostics) : "");
  const outputFrame = result.graph.children.find(node => node.id === frame.id);
  const outputFirst = outputFrame.children.find(node => node.id === first.id);
  const outputSecond = outputFrame.children.find(node => node.id === second.id);
  assert.ok(outputFirst.y >= 48 && outputSecond.y >= 48,
    "compact fixed frames reserve the full rendered title inset while keeping enough interior for routes");
  assert.equal(outputFirst.width, first.width);
  assert.equal(outputFirst.height, first.height);
  assert.equal(outputSecond.width, second.width);
  assert.equal(outputSecond.height, second.height);
  assert.ok(outputFirst.x + outputFirst.width <= outputSecond.x || outputSecond.x + outputSecond.width <= outputFirst.x
    || outputFirst.y + outputFirst.height <= outputSecond.y || outputSecond.y + outputSecond.height <= outputFirst.y,
  "the solver moves the overlapping input cards to a disjoint placement");
  assert.deepEqual(validateEnvironmentLayout(request, result.graph), []);
  assert.ok(result.optimization);
  assert.equal(result.optimization.objective.crossings, countEnvironmentCrossings(result.graph));
  assert.equal(result.optimization.crossingGap,
    result.optimization.objective.crossings - result.optimization.crossingLowerBound);
  assert.equal(result.optimization.exact, false, "heuristic coordinate and route combination spaces never claim exactness");
  assert.equal(result.optimization.termination, "budget-exhausted");
  assert.equal(result.optimization.candidateGenerationComplete, false);
  assert.ok(result.optimization.candidateGenerationReasons.length > 0);
  assert.equal(result.optimization.routeCombinationComplete, false);
  assert.equal(result.optimization.routeOrderSchedules, 5);
  const targetAspect = request.viewport.width / request.viewport.height;
  const outputAspect = result.graph.width / result.graph.height;
  assert.ok(Math.abs(result.optimization.objective.aspectRatioError - Math.abs(Math.log(outputAspect / targetAspect))) < 1e-9,
    "the reported secondary objective matches the requested viewport aspect ratio");
  assert.equal(result.optimization.exact, false, "a budgeted search does not claim a global optimum");
});

test("the solver lays out a compact fixed frame using split columns and keeps every rendered node", async () => {
  const request = compactEnvironmentRequest();
  const result = await calculateGraphLayout(request);
  assert.equal(result.status, "success", result.status === "infeasible" ? JSON.stringify(result.diagnostics) : "");
  assert.deepEqual(validateEnvironmentLayout(request, result.graph), []);
  const ids = new Set();
  const edges = [];
  const collect = node => {
    if (node.id) ids.add(node.id);
    edges.push(...(node.edges || []));
    for (const child of node.children || []) collect(child);
  };
  collect(result.graph);
  assert.ok(ids.has("domain:workspace"), "the workspace Domain reaches the renderer");
  assert.ok(ids.has("interface:workspace-api"), "all fixed Interface Ports remain rendered");
  assert.ok(result.graph.children.find(node => node.id === "environment-frame").children
    .find(node => node.id === "domain:workspace").y >= 48, "fixed cards clear the rendered frame title after viewport scaling");
  assert.equal(edges.length, 3);
  assert.ok(edges.every(edge => edge.sections?.length === 1), "both internal links and the boundary link remain routed");
});

test("objective comparison keeps crossings ahead of aspect ratio, then minimizes aspect error", () => {
  const zeroCrossingsWide = { crossings: 0, aspectRatioError: 3, bends: 100, routeLength: 1000, blankArea: 10000 };
  const oneCrossingFit = { crossings: 1, aspectRatioError: 0, bends: 0, routeLength: 0, blankArea: 0 };
  assert.ok(compareEnvironmentObjectives(zeroCrossingsWide, oneCrossingFit) < 0,
    "aspect ratio cannot trade away a crossing");
  const equalCrossingsGoodAspect = { crossings: 1, aspectRatioError: 0.1, bends: 100, routeLength: 1000, blankArea: 10000 };
  const equalCrossingsBadAspect = { crossings: 1, aspectRatioError: 0.2, bends: 0, routeLength: 0, blankArea: 0 };
  assert.ok(compareEnvironmentObjectives(equalCrossingsGoodAspect, equalCrossingsBadAspect) < 0,
    "aspect ratio is the strict secondary objective before bends, length, and whitespace");
});

test("candidate generation reports Domain permutation truncation and never marks heuristic search exact", async () => {
  const frame = { id: "environment-frame", x: 0, y: 0, width: 400, height: 300, children: [], edges: [] };
  frame.children = Array.from({ length: 7 }, (_, index) => ({ id: `domain:${index}`, x: 20 + (index % 4) * 90,
    y: 20 + Math.floor(index / 4) * 90, width: 30, height: 30, children: [] }));
  const candidate = { id: "root", width: 500, height: 400, children: [frame], edges: [] };
  const request = { mode: "environment", viewport: { width: 900, height: 600 }, candidates: [candidate],
    options: { environmentStateBudget: 1 } };
  const result = await calculateGraphLayout(request);
  assert.equal(result.status, "success", result.status === "infeasible" ? JSON.stringify(result.diagnostics) : "");
  assert.equal(result.optimization.candidateGenerationComplete, false);
  assert.ok(result.optimization.candidateGenerationReasons.some(reason => reason.includes("permutations were truncated at 12")));
  assert.equal(result.optimization.exact, false);
  assert.equal(result.optimization.termination, "budget-exhausted");
  assert.equal(result.optimization.routeCombinationComplete, false);
});

test("Environment dispatch bypasses ELK and legacy environmentRouting post-processing", async () => {
  const request = simpleRequest();
  request.candidates[0].layoutOptions = {};
  request.candidates[0].layoutOptions["elk.algorithm"] = "invalid-algorithm-that-must-not-run";
  const result = await calculateGraphLayout(request);
  assert.equal(result.status, "success", result.status === "infeasible" ? JSON.stringify(result.diagnostics) : "");
  assert.deepEqual(validateEnvironmentLayout(request, result.graph), []);
  const engineSource = await readFile(new URL("../src/Algorithms/graph/graphLayoutEngine.ts", import.meta.url), "utf8");
  assert.match(engineSource, /request\.mode === "environment"\) return solveEnvironmentLayout/);
  assert.doesNotMatch(engineSource, /from ["']\.\/environmentRouting\.ts["']/);
});

test("the solver keeps fixed Port sizes and assigns only declared same-side slots", async () => {
  const request = simpleRequest();
  request.candidates[0].children[0].edges = [];
  const domain = request.candidates[0].children[0].children[0];
  domain.graphPortSlots.push({ id: "a-slot-2", x: 8, y: 52, side: "right" });
  domain.children.push({ id: "interface:a2", x: 8, y: 52, width: 80, height: 24,
    graphPortConstraint: { side: "right", slotId: "a-slot-2" } });
  const requestDomain = domain;
  const result = await calculateGraphLayout(request);
  assert.equal(result.status, "success", result.status === "infeasible" ? JSON.stringify(result.diagnostics) : "");
  const outputDomain = result.graph.children[0].children.find(node => node.id === requestDomain.id);
  assert.equal(outputDomain.width, requestDomain.width);
  assert.equal(outputDomain.height, requestDomain.height);
  for (const original of requestDomain.children) {
    const output = outputDomain.children.find(node => node.id === original.id);
    const constraint = output.graphPortConstraint;
    const slot = outputDomain.graphPortSlots.find(item => item.id === constraint.slotId);
    assert.ok(slot, "the chosen slot is declared by the owning Domain");
    assert.equal(slot.side, constraint.side);
    assert.equal(output.x, original.x, "vertical reordering keeps each fixed-size Port's horizontal alignment");
    assert.equal(output.y, slot.y, "the assigned slot controls only the vertical ordering rank");
    assert.equal(output.width, original.width);
    assert.equal(output.height, original.height);
  }
  assert.deepEqual(validateEnvironmentLayout(request, result.graph), []);
});

test("legal Port reordering exchanges fixed slots without changing Port or Domain geometry", () => {
  const request = simpleRequest();
  request.candidates[0].children[0].edges = [];
  const domain = request.candidates[0].children[0].children[0];
  domain.graphPortSlots.push({ id: "a-slot-2", x: 32, y: 52, side: "right" });
  domain.children.push({ id: "interface:a2", x: 32, y: 52, width: 80, height: 24,
    graphPortConstraint: { side: "right", slotId: "a-slot-2" } });
  const output = structuredClone(request.candidates[0]);
  const ports = output.children[0].children[0].children;
  [ports[0].y, ports[1].y] = [ports[1].y, ports[0].y];
  [ports[0].graphPortConstraint.slotId, ports[1].graphPortConstraint.slotId] =
    [ports[1].graphPortConstraint.slotId, ports[0].graphPortConstraint.slotId];
  assert.equal(ports[0].x, 8);
  assert.equal(ports[1].x, 32);
  assert.deepEqual(validateEnvironmentLayout(request, output), []);
});

test("parallel calls to one fixed Domain keep separate Interface relationships", () => {
  const request = simpleRequest();
  const frame = request.candidates[0].children[0];
  const source = frame.children[0];
  source.graphPortSlots.push({ id: "a-slot-2", x: 8, y: 52, side: "right" });
  source.children.push({ id: "interface:a2", x: 8, y: 52, width: 80, height: 24,
    graphPortConstraint: { side: "right", slotId: "a-slot-2" } });
  const target = frame.children[1];
  target.height = 112;
  target.graphPortSlots.push({ id: "b-slot-2", x: 8, y: 52, side: "left" });
  target.children.push({ id: "interface:b2", x: 8, y: 52, width: 80, height: 24,
    graphPortConstraint: { side: "left", slotId: "b-slot-2" } });
  frame.edges = [
    { id: "relation:a1-to-domain-b", sources: ["interface:a"], targets: ["domain:b"], sections: [{
      id: "parallel-1", startPoint: { x: 108, y: 76 }, bendPoints: [{ x: 200, y: 76 }, { x: 200, y: 60 }], endPoint: { x: 250, y: 60 },
    }] },
    { id: "relation:a2-to-domain-b", sources: ["interface:a2"], targets: ["domain:b"], sections: [{
      id: "parallel-2", startPoint: { x: 108, y: 104 }, bendPoints: [{ x: 200, y: 104 }, { x: 200, y: 120 }], endPoint: { x: 250, y: 120 },
    }] },
  ];
  const diagnostics = validateEnvironmentLayout(request, request.candidates[0]);
  assert.deepEqual(diagnostics, []);
  assert.equal(frame.edges.length, 2, "parallel relationships retain distinct IDs and actual source Ports");
});

test("a boundary Interface crosses its Environment frame once to an external peer Port", () => {
  const request = simpleRequest();
  const root = request.candidates[0];
  root.children[0].children[0].children[0].graphBoundary = true;
  root.children[0].children[0].children[0].graphPortConstraint.side = "left";
  root.children[0].children[0].graphPortSlots[0].side = "left";
  root.children[0].edges = [];
  root.children.push({ id: "peer-external-environment:mail", x: -150, y: 40, width: 130, height: 80,
    graphPortSlots: [{ id: "mail-slot", x: 40, y: 24, side: "right" }],
    children: [{ id: "interface:mail", x: 40, y: 24, width: 80, height: 24, graphBoundary: true,
      graphPortConstraint: { side: "right", slotId: "mail-slot" } }] });
  root.edges = [{ id: "boundary-link:mail", sources: ["interface:a"], targets: ["interface:mail"], sections: [{
    id: "external-route", startPoint: { x: 28, y: 76 }, bendPoints: [{ x: 12, y: 76 }, { x: 0, y: 76 }, { x: -12, y: 76 }], endPoint: { x: -30, y: 76 },
  }] }];
  assert.deepEqual(validateEnvironmentLayout(request, root), []);
});

test("a boundary route leaves its exact Port through the fixed owner Domain side before crossing the frame", () => {
  const request = simpleRequest();
  const root = request.candidates[0];
  const frame = root.children[0];
  const owner = frame.children[0];
  const port = owner.children[0];
  port.graphBoundary = true;
  frame.edges = [];
  const peer = { id: "peer-environment:consumer", x: 450, y: 40, width: 130, height: 80, children: [] };
  root.children.push(peer);
  root.edges = [{ id: "boundary-link:owner-exit", sources: [port.id], targets: [peer.id], sections: [{
    id: "owner-exit-route", startPoint: { x: 108, y: 76 },
    bendPoints: [{ x: 148, y: 76 }, { x: 148, y: 30 }, { x: 392, y: 30 }, { x: 408, y: 30 }, { x: 442, y: 30 }, { x: 442, y: 76 }],
    endPoint: { x: 450, y: 76 },
  }] }];
  assert.deepEqual(validateEnvironmentLayout(request, root), [], "the exact Interface endpoint exits its fixed Domain side before the one frame crossing");

  const wrongSide = structuredClone(root);
  wrongSide.edges[0].sections[0].bendPoints = [{ x: 108, y: 20 }, { x: 392, y: 20 }, { x: 408, y: 20 }];
  const diagnostics = validateEnvironmentLayout(request, wrongSide);
  assert.ok(diagnostics.some(item => item.code === "owner-exit"), "the verifier rejects leaving the owner through a different side");
  assert.ok(diagnostics.some(item => item.code === "port-endpoint") === false, "the rejected route still begins at the exact constrained Port");
});

test("a nested fixed Port exits its owner before a single crossing to a non-overlapping peer", async () => {
  const owner = { id: "domain:owner", x: 20, y: 40, width: 120, height: 80,
    graphPortSlots: [{ id: "source-slot", x: 8, y: 24, side: "left" }],
    children: [{ id: "interface:source", x: 8, y: 24, width: 80, height: 24, graphBoundary: true,
      graphPortConstraint: { side: "left", slotId: "source-slot" } }] };
  const frame = { id: "environment-frame", x: 0, y: 0, width: 400, height: 180,
    layoutOptions: { "elk.algorithm": "layered", "elk.direction": "RIGHT", "elk.edgeRouting": "ORTHOGONAL",
      "elk.hierarchyHandling": "INCLUDE_CHILDREN" }, children: [owner], edges: [] };
  const peer = { id: "peer-environment:upstream", x: -150, y: 40, width: 130, height: 80,
    graphPortSlots: [{ id: "target-slot", x: 14, y: 24, side: "right" }],
    children: [{ id: "interface:target", x: 14, y: 24, width: 100, height: 24, graphBoundary: true,
      graphPortConstraint: { side: "right", slotId: "target-slot" } }] };
  const edge = { id: "boundary-link:nested-fixed-port", sources: ["interface:source"], targets: ["interface:target"], sections: [{
    id: "initial", startPoint: { x: 28, y: 76 }, bendPoints: [{ x: 12, y: 76 }, { x: -7.75, y: 76 }, { x: -12.25, y: 76 }], endPoint: { x: -36, y: 76 },
  }] };
  const candidate = { id: "root", width: 600, height: 300,
    layoutOptions: { "elk.algorithm": "layered", "elk.direction": "RIGHT", "elk.hierarchyHandling": "INCLUDE_CHILDREN",
      "elk.edgeRouting": "ORTHOGONAL" }, children: [frame, peer], edges: [edge] };
  const request = { mode: "environment", viewport: { width: 900, height: 600 }, candidates: [candidate], options: {} };
  const overlaps = (a, b) => a.x < b.x + b.width && a.x + a.width > b.x
    && a.y < b.y + b.height && a.y + a.height > b.y;
  assert.equal(overlaps(frame, peer), false, "the input frame and peer are separate, as in the real adapter topology");

  const result = await calculateGraphLayout(request);
  assert.equal(result.status, "success", result.status === "infeasible" ? JSON.stringify(result.diagnostics) : "");
  assert.deepEqual(validateEnvironmentLayout(request, result.graph), [],
    "the independent verifier checks exact source/target Ports, fixed owner exit, and exactly one frame crossing");
  const outputFrame = result.graph.children.find(node => node.id === frame.id);
  const outputPeer = result.graph.children.find(node => node.id === peer.id);
  assert.equal(overlaps(outputFrame, outputPeer), false, "the computed fixed containers remain non-overlapping");
  assert.equal(result.graph.edges.find(item => item.id === edge.id).sections.length, 1,
    "the original boundary relationship retains one complete section");
});

test("both boundary route directions preserve the inside portal and remain orthogonal", async () => {
  const orthogonal = points => points.slice(1).every((point, index) => {
    const previous = points[index];
    return Math.abs(previous.x - point.x) < 1e-7 || Math.abs(previous.y - point.y) < 1e-7;
  });
  const boundaryRoute = reverse => assembleBoundaryRoutePoints({
    sourceInside: !reverse,
    sourcePoint: reverse ? { x: 458, y: 136 } : { x: 128, y: 76 },
    sourceOutside: reverse ? { x: 458, y: 136 } : { x: 248, y: 76 },
    targetOutside: reverse ? { x: 248, y: 160 } : { x: 458, y: 136 },
    targetPoint: reverse ? { x: 128, y: 160 } : { x: 458, y: 136 },
    innerRoute: reverse ? [{ x: 392, y: 136 }, { x: 392, y: 160 }, { x: 248, y: 160 }]
      : [{ x: 248, y: 76 }, { x: 392, y: 76 }],
    outerRoute: reverse ? [{ x: 458, y: 136 }, { x: 408, y: 136 }]
      : [{ x: 408, y: 76 }, { x: 458, y: 76 }, { x: 458, y: 136 }],
    borderPortal: reverse ? { x: 400, y: 136 } : { x: 400, y: 76 },
    outsidePortal: reverse ? { x: 408, y: 136 } : { x: 408, y: 76 },
  });
  for (const reverse of [false, true]) assert.ok(orthogonal(boundaryRoute(reverse)),
    `the ${reverse ? "outside-to-inside" : "inside-to-outside"} assembled path remains orthogonal`);
  assert.ok(boundaryRoute(true).some(point => point.x === 392 && point.y === 136),
    "the off-axis inside portal remains explicitly connected before the inner route turns");

  const makeRequest = reverse => {
    const domain = { id: "domain:service", x: 40, y: 40, width: 200, height: 80,
      graphPortSlots: [{ id: "service-slot", x: 8, y: 24, side: "right" }],
      children: [{ id: "interface:service", x: 8, y: 24, width: 80, height: 24, graphBoundary: true,
        graphPortConstraint: { side: "right", slotId: "service-slot" } }] };
    const sibling = { id: "domain:obstacle", x: 260, y: 40, width: 130, height: 80, children: [] };
    const frame = { id: "environment-frame", x: 0, y: 0, width: 400, height: 200, children: [domain, sibling], edges: [] };
    const peer = { id: "peer-environment:client", x: 450, y: 100, width: 120, height: 80,
      graphPortSlots: [{ id: "client-slot", x: 8, y: 24, side: "left" }],
      children: [{ id: "interface:client", x: 8, y: 24, width: 80, height: 24, graphBoundary: true,
        graphPortConstraint: { side: "left", slotId: "client-slot" } }] };
    const input = "interface:service", output = "interface:client";
    const edge = { id: "relation:boundary-roundtrip", sources: [reverse ? output : input],
      targets: [reverse ? input : output], sections: [] };
    return { mode: "environment", viewport: { width: 900, height: 600 }, options: { environmentStateBudget: 1 },
      candidates: [{ id: "root", width: 600, height: 300, children: [frame, peer], edges: [edge] }] };
  };
  for (const reverse of [false, true]) {
    const request = makeRequest(reverse);
    const result = await calculateGraphLayout(request, reverse ? "outside-to-inside" : "inside-to-outside");
    assert.equal(result.status, "success", result.status === "infeasible" ? JSON.stringify(result.diagnostics) : "");
    assert.deepEqual(validateEnvironmentLayout(request, result.graph), []);
    const edge = result.graph.edges[0];
    assert.equal(edge.sections.length, 1, "the boundary relation is retained in either direction");
    const section = edge.sections[0];
    const points = [section.startPoint, ...(section.bendPoints || []), section.endPoint];
    assert.ok(orthogonal(points), `all ${reverse ? "outside-to-inside" : "inside-to-outside"} segments stay orthogonal`);
    const frame = result.graph.children.find(node => node.id === "environment-frame");
    const frameRight = frame.x + frame.width;
    const crossesRightSide = points.slice(1).some((point, index) => {
      const previous = points[index];
      return Math.abs(previous.y - point.y) < 1e-7
        && Math.min(previous.x, point.x) <= frameRight && Math.max(previous.x, point.x) >= frameRight;
    });
    assert.ok(crossesRightSide, `the route crosses the frame at an aligned lane: ${JSON.stringify(points)}`);
  }
});

test("unconstrained Domain endpoints search distinct boundary lanes for peer links", async () => {
  const sources = ["source:first", "source:second"].map((id, index) => ({ id, x: 10, y: 24 + index * 52,
    width: 110, height: 26, graphBoundary: true,
    graphPortConstraint: { side: "right", slotId: `slot:${index}` } }));
  const peer = { id: "peer-environment:upstream", x: 20, y: 70, width: 145, height: 130,
    graphPortSlots: [{ id: "slot:0", x: 10, y: 24, side: "right" }, { id: "slot:1", x: 10, y: 76, side: "right" }],
    children: sources };
  const frame = { id: "environment-frame", x: 220, y: 40, width: 320, height: 230,
    layoutOptions: { "elk.algorithm": "layered", "elk.direction": "RIGHT", "elk.edgeRouting": "ORTHOGONAL",
      "elk.hierarchyHandling": "INCLUDE_CHILDREN" },
    children: [
      { id: "domain:alpha", x: 18, y: 30, width: 122, height: 62, children: [] },
      { id: "domain:beta", x: 18, y: 124, width: 122, height: 62, children: [] },
    ], edges: [] };
  const edges = sources.map((source, index) => ({ id: `boundary-link:${index}`, sources: [source.id], targets: ["domain:alpha"],
    sections: [{ id: `initial:${index}`, startPoint: { x: 165, y: 107 + index * 52 },
      bendPoints: [{ x: 190, y: 107 + index * 52 }, { x: 238, y: 61 }], endPoint: { x: 238, y: 61 } }] }));
  const candidate = { id: "root", width: 700, height: 400,
    layoutOptions: { "elk.algorithm": "layered", "elk.direction": "RIGHT", "elk.hierarchyHandling": "INCLUDE_CHILDREN",
      "elk.edgeRouting": "ORTHOGONAL" }, children: [frame, peer], edges };
  const request = { mode: "environment", viewport: { width: 900, height: 600 }, candidates: [candidate], options: {} };

  assert.equal(peer.x + peer.width <= frame.x, true, "the peer sits fully outside the Environment frame");
  const result = await calculateGraphLayout(request);
  assert.equal(result.status, "success", result.status === "infeasible" ? JSON.stringify(result.diagnostics) : "");
  assert.deepEqual(validateEnvironmentLayout(request, result.graph), []);
  const routes = result.graph.edges.map(edge => edge.sections[0]);
  assert.equal(routes.length, edges.length, "both directed relationships retain a complete section");
  assert.notDeepEqual(routes[0].endPoint, routes[1].endPoint,
    "the engine may choose separate legal points on an unconstrained Domain boundary instead of pinning ELK's arbitrary endpoint");
  const outputPeer = result.graph.children.find(node => node.id === peer.id);
  const outputPorts = sources.map(source => outputPeer.children.find(node => node.id === source.id));
  routes.forEach((section, index) => assert.deepEqual(section.startPoint, {
    x: outputPeer.x + outputPorts[index].x + outputPorts[index].width,
    y: outputPeer.y + outputPorts[index].y + outputPorts[index].height / 2,
  }, "each relationship retains its exact fixed source Port"));
});

test("fixed Environment frames keep root peer containers outside and retain one boundary crossing", async () => {
  const provider = { id: "domain:provider", width: 120, height: 80,
    graphPortSlots: [{ id: "provider-slot", x: 12, y: 24, side: "right" }],
    children: [{ id: "interface:provided", x: 12, y: 24, width: 100, height: 24, graphBoundary: true,
      graphPortConstraint: { side: "right", slotId: "provider-slot" } }] };
  const frame = { id: "environment-frame", width: 400, height: 180,
    layoutOptions: { "elk.algorithm": "layered", "elk.direction": "RIGHT", "elk.edgeRouting": "ORTHOGONAL" },
    children: [provider], edges: [] };
  const peer = { id: "peer-environment:consumer", width: 130, height: 70, children: [] };
  const candidate = { id: "environment-graph", width: 600, height: 300,
    layoutOptions: { "elk.algorithm": "layered", "elk.direction": "RIGHT", "elk.hierarchyHandling": "INCLUDE_CHILDREN",
      "elk.edgeRouting": "ORTHOGONAL" },
    children: [frame, peer], edges: [{ id: "boundary-link:provided", sources: ["interface:provided"], targets: [peer.id] }] };
  const request = { mode: "environment", viewport: { width: 900, height: 600 }, candidates: [candidate], options: {} };
  const result = await calculateGraphLayout(request);
  assert.equal(result.status, "success", result.status === "infeasible" ? JSON.stringify(result.diagnostics) : "");
  const outputFrame = result.graph.children.find(node => node.id === frame.id);
  const outputPeer = result.graph.children.find(node => node.id === peer.id);
  const overlaps = outputPeer.x < outputFrame.x + outputFrame.width && outputPeer.x + outputPeer.width > outputFrame.x
    && outputPeer.y < outputFrame.y + outputFrame.height && outputPeer.y + outputPeer.height > outputFrame.y;
  assert.equal(overlaps, false, "restoring the host's fixed frame size also relocates overlapping root peers");
  assert.deepEqual(validateEnvironmentLayout(request, result.graph), []);
  assert.equal(result.graph.edges.find(edge => edge.id === "boundary-link:provided").sections.length, 1);
});

test("shared fanout must preserve its explicit junction and callback edges remain separate", () => {
  const request = simpleRequest();
  const frame = request.candidates[0].children[0];
  const junction = { id: "interface-junction:internal:a", x: 175, y: 75, width: 10, height: 10 };
  const c = { id: "domain:c", x: 250, y: 120, width: 120, height: 80,
    graphPortSlots: [{ id: "c-slot", x: 8, y: 24, side: "left" }], children: [{ id: "interface:c", x: 8, y: 24,
      width: 80, height: 24, graphPortConstraint: { side: "left", slotId: "c-slot" } }] };
  frame.children.push(junction, c);
  frame.edges = [
    { id: "interface-fanout-trunk:internal:interface%3Aa", sources: ["interface:a"], targets: [junction.id], sections: [{
      id: "trunk", startPoint: { x: 108, y: 76 }, bendPoints: [{ x: 160, y: 76 }, { x: 160, y: 80 }], endPoint: { x: 180, y: 80 },
    }] },
    { id: "relation:a-to-b", sources: [junction.id], targets: ["interface:b"], sections: [{
      id: "branch-b", startPoint: { x: 180, y: 80 }, bendPoints: [{ x: 240, y: 80 }, { x: 240, y: 76 }], endPoint: { x: 258, y: 76 },
    }] },
    { id: "relation:a-to-c", sources: [junction.id], targets: ["interface:c"], sections: [{
      id: "branch-c", startPoint: { x: 180, y: 80 }, bendPoints: [{ x: 180, y: 156 }], endPoint: { x: 258, y: 156 },
    }] },
  ];
  assert.deepEqual(validateEnvironmentLayout(request, request.candidates[0]), [], "the explicit trunk and two non-crossing branches form one legal tree");
  // Callback is an explicit directed Domain-to-Domain relation, not merged into the fanout.
  request.candidates[0].edges = [{ id: "callback:frontend", sources: ["domain:a"], targets: ["domain:b"], sections: [{
    id: "callback-route", startPoint: { x: 140, y: 60 }, bendPoints: [{ x: 200, y: 60 }, { x: 200, y: 90 }], endPoint: { x: 250, y: 90 },
  }] }];
  const result = validateEnvironmentLayout(request, request.candidates[0]);
  assert.ok(result.some(item => item.code === "junction-topology") === false);
  assert.ok(countEnvironmentCrossings(request.candidates[0]) > 0,
    "the crossing count remains observable as a soft objective rather than a hard verifier error");
  assert.deepEqual(validateEnvironmentLayout(request, request.candidates[0]), [],
    "a crossing alone does not violate the independent hard-constraint verifier");
});

test("a complete crossing layout is still a successful solver result with every relation retained", async () => {
  const request = simpleRequest();
  request.options.environmentStateBudget = 1;
  request.options.environmentRouteSearchBudget = 2_000_000;
  const frame = request.candidates[0].children[0];
  const [sourceUpper, targetUpper] = frame.children;
  const sourceLower = structuredClone(sourceUpper);
  sourceLower.id = "domain:source-lower";
  sourceLower.x = 20;
  sourceLower.y = 180;
  sourceLower.children[0].id = "interface:source-lower";
  sourceLower.children[0].y = 24;
  sourceLower.graphPortSlots[0].id = "source-lower-slot";
  sourceLower.children[0].graphPortConstraint.slotId = "source-lower-slot";
  const targetLower = structuredClone(targetUpper);
  targetLower.id = "domain:target-lower";
  targetLower.x = 250;
  targetLower.y = 180;
  targetLower.children[0].id = "interface:target-lower";
  targetLower.children[0].y = 24;
  targetLower.graphPortSlots[0].id = "target-lower-slot";
  targetLower.children[0].graphPortConstraint.slotId = "target-lower-slot";
  targetUpper.x = 250;
  targetUpper.y = 20;
  sourceUpper.x = 20;
  sourceUpper.y = 20;
  frame.height = 300;
  frame.children = [sourceUpper, sourceLower, targetUpper, targetLower];
  frame.edges = [
    { id: "relation:upper-to-lower", sources: ["interface:a"], targets: ["interface:target-lower"] },
    { id: "relation:lower-to-upper", sources: ["interface:source-lower"], targets: ["interface:b"] },
  ];

  const result = await calculateGraphLayout(request);
  assert.equal(result.status, "success", result.status === "infeasible" ? JSON.stringify(result.diagnostics) : "");
  assert.deepEqual(validateEnvironmentLayout(request, result.graph), []);
  const outputEdges = result.graph.children[0].edges;
  assert.deepEqual(outputEdges.map(edge => edge.id).sort(), ["relation:lower-to-upper", "relation:upper-to-lower"]);
  assert.ok(outputEdges.every(edge => edge.sections.length === 1), "all input relations retain one full route section");
  assert.ok(result.optimization.objective.crossings > 0, "when this bounded fixed-slot placement crosses, it is accepted as a valid soft-objective result");
});

test("a shared Interface trunk and its branches stay inside their owning Environment frame", async () => {
  const source = { id: "domain:source", x: 20, y: 90, width: 150, height: 90,
    graphPortSlots: [{ id: "source-slot", x: 10, y: 32, side: "right" }],
    children: [{ id: "interface:source", x: 10, y: 32, width: 120, height: 26, graphBoundary: true,
      graphPortConstraint: { side: "right", slotId: "source-slot" } }] };
  const first = { id: "domain:first", x: 290, y: 35, width: 100, height: 70,
    graphPortSlots: [{ id: "first-slot", x: 10, y: 22, side: "left" }],
    children: [{ id: "interface:first", x: 10, y: 22, width: 80, height: 26,
      graphPortConstraint: { side: "left", slotId: "first-slot" } }] };
  const second = { id: "domain:second", x: 290, y: 145, width: 100, height: 70,
    graphPortSlots: [{ id: "second-slot", x: 10, y: 22, side: "left" }],
    children: [{ id: "interface:second", x: 10, y: 22, width: 80, height: 26,
      graphPortConstraint: { side: "left", slotId: "second-slot" } }] };
  const junction = { id: "interface-junction:shared:source", x: 200, y: 120, width: 10, height: 10 };
  const frame = { id: "environment-frame", x: 100, y: 50, width: 450, height: 280,
    layoutOptions: { "elk.algorithm": "layered", "elk.direction": "RIGHT", "elk.edgeRouting": "ORTHOGONAL" },
    children: [source, first, second, junction], edges: [
      { id: "interface-fanout-trunk:shared:source", sources: ["interface:source"], targets: [junction.id], sections: [{
        id: "trunk", startPoint: { x: 160, y: 135 }, bendPoints: [{ x: 190, y: 135 }], endPoint: { x: 205, y: 125 },
      }] },
      { id: "relation:first", sources: [junction.id], targets: ["interface:first"], sections: [{
        id: "first", startPoint: { x: 205, y: 125 }, bendPoints: [{ x: 260, y: 125 }, { x: 300, y: 70 }], endPoint: { x: 300, y: 70 },
      }] },
      { id: "relation:second", sources: [junction.id], targets: ["interface:second"], sections: [{
        id: "second", startPoint: { x: 205, y: 125 }, bendPoints: [{ x: 260, y: 125 }, { x: 300, y: 180 }], endPoint: { x: 300, y: 180 },
      }] },
    ] };
  const candidate = { id: "root", width: 700, height: 400,
    layoutOptions: { "elk.algorithm": "layered", "elk.direction": "RIGHT", "elk.hierarchyHandling": "INCLUDE_CHILDREN",
      "elk.edgeRouting": "ORTHOGONAL" }, children: [frame], edges: [] };
  const request = { mode: "environment", viewport: { width: 900, height: 600 }, candidates: [candidate], options: {} };
  const result = await calculateGraphLayout(request);
  assert.equal(result.status, "success", result.status === "infeasible" ? JSON.stringify(result.diagnostics) : "");
  assert.deepEqual(validateEnvironmentLayout(request, result.graph), []);
  assert.equal(result.optimization.routeOrderSchedules, 5, "fanout branches are compared in both orders alongside ordinary-first and distance-based schedules");
  assert.ok(result.optimization.exploredStates >= 3, "the bounded search evaluates neutral route-order schedules");
  assert.equal(result.optimization.routeCombinationComplete, false, "greedy per-edge routing is reported as a bounded comparison, not a global route-combination proof");
  const outputFrame = result.graph.children.find(node => node.id === frame.id);
  assert.deepEqual(outputFrame.edges.map(edge => edge.id).sort(), frame.edges.map(edge => edge.id).sort());
  for (const edge of outputFrame.edges) for (const section of edge.sections) {
    for (const point of [section.startPoint, ...(section.bendPoints || []), section.endPoint]) {
      assert.ok(point.x >= 0 && point.x <= outputFrame.width && point.y >= 0 && point.y <= outputFrame.height,
        `${edge.id} stays within the fixed Environment frame`);
    }
  }
});

test("019 Backend and Frontend source fixture retains its directed relation inventory", async () => {
  const fixture = JSON.parse(await readFile(new URL("./fixtures/environment-interface-order-019.json", import.meta.url), "utf8"));
  const domainById = new Map(fixture.domains.map(domain => [domain.id, domain]));
  const interfaceIds = new Set(fixture.interfaces.map(item => item.interfaceId));
  const directed = fixture.communications.filter(item => item.callerDomainId && interfaceIds.has(item.interfaceId))
    .map(item => `${item.interfaceId}->${item.callerDomainId}`);
  assert.ok(fixture.environments.some(environment => environment.id === "frontend"));
  assert.ok(fixture.environments.some(environment => environment.id === "backend"));
  assert.ok(fixture.domains.some(domain => domain.environmentId === "frontend" && domain.id === "workspace-layout"));
  assert.ok(fixture.domains.some(domain => domain.environmentId === "backend" && domain.id === "project-data"));
  assert.ok(directed.includes("frontend-backend-http-api->workspace-layout"));
  assert.ok(directed.includes("superwork-mcp-api->project-agent"));
  assert.ok(fixture.communications.some(item => item.callerExternalEnvironmentId === "project-test-runner"));
  assert.equal(domainById.get("project-data").environmentId, "backend");
});

test("019 Frontend and Backend layouts preserve every source relation", async () => {
  const fixture = JSON.parse(await readFile(new URL("./fixtures/environment-interface-order-019.json", import.meta.url), "utf8"));
  const definitions = new Map(fixture.interfaces.map(item => [item.interfaceId, item]));
  for (const environmentId of ["frontend", "backend"]) {
    const domains = fixture.domains.filter(domain => domain.environmentId === environmentId);
    const domainIds = new Set(domains.map(domain => domain.id));
    const childNodes = domains.map(domain => {
      const interfaces = fixture.interfaces.filter(item => item.definitionDomainId === domain.id);
      const slots = interfaces.map((item, index) => ({ id: `${domain.id}:${item.interfaceId}`, x: 10, y: 28 + index * 40, side: "right" }));
      return { id: `domain:${domain.id}`, width: 240, height: Math.max(72, 38 + interfaces.length * 40),
        graphPortSlots: slots, children: interfaces.map((item, index) => ({ id: `interface:${item.interfaceId}`,
          x: slots[index].x, y: slots[index].y, width: 212, height: 30,
          graphPortConstraint: { side: "right", slotId: slots[index].id } })) };
    });
    const relationEdges = fixture.communications.flatMap(item => {
      if (!item.callerDomainId || !domainIds.has(item.callerDomainId)) return [];
      const definition = definitions.get(item.interfaceId);
      if (!definition || definition.definitionDomainId === item.callerDomainId) return [];
      const sourceDefinition = fixture.domains.find(domain => domain.id === definition.definitionDomainId);
      if (sourceDefinition?.environmentId !== environmentId) return [];
      return [{ id: `019:${item.id}`, sources: [`interface:${item.interfaceId}`], targets: [`domain:${item.callerDomainId}`] }];
    });
    const frame = { id: "environment-frame", width: 900, height: 600, layoutOptions: {
      "elk.algorithm": "layered", "elk.direction": "RIGHT", "elk.edgeRouting": "ORTHOGONAL",
      "elk.padding": "[top=24,left=24,bottom=24,right=24]", "elk.spacing.nodeNode": "40",
      "elk.layered.spacing.nodeNodeBetweenLayers": "48",
    }, children: childNodes, edges: relationEdges };
    const candidate = { id: "environment-graph", width: 980, height: 680, layoutOptions: {
      "elk.algorithm": "layered", "elk.direction": "RIGHT", "elk.hierarchyHandling": "INCLUDE_CHILDREN", "elk.edgeRouting": "ORTHOGONAL",
      "elk.padding": "[top=16,left=16,bottom=16,right=16]", "elk.spacing.nodeNode": "40",
    }, children: [frame], edges: [] };
    const request = { mode: "environment", viewport: { width: 900, height: 600 }, candidates: [candidate] };
    const result = await calculateGraphLayout(request);
    assert.equal(result.status, "success", `${environmentId} fixture: ${JSON.stringify(result.status === "infeasible" ? result.diagnostics : [])}`);
    const outputIds = new Set(result.graph.children[0].edges.map(edge => edge.id));
    assert.deepEqual([...relationEdges.map(edge => edge.id)].filter(id => !outputIds.has(id)), []);
  }
});
