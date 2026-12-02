import { containerGroupBounds, facingSide, GROUP_HEADER_HEIGHT, geometryFor, type IndexedGraph } from "./freePortGeometry.ts";
import { DEFAULT_FREE_PORT_SPACING, FREE_PORT_BEND_LENGTH_EQUIVALENT_PX, deriveFreePortJunctions, freePortEdgeTargets, isFreePortNodeEdge, isFreePortNodeEdgeAnchorGroup, measureFreePortNodeSize, measureFreePortTextWidth, resolveFreePortPortRole } from "./freePortGraph.ts";
import type { FreePortBounds, FreePortContainerGroup, FreePortEdge, FreePortGraph, FreePortGroup, FreePortLayout, FreePortLayoutResult, FreePortNode, FreePortNodeEdge, FreePortPortEdge, FreePortPortRole, FreePortRoutedGraph, FreePortSide } from "./freePortTypes.ts";
import { layoutNodeHeight } from "./freePortSeeds.ts";
import { countOrthogonalRouteCrossings, type PortPoint, type PortRoute, type PortRouteSection } from "./portOrdering.ts";

export const vectorForSide = (side: FreePortSide): PortPoint => side === "east" ? { x: 1, y: 0 } : side === "west" ? { x: -1, y: 0 } : side === "north" ? { x: 0, y: -1 } : { x: 0, y: 1 };


export function rectBlocked(a: PortPoint, b: PortPoint, box: FreePortBounds, clearance = 0): boolean {
  // Decimal Node positions can land exactly on the required route clearance.
  // Ignore sub-pixel roundoff at that boundary instead of rejecting legal paths.
  const epsilon = 0.001;
  const left = box.x - clearance + epsilon, right = box.x + box.width + clearance - epsilon;
  const top = box.y - clearance + epsilon, bottom = box.y + box.height + clearance - epsilon;
  if (Math.abs(a.y - b.y) < 0.01) return a.y > top && a.y < bottom && Math.max(Math.min(a.x, b.x), left) < Math.min(Math.max(a.x, b.x), right) - 0.01;
  return a.x > left && a.x < right && Math.max(Math.min(a.y, b.y), top) < Math.min(Math.max(a.y, b.y), bottom) - 0.01;
}


export function hasImmediateBacktrack(points: PortPoint[]): boolean {
  const compact = points.filter((point, index) => index === 0 || Math.hypot(point.x - points[index - 1].x, point.y - points[index - 1].y) > 0.01);
  for (let index = 1; index < compact.length - 1; index += 1) {
    const previous = compact[index - 1], current = compact[index], next = compact[index + 1];
    if ((Math.abs(previous.y - current.y) < 0.01 && Math.abs(next.y - current.y) < 0.01 && (current.x - previous.x) * (next.x - current.x) < -0.01)
      || (Math.abs(previous.x - current.x) < 0.01 && Math.abs(next.x - current.x) < 0.01 && (current.y - previous.y) * (next.y - current.y) < -0.01)) return true;
  }
  return false;
}


