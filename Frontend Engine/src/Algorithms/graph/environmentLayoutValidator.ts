import type { ElkExtendedEdge, ElkNode } from "elkjs";
import type { GraphInputNode, GraphLayoutDiagnostic, GraphLayoutRequest, GraphPortConstraint, GraphPortSlot } from "./graphTypes.ts";

type Point = { x: number; y: number };
type Rect = Point & { width: number; height: number };
type NodeRef = { node: GraphInputNode; parent?: GraphInputNode; rect: Rect };
type EdgeRef = { edge: ElkExtendedEdge; origin: Point };
type RouteRef = { edgeId: string; sourceId: string; targetId: string; points: Point[] };
const EPSILON = 0.01;

function nodesOf(root: ElkNode): Map<string, NodeRef> {
  const result = new Map<string, NodeRef>();
  const visit = (node: ElkNode, parent: GraphInputNode | undefined, origin: Point) => {
    for (const child of node.children || []) {
      const childOrigin = { x: origin.x + (child.x || 0), y: origin.y + (child.y || 0) };
      if (child.id) result.set(child.id, { node: child as GraphInputNode, parent, rect: {
        x: childOrigin.x, y: childOrigin.y, width: child.width || 0, height: child.height || 0,
      } });
      visit(child, child as GraphInputNode, childOrigin);
    }
  };
  visit(root, undefined, { x: 0, y: 0 });
  return result;
}

function edgesOf(root: ElkNode): EdgeRef[] {
  const result: EdgeRef[] = [];
  const visit = (node: ElkNode, origin: Point) => {
    for (const edge of node.edges || []) result.push({ edge, origin });
    for (const child of node.children || []) visit(child, { x: origin.x + (child.x || 0), y: origin.y + (child.y || 0) });
  };
  visit(root, { x: 0, y: 0 });
  return result;
}

function inputNodes(request: GraphLayoutRequest): Map<string, NodeRef> {
  const candidate = structuredClone(request.candidates[0]);
  const applyMeasured = (node: ElkNode) => {
    const size = node.id ? request.measuredNodeSizes?.[node.id] : undefined;
    if (size) { node.width = size.width; node.height = size.height; }
    for (const child of node.children || []) applyMeasured(child);
  };
  applyMeasured(candidate);
  return nodesOf(candidate);
}

function expectedEdges(request: GraphLayoutRequest): Map<string, { sourceId: string; targetId: string }> {
  const result = new Map<string, { sourceId: string; targetId: string }>();
  for (const candidate of request.candidates) for (const { edge } of edgesOf(candidate)) {
    if (!edge.id || !edge.sources?.[0] || !edge.targets?.[0]) continue;
    if (edge.sources.length !== 1 || edge.targets.length !== 1) result.set(`invalid-cardinality:${edge.id}`, {
      sourceId: edge.sources[0], targetId: edge.targets[0],
    });
    const previous = result.get(edge.id);
    const next = { sourceId: edge.sources[0], targetId: edge.targets[0] };
    if (previous && (previous.sourceId !== next.sourceId || previous.targetId !== next.targetId)) {
      result.set(`duplicate:${edge.id}`, next);
    } else result.set(edge.id, next);
  }
  return result;
}

function equal(a: Point, b: Point): boolean {
  return Math.abs(a.x - b.x) <= EPSILON && Math.abs(a.y - b.y) <= EPSILON;
}

function onSide(point: Point, rect: Rect, side: GraphPortConstraint["side"]): boolean {
  const middle = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  switch (side) {
    case "left": return Math.abs(point.x - rect.x) <= EPSILON && Math.abs(point.y - middle.y) <= EPSILON;
    case "right": return Math.abs(point.x - rect.x - rect.width) <= EPSILON && Math.abs(point.y - middle.y) <= EPSILON;
    case "top": return Math.abs(point.y - rect.y) <= EPSILON && Math.abs(point.x - middle.x) <= EPSILON;
    case "bottom": return Math.abs(point.y - rect.y - rect.height) <= EPSILON && Math.abs(point.x - middle.x) <= EPSILON;
  }
}

