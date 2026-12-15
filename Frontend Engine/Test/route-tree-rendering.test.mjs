import assert from "node:assert/strict";
import test from "node:test";
import { buildFreePortRouteRenderPlan } from "../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/freePortCore/routeTreeRendering.ts";

test("multi-level fan-out keeps one marker at every real split and separates shared runs", () => {
  const j1 = { x: 360, y: 215 }, mid = { x: 400, y: 215 }, j2 = { x: 430, y: 215 };
  const route = {
    id: "events",
    points: [{ x: 240, y: 215 }, j1, { x: 360, y: 100 }, { x: 670, y: 100 }],
    sections: [
      { id: "events:trunk", role: "trunk", points: [{ x: 240, y: 215 }, j1] },
      { id: "events:email", role: "branch", targetPortId: "email:in", points: [j1, { x: 360, y: 100 }, { x: 670, y: 100 }] },
      { id: "events:push", role: "branch", targetPortId: "push:in", points: [j1, mid, j2, { x: 520, y: 215 }, { x: 520, y: 235 }, { x: 670, y: 235 }] },
      { id: "events:audit", role: "branch", targetPortId: "audit:in", points: [j1, j2, { x: 430, y: 370 }, { x: 670, y: 370 }] },
    ],
  };

  const plan = buildFreePortRouteRenderPlan(route, ["email:in", "push:in", "audit:in"]);
  assert.deepEqual(plan.junctions, [j1, j2]);
  const sharedPieces = plan.pieces.filter(piece => piece.shared);
  assert.equal(sharedPieces.length, 2, "the source trunk and the two-segment shared sub-trunk are each drawn once");
  assert.equal(sharedPieces.filter(piece => piece.points[0].x === j1.x && piece.points[0].y === j1.y).length, 1);
  assert.equal(sharedPieces.find(piece => piece.points[0].x === j1.x && piece.points[0].y === j1.y)?.points.length, 3, "the shared sub-trunk keeps both aligned grid segments");
  assert.ok(plan.pieces.some(piece => !piece.shared && piece.targetPortId === "email:in" && piece.points[0].x === j1.x && piece.points[0].y === j1.y));
  assert.ok(plan.pieces.some(piece => !piece.shared && piece.targetPortId === "push:in" && piece.points[0].x === j2.x && piece.points[0].y === j2.y));
  assert.ok(plan.pieces.some(piece => !piece.shared && piece.targetPortId === "audit:in" && piece.points[0].x === j2.x && piece.points[0].y === j2.y));
});

test("single-target route keeps one ordinary gradient run and has no fan-out marker", () => {
  const route = { id: "single", points: [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 20 }], sections: [{ id: "single", role: "trunk", targetPortId: "target", points: [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 20 }] }] };
  const plan = buildFreePortRouteRenderPlan(route, ["target"]);
  assert.deepEqual(plan.junctions, []);
  assert.equal(plan.pieces.length, 1);
  assert.equal(plan.pieces[0].shared, false);
  assert.equal(plan.pieces[0].targetPortId, "target");
});