export function routeCandidates(source: PortPoint, target: PortPoint, boxes: FreePortBounds[], startSide: FreePortSide, endSide: FreePortSide, spacing: number, existingRoutes: PortRoute[] = [], guides: { xs?: number[]; ys?: number[] } = {}): PortPoint[][] {
  const startNormal = vectorForSide(startSide), endNormal = vectorForSide(endSide);
  const start = { x: source.x + startNormal.x * spacing, y: source.y + startNormal.y * spacing };
  const end = { x: target.x + endNormal.x * spacing, y: target.y + endNormal.y * spacing };
  const xs = new Set([start.x, end.x]);
  const ys = new Set([start.y, end.y]);
  const minX = Math.min(...boxes.map(box => box.x)) - spacing, maxX = Math.max(...boxes.map(box => box.x + box.width)) + spacing;
  const minY = Math.min(...boxes.map(box => box.y)) - spacing, maxY = Math.max(...boxes.map(box => box.y + box.height)) + spacing;
  xs.add(minX); xs.add(maxX); ys.add(minY); ys.add(maxY);
  // Keep explicit outer corridors in the route candidate set. A crossing-free
  // route may need to leave the local source/target corridor, travel around a
  // whole obstacle cluster, and approach the destination from its opposite
  // side. Only using the nearest obstacle rails made these global detours
  // disappear before the full route-set scorer could compare them.
  const outerXs = [minX - spacing, maxX + spacing];
  const outerYs = [minY - spacing, maxY + spacing];
  for (const x of outerXs) xs.add(x);
  for (const y of outerYs) ys.add(y);
  for (const box of boxes) { xs.add(box.x - spacing); xs.add(box.x + box.width + spacing); ys.add(box.y - spacing); ys.add(box.y + box.height + spacing); }
  for (const x of guides.xs ?? []) xs.add(x);
  for (const y of guides.ys ?? []) ys.add(y);
  const horizontalLanes: Array<{ y: number; distance: number }> = [], verticalLanes: Array<{ x: number; distance: number }> = [];
  const cornerLanesX: Array<{ x: number; distance: number }> = [], cornerLanesY: Array<{ y: number; distance: number }> = [];
  const routeCorners: Array<{ point: PortPoint; distance: number }> = [];
  const routeMinX = Math.min(source.x, target.x), routeMaxX = Math.max(source.x, target.x);
  const routeMinY = Math.min(source.y, target.y), routeMaxY = Math.max(source.y, target.y);
  for (const route of existingRoutes) {
    for (const point of route.points) {
      if (point.x >= routeMinX - spacing && point.x <= routeMaxX + spacing
        && point.y >= routeMinY - spacing && point.y <= routeMaxY + spacing) {
        routeCorners.push({ point, distance: Math.hypot(point.x - (source.x + target.x) / 2, point.y - (source.y + target.y) / 2) });
      }
      if (point.x >= routeMinX - spacing && point.x <= routeMaxX + spacing) {
        cornerLanesX.push({ x: point.x - spacing, distance: Math.abs(point.x - (source.x + target.x) / 2) });
        cornerLanesX.push({ x: point.x + spacing, distance: Math.abs(point.x - (source.x + target.x) / 2) });
      }
      if (point.y >= routeMinY - spacing && point.y <= routeMaxY + spacing) {
        cornerLanesY.push({ y: point.y - spacing, distance: Math.abs(point.y - (source.y + target.y) / 2) });
        cornerLanesY.push({ y: point.y + spacing, distance: Math.abs(point.y - (source.y + target.y) / 2) });
      }
    }
    for (let index = 1; index < route.points.length; index += 1) {
      const a = route.points[index - 1], b = route.points[index];
    if (Math.abs(a.y - b.y) < 0.01 && Math.max(Math.min(a.x, b.x), routeMinX) < Math.min(Math.max(a.x, b.x), routeMaxX)) {
      horizontalLanes.push({ y: a.y, distance: Math.abs(a.y - (source.y + target.y) / 2) });
    } else if (Math.abs(a.x - b.x) < 0.01 && Math.max(Math.min(a.y, b.y), routeMinY) < Math.min(Math.max(a.y, b.y), routeMaxY)) {
      verticalLanes.push({ x: a.x, distance: Math.abs(a.x - (source.x + target.x) / 2) });
    }
  }
  }
  for (const lane of cornerLanesX.sort((a, b) => a.distance - b.distance).slice(0, 4)) xs.add(lane.x);
  for (const lane of cornerLanesY.sort((a, b) => a.distance - b.distance).slice(0, 4)) ys.add(lane.y);
  for (const lane of horizontalLanes.sort((a, b) => a.distance - b.distance).slice(0, 4)) { ys.add(lane.y - spacing); ys.add(lane.y + spacing); }
  for (const lane of verticalLanes.sort((a, b) => a.distance - b.distance).slice(0, 4)) { xs.add(lane.x - spacing); xs.add(lane.x + spacing); }
  const candidates: PortPoint[][] = [];
  // Keep a direct segment only when both Ports face each other along its axis.
  // Same-side Ports can share an x or y coordinate, but joining them directly
  // would make the route run along the boundary of both terminal cards.
  const directHorizontal = Math.abs(source.y - target.y) < 0.01
    && (source.x < target.x ? startSide === "east" && endSide === "west" : startSide === "west" && endSide === "east");
  const directVertical = Math.abs(source.x - target.x) < 0.01
    && (source.y < target.y ? startSide === "south" && endSide === "north" : startSide === "north" && endSide === "south");
  if (directHorizontal || directVertical) candidates.push([source, target]);
  for (const x of xs) candidates.push([source, start, { x, y: start.y }, { x, y: end.y }, end, target]);
  for (const y of ys) candidates.push([source, start, { x: start.x, y }, { x: end.x, y }, end, target]);
  for (const x of outerXs) for (const y of outerYs) {
    candidates.push([source, start, { x: start.x, y }, { x, y }, { x, y: end.y }, end, target]);
    candidates.push([source, start, { x, y: start.y }, { x, y }, { x: end.x, y }, end, target]);
  }
  candidates.push([source, start, { x: end.x, y: start.y }, end, target], [source, start, { x: start.x, y: end.y }, end, target]);
  for (const { point } of routeCorners.sort((a, b) => a.distance - b.distance).slice(0, 2)) {
    for (const xDirection of [-1, 1]) for (const yDirection of [-1, 1]) {
      const x = point.x + xDirection * spacing, y = point.y + yDirection * spacing;
      candidates.push([source, start, { x, y: start.y }, { x, y }, { x: end.x, y }, end, target]);
    }
  }
  return candidates.map(points => {
    const compact = points.filter((point, i) => i === 0 || Math.hypot(point.x - points[i - 1].x, point.y - points[i - 1].y) > 0.01);
    for (let i = compact.length - 2; i > 0; i -= 1) {
      const a = compact[i - 1], b = compact[i], c = compact[i + 1];
      const sameHorizontal = Math.abs(a.y - b.y) < 0.01 && Math.abs(b.y - c.y) < 0.01;
      const sameVertical = Math.abs(a.x - b.x) < 0.01 && Math.abs(b.x - c.x) < 0.01;
      const continuesForward = sameHorizontal ? (b.x - a.x) * (c.x - b.x) > 0
        : sameVertical ? (b.y - a.y) * (c.y - b.y) > 0 : false;
      if (continuesForward) compact.splice(i, 1);
    }
    return compact;
  }).filter(points => !hasImmediateBacktrack(points));
}