function pointOnRect(point: Point, rect: Rect): boolean {
  const within = point.x >= rect.x - EPSILON && point.x <= rect.x + rect.width + EPSILON
    && point.y >= rect.y - EPSILON && point.y <= rect.y + rect.height + EPSILON;
  return within && (Math.abs(point.x - rect.x) <= EPSILON || Math.abs(point.x - rect.x - rect.width) <= EPSILON
    || Math.abs(point.y - rect.y) <= EPSILON || Math.abs(point.y - rect.y - rect.height) <= EPSILON);
}

function strictlyOverlaps(a: Rect, b: Rect): boolean {
  return Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > EPSILON
    && Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > EPSILON;
}

function segmentCrosses(a: Point, b: Point, c: Point, d: Point): boolean {
  const horizontalAB = Math.abs(a.y - b.y) <= EPSILON;
  const verticalAB = Math.abs(a.x - b.x) <= EPSILON;
  const horizontalCD = Math.abs(c.y - d.y) <= EPSILON;
  const verticalCD = Math.abs(c.x - d.x) <= EPSILON;
  if (horizontalAB && verticalCD) {
    const point = { x: c.x, y: a.y };
    const within = (value: number, first: number, second: number) => value >= Math.min(first, second) - EPSILON && value <= Math.max(first, second) + EPSILON;
    return within(point.x, a.x, b.x) && within(point.y, c.y, d.y)
      && !([a, b].some(item => equal(item, point)) && [c, d].some(item => equal(item, point)));
  }
  if (verticalAB && horizontalCD) return segmentCrosses(c, d, a, b);
  if (horizontalAB && horizontalCD && Math.abs(a.y - c.y) <= EPSILON) {
    return Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x)) - Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x)) > EPSILON;
  }
  if (verticalAB && verticalCD && Math.abs(a.x - c.x) <= EPSILON) {
    return Math.min(Math.max(a.y, b.y), Math.max(c.y, d.y)) - Math.max(Math.min(a.y, b.y), Math.min(c.y, d.y)) > EPSILON;
  }
  return !(horizontalAB || verticalAB || horizontalCD || verticalCD);
}

function segmentHitsRect(a: Point, b: Point, rect: Rect): boolean {
  if (Math.abs(a.y - b.y) <= EPSILON) return a.y > rect.y + EPSILON && a.y < rect.y + rect.height - EPSILON
    && Math.max(Math.min(a.x, b.x), rect.x) < Math.min(Math.max(a.x, b.x), rect.x + rect.width) - EPSILON;
  if (Math.abs(a.x - b.x) <= EPSILON) return a.x > rect.x + EPSILON && a.x < rect.x + rect.width - EPSILON
    && Math.max(Math.min(a.y, b.y), rect.y) < Math.min(Math.max(a.y, b.y), rect.y + rect.height) - EPSILON;
  return true;
}

function terminalLeavesOwner(point: Point, adjacent: Point, owner: Rect, side: GraphPortConstraint["side"]): boolean {
  if (side === "left") return Math.abs(point.y - adjacent.y) <= EPSILON && point.x > owner.x && adjacent.x < owner.x - EPSILON;
  if (side === "right") return Math.abs(point.y - adjacent.y) <= EPSILON && point.x < owner.x + owner.width && adjacent.x > owner.x + owner.width + EPSILON;
  if (side === "top") return Math.abs(point.x - adjacent.x) <= EPSILON && point.y > owner.y && adjacent.y < owner.y - EPSILON;
  return Math.abs(point.x - adjacent.x) <= EPSILON && point.y < owner.y + owner.height && adjacent.y > owner.y + owner.height + EPSILON;
}

function terminalEntersOwner(point: Point, adjacent: Point, owner: Rect, side: GraphPortConstraint["side"]): boolean {
  return terminalLeavesOwner(point, adjacent, owner, side);
}

