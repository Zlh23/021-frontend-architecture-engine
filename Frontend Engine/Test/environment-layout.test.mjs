import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { calculateGraphLayout } from "../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/graphLayoutEngine.ts";
import { validateEnvironmentLayout } from "../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/environmentLayoutValidator.ts";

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

test("independent verifier rejects missing edges, altered card geometry, wrong ports, and obstacle hits", () => {
  assert.ok(diagnosticsFor(graph => { graph.children[0].edges[0].sections = []; }).some(item => item.code === "missing-route"));
  assert.ok(diagnosticsFor(graph => { graph.children[0].children[0].width += 1; }).some(item => item.code === "fixed-size"));
  assert.ok(diagnosticsFor(graph => { graph.children[0].edges[0].sections[0].startPoint = { x: 28, y: 76 }; }).some(item => item.code === "port-endpoint"));
  assert.ok(diagnosticsFor(graph => { graph.children[0].children[0].x = 170; graph.children[0].edges[0].sections[0].bendPoints = [{ x: 170, y: 76 }]; })
    .some(item => item.code === "obstacle-hit" || item.code === "node-overlap"));
});

test("infeasible Worker result never carries a graph with hidden routes", async () => {
  const request = simpleRequest();
  request.candidates[0].children[0].edges[0].sections = [];
  const result = await calculateGraphLayout(request);
  assert.equal(result.status, "infeasible");
  assert.equal("graph" in result, false);
  assert.ok(result.conflicts.includes("relation:a-to-b"));
  assert.equal(result.searchComplete, false);
});

test("legal Port reordering exchanges fixed slots without changing Port or Domain geometry", () => {
  const request = simpleRequest();
  request.candidates[0].children[0].edges = [];
  const domain = request.candidates[0].children[0].children[0];
  domain.graphPortSlots.push({ id: "a-slot-2", x: 8, y: 52, side: "right" });
  domain.children.push({ id: "interface:a2", x: 8, y: 52, width: 80, height: 24,
    graphPortConstraint: { side: "right", slotId: "a-slot-2" } });
  const output = structuredClone(request.candidates[0]);
  const ports = output.children[0].children[0].children;
  [ports[0].y, ports[1].y] = [ports[1].y, ports[0].y];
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
  assert.ok(result.some(item => item.code === "edge-crossing"), "callback relation crossing the branch set is reported, never hidden");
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