export function routeCrossesNode(points: PortPoint[], boxes: Record<string, FreePortBounds>, sourceNodeId: string, targetNodeId: string, spacing: number): boolean {
  for (let segment = 1; segment < points.length; segment += 1) for (const [nodeId, box] of Object.entries(boxes)) {
    // The first/last segment must touch its endpoint Port. Every segment after
    // that terminal stub must clear even the source/target Node by one full
    // route spacing; otherwise a route can leave a Node and then skim along
    // its border (or return through its clearance band).
    if (segment === 1 && nodeId === sourceNodeId) continue;
    if (segment === points.length - 1 && nodeId === targetNodeId) continue;
    if (rectBlocked(points[segment - 1], points[segment], box, spacing)) return true;
  }
  return false;
}


export function routeStaysInsideContainerGroup(points: PortPoint[], groupId: string | undefined, groupBounds: Record<string, FreePortBounds>, spacing: number): boolean {
  if (!groupId) return true;
  const bounds = groupBounds[groupId];
  if (!bounds) return false;
  const inset = spacing;
  const content = {
    left: bounds.x + inset,
    right: bounds.x + bounds.width - inset,
    top: bounds.y + GROUP_HEADER_HEIGHT + inset,
    bottom: bounds.y + bounds.height - inset,
  };
  return points.every(point => point.x > content.left && point.x < content.right && point.y > content.top && point.y < content.bottom);
}


function linkedContainerGroupIds(edge: FreePortPortEdge, index: IndexedGraph): Set<string> {
  return new Set([edge.sourcePortId, ...freePortEdgeTargets(edge)]
    .map(portId => index.nodeByPort.get(portId)?.containerGroupId)
    .filter((groupId): groupId is string => Boolean(groupId)));
}


/** Adds unrelated Group frames as routing obstacles, so outside-to-outside edges route around them. */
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