function frameBoundaryCrossings(points: Point[], frame: Rect): { count: number; overlaps: boolean } {
  const intersections = new Set<string>();
  let overlaps = false;
  const add = (point: Point) => intersections.add(`${Math.round(point.x * 100) / 100},${Math.round(point.y * 100) / 100}`);
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1], b = points[index];
    if (Math.abs(a.y - b.y) <= EPSILON) {
      if (Math.abs(a.y - frame.y) <= EPSILON || Math.abs(a.y - frame.y - frame.height) <= EPSILON) {
        if (Math.min(Math.max(a.x, b.x), frame.x + frame.width) - Math.max(Math.min(a.x, b.x), frame.x) > EPSILON) overlaps = true;
      } else if (a.y > frame.y && a.y < frame.y + frame.height) {
        for (const x of [frame.x, frame.x + frame.width]) if (x >= Math.min(a.x, b.x) - EPSILON && x <= Math.max(a.x, b.x) + EPSILON) add({ x, y: a.y });
      }
    } else if (Math.abs(a.x - b.x) <= EPSILON) {
      if (Math.abs(a.x - frame.x) <= EPSILON || Math.abs(a.x - frame.x - frame.width) <= EPSILON) {
        if (Math.min(Math.max(a.y, b.y), frame.y + frame.height) - Math.max(Math.min(a.y, b.y), frame.y) > EPSILON) overlaps = true;
      } else if (a.x > frame.x && a.x < frame.x + frame.width) {
        for (const y of [frame.y, frame.y + frame.height]) if (y >= Math.min(a.y, b.y) - EPSILON && y <= Math.max(a.y, b.y) + EPSILON) add({ x: a.x, y });
      }
    } else overlaps = true;
  }
  return { count: intersections.size, overlaps };
}

function pathOf(edge: ElkExtendedEdge, origin: Point): Point[][] {
  return (edge.sections || []).map(section => [section.startPoint, ...(section.bendPoints || []), section.endPoint]
    .map(point => ({ x: point.x + origin.x, y: point.y + origin.y })));
}

function isAncestor(ancestor: NodeRef, descendant: NodeRef | undefined, all: Map<string, NodeRef>): boolean {
  let current = descendant?.parent;
  while (current?.id) {
    if (current === ancestor.node) return true;
    current = all.get(current.id)?.parent;
  }
  return false;
}

function diagnostic(code: string, message: string, edgeIds: string[] = [], nodeIds: string[] = []): GraphLayoutDiagnostic {
  return { code, message, edgeIds: [...new Set(edgeIds)], nodeIds: [...new Set(nodeIds)] };
}

/**
 * Validate a proposed Environment drawing independently from the search and
 * route scoring code. A candidate may be returned as success only if this
 * verifier finds no hard-constraint violations.
 */
