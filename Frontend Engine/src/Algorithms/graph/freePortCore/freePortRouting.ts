import { GROUP_HEADER_HEIGHT, type IndexedGraph } from "./freePortGeometry.ts";
import { freePortEdgeTargets } from "./freePortGraph.ts";
import type { FreePortBounds, FreePortPortEdge } from "./freePortTypes.ts";
import type { PortPoint, PortRoute, PortRouteSection } from "./routeGeometry.ts";

function rectBlocked(a: PortPoint, b: PortPoint, box: FreePortBounds, clearance = 0): boolean {
  const epsilon = 0.001;
  const left = box.x - clearance + epsilon, right = box.x + box.width + clearance - epsilon;
  const top = box.y - clearance + epsilon, bottom = box.y + box.height + clearance - epsilon;
  if (Math.abs(a.y - b.y) < 0.01) return a.y > top && a.y < bottom && Math.max(Math.min(a.x, b.x), left) < Math.min(Math.max(a.x, b.x), right) - 0.01;
  return a.x > left && a.x < right && Math.max(Math.min(a.y, b.y), top) < Math.min(Math.max(a.y, b.y), bottom) - 0.01;
}

/** Algorithm B rejects every route that re-enters a Node clearance zone. */
export function routeCrossesNode(points: PortPoint[], boxes: Record<string, FreePortBounds>, sourceNodeId: string, targetNodeId: string, spacing: number): boolean {
  for (let segment = 1; segment < points.length; segment += 1) for (const [nodeId, box] of Object.entries(boxes)) {
    if (segment === 1 && nodeId === sourceNodeId) continue;
    if (segment === points.length - 1 && nodeId === targetNodeId) continue;
    if (rectBlocked(points[segment - 1], points[segment], box, spacing)) return true;
  }
  return false;
}

function linkedContainerGroupIds(edge: FreePortPortEdge, index: IndexedGraph): Set<string> {
  return new Set([edge.sourcePortId, ...freePortEdgeTargets(edge)]
    .map(portId => index.nodeByPort.get(portId)?.containerGroupId)
    .filter((groupId): groupId is string => Boolean(groupId)));
}

/** Supply Node and unrelated Group obstacles to Algorithm B's exact router. */
export function routingBoundsForEdge(
  edge: FreePortPortEdge,
  index: IndexedGraph,
  nodeBounds: Record<string, FreePortBounds>,
  groupBounds: Record<string, FreePortBounds>,
): Record<string, FreePortBounds> {
  const linkedGroups = linkedContainerGroupIds(edge, index);
  const unrelatedGroupBounds = Object.fromEntries(Object.entries(groupBounds)
    .filter(([groupId]) => !linkedGroups.has(groupId))
    .map(([groupId, bounds]) => [`__container_group_obstacle__:${groupId}`, bounds]));
  return { ...nodeBounds, ...unrelatedGroupBounds };
}

/** Keep unlinked edges outside Group frames and linked edges away from frame-parallel lanes. */
export function routeSectionsAvoidUnlinkedContainerGroups(
  sections: PortRouteSection[],
  edge: FreePortPortEdge,
  index: IndexedGraph,
  groupBounds: Record<string, FreePortBounds>,
): boolean {
  const linkedGroups = linkedContainerGroupIds(edge, index);
  for (const [groupId, bounds] of Object.entries(groupBounds)) {
    if (linkedGroups.has(groupId)) {
      const endpointGroupIds = [edge.sourcePortId, ...freePortEdgeTargets(edge)]
        .map(portId => index.nodeByPort.get(portId)?.containerGroupId);
      const isInternalGroupEdge = endpointGroupIds.length > 0
        && endpointGroupIds.every(endpointGroupId => endpointGroupId === groupId);
      if (isInternalGroupEdge) {
        // An internal relation must stay strictly within its own frame. Strict
        // containment rejects both crossing the frame and touching its border.
        const inset = 0.01;
        for (const section of sections) for (const point of section.points) {
          if (point.x <= bounds.x + inset || point.x >= bounds.x + bounds.width - inset
            || point.y <= bounds.y + inset || point.y >= bounds.y + bounds.height - inset) return false;
        }
        continue;
      }
      const clearance = index.spacing;
      for (const section of sections) for (let segment = 1; segment < section.points.length; segment += 1) {
        const start = section.points[segment - 1], end = section.points[segment];
        const horizontal = Math.abs(start.y - end.y) < 0.01;
        const vertical = Math.abs(start.x - end.x) < 0.01;
        const overlapsX = Math.max(Math.min(start.x, end.x), bounds.x - clearance)
          < Math.min(Math.max(start.x, end.x), bounds.x + bounds.width + clearance) - 0.01;
        const overlapsY = Math.max(Math.min(start.y, end.y), bounds.y - clearance)
          < Math.min(Math.max(start.y, end.y), bounds.y + bounds.height + clearance) - 0.01;
        if (horizontal && overlapsX && (Math.abs(start.y - bounds.y) < clearance - 1e-6
          || Math.abs(start.y - (bounds.y + bounds.height)) < clearance - 1e-6)) return false;
        if (vertical && overlapsY && (Math.abs(start.x - bounds.x) < clearance - 1e-6
          || Math.abs(start.x - (bounds.x + bounds.width)) < clearance - 1e-6)) return false;
      }
      continue;
    }
    for (const section of sections) for (let segment = 1; segment < section.points.length; segment += 1) {
      const clearance = Math.max(0, index.spacing - 1e-6);
      const left = bounds.x - clearance, right = bounds.x + bounds.width + clearance;
      const top = bounds.y - clearance, bottom = bounds.y + bounds.height + clearance;
      const tolerance = 0.01;
      const touchesFrame = (point: PortPoint) => point.x > left + tolerance && point.x < right - tolerance
        && point.y > top + tolerance && point.y < bottom - tolerance;
      const start = section.points[segment - 1], end = section.points[segment];
      if (touchesFrame(start) || touchesFrame(end) || rectBlocked(start, end, bounds, clearance)) return false;
    }
  }
  return true;
}

