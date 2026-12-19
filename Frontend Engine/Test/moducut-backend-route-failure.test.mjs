import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { measureFreePortNodeSize } from "../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/freePortCore/freePortNodeSize.mjs";
import { routeIdsWithSubSpacingClearance } from "../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/freePortCore/freePortRouteQuality.ts";
import { analyzeOrthogonalRouteSet } from "../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/freePortCore/routeGeometry.ts";
import { externalNodeFlowSidePreference } from "../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/algorithmGpu/freePortLayoutGpu.ts";
import { buildAlgorithmBExamples } from "../src/app/algorithmBExamples.shared.mjs";

test("024 ModuCut Windows Backend failure fixture preserves the full 021 topology", async () => {
  const project = JSON.parse(await readFile(new URL("./fixtures/project-graph-019.json", import.meta.url), "utf8"));
  const fixture = JSON.parse(await readFile(new URL("./fixtures/moducut-backend-route-failure.json", import.meta.url), "utf8"));
  const capturedBackend = JSON.parse(await readFile(new URL("./fixtures/superwork-backend-019.json", import.meta.url), "utf8"));
  const sample = buildAlgorithmBExamples(project, measureFreePortNodeSize, fixture, capturedBackend)
    .find(item => item.id === "moducut-backend-route-failure");

  assert.ok(sample, "the exact failure fixture appears in the Algorithm B selector");
  assert.equal(sample.graph.nodes.length, 6);
  assert.equal(sample.graph.edges.length, 8);
  assert.deepEqual(sample.graph.containerGroups.map(group => group.id), ["windows-backend"]);

  const portIds = new Set(sample.graph.nodes.flatMap(node => node.groups.flatMap(group => group.portIds)));
  assert.ok(sample.graph.edges.every(edge => portIds.has(edge.sourcePortId)), "every relation keeps its declared source Port");
  assert.ok(sample.graph.edges.every(edge => (edge.targetPortIds || [edge.targetPortId]).every(portId => portIds.has(portId))),
    "every relation keeps all of its declared target Ports");

  const edgeIds = new Set(sample.graph.edges.map(edge => edge.id));
  for (const id of ["project-http-api:web-frontend", "application-log-http-api:web-frontend", "media-library-http-api:web-frontend", "playback-session-http-api:web-frontend"])
    assert.ok(edgeIds.has(`domain-call:${id}`), `the boundary relation ${id} is present`);
  assert.equal(sample.graph.edges.filter(edge => edge.targetPortIds?.length > 1).length, 3,
    "the three internal provider fan-outs remain grouped as one logical relation each");
  assert.equal(externalNodeFlowSidePreference(sample.graph, "peer-environment:linux-frontend"), "right",
    "the Linux Frontend is a receiver for the Backend APIs and should seed to the Group's right");
});

test("a point crossing is not a hard lane-spacing violation", () => {
  const routes = [
    { id: "horizontal", points: [{ x: 0, y: 0 }, { x: 30, y: 0 }] },
    { id: "vertical", points: [{ x: 15, y: -15 }, { x: 15, y: 15 }] },
  ];
  const result = analyzeOrthogonalRouteSet(routes, 18);

  assert.equal(result.crossings, 1, "the point crossing remains separately counted");
  assert.deepEqual(routeIdsWithSubSpacingClearance(routes, 18), [], "a point crossing is not a glued route lane");
});

test("crossing count includes one route crossing multiple routes", () => {
  const routes = [
    { id: "shared", points: [{ x: 0, y: 0 }, { x: 20, y: 0 }] },
    { id: "left", points: [{ x: 4, y: -10 }, { x: 4, y: 10 }] },
    { id: "right", points: [{ x: 16, y: -10 }, { x: 16, y: 10 }] },
  ];

  const result = analyzeOrthogonalRouteSet(routes, 0, { laneClearance: false, spacingPreference: false });
  assert.equal(result.crossings, 2);
  assert.deepEqual(new Set(result.crossingRouteIds), new Set(["shared", "left", "right"]));
});

test("a fanout logical route counts each crossing against a different route", () => {
  const routes = [
    { id: "fanout", points: [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 10 }], sections: [
      { id: "fanout:trunk", role: "trunk", points: [{ x: 0, y: 0 }, { x: 5, y: 0 }] },
      { id: "fanout:branch:1", role: "branch", points: [{ x: 5, y: 0 }, { x: 5, y: 10 }] },
      { id: "fanout:branch:2", role: "branch", points: [{ x: 5, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] },
    ] },
    { id: "route-a", points: [{ x: 0, y: 5 }, { x: 7, y: 5 }] },
    { id: "route-b", points: [{ x: 8, y: 5 }, { x: 12, y: 5 }] },
  ];

  const result = analyzeOrthogonalRouteSet(routes, 0, { laneClearance: false, spacingPreference: false });
  assert.equal(result.crossings, 2);
  assert.deepEqual(new Set(result.crossingRouteIds), new Set(["fanout", "route-a", "route-b"]));
});

test("distinct crossings on one route pair remain distinct when closer than eight units", () => {
  const routes = [
    { id: "horizontal", points: [{ x: 0, y: 0 }, { x: 20, y: 0 }] },
    { id: "zigzag", points: [
      { x: 4, y: -5 }, { x: 4, y: 5 },
      { x: 8, y: 5 }, { x: 8, y: -5 },
      { x: 12, y: -5 }, { x: 12, y: 5 },
    ] },
  ];

  const result = analyzeOrthogonalRouteSet(routes, 0, { laneClearance: false, spacingPreference: false });
  assert.equal(result.crossings, 3);
  assert.equal(result.atMostOneIntersectionPerPair, false);
});

test("near routes and shared line segments remain hard lane-spacing violations", () => {
  const nearMiss = [
    { id: "upper", points: [{ x: 0, y: 0 }, { x: 30, y: 0 }] },
    { id: "lower", points: [{ x: 0, y: 10 }, { x: 30, y: 10 }] },
  ];
  const overlap = [
    { id: "horizontal-a", points: [{ x: 0, y: 0 }, { x: 30, y: 0 }] },
    { id: "horizontal-b", points: [{ x: 10, y: 0 }, { x: 25, y: 0 }] },
  ];

  assert.deepEqual(routeIdsWithSubSpacingClearance(nearMiss, 18), ["upper", "lower"]);
  assert.deepEqual(routeIdsWithSubSpacingClearance(overlap, 18), ["horizontal-a", "horizontal-b"]);
});