export function validateEnvironmentLayout(request: GraphLayoutRequest, graph: ElkNode): GraphLayoutDiagnostic[] {
  const diagnostics: GraphLayoutDiagnostic[] = [];
  const expected = expectedEdges(request);
  const actualRefs = edgesOf(graph);
  const actualById = new Map<string, EdgeRef[]>();
  for (const ref of actualRefs) actualById.set(ref.edge.id || "", [...(actualById.get(ref.edge.id || "") || []), ref]);
  for (const [edgeId, endpoints] of expected) {
    const refs = actualById.get(edgeId) || [];
    if (refs.length !== 1) {
      diagnostics.push(diagnostic("relationship-cardinality", `Expected exactly one output edge for input relationship "${edgeId}"; found ${refs.length}.`, [edgeId]));
      continue;
    }
    const ref = refs[0];
    if (ref.edge.sources?.length !== 1 || ref.edge.targets?.length !== 1
      || ref.edge.sources?.[0] !== endpoints.sourceId || ref.edge.targets?.[0] !== endpoints.targetId) {
      diagnostics.push(diagnostic("endpoint-identity", `Relationship "${edgeId}" no longer connects its input source and target.`, [edgeId], [endpoints.sourceId, endpoints.targetId]));
    }
    if (ref.edge.sections?.length !== 1 || ref.edge.sections.some(section => {
      const points = [section.startPoint, ...(section.bendPoints || []), section.endPoint];
      return points.length < 2 || points.some(point => !Number.isFinite(point.x) || !Number.isFinite(point.y));
    })) diagnostics.push(diagnostic("missing-route", `Relationship "${edgeId}" has no complete finite route.`, [edgeId]));
  }
  for (const edgeId of actualById.keys()) if (edgeId && !expected.has(edgeId)) {
    diagnostics.push(diagnostic("unexpected-relationship", `Output contains unrequested relationship "${edgeId}".`, [edgeId]));
  }

  const originalNodes = inputNodes(request);
  const outputNodes = nodesOf(graph);
  for (const [id, original] of originalNodes) {
    const output = outputNodes.get(id);
    if (!output) {
      diagnostics.push(diagnostic("missing-node", `Input node "${id}" is missing from the layout.`, [], [id]));
      continue;
    }
    if (original.parent?.id !== output.parent?.id) {
      diagnostics.push(diagnostic("parent-identity", `Node "${id}" changed its input container.`, [], [id, original.parent?.id || "", output.parent?.id || ""]));
    }
    if (Math.abs(output.rect.width - original.rect.width) > EPSILON || Math.abs(output.rect.height - original.rect.height) > EPSILON) {
      diagnostics.push(diagnostic("fixed-size", `Node "${id}" changed its fixed input size.`, [], [id]));
    }
    const constraint = original.node.graphPortConstraint;
    if (id.startsWith("interface:") && (!constraint || !original.parent?.graphPortSlots?.length)) {
      diagnostics.push(diagnostic("port-contract", `Interface Port "${id}" requires an explicit fixed side and owner slot set.`, [], [id, original.parent?.id || ""]));
    }
    if (constraint) {
      const owner = output.parent;
      const ownerOutput = owner?.id ? outputNodes.get(owner.id) : undefined;
      const ownerInput = owner?.id ? originalNodes.get(owner.id) : undefined;
      const selectedConstraint = output.node.graphPortConstraint || constraint;
      const slot = ownerInput?.node.graphPortSlots?.find((item: GraphPortSlot) => item.id === selectedConstraint.slotId);
      const legal = ownerInput?.node.graphPortSlots || [];
      const matching = legal.filter((candidate: GraphPortSlot) => candidate.side === constraint.side);
      const verticalSide = constraint.side === "left" || constraint.side === "right";
      const fixedCrossAxis = verticalSide
        ? Math.abs((output.node.x || 0) - (original.node.x || 0)) <= EPSILON
        : Math.abs((output.node.y || 0) - (original.node.y || 0)) <= EPSILON;
      const rankMatches = slot && (verticalSide
        ? Math.abs((output.node.y || 0) - slot.y) <= EPSILON
        : Math.abs((output.node.x || 0) - slot.x) <= EPSILON);
      if (!slot || selectedConstraint.side !== constraint.side || slot.side !== constraint.side
        || !matching.includes(slot) || !fixedCrossAxis || !rankMatches || !ownerOutput) {
        diagnostics.push(diagnostic("port-slot", `Port "${id}" is outside its fixed legal ${constraint.side} slots.`, [], [id, owner?.id || ""]));
      }
    }
  }

  for (const [id, original] of originalNodes) {
    const slots = original.node.graphPortSlots || [];
    if (!slots.length) continue;
    const owner = outputNodes.get(id);
    const used = new Set<string>();
    for (const child of owner?.node.children || []) {
      const childInput = child.id ? originalNodes.get(child.id) : undefined;
      if (!childInput?.node.graphPortConstraint) continue;
      const constraint = childInput.node.graphPortConstraint;
      const assignedConstraint = (child as GraphInputNode).graphPortConstraint || constraint;
      const assigned = slots.find((slot: GraphPortSlot) => slot.id === assignedConstraint.slotId && slot.side === constraint.side);
      if (!assigned || used.has(assigned.id)) diagnostics.push(diagnostic("port-slot-uniqueness", `Port slots on "${id}" are not a one-to-one assignment.`, [], [id, child.id || ""]));
      else used.add(assigned.id);
    }
  }

  const siblings = new Map<string, NodeRef[]>();
  for (const item of outputNodes.values()) {
    if (!item.parent?.id) continue;
    siblings.set(item.parent.id, [...(siblings.get(item.parent.id) || []), item]);
  }
  for (const [parentId, group] of siblings) for (let first = 0; first < group.length; first += 1) {
    for (let second = first + 1; second < group.length; second += 1) if (strictlyOverlaps(group[first].rect, group[second].rect)) {
      diagnostics.push(diagnostic("node-overlap", `Sibling nodes overlap inside "${parentId}".`, [], [group[first].node.id || "", group[second].node.id || ""]));
    }
  }

  const routeRefs: RouteRef[] = [];
  for (const ref of actualRefs) {
    const edgeId = ref.edge.id || "";
    const sourceId = ref.edge.sources?.[0] || "";
    const targetId = ref.edge.targets?.[0] || "";
    const source = outputNodes.get(sourceId), target = outputNodes.get(targetId);
    if (!source || !target) {
      if (expected.has(edgeId)) diagnostics.push(diagnostic("endpoint-node", `Relationship "${edgeId}" references a missing endpoint node.`, [edgeId], [sourceId, targetId]));
      continue;
    }
    const constraintFor = (id: string) => originalNodes.get(id)?.node.graphPortConstraint;
    for (const points of pathOf(ref.edge, ref.origin)) {
      if (points.length < 2) continue;
      const sourceConstraint = constraintFor(sourceId);
      const targetConstraint = constraintFor(targetId);
      const sourceOk = sourceId.startsWith("interface-junction:")
        ? equal(points[0], { x: source.rect.x + source.rect.width / 2, y: source.rect.y + source.rect.height / 2 })
        : sourceConstraint ? onSide(points[0], source.rect, sourceConstraint.side) : pointOnRect(points[0], source.rect);
      const targetOk = targetId.startsWith("interface-junction:")
        ? equal(points.at(-1)!, { x: target.rect.x + target.rect.width / 2, y: target.rect.y + target.rect.height / 2 })
        : targetConstraint ? onSide(points.at(-1)!, target.rect, targetConstraint.side) : pointOnRect(points.at(-1)!, target.rect);
      if (!sourceOk || !targetOk) diagnostics.push(diagnostic("port-endpoint", `Relationship "${edgeId}" does not terminate on its exact constrained port.`, [edgeId], [sourceId, targetId]));
      if (sourceConstraint && source.parent?.id && /^(domain:|peer-environment:|peer-external-environment:)/.test(source.parent.id)) {
        const owner = outputNodes.get(source.parent.id);
        const reachesOwner = target.node.id === source.parent.id;
        if (owner && !(reachesOwner
          ? terminalEntersOwner(points[0], points[1], owner.rect, sourceConstraint.side)
          : terminalLeavesOwner(points[0], points[1], owner.rect, sourceConstraint.side))) {
          diagnostics.push(diagnostic("owner-exit", `Relationship "${edgeId}" does not leave its source container through the Port's fixed side.`, [edgeId], [sourceId, source.parent.id]));
        }
      }
      if (targetConstraint && target.parent?.id && /^(domain:|peer-environment:|peer-external-environment:)/.test(target.parent.id)) {
        const owner = outputNodes.get(target.parent.id);
        const leavesOwner = source.node.id === target.parent.id;
        const previous = points.at(-2)!;
        const endpoint = points.at(-1)!;
        if (owner && !(leavesOwner
          ? terminalLeavesOwner(endpoint, previous, owner.rect, targetConstraint.side)
          : terminalEntersOwner(endpoint, previous, owner.rect, targetConstraint.side))) {
          diagnostics.push(diagnostic("owner-entry", `Relationship "${edgeId}" does not enter its target container through the Port's fixed side.`, [edgeId], [targetId, target.parent.id]));
        }
      }
      for (let index = 1; index < points.length; index += 1) {
        if (Math.abs(points[index - 1].x - points[index].x) > EPSILON && Math.abs(points[index - 1].y - points[index].y) > EPSILON) {
          diagnostics.push(diagnostic("non-orthogonal", `Relationship "${edgeId}" contains a diagonal segment.`, [edgeId]));
          break;
        }
      }
      routeRefs.push({ edgeId, sourceId, targetId, points });
      const frame = outputNodes.get("environment-frame");
      if (frame) {
        const sourceInside = isAncestor(frame, source, outputNodes);
        const targetInside = isAncestor(frame, target, outputNodes);
        const crossing = frameBoundaryCrossings(points, frame.rect);
        const expectedCrossings = sourceInside === targetInside ? 0 : 1;
        const markedBoundary = source.node.graphBoundary === true || target.node.graphBoundary === true;
        if (crossing.overlaps || crossing.count !== expectedCrossings || (expectedCrossings > 0 && !markedBoundary)) {
          diagnostics.push(diagnostic("environment-boundary", `Relationship "${edgeId}" crosses the Environment boundary outside its single modeled Interface channel.`, [edgeId], [sourceId, targetId, "environment-frame"]));
        }
      }
      for (const obstacle of outputNodes.values()) {
        const obstacleId = obstacle.node.id || "";
        if (!obstacleId || obstacleId === sourceId || obstacleId === targetId) continue;
        if (isAncestor(obstacle, source, outputNodes) || isAncestor(obstacle, target, outputNodes)) continue;
        if (points.some((point, index) => index > 0 && segmentHitsRect(points[index - 1], point, obstacle.rect))) {
          diagnostics.push(diagnostic("obstacle-hit", `Relationship "${edgeId}" crosses unrelated node/container "${obstacleId}".`, [edgeId], [obstacleId]));
          break;
        }
      }
    }
  }
  const fanoutTrunks = actualRefs.map(ref => ref.edge).filter(edge => edge.id?.startsWith("interface-fanout-trunk:"));
  for (const trunk of fanoutTrunks) {
    const junctionId = trunk.targets?.[0] || "";
    const branches = actualRefs.map(ref => ref.edge).filter(edge => edge.sources?.[0] === junctionId);
    if (!junctionId.startsWith("interface-junction:") || branches.length < 2) {
      diagnostics.push(diagnostic("junction-topology", `Shared trunk "${trunk.id || ""}" has no explicit junction with at least two branches.`, [trunk.id || ""]));
    }
  }
  return diagnostics;
}