/** An edge with no endpoint in a Group must keep every routed section outside its frame. */
export function routeSectionsAvoidUnlinkedContainerGroups(
  sections: PortRouteSection[],
  edge: FreePortPortEdge,
  index: IndexedGraph,
  groupBounds: Record<string, FreePortBounds>,
): boolean {
  const linkedGroups = linkedContainerGroupIds(edge, index);
  for (const [groupId, bounds] of Object.entries(groupBounds)) {
    if (linkedGroups.has(groupId)) {
      const clearance = index.spacing;
      for (const section of sections) for (let segment = 1; segment < section.points.length; segment += 1) {
        const start = section.points[segment - 1], end = section.points[segment];
        const horizontal = Math.abs(start.y - end.y) < 0.01;
        const vertical = Math.abs(start.x - end.x) < 0.01;
        const overlapsX = Math.max(Math.min(start.x, end.x), bounds.x - clearance)
          < Math.min(Math.max(start.x, end.x), bounds.x + bounds.width + clearance) - 0.01;
        const overlapsY = Math.max(Math.min(start.y, end.y), bounds.y - clearance)
          < Math.min(Math.max(start.y, end.y), bounds.y + bounds.height + clearance) - 0.01;
        // A linked route may cross the frame, but it may not run along or
        // skim parallel to the frame. Perpendicular crossings remain legal.
        if (horizontal && overlapsX && (Math.abs(start.y - bounds.y) < clearance - 1e-6
          || Math.abs(start.y - (bounds.y + bounds.height)) < clearance - 1e-6)) return false;
        if (vertical && overlapsY && (Math.abs(start.x - bounds.x) < clearance - 1e-6
          || Math.abs(start.x - (bounds.x + bounds.width)) < clearance - 1e-6)) return false;
      }
      continue;
    }
    for (const section of sections) for (let segment = 1; segment < section.points.length; segment += 1) {
      // Keep the same minimum gap as any other routing obstacle. The tiny tolerance
      // preserves routes that meet the configured spacing exactly.
      const clearance = Math.max(0, index.spacing - 1e-6);
      const left = bounds.x - clearance, right = bounds.x + bounds.width + clearance;
      const top = bounds.y - clearance, bottom = bounds.y + bounds.height + clearance;
      // The router treats the clearance boundary itself as legal; only points
      // strictly inside the expanded Group rectangle violate the gap. Keep this
      // acceptance check aligned with rectBlocked/obstacleFreeRoute so a route
      // exactly one spacing unit from the frame is not falsely rejected.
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
    route.sections ?? [{ id: route.id, role: "trunk", points: route.points }],
    edge,
    index,
    groupBounds,
  );
}


export function crossingRoutePairs(routes: PortRoute[]): Array<[string, string]> {
  const pairs = new Map<string, [string, string]>();
  for (let first = 0; first < routes.length; first += 1) for (let second = first + 1; second < routes.length; second += 1) {
    const a = routes[first], b = routes[second];
    let intersects = false;
    const aSections = a.sections ?? [{ points: a.points }], bSections = b.sections ?? [{ points: b.points }];
    for (const aSection of aSections) for (const bSection of bSections) for (let ai = 1; ai < aSection.points.length && !intersects; ai += 1) for (let bi = 1; bi < bSection.points.length && !intersects; bi += 1) {
      const a1 = aSection.points[ai - 1], a2 = aSection.points[ai], b1 = bSection.points[bi - 1], b2 = bSection.points[bi];
      const aHorizontal = Math.abs(a1.y - a2.y) < 0.01, bHorizontal = Math.abs(b1.y - b2.y) < 0.01;
      if (aHorizontal === bHorizontal) continue;
      const horizontalStart = aHorizontal ? a1 : b1, horizontalEnd = aHorizontal ? a2 : b2;
      const verticalStart = aHorizontal ? b1 : a1, verticalEnd = aHorizontal ? b2 : a2;
      const x = verticalStart.x, y = horizontalStart.y;
      if (x < Math.min(horizontalStart.x, horizontalEnd.x) - 0.01 || x > Math.max(horizontalStart.x, horizontalEnd.x) + 0.01
        || y < Math.min(verticalStart.y, verticalEnd.y) - 0.01 || y > Math.max(verticalStart.y, verticalEnd.y) + 0.01) continue;
      const isEndpoint = (route: PortRoute) => [route.points[0], route.points.at(-1)!]
        .some(endpoint => Math.abs(endpoint.x - x) < 0.01 && Math.abs(endpoint.y - y) < 0.01);
      if (isEndpoint(a) && isEndpoint(b)) continue;
      intersects = true;
    }
    if (intersects) {
      const pair: [string, string] = [a.id, b.id];
      pairs.set(pair.join("\u0000"), pair);
    }
  }
  return [...pairs.values()];
}


export function obstacleFreeRoute(source: PortPoint, target: PortPoint, boxes: Record<string, FreePortBounds>, startSide: FreePortSide, endSide: FreePortSide, spacing: number): PortPoint[] | null {
  const startNormal = vectorForSide(startSide), endNormal = vectorForSide(endSide);
  const start = { x: source.x + startNormal.x * spacing, y: source.y + startNormal.y * spacing };
  const end = { x: target.x + endNormal.x * spacing, y: target.y + endNormal.y * spacing };
  const boxList = Object.values(boxes), clearance = spacing;
  const xs = new Set([start.x, end.x]), ys = new Set([start.y, end.y]);
  for (const box of boxList) {
    xs.add(box.x - clearance); xs.add(box.x + box.width + clearance);
    ys.add(box.y - clearance); ys.add(box.y + box.height + clearance);
  }
  xs.add(Math.min(...boxList.map(box => box.x)) - clearance - spacing);
  xs.add(Math.max(...boxList.map(box => box.x + box.width)) + clearance + spacing);
  ys.add(Math.min(...boxList.map(box => box.y)) - clearance - spacing);
  ys.add(Math.max(...boxList.map(box => box.y + box.height)) + clearance + spacing);
  const xValues = [...xs].sort((a, b) => a - b), yValues = [...ys].sort((a, b) => a - b);
  const isClearPoint = (point: PortPoint) => boxList.every(box => {
    const left = box.x - clearance, right = box.x + box.width + clearance;
    const top = box.y - clearance, bottom = box.y + box.height + clearance;
    return !(point.x > left + 0.01 && point.x < right - 0.01 && point.y > top + 0.01 && point.y < bottom - 0.01);
  });
  const startX = xValues.findIndex(x => Math.abs(x - start.x) < 0.01), startY = yValues.findIndex(y => Math.abs(y - start.y) < 0.01);
  const endX = xValues.findIndex(x => Math.abs(x - end.x) < 0.01), endY = yValues.findIndex(y => Math.abs(y - end.y) < 0.01);
  if (startX < 0 || startY < 0 || endX < 0 || endY < 0 || !isClearPoint(start) || !isClearPoint(end)) return null;
  const stateKey = (x: number, y: number, direction: number) => `${x}:${y}:${direction}`;
  // Cardinal headings let the search reject a 180° reversal explicitly.
  const startKey = stateKey(startX, startY, 4), distances = new Map([[startKey, { bends: 0 }]]), previous = new Map<string, string>();
  const visited = new Set<string>();
  const queue: Array<{ key: string; bends: number }> = [];
  const push = (item: { key: string; bends: number }) => {
    queue.push(item);
    let index = queue.length - 1;
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (queue[parent].bends <= item.bends) break;
      queue[index] = queue[parent]; index = parent;
    }
    queue[index] = item;
  };
  const pop = () => {
    const first = queue[0], last = queue.pop()!;
    if (queue.length) {
      let index = 0;
      while (true) {
        const left = index * 2 + 1, right = left + 1;
        if (left >= queue.length) break;
        const child = right < queue.length && queue[right].bends < queue[left].bends ? right : left;
        if (queue[child].bends >= last.bends) break;
        queue[index] = queue[child]; index = child;
      }
      queue[index] = last;
    }
    return first;
  };
  push({ key: startKey, bends: 0 });
  let finish = "";
  while (queue.length) {
    const entry = pop(), current = entry.key, currentCost = distances.get(current);
    if (visited.has(current) || !currentCost || entry.bends !== currentCost.bends) continue;
    const [x, y, direction] = current.split(":").map(Number);
    if (x === endX && y === endY) { finish = current; break; }
    visited.add(current);
    const currentPoint = { x: xValues[x], y: yValues[y] };
    const neighbors = [
      { x: x + 1, y, direction: 0 }, { x: x - 1, y, direction: 1 },
      { x, y: y + 1, direction: 2 }, { x, y: y - 1, direction: 3 },
    ];
    for (const next of neighbors) {
      if ((direction === 0 && next.direction === 1) || (direction === 1 && next.direction === 0)
        || (direction === 2 && next.direction === 3) || (direction === 3 && next.direction === 2)) continue;
      if (next.x < 0 || next.x >= xValues.length || next.y < 0 || next.y >= yValues.length) continue;
      const nextPoint = { x: xValues[next.x], y: yValues[next.y] };
      if (!isClearPoint(nextPoint) || boxList.some(box => rectBlocked(currentPoint, nextPoint, box, clearance))) continue;
      const nextKey = stateKey(next.x, next.y, next.direction);
      const sameAxis = direction === 4 || (direction < 2) === (next.direction < 2);
      const nextCost = { bends: currentCost!.bends + (sameAxis ? 0 : 1) };
      const priorCost = distances.get(nextKey);
      if (!priorCost || nextCost.bends < priorCost.bends) {
        distances.set(nextKey, nextCost); previous.set(nextKey, current); push({ key: nextKey, bends: nextCost.bends });
      }
    }
  }
  if (!finish) return null;
  const path: PortPoint[] = [];
  for (let key = finish; key; key = previous.get(key) ?? "") {
    const [x, y] = key.split(":").map(Number);
    path.push({ x: xValues[x], y: yValues[y] });
    if (key === startKey) break;
  }
  path.reverse();
  const result = [source, ...path, target];
  return hasImmediateBacktrack(result) ? null : result;
}

