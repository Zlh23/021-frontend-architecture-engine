import assert from "node:assert/strict";
import test from "node:test";
import { FREE_PORT_LAYOUT_ENGINE_VERSION, freePortLayoutCacheKey } from "../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/freePortLayoutCacheIdentity.ts";
import { freePortLayoutSnapshotKey } from "../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/freePortLayout.ts";

test("FreePort cache identity is public and uses the backend engine namespace", () => {
  const graph = {
    nodes: [{ id: "node-a", label: "Node A", width: 120, height: 64, groups: [] }],
    edges: [],
  };
  assert.equal(FREE_PORT_LAYOUT_ENGINE_VERSION, "algorithm-b-node-typescript-v23");
  assert.equal(freePortLayoutCacheKey(graph), `${FREE_PORT_LAYOUT_ENGINE_VERSION}:${freePortLayoutSnapshotKey(graph)}`);
  assert.equal(freePortLayoutCacheKey(graph), freePortLayoutCacheKey(graph));
});