/** Count crossing pairs as a soft layout objective, separate from hard validity. */
export function listEnvironmentCrossingPairs(graph: ElkNode): Array<[string, string]> {
  const refs: RouteRef[] = [];
  for (const { edge, origin } of edgesOf(graph)) {
    for (const points of pathOf(edge, origin)) refs.push({
      edgeId: edge.id || "",
      sourceId: edge.sources?.[0] || "",
      targetId: edge.targets?.[0] || "",
      points,
    });
  }
  const crossings: Array<[string, string]> = [];
  for (let first = 0; first < refs.length; first += 1) for (let second = first + 1; second < refs.length; second += 1) {
    const a = refs[first], b = refs[second];
    if (a.edgeId === b.edgeId) continue;
    const sharedTree = (a.sourceId === b.sourceId && a.sourceId.startsWith("interface-junction:"))
      || (a.targetId === b.sourceId && a.targetId.startsWith("interface-junction:"))
      || (b.targetId === a.sourceId && b.targetId.startsWith("interface-junction:"));
    let crosses = false;
    for (let i = 1; i < a.points.length && !crosses; i += 1) for (let j = 1; j < b.points.length; j += 1) {
      if (!segmentCrosses(a.points[i - 1], a.points[i], b.points[j - 1], b.points[j])) continue;
      const sharedEndpoint = equal(a.points[i - 1], b.points[j - 1]) || equal(a.points[i - 1], b.points[j])
        || equal(a.points[i], b.points[j - 1]) || equal(a.points[i], b.points[j]);
      if (!(sharedTree && sharedEndpoint)) crosses = true;
    }
    if (crosses) crossings.push([a.edgeId, b.edgeId]);
  }
  return crossings;
}

export function countEnvironmentCrossings(graph: ElkNode): number {
  return listEnvironmentCrossingPairs(graph).length;
}

export function environmentLayoutConflicts(diagnostics: GraphLayoutDiagnostic[]): string[] {
  return [...new Set(diagnostics.flatMap(item => item.edgeIds))];
}