/** Search one edge's full orthogonal visibility grid while forbidding crossings
 * with the routes that are currently fixed. This is intentionally separate
 * from routeCandidates: crossing repair must be able to discover long detours. */
export function obstacleFreeRouteAroundRoutes(
  source: PortPoint, target: PortPoint, boxes: Record<string, FreePortBounds>,
  sourceNodeId: string, targetNodeId: string,
  startSide: FreePortSide, endSide: FreePortSide, spacing: number, otherRoutes: PortRoute[],
): PortPoint[] | null {
  const startNormal = vectorForSide(startSide), endNormal = vectorForSide(endSide);
  const start = { x: source.x + startNormal.x * spacing, y: source.y + startNormal.y * spacing };
  const end = { x: target.x + endNormal.x * spacing, y: target.y + endNormal.y * spacing };
  const entries = Object.entries(boxes), xs = new Set<number>([start.x, end.x]), ys = new Set<number>([start.y, end.y]);
  for (const [, box] of entries) {
    xs.add(box.x - spacing); xs.add(box.x + box.width + spacing);
    ys.add(box.y - spacing); ys.add(box.y + box.height + spacing);
  }
  for (const route of otherRoutes) for (const point of route.points) {
    xs.add(point.x); xs.add(point.x - spacing); xs.add(point.x + spacing);
    ys.add(point.y); ys.add(point.y - spacing); ys.add(point.y + spacing);
  }
  const initialX = [...xs], initialY = [...ys];
  xs.add(Math.min(...initialX) - spacing); xs.add(Math.max(...initialX) + spacing);
  ys.add(Math.min(...initialY) - spacing); ys.add(Math.max(...initialY) + spacing);
  const xValues = [...xs].sort((a, b) => a - b), yValues = [...ys].sort((a, b) => a - b);
  const sx = xValues.findIndex(x => Math.abs(x - start.x) < 0.01), sy = yValues.findIndex(y => Math.abs(y - start.y) < 0.01);
  const tx = xValues.findIndex(x => Math.abs(x - end.x) < 0.01), ty = yValues.findIndex(y => Math.abs(y - end.y) < 0.01);
  if ([sx, sy, tx, ty].some(value => value < 0)) return null;
  const point = (x: number, y: number): PortPoint => ({ x: xValues[x], y: yValues[y] });
  const sideDirection = (side: FreePortSide) => side === "east" ? 0 : side === "west" ? 1 : side === "south" ? 2 : 3;
  const startDirection = sideDirection(startSide), endDirection = (sideDirection(endSide) + 2) % 4;
  const moves = [{ x: 1, y: 0, direction: 0 }, { x: -1, y: 0, direction: 1 }, { x: 0, y: 1, direction: 2 }, { x: 0, y: -1, direction: 3 }];
  const crossesRoute = (a: PortPoint, b: PortPoint) => {
    const horizontal = Math.abs(a.y - b.y) < 0.01;
    for (const route of otherRoutes) for (const section of route.sections ?? [{ points: route.points }]) for (let i = 1; i < section.points.length; i += 1) {
      const c = section.points[i - 1], d = section.points[i], otherHorizontal = Math.abs(c.y - d.y) < 0.01;
      let gapX = 0, gapY = 0;
      if (horizontal && otherHorizontal) {
        gapX = Math.max(0, Math.min(a.x, b.x) - Math.max(c.x, d.x), Math.min(c.x, d.x) - Math.max(a.x, b.x));
        gapY = Math.abs(a.y - c.y);
      } else if (!horizontal && !otherHorizontal) {
        gapX = Math.abs(a.x - c.x);
        gapY = Math.max(0, Math.min(a.y, b.y) - Math.max(c.y, d.y), Math.min(c.y, d.y) - Math.max(a.y, b.y));
      } else {
        const h1 = horizontal ? a : c, h2 = horizontal ? b : d, v1 = horizontal ? c : a, v2 = horizontal ? d : b;
        gapX = Math.max(0, Math.min(h1.x, h2.x) - v1.x, v1.x - Math.max(h1.x, h2.x));
        gapY = Math.max(0, Math.min(v1.y, v2.y) - h1.y, h1.y - Math.max(v1.y, v2.y));
      }
      if (Math.hypot(gapX, gapY) + 0.001 < spacing) return true;
    }
    return false;
  };
  const clear = (a: PortPoint, b: PortPoint, first: boolean, last: boolean) => {
    for (const [id, box] of entries) {
      if ((first && id === sourceNodeId) || (last && id === targetNodeId)) continue;
      if (rectBlocked(a, b, box, spacing)) return false;
    }
    return !crossesRoute(a, b);
  };
  type State = { x: number; y: number; dir: number; first: boolean; bends: number; length: number; key: string };
  const keyOf = (x: number, y: number, dir: number, first: boolean) => `${x}:${y}:${dir}:${first ? 1 : 0}`;
  const startKey = keyOf(sx, sy, 4, true), distances = new Map<string, { bends: number; length: number }>([[startKey, { bends: 0, length: 0 }]]);
  const previous = new Map<string, string>(), queue: State[] = [];
  const less = (a: State, b: State) => a.bends < b.bends || (a.bends === b.bends && a.length < b.length);
  const push = (state: State) => {
    queue.push(state); let i = queue.length - 1;
    while (i > 0) { const p = Math.floor((i - 1) / 2); if (!less(state, queue[p])) break; queue[i] = queue[p]; i = p; }
    queue[i] = state;
  };
  const pop = () => {
    const first = queue[0], last = queue.pop()!;
    if (queue.length) { let i = 0; while (true) { const l = i * 2 + 1, r = l + 1; if (l >= queue.length) break; const c = r < queue.length && less(queue[r], queue[l]) ? r : l; if (!less(queue[c], last)) break; queue[i] = queue[c]; i = c; } queue[i] = last; }
    return first;
  };
  push({ x: sx, y: sy, dir: 4, first: true, bends: 0, length: 0, key: startKey });
  const settled = new Set<string>(); let finish = "", expansions = 0;
  const maxExpansions = Math.min(100_000, xValues.length * yValues.length * 8);
  while (queue.length && expansions++ < maxExpansions) {
    const state = pop(), best = distances.get(state.key);
    if (settled.has(state.key) || !best || state.bends !== best.bends || Math.abs(state.length - best.length) > 0.001) continue;
    if (state.x === tx && state.y === ty && state.dir === endDirection) { finish = state.key; break; }
    settled.add(state.key);
    for (const move of moves) {
      if (state.first && move.direction !== startDirection) continue;
      const x = state.x + move.x, y = state.y + move.y;
      if (x < 0 || y < 0 || x >= xValues.length || y >= yValues.length) continue;
      const from = point(state.x, state.y), to = point(x, y), last = x === tx && y === ty && move.direction === endDirection;
      if (!clear(from, to, state.first, last)) continue;
      const bends = state.bends + (state.dir === 4 || state.dir === move.direction ? 0 : 1);
      const length = state.length + Math.hypot(to.x - from.x, to.y - from.y), key = keyOf(x, y, move.direction, false);
      const prior = distances.get(key);
      if (prior && (prior.bends < bends || (prior.bends === bends && prior.length <= length + 0.001))) continue;
      distances.set(key, { bends, length }); previous.set(key, state.key);
      push({ x, y, dir: move.direction, first: false, bends, length, key });
    }
  }
  if (!finish) return null;
  const path: PortPoint[] = [];
  for (let key: string | undefined = finish; key; key = previous.get(key)) {
    const [x, y] = key.split(":").map(Number); path.push(point(x, y)); if (key === startKey) break;
  }
  path.reverse();
  const raw = [source, ...path, target], compact = raw.filter((p, i) => i === 0 || Math.hypot(p.x - raw[i - 1].x, p.y - raw[i - 1].y) > 0.01);
  for (let i = compact.length - 2; i > 0; i -= 1) {
    const a = compact[i - 1], b = compact[i], c = compact[i + 1];
    if ((Math.abs(a.y - b.y) < 0.01 && Math.abs(b.y - c.y) < 0.01) || (Math.abs(a.x - b.x) < 0.01 && Math.abs(b.x - c.x) < 0.01)) compact.splice(i, 1);
  }
  return compact;
}


