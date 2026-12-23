import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const packageRoot = new URL("../src/ArchitectureEngine/packages/frontend-engine-ui/src/", import.meta.url);

async function source(relativePath, scriptKind = ts.ScriptKind.TS) {
  const fileName = fileURLToPath(new URL(relativePath, packageRoot));
  const text = await readFile(fileName, "utf8");
  return ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, scriptKind);
}

function objectTypeProperties(file, typeName) {
  const declaration = file.statements.find(statement => ts.isTypeAliasDeclaration(statement) && statement.name.text === typeName);
  assert.ok(declaration, `expected ${typeName} type declaration in ${file.fileName}`);
  assert.ok(ts.isTypeLiteralNode(declaration.type), `${typeName} must be an object type`);
  return declaration.type.members.filter(ts.isPropertySignature).map(property => property.name.getText(file));
}

function exportedNames(file, moduleName) {
  const declarations = file.statements.filter(statement => ts.isExportDeclaration(statement)
    && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
    && statement.moduleSpecifier.text === moduleName);
  assert.ok(declarations.length, `expected export from ${moduleName}`);
  return declarations.flatMap(declaration => declaration.exportClause && ts.isNamedExports(declaration.exportClause)
    ? declaration.exportClause.elements.map(element => element.name.text)
    : []);
}

test("FreePortGraphCanvas exposes host color variables and unified stable-id selection", async () => {
  const [canvas, graphTypes, packageIndex, layoutIndex, graphIndex, example, css] = await Promise.all([
    source("../../../../Layout/FreePortGraphCanvas.tsx", ts.ScriptKind.TSX),
    source("../../../../Algorithms/graph/freePortCore/freePortTypes.ts"),
    source("index.ts"),
    source("../../../../Layout/index.ts"),
    source("../../../../Algorithms/graph/index.ts"),
    source("../../../../app/GraphExamples.tsx", ts.ScriptKind.TSX),
    readFile(new URL("../../../../Layout/FreePortGraphCanvas.module.css", packageRoot), "utf8"),
  ]);

  assert.ok(packageIndex.statements.some(statement => ts.isExportDeclaration(statement) && statement.moduleSpecifier?.getText(packageIndex) === "\"./layout\""), "package root must expose the layout module");
  assert.ok(packageIndex.statements.some(statement => ts.isExportDeclaration(statement) && statement.moduleSpecifier?.getText(packageIndex) === "\"./algorithms\""), "package root must expose the algorithm module");
  assert.ok(exportedNames(graphIndex, "./freePortLayoutCacheIdentity").includes("freePortLayoutCacheKey"), "graph index must export the shared FreePort cache identity");

  assert.deepEqual(objectTypeProperties(canvas, "FreePortGraphCanvasProps"), [
    "graph", "className", "style", "layoutSnapshot", "layoutSnapshotLoading", "layoutSnapshotStatusMessage", "layoutSnapshotFailed",
    "layoutAlgorithmId", "layoutAlgorithmLabel", "backgroundGridSize", "ariaLabel", "onSelect", "onLayout",
  ]);
  assert.deepEqual(objectTypeProperties(canvas, "FreePortGraphSelection"), ["kind", "id"]);
  assert.match(canvas.text, /kind:\s*"node"\s*\|\s*"port"/);
  assert.match(canvas.text, /onSelect\?\.\(\{ kind: "node", id: node\.id \}\)/);
  assert.match(canvas.text, /kind: "port", id: portId/);
  assert.deepEqual(objectTypeProperties(graphTypes, "FreePortNode").filter(name => name === "color"), ["color"]);

  for (const name of ["FreePortGraphCanvas", "FreePortGraphCanvasProps", "FreePortGraphSelection"]) {
    assert.ok(exportedNames(layoutIndex, `./${name === "FreePortGraphCanvas" || name.startsWith("FreePortGraph") ? "FreePortGraphCanvas" : "GraphCanvas"}`).includes(name), `Layout must export ${name}`);
  }
  for (const name of ["FreePortGraphCanvasProps", "FreePortGraphSelection"]) {
    assert.ok(exportedNames(layoutIndex, "./FreePortGraphCanvas").includes(name), `layout index must export ${name}`);
  }
  assert.ok(!packageIndex.text.includes("FreePortPortClickContext"), "obsolete Port callback context is no longer public");
  assert.ok(!graphIndex.statements.some(statement => ts.isExportDeclaration(statement) && statement.moduleSpecifier?.getText(graphIndex) === "\"./FreePortGraphCanvas\""), "algorithm module does not own graph canvas rendering exports");
  assert.match(css, /var\(--fe-free-port-background/, "canvas surface is host-overridable");
  assert.match(css, /var\(--fe-free-port-focus-color/, "interaction focus color is host-overridable");
  assert.match(canvas.text, /getPropertyValue\("--fe-free-port-background"\)/, "PNG export follows the computed host background color");

  const canvasAttributes = [];
  const visit = node => {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(example) === "FreePortGraphCanvas") {
      canvasAttributes.push(node.attributes.properties.filter(ts.isJsxAttribute).map(attribute => attribute.name.getText(example)));
    }
    ts.forEachChild(node, visit);
  };
  visit(example);
  assert.ok(canvasAttributes.length > 0, "Playground must exercise FreePortGraphCanvas");
  for (const attributes of canvasAttributes) {
    assert.ok(attributes.includes("graph"));
    assert.ok(attributes.every(name => ["graph", "ariaLabel", "onSelect", "onLayout", "style", "className"].includes(name)), `unexpected Playground prop: ${attributes.join(", ")}`);
  }
});