export function routeAvoidsUnlinkedContainerGroups(
  route: PortRoute,
  edge: FreePortPortEdge,
  index: IndexedGraph,
  groupBounds: Record<string, FreePortBounds>,
): boolean {
  return routeSectionsAvoidUnlinkedContainerGroups(
    route.sections ?? [{ id: route.id, role: "trunk", points: route.points }], edge, index, groupBounds,
  );
}

function countTreeBends(sections: PortRouteSection[], junctions: PortPoint[]): number {
  const key = (point: PortPoint) => `${Math.round(point.x * 100) / 100},${Math.round(point.y * 100) / 100}`;
  const junctionKeys = new Set(junctions.map(key));
  const vertices = new Map<string, { neighbors: Map<string, "h" | "v"> }>();
  for (const section of sections) for (let i = 1; i < section.points.length; i += 1) {
    const a = section.points[i - 1], b = section.points[i], ak = key(a), bk = key(b);
    if (ak === bk) continue;
    const orientation = Math.abs(a.y - b.y) < 0.01 ? "h" : "v";
    for (const [own, other] of [[ak, bk], [bk, ak]]) {
      let vertex = vertices.get(own);
      if (!vertex) { vertex = { neighbors: new Map() }; vertices.set(own, vertex); }
      vertex.neighbors.set(other, orientation);
    }
  }
  let bends = 0;
  for (const [vertexKey, vertex] of vertices) {
    if (junctionKeys.has(vertexKey) || vertex.neighbors.size !== 2) continue;
    const orientations = [...vertex.neighbors.values()];
    if (orientations[0] !== orientations[1]) bends += 1;
  }
  return bends;
}

/** Count one-to-many route bends over each complete source-to-target path. */
export function countFreePortTreeBendsWithBranchTurns(sections: PortRouteSection[], junctions: PortPoint[]): number {
  const key = (point: PortPoint) => `${Math.round(point.x * 100) / 100},${Math.round(point.y * 100) / 100}`;
  const orientation = (from: PortPoint, to: PortPoint) => Math.abs(from.y - to.y) < 0.01 ? "h" : "v";
  const junctionKeys = new Set(junctions.map(key));
  const incomingTrunks = new Map<string, PortRouteSection>();
  for (const section of sections) {
    if (section.role === "trunk" && section.points.length > 1) incomingTrunks.set(key(section.points.at(-1)!), section);
  }
  const prefixCache = new Map<string, PortRouteSection[]>();
  const prefixToJunction = (junction: PortPoint, visiting = new Set<string>()): PortRouteSection[] => {
    const junctionKey = key(junction), cached = prefixCache.get(junctionKey);
    if (cached) return cached;
    if (visiting.has(junctionKey)) return [];
    const incoming = incomingTrunks.get(junctionKey);
    if (!incoming) return [];
    const nextVisiting = new Set(visiting).add(junctionKey);
    const start = incoming.points[0];
    const prefix = junctionKeys.has(key(start)) ? prefixToJunction(start, nextVisiting) : [];
    const result = [...prefix, incoming];
    prefixCache.set(junctionKey, result);
    return result;
  };
  const countPathTurns = (points: PortPoint[]) => {
    const compact = points.filter((point, index) => index === 0 || key(point) !== key(points[index - 1]));
    let turns = 0;
    for (let index = 1; index < compact.length - 1; index += 1) {
      if (orientation(compact[index - 1], compact[index]) !== orientation(compact[index], compact[index + 1])) turns += 1;
    }
    return turns;
  };
  const branches = sections.filter(section => section.role === "branch" && section.targetPortId && section.points.length > 1);
  if (!branches.length) return countTreeBends(sections, junctions);
  return branches.reduce((sum, branch) => {
    const prefix = junctionKeys.has(key(branch.points[0])) ? prefixToJunction(branch.points[0]) : [];
    const path = [...prefix, branch].flatMap((section, index) => index === 0 ? section.points : section.points.slice(1));
    return sum + countPathTurns(path);
  }, 0);
}
