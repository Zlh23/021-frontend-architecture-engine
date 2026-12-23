import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const packageRoot = new URL("../src/ArchitectureEngine/packages/frontend-engine-ui/", import.meta.url);
const read = path => readFile(new URL(path, packageRoot), "utf8");

test("the layout entry exposes only the workspace layout tree and graph canvases have separate entries", async () => {
  const [manifestText, layout, graphCanvas, freePortCanvas, root, usage] = await Promise.all([
    read("package.json"),
    read("src/layout.ts"),
    read("src/graph-canvas.ts"),
    read("src/free-port-graph-canvas.ts"),
    read("src/index.ts"),
    read("USAGE.md"),
  ]);
  const exports = JSON.parse(manifestText).exports;

  assert.equal(exports["./layout"], "./src/layout.ts");
  assert.equal(exports["./graph-canvas"], "./src/graph-canvas.ts");
  assert.equal(exports["./free-port-graph-canvas"], "./src/free-port-graph-canvas.ts");
  assert.match(layout, /WorkspaceLayoutProvider/);
  assert.match(layout, /WorkspaceLayoutTree/);
  assert.doesNotMatch(layout, /GraphCanvas|engineProfile/);
  assert.match(graphCanvas, /export \{ GraphCanvas/);
  assert.doesNotMatch(graphCanvas, /FreePortGraphCanvas/);
  assert.match(freePortCanvas, /export \{ FreePortGraphCanvas/);
  assert.doesNotMatch(freePortCanvas, /(?<!FreePort)GraphCanvas/);
  assert.match(root, /\.\/graph-canvas/);
  assert.match(root, /\.\/free-port-graph-canvas/);
  assert.match(usage, /@021\/frontend-engine-ui\/layout/);
  assert.match(usage, /@021\/frontend-engine-ui\/graph-canvas/);
  assert.match(usage, /@021\/frontend-engine-ui\/free-port-graph-canvas/);
});