export const FANOUT_SEARCH_LIMIT = 128;

export const FANOUT_POINT_LIMIT = 24;

export const FANOUT_PATH_LIMIT = 4;


export function uniquePoints(points: PortPoint[]): PortPoint[] {
  const seen = new Set<string>();
  return points.filter(point => {
    const key = `${Math.round(point.x * 100) / 100},${Math.round(point.y * 100) / 100}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}


/** Finite obstacle/port boundary coordinates; never derived from edge length ratios. */
export function fanoutJunctionCandidates(source: PortPoint, targets: PortPoint[], boxes: Record<string, FreePortBounds>, spacing: number): PortPoint[] {
  const xs = new Set<number>([source.x, ...targets.map(point => point.x)]);
  const ys = new Set<number>([source.y, ...targets.map(point => point.y)]);
  for (const box of Object.values(boxes)) {
    xs.add(box.x - spacing); xs.add(box.x + box.width + spacing);
    ys.add(box.y - spacing); ys.add(box.y + box.height + spacing);
  }
  const xValues = [...xs].sort((a, b) => a - b), yValues = [...ys].sort((a, b) => a - b);
  const centerX = targets.reduce((sum, point) => sum + point.x, 0) / targets.length;
  const centerY = targets.reduce((sum, point) => sum + point.y, 0) / targets.length;
  const bendLowerBound = (from: PortPoint, to: PortPoint) => Math.abs(from.x - to.x) < 0.01 || Math.abs(from.y - to.y) < 0.01 ? 0 : 1;
  return uniquePoints(xValues.flatMap(x => yValues.map(y => ({ x, y }))))
    .filter(point => targets.some(target => Math.hypot(point.x - target.x, point.y - target.y) > 0.01))
    // Keep low-turn candidates before applying the bounded search limit. The
    // target-centroid distance is only a tie-breaker; it must not discard a
    // farther junction that yields straighter trunk/branch paths.
    .sort((a, b) => (bendLowerBound(source, a) + targets.reduce((sum, target) => sum + bendLowerBound(a, target), 0))
        - (bendLowerBound(source, b) + targets.reduce((sum, target) => sum + bendLowerBound(b, target), 0))
      || Math.abs(a.x - centerX) + Math.abs(a.y - centerY) - (Math.abs(b.x - centerX) + Math.abs(b.y - centerY))
      || a.x - b.x || a.y - b.y)
    .slice(0, FANOUT_POINT_LIMIT);
}


export function countFreePortTreeBends(sections: PortRouteSection[], junctions: PortPoint[]): number {
  const key = (point: PortPoint) => `${Math.round(point.x * 100) / 100},${Math.round(point.y * 100) / 100}`;
  const junctionKeys = new Set(junctions.map(key));
  const vertices = new Map<string, { point: PortPoint; neighbors: Map<string, "h" | "v"> }>();
  for (const section of sections) for (let i = 1; i < section.points.length; i += 1) {
    const a = section.points[i - 1], b = section.points[i], ak = key(a), bk = key(b);
    if (ak === bk) continue;
    const orientation = Math.abs(a.y - b.y) < 0.01 ? "h" : "v";
    for (const [point, own, other] of [[a, ak, bk], [b, bk, ak]] as const) {
      let vertex = vertices.get(own);
      if (!vertex) { vertex = { point, neighbors: new Map() }; vertices.set(own, vertex); }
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


/** Count bends on each complete source-to-target path, including at splits. */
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
  if (!branches.length) return countFreePortTreeBends(sections, junctions);
  return branches.reduce((sum, branch) => {
    const prefix = junctionKeys.has(key(branch.points[0])) ? prefixToJunction(branch.points[0]) : [];
    const path = [...prefix, branch].flatMap((section, index) => index === 0 ? section.points : section.points.slice(1));
    return sum + countPathTurns(path);
  }, 0);
}


export function isBetterFreePortFanoutScore(
  candidate: { crossings: number; laneViolations: number; bends: number; topology: number; totalLength: number; spacingPreference: number },
  current: { crossings: number; laneViolations: number; bends: number; topology: number; totalLength: number; spacingPreference: number },
): boolean {
  if (candidate.crossings !== current.crossings) return candidate.crossings < current.crossings;
  if (candidate.laneViolations !== current.laneViolations) return candidate.laneViolations < current.laneViolations;
  const candidateCost = candidate.totalLength + candidate.bends * FREE_PORT_BEND_LENGTH_EQUIVALENT_PX;
  const currentCost = current.totalLength + current.bends * FREE_PORT_BEND_LENGTH_EQUIVALENT_PX;
  if (Math.abs(candidateCost - currentCost) > 0.01) return candidateCost < currentCost;
  if (candidate.bends !== current.bends) return candidate.bends < current.bends;
  if (Math.abs(candidate.totalLength - current.totalLength) > 0.01) return candidate.totalLength < current.totalLength;
  if (candidate.topology !== current.topology) return candidate.topology < current.topology;
  return candidate.spacingPreference < current.spacingPreference - 0.01;
}


export function freePortFanoutSingletonPartitions(targetCount: number): Array<{ singleton: number; pair: number[] }> {
  if (targetCount !== 3) return [];
  return [0, 1, 2].map(singleton => ({ singleton, pair: [0, 1, 2].filter(targetIndex => targetIndex !== singleton) }));
}


export function uniqueRoutePaths(paths: PortPoint[][]): PortPoint[][] {
  const seen = new Set<string>();
  return paths.filter(points => {
    const key = points.map(point => `${Math.round(point.x * 100) / 100},${Math.round(point.y * 100) / 100}`).join(";");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
