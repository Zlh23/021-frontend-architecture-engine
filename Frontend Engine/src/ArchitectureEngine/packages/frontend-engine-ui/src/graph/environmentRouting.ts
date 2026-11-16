import type { ElkExtendedEdge, ElkNode } from "elkjs";

type Point = { x: number; y: number };
type Rect = Point & { width: number; height: number };
type PositionedNode = { node: ElkNode; rect: Rect; parent?: ElkNode };
type Direction = "H" | "V" | "";
type SearchState = { node: PositionedNode; direction: Direction; cost: number; previous?: string };

const CLEARANCE = 5;
const ROUTE_STROKE_HALF_WIDTH = 0.75;
const OBSTACLE_EPSILON = 0.5;
export const ENVIRONMENT_INTERFACE_CARD_GAP = 24;
export const DEFAULT_DOMAIN_INTERFACE_GAP = 8;
const ROUTE_CLEARANCE_TARGET = CLEARANCE + 6;
const ROUTE_MARGIN = 28;
const FANOUT_CLEARANCE = 18;
const FANOUT_MIN_ENDPOINT_GAP = 8;
const FANOUT_ANCHOR_COST = 0.05;
const FANOUT_TURN_COST = 40;
const TARGET_PORT_SPACING = 12;
const TURN_COST = 14;

export function orderEnvironmentInterfaces<T extends { interfaceId: string }>(items: T[]): T[] {
  return [...items];
}

function childrenWithin(parent: ElkNode): Map<string, PositionedNode> {
  const result = new Map<string, PositionedNode>();
  const visit = (node: ElkNode, x: number, y: number) => {
    for (const child of node.children || []) {
      const childX = x + (child.x || 0);
      const childY = y + (child.y || 0);
      if (child.id && child.width !== undefined && child.height !== undefined) {
        result.set(child.id, { node: child, rect: { x: childX, y: childY, width: child.width, height: child.height }, parent: node });
      }
      visit(child, childX, childY);
    }
  };
  visit(parent, 0, 0);
  return result;
}

function center(rect: Rect): Point {
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

type BoundaryPort = { point: Point; outside: Point; containerExit?: Point; side: "left" | "right" | "top" | "bottom"; rank: number };

function boundaryPorts(rect: Rect, toward: Point, fixedSide?: BoundaryPort["side"], allowFixedSideLanes = false): BoundaryPort[] {
  const origin = center(rect);
  const dx = toward.x - origin.x, dy = toward.y - origin.y;
  const preferred = Math.abs(dx) >= Math.abs(dy)
    ? (dx >= 0 ? "right" : "left")
    : (dy >= 0 ? "bottom" : "top");
  const sides: BoundaryPort["side"][] = fixedSide ? [fixedSide] : [preferred,
    ...(["left", "right", "top", "bottom"] as const).filter(side => side !== preferred)];
  const offset = CLEARANCE + ROUTE_STROKE_HALF_WIDTH + OBSTACLE_EPSILON + 1;
  const ports: BoundaryPort[] = [];
  let rank = 0;
  for (const side of sides) {
    const sideLength = side === "left" || side === "right" ? rect.height : rect.width;
    const maxOffset = Math.max(0, sideLength / 2 - offset);
    const offsets = fixedSide && !allowFixedSideLanes ? [0] : side === preferred
      ? [0, ...Array.from({ length: Math.floor(maxOffset / TARGET_PORT_SPACING) }, (_, index) => (index + 1) * TARGET_PORT_SPACING)
        .flatMap(value => [-value, value]), ...(maxOffset > 0 ? [-maxOffset, maxOffset] : [])]
      : [0];
    for (const laneOffset of [...new Set(offsets)]) {
      const point = side === "left" ? { x: rect.x, y: origin.y + laneOffset }
        : side === "right" ? { x: rect.x + rect.width, y: origin.y + laneOffset }
          : side === "top" ? { x: origin.x + laneOffset, y: rect.y }
            : { x: origin.x + laneOffset, y: rect.y + rect.height };
      const outside = side === "left" ? { x: point.x - offset, y: point.y }
        : side === "right" ? { x: point.x + offset, y: point.y }
          : side === "top" ? { x: point.x, y: point.y - offset }
            : { x: point.x, y: point.y + offset };
      ports.push({ point, outside, side, rank: rank++ });
    }
  }
  return ports;
}

function routeLength(route: Point[]): number {
  return route.slice(1).reduce((sum, point, index) =>
    sum + Math.abs(point.x - route[index].x) + Math.abs(point.y - route[index].y), 0);
}

/** Choose clear ports on both shapes before routing the connecting path. */
function orthogonalRouteBetweenNodes(
  source: Rect,
  target: Rect,
  obstacles: Rect[],
  bounds: Rect,
  routed: Point[][],
  guides: Rect[],
  searchAllPorts = false,
  sourceContainer?: Rect,
  targetContainer?: Rect,
  sourceSide?: BoundaryPort["side"],
  targetSide?: BoundaryPort["side"],
  targetPoint?: Point,
  allowTargetSideLanes = false,
): Point[] {
  const sourceCenter = center(source), targetCenter = center(target);
  const terminalMargin = CLEARANCE + ROUTE_STROKE_HALF_WIDTH + OBSTACLE_EPSILON + 1;
  const escapeFromContainer = (port: BoundaryPort, container: Rect): Point => port.side === "left"
    ? { x: container.x - terminalMargin, y: port.point.y }
    : port.side === "right" ? { x: container.x + container.width + terminalMargin, y: port.point.y }
      : port.side === "top" ? { x: port.point.x, y: container.y - terminalMargin }
        : { x: port.point.x, y: container.y + container.height + terminalMargin };
  const sourcePorts = boundaryPorts(source, targetCenter, sourceSide).map(port => sourceContainer
    ? { ...port, outside: escapeFromContainer(port, sourceContainer) } : port);
  const pinnedTargetSide = targetSide || "left";
  const targetPorts: BoundaryPort[] = targetPoint
    ? [{ point: targetPoint, side: pinnedTargetSide, rank: 0,
      outside: pinnedTargetSide === "left" ? { x: targetPoint.x - terminalMargin, y: targetPoint.y }
        : pinnedTargetSide === "right" ? { x: targetPoint.x + terminalMargin, y: targetPoint.y }
          : pinnedTargetSide === "top" ? { x: targetPoint.x, y: targetPoint.y - terminalMargin }
            : { x: targetPoint.x, y: targetPoint.y + terminalMargin } }]
    : boundaryPorts(target, sourceCenter, targetSide, allowTargetSideLanes).map(port => targetContainer
      ? { ...port, outside: escapeFromContainer(port, targetContainer) } : port);
  const blockedOther = obstacles.filter(rect => rect !== sourceContainer && rect !== targetContainer).map(expanded);
  const blocked = [...obstacles, source, target];
  const availableSourcePorts = sourcePorts.filter(port => clearSegment(port.point, port.outside, blockedOther));
  const availableTargetPorts = targetPorts.filter(port => clearSegment(port.point, port.outside, blockedOther));
  const clearSourcePorts = searchAllPorts ? availableSourcePorts : availableSourcePorts.slice(0, 2);
  const clearTargetPorts = searchAllPorts ? availableTargetPorts : availableTargetPorts.slice(0, 5);
  let best: { route: Point[]; score: number; crossings: number } | undefined;
  for (const sourcePort of clearSourcePorts) {
    for (const targetPort of clearTargetPorts) {
      const interior = orthogonalRoute(sourcePort.outside, targetPort.outside, blocked, bounds, routed, guides);
      if (interior.length < 2) continue;
      const route = simplify([sourcePort.point, sourcePort.outside, ...interior.slice(1), targetPort.outside, targetPort.point]);
      const crossings = routeCrossingCount(route, routed);
      const score = routeLength(route)
        + Math.max(0, route.length - 2) * TURN_COST
        + targetPortCrowdingCost(targetPort.point, target, routed)
        + (sourcePort.rank + targetPort.rank) * 2;
      if (!best || crossings < best.crossings || (crossings === best.crossings && score < best.score)) {
        best = { route, score, crossings };
      }
      // Shared routes search every clear port pair because a locally valid
      // endpoint can force the whole tree to detour around its nearest target.
      // Do not return the first collision-free side pair. Port enumeration is
      // a preference order, not a route-quality order: the first clear route
      // can add a needless elbow even when another nearby side pair is both
      // clear and shorter. Compare every inexpensive candidate before choosing.
    }
  }
  return best?.route || [];
}

function liesOnBoundary(point: Point | undefined, rect: Rect): boolean {
  if (!point) return false;
  const epsilon = 1;
  const insideX = point.x >= rect.x - epsilon && point.x <= rect.x + rect.width + epsilon;
  const insideY = point.y >= rect.y - epsilon && point.y <= rect.y + rect.height + epsilon;
  return (insideX && (Math.abs(point.y - rect.y) <= epsilon || Math.abs(point.y - rect.y - rect.height) <= epsilon))
    || (insideY && (Math.abs(point.x - rect.x) <= epsilon || Math.abs(point.x - rect.x - rect.width) <= epsilon));
}

function targetPortCrowdingCost(point: Point, target: Rect, routed: Point[][]): number {
  let cost = 0;
  for (const route of routed) {
    for (const endpoint of [route[0], route.at(-1)]) {
      if (!endpoint || !liesOnBoundary(endpoint, target)) continue;
      const distance = Math.hypot(point.x - endpoint.x, point.y - endpoint.y);
      cost += Math.max(0, TARGET_PORT_SPACING - distance) ** 2 * 80;
    }
  }
  return cost;
}

function childToContainerRoute(child: Rect, container: Rect): Point[] {
  const childCenter = center(child), containerCenter = center(container);
  const goRight = childCenter.x >= containerCenter.x;
  const start = { x: goRight ? child.x + child.width : child.x, y: childCenter.y };
  const end = { x: goRight ? container.x + container.width : container.x, y: childCenter.y };
  return [start, end];
}

function expanded(rect: Rect): Rect {
  const buffer = CLEARANCE + ROUTE_STROKE_HALF_WIDTH + OBSTACLE_EPSILON;
  return { x: rect.x - buffer, y: rect.y - buffer, width: rect.width + buffer * 2, height: rect.height + buffer * 2 };
}

function pointInside(point: Point, rect: Rect): boolean {
  return point.x > rect.x && point.x < rect.x + rect.width && point.y > rect.y && point.y < rect.y + rect.height;
}

function clearSegment(start: Point, end: Point, obstacles: Rect[]): boolean {
  if (Math.abs(start.y - end.y) < 0.01) {
    return obstacles.every(rect => start.y < rect.y || start.y > rect.y + rect.height
      || Math.max(Math.min(start.x, end.x), rect.x) > Math.min(Math.max(start.x, end.x), rect.x + rect.width));
  }
  if (Math.abs(start.x - end.x) < 0.01) {
    return obstacles.every(rect => start.x < rect.x || start.x > rect.x + rect.width
      || Math.max(Math.min(start.y, end.y), rect.y) > Math.min(Math.max(start.y, end.y), rect.y + rect.height));
  }
  return false;
}

function cross(a: Point, b: Point, c: Point): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function segmentsCross(a: Point, b: Point, c: Point, d: Point): boolean {
  const epsilon = 0.01;
  const equal = (left: Point, right: Point) => Math.abs(left.x - right.x) < epsilon && Math.abs(left.y - right.y) < epsilon;
  if ((equal(a, c) && equal(b, d)) || (equal(a, d) && equal(b, c))) return false;
  const between = (value: number, first: number, second: number) => value >= Math.min(first, second) - epsilon && value <= Math.max(first, second) + epsilon;
  if (Math.hypot(a.x - b.x, a.y - b.y) < epsilon || Math.hypot(c.x - d.x, c.y - d.y) < epsilon) return false;
  const horizontalAB = Math.abs(a.y - b.y) < epsilon;
  const verticalAB = Math.abs(a.x - b.x) < epsilon;
  const horizontalCD = Math.abs(c.y - d.y) < epsilon;
  const verticalCD = Math.abs(c.x - d.x) < epsilon;
  if (horizontalAB && verticalCD) {
    const intersection = { x: c.x, y: a.y };
    if (!between(intersection.x, a.x, b.x) || !between(intersection.y, c.y, d.y)) return false;
    return !([a, b].some(point => equal(point, intersection)) && [c, d].some(point => equal(point, intersection)));
  }
  if (verticalAB && horizontalCD) return segmentsCross(c, d, a, b);
  if (horizontalAB && horizontalCD && Math.abs(a.y - c.y) < epsilon) {
    if (equal(a, c) || equal(a, d) || equal(b, c) || equal(b, d)) return false;
    return Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x))
      - Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x)) > epsilon;
  }
  if (verticalAB && verticalCD && Math.abs(a.x - c.x) < epsilon) {
    if (equal(a, c) || equal(a, d) || equal(b, c) || equal(b, d)) return false;
    return Math.min(Math.max(a.y, b.y), Math.max(c.y, d.y))
      - Math.max(Math.min(a.y, b.y), Math.min(c.y, d.y)) > epsilon;
  }
  const abC = cross(a, b, c), abD = cross(a, b, d);
  const cdA = cross(c, d, a), cdB = cross(c, d, b);
  return abC * abD < -0.01 && cdA * cdB < -0.01;
}

function collinearSegmentsOverlap(a: Point, b: Point, c: Point, d: Point): boolean {
  const epsilon = 0.01;
  const horizontalAB = Math.abs(a.y - b.y) < epsilon;
  const horizontalCD = Math.abs(c.y - d.y) < epsilon;
  if (horizontalAB && horizontalCD && Math.abs(a.y - c.y) < epsilon) {
    return Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x))
      - Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x)) > epsilon;
  }
  const verticalAB = Math.abs(a.x - b.x) < epsilon;
  const verticalCD = Math.abs(c.x - d.x) < epsilon;
  return verticalAB && verticalCD && Math.abs(a.x - c.x) < epsilon
    && Math.min(Math.max(a.y, b.y), Math.max(c.y, d.y))
      - Math.max(Math.min(a.y, b.y), Math.min(c.y, d.y)) > epsilon;
}

function isSharedSourceBranchJunction(first: Point[], second: Point[], a: Point, b: Point, c: Point, d: Point): boolean {
  const origin = first[0], otherOrigin = second[0];
  if (!origin || !otherOrigin || Math.hypot(origin.x - otherOrigin.x, origin.y - otherOrigin.y) > 0.01) return false;
  const firstStemEnd = first.slice(1).find(point => Math.hypot(point.x - origin.x, point.y - origin.y) > 0.01);
  const secondStemEnd = second.slice(1).find(point => Math.hypot(point.x - origin.x, point.y - origin.y) > 0.01);
  if (!firstStemEnd || !secondStemEnd || !collinearSegmentsOverlap(origin, firstStemEnd, origin, secondStemEnd)) return false;
  let intersection: Point | undefined;
  if (Math.abs(a.y - b.y) < 0.01 && Math.abs(c.x - d.x) < 0.01) intersection = { x: c.x, y: a.y };
  else if (Math.abs(a.x - b.x) < 0.01 && Math.abs(c.y - d.y) < 0.01) intersection = { x: a.x, y: c.y };
  if (!intersection) return false;
  const liesOnSegment = (point: Point, start: Point, end: Point) => point.x >= Math.min(start.x, end.x) - 0.01
    && point.x <= Math.max(start.x, end.x) + 0.01
    && point.y >= Math.min(start.y, end.y) - 0.01 && point.y <= Math.max(start.y, end.y) + 0.01;
  return liesOnSegment(intersection, origin, firstStemEnd) && liesOnSegment(intersection, origin, secondStemEnd)
    && liesOnSegment(intersection, a, b) && liesOnSegment(intersection, c, d);
}

export function edgeCrossingCount(graph: ElkNode): number {
  const routes: Array<{ source?: string; points: Point[] }> = [];
  const visit = (node: ElkNode, origin: Point) => {
    for (const edge of node.edges || []) {
      for (const section of edge.sections || []) {
        routes.push({ source: edge.sources?.[0], points: [section.startPoint, ...(section.bendPoints || []), section.endPoint]
          .map(point => ({ x: point.x + origin.x, y: point.y + origin.y })) });
      }
    }
    for (const child of node.children || []) visit(child, { x: origin.x + (child.x || 0), y: origin.y + (child.y || 0) });
  };
  visit(graph, { x: 0, y: 0 });
  let crossings = 0;
  for (let first = 0; first < routes.length; first += 1) {
    for (let second = first + 1; second < routes.length; second += 1) {
      let intersects = false;
      const sharedSourceStem = routes[first].source === routes[second].source
        && routes[first].points[0]?.x === routes[second].points[0]?.x
        && routes[first].points[0]?.y === routes[second].points[0]?.y;
      for (let a = 1; a < routes[first].points.length && !intersects; a += 1) {
        for (let b = 1; b < routes[second].points.length; b += 1) {
          const firstStart = routes[first].points[a - 1], firstEnd = routes[first].points[a];
          const secondStart = routes[second].points[b - 1], secondEnd = routes[second].points[b];
          if (segmentsCross(firstStart, firstEnd, secondStart, secondEnd)
            && !(sharedSourceStem && (collinearSegmentsOverlap(firstStart, firstEnd, secondStart, secondEnd)
              || isSharedSourceBranchJunction(routes[first].points, routes[second].points,
                firstStart, firstEnd, secondStart, secondEnd)))) {
            intersects = true;
            break;
          }
        }
      }
      if (intersects) crossings += 1;
    }
  }
  return crossings;
}

function segmentIntersectsRect(start: Point, end: Point, rect: Rect): boolean {
  const epsilon = 0.01;
  if (Math.abs(start.y - end.y) < epsilon) {
    return start.y >= rect.y - epsilon && start.y <= rect.y + rect.height + epsilon
      && Math.max(Math.min(start.x, end.x), rect.x) <= Math.min(Math.max(start.x, end.x), rect.x + rect.width) + epsilon;
  }
  if (Math.abs(start.x - end.x) < epsilon) {
    return start.x >= rect.x - epsilon && start.x <= rect.x + rect.width + epsilon
      && Math.max(Math.min(start.y, end.y), rect.y) <= Math.min(Math.max(start.y, end.y), rect.y + rect.height) + epsilon;
  }
  // Environment routes are orthogonal. Fail closed if a diagonal is present.
  return true;
}

function isRouteContainer(id: string | undefined): boolean {
  return id === "environment-frame" || id?.startsWith("domain:") === true
    || id?.startsWith("peer-environment:") === true
    || id?.startsWith("peer-external-environment:") === true;
}

function frameCrossings(points: Point[], frame: Rect): { count: number; overlapsBoundary: boolean } {
  const crossings = new Set<string>();
  let overlapsBoundary = false;
  const add = (point: Point) => crossings.add(`${Math.round(point.x * 100) / 100},${Math.round(point.y * 100) / 100}`);
  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1], end = points[index];
    if (Math.abs(start.y - end.y) < 0.01) {
      const y = start.y;
      if (Math.abs(y - frame.y) < 0.01 || Math.abs(y - frame.y - frame.height) < 0.01) {
        if (Math.max(Math.min(start.x, end.x), frame.x) < Math.min(Math.max(start.x, end.x), frame.x + frame.width) - 0.01) overlapsBoundary = true;
        continue;
      }
      if (y <= frame.y || y >= frame.y + frame.height) continue;
      for (const x of [frame.x, frame.x + frame.width]) {
        if (x >= Math.min(start.x, end.x) - 0.01 && x <= Math.max(start.x, end.x) + 0.01) add({ x, y });
      }
    } else if (Math.abs(start.x - end.x) < 0.01) {
      const x = start.x;
      if (Math.abs(x - frame.x) < 0.01 || Math.abs(x - frame.x - frame.width) < 0.01) {
        if (Math.max(Math.min(start.y, end.y), frame.y) < Math.min(Math.max(start.y, end.y), frame.y + frame.height) - 0.01) overlapsBoundary = true;
        continue;
      }
      if (x <= frame.x || x >= frame.x + frame.width) continue;
      for (const y of [frame.y, frame.y + frame.height]) {
        if (y >= Math.min(start.y, end.y) - 0.01 && y <= Math.max(start.y, end.y) + 0.01) add({ x, y });
      }
    } else {
      overlapsBoundary = true;
    }
  }
  return { count: crossings.size, overlapsBoundary };
}

function endpointFor(edge: ElkExtendedEdge, nodes: Map<string, PositionedNode>, side: "source" | "target"): PositionedNode | undefined {
  const id = edge[side === "source" ? "sources" : "targets"]?.[0];
  return id ? nodes.get(id) : undefined;
}

/** Validate the one local segment from a nested Interface to its owning container. */
function hostedTerminalIsValid(
  points: Point[],
  endpoint: PositionedNode,
  container: PositionedNode,
  atStart: boolean,
  containerIsOtherEndpoint: boolean,
): boolean {
  if (endpoint.parent !== container.node || points.length < 2) return false;
  const port = atStart ? points[0] : points.at(-1)!;
  const outside = atStart ? points[1] : points.at(-2)!;
  if (!liesOnBoundary(port, endpoint.rect) || !pointInside(port, container.rect)) return false;
  const dx = outside.x - port.x, dy = outside.y - port.y;
  if ((Math.abs(dx) < 0.01) === (Math.abs(dy) < 0.01)) return false;
  const rect = container.rect;
  const buffer = CLEARANCE + ROUTE_STROKE_HALF_WIDTH + OBSTACLE_EPSILON;
  const exitsThroughWall = Math.abs(dy) < 0.01
    ? (port.y > rect.y + 0.01 && port.y < rect.y + rect.height - 0.01
      && (dx < 0 && outside.x <= rect.x - buffer - 0.99 || dx > 0 && outside.x >= rect.x + rect.width + buffer + 0.99))
      || containerIsOtherEndpoint && (Math.abs(outside.x - rect.x) < 0.01 || Math.abs(outside.x - rect.x - rect.width) < 0.01)
    : (port.x > rect.x + 0.01 && port.x < rect.x + rect.width - 0.01
      && (dy < 0 && outside.y <= rect.y - buffer - 0.99 || dy > 0 && outside.y >= rect.y + rect.height + buffer + 0.99))
      || containerIsOtherEndpoint && (Math.abs(outside.y - rect.y) < 0.01 || Math.abs(outside.y - rect.y - rect.height) < 0.01);
  return exitsThroughWall;
}

/** A Domain used directly as an endpoint may only be touched at its exact port. */
function directContainerTerminalIsValid(points: Point[], container: PositionedNode, atStart: boolean): boolean {
  if (points.length < 2) return false;
  const port = atStart ? points[0] : points.at(-1)!;
  const outside = atStart ? points[1] : points.at(-2)!;
  if (!liesOnBoundary(port, container.rect)) return false;
  const dx = outside.x - port.x, dy = outside.y - port.y;
  if ((Math.abs(dx) < 0.01) === (Math.abs(dy) < 0.01)) return false;
  const rect = container.rect;
  const buffer = CLEARANCE + ROUTE_STROKE_HALF_WIDTH + OBSTACLE_EPSILON;
  const clearance = atStart ? buffer + 0.99 : 0.01;
  if (Math.abs(dy) < 0.01) {
    if (port.y <= rect.y + 0.01 || port.y >= rect.y + rect.height - 0.01) return false;
    if (Math.abs(port.x - rect.x) < 0.01) return outside.x <= rect.x - clearance;
    if (Math.abs(port.x - rect.x - rect.width) < 0.01) return outside.x >= rect.x + rect.width + clearance;
    return false;
  }
  if (port.x <= rect.x + 0.01 || port.x >= rect.x + rect.width - 0.01) return false;
  if (Math.abs(port.y - rect.y) < 0.01) return outside.y <= rect.y - clearance;
  if (Math.abs(port.y - rect.y - rect.height) < 0.01) return outside.y >= rect.y + rect.height + clearance;
  return false;
}

type RouteRef = { edge: ElkExtendedEdge; points: Point[] };

function routeContainerIntersectionCount(route: RouteRef, nodes: Map<string, PositionedNode>): number {
  const source = endpointFor(route.edge, nodes, "source");
  const target = endpointFor(route.edge, nodes, "target");
  let intersections = 0;
  const endpointMatches = (point: Point | undefined, endpoint: PositionedNode | undefined) => {
    if (!point || !endpoint) return false;
    if (endpoint.node.id?.startsWith("interface-junction:")) {
      const endpointCenter = center(endpoint.rect);
      return Math.hypot(point.x - endpointCenter.x, point.y - endpointCenter.y) <= 0.01;
    }
    return liesOnBoundary(point, endpoint.rect);
  };
  if (!source || !target || !route.points.length
    || !endpointMatches(route.points[0], source) || !endpointMatches(route.points.at(-1), target)) intersections += 1;

  const frame = nodes.get("environment-frame");
  if (frame) {
    const boundary = frameCrossings(route.points, frame.rect);
    const endpoints = [source, target].filter((node): node is PositionedNode => Boolean(node));
    const modeledInterface = endpoints.some(node => Boolean((node.node as ElkNode & { graphBoundary?: boolean }).graphBoundary));
    const peerEnvironmentEndpoint = endpoints.some(node => [node.node.id, node.parent?.id]
      .some(id => id?.startsWith("peer-environment:") || id?.startsWith("peer-external-environment:")));
    const mayCrossFrameAtModeledBoundary = modeledInterface && peerEnvironmentEndpoint;
      if (boundary.overlapsBoundary || boundary.count !== (mayCrossFrameAtModeledBoundary ? 1 : 0)) intersections += 1;
  }

  for (const container of nodes.values()) {
    const id = container.node.id;
    if (!id || !isRouteContainer(id) || id === "environment-frame") continue;
    const isSourceEndpoint = source === container;
    const isTargetEndpoint = target === container;
    const isSourceHost = source?.parent === container.node;
    const isTargetHost = target?.parent === container.node;
    const obstacle = expanded(container.rect);
    for (let index = 1; index < route.points.length; index += 1) {
      const start = route.points[index - 1], end = route.points[index];
      if (!segmentIntersectsRect(start, end, obstacle)) continue;
      const terminal = index === 1 && (isSourceHost
        ? hostedTerminalIsValid(route.points, source!, container, true, isTargetEndpoint)
        : isSourceEndpoint && directContainerTerminalIsValid(route.points, container, true))
        || index === route.points.length - 1 && (isTargetHost
          ? hostedTerminalIsValid(route.points, target!, container, false, isSourceEndpoint)
          : isTargetEndpoint && directContainerTerminalIsValid(route.points, container, false));
      if (!terminal) {
        intersections += 1;
        break;
      }
    }
  }

  for (const node of nodes.values()) {
    if (!node.node.id || isRouteContainer(node.node.id) || node === source || node === target) continue;
    if (route.points.slice(1).some((point, index) => segmentIntersectsRect(route.points[index], point, expanded(node.rect)))) {
      intersections += 1;
    }
  }
  return intersections;
}

function routeContainerIntersectionDetails(graph: ElkNode): Array<{ edge: ElkExtendedEdge; intersections: number }> {
  const nodes = childrenWithin(graph);
  return graphEdgeRefs(graph).flatMap(({ edge, origin }) => (edge.sections || []).map(section => {
    const points = [section.startPoint, ...(section.bendPoints || []), section.endPoint]
      .map(point => ({ x: point.x + origin.x, y: point.y + origin.y }));
    return { edge, intersections: routeContainerIntersectionCount({ edge, points }, nodes) };
  }));
}

/** Count every hard-obstacle hit, including re-entry into endpoint containers. */
export function edgeNodeIntersectionCount(graph: ElkNode): number {
  return routeContainerIntersectionDetails(graph).reduce((total, route) => total + route.intersections, 0);
}

/** Record container and exact-port violations while preserving every route. */
function recordInvalidContainerRoutes(graph: ElkNode, errors: string[]): void {
  const invalidEdges = new Set(routeContainerIntersectionDetails(graph)
    .filter(route => route.intersections > 0).map(route => route.edge));
  for (const edge of invalidEdges) {
    const id = edge.id || "未命名";
    errors.push(`Edge "${id}" violates container clearance or endpoint-port constraints.`);
  }
}

function interfaceConnections(layout: ElkNode) {
  const frame = findNodeById(layout, "environment-frame");
  if (!frame) return undefined;
  // Interface cards are always stacked vertically, regardless of the outer
  // Environment graph direction. Sort by the actual vertical route anchors.
  const crossAxis = "y" as const;
  const nodes = childrenWithin(layout);
  const graphEdges = [...(layout.edges || []), ...(frame.edges || [])];
  const edgeAnchors = new Map<string, { start: Point; end: Point }>();
  const collectAnchors = (node: ElkNode, origin: Point) => {
    for (const edge of node.edges || []) {
      const section = edge.sections?.[0];
      if (!edge.id || !section) continue;
      edgeAnchors.set(edge.id, {
        start: { x: section.startPoint.x + origin.x, y: section.startPoint.y + origin.y },
        end: { x: section.endPoint.x + origin.x, y: section.endPoint.y + origin.y },
      });
    }
    for (const child of node.children || []) {
      collectAnchors(child, { x: origin.x + (child.x || 0), y: origin.y + (child.y || 0) });
    }
  };
  collectAnchors(layout, { x: 0, y: 0 });
  const fanoutTargets = new Map<string, string[]>();
  for (const edge of graphEdges) {
    const junctionId = edge.sources?.[0], targetId = edge.targets?.[0];
    if (!junctionId?.startsWith("interface-junction:") || !targetId) continue;
    fanoutTargets.set(junctionId, [...(fanoutTargets.get(junctionId) || []), targetId]);
  }
  const scores = new Map<string, number[]>();
  const collect = (edges: ElkExtendedEdge[] | undefined) => {
    for (const edge of edges || []) {
      const sourceId = edge.sources?.[0], targetId = edge.targets?.[0];
      if (!sourceId || !targetId) continue;
      const source = nodes.get(sourceId), target = nodes.get(targetId);
      if (!source || !target) continue;
      if (edge.id?.startsWith("interface-fanout-trunk:") && targetId.startsWith("interface-junction:")) {
        for (const branchTargetId of fanoutTargets.get(targetId) || []) {
          const branchTarget = nodes.get(branchTargetId);
          const branchEdge = graphEdges.find(candidate => candidate.sources?.[0] === targetId
            && candidate.targets?.[0] === branchTargetId);
          const anchor = branchEdge?.id ? edgeAnchors.get(branchEdge.id)?.end : undefined;
          if (branchTarget) addConnectionScore(source, branchTarget, anchor?.[crossAxis]);
        }
        continue;
      }
      const sourceInterface = source.node.id?.startsWith("interface:") || source.node.id?.startsWith("boundary-interface:");
      const targetInterface = target.node.id?.startsWith("interface:") || target.node.id?.startsWith("boundary-interface:");
      const anchor = edge.id ? edgeAnchors.get(edge.id) : undefined;
      if (sourceInterface && !targetInterface) addConnectionScore(source, target, anchor?.end[crossAxis]);
      if (targetInterface && !sourceInterface) addConnectionScore(target, source, anchor?.start[crossAxis]);
    }
  };
  const addConnectionScore = (interfaceNode: PositionedNode, neighbor: PositionedNode, anchorPosition?: number) => {
    const parentId = interfaceNode.parent?.id || "";
    if (!isInterfaceContainerId(parentId) || neighbor.parent === interfaceNode.parent) return;
    const list = scores.get(interfaceNode.node.id!) || [];
    // The center of a shared target Domain gives every edge the same score.
    // Use actual routed attachment points so Interfaces targeting one Domain
    // can still be ordered by their selected edge lanes.
    list.push(anchorPosition ?? center(neighbor.rect)[crossAxis]);
    scores.set(interfaceNode.node.id!, list);
  };
  collect(layout.edges);
  collect(frame.edges);
  return { frame, crossAxis, nodes, scores };
}

function interfaceAlignmentCost(layout: ElkNode): number {
  const connections = interfaceConnections(layout);
  if (!connections) return 0;
  const { crossAxis, nodes, scores } = connections;
  let cost = 0;
  for (const positioned of nodes.values()) {
    const child = positioned.node;
    if (!child.id?.startsWith("interface:") && !child.id?.startsWith("boundary-interface:")) continue;
    const id = child.id;
    const neighborPositions = scores.get(id);
    if (!neighborPositions?.length) continue;
    const target = neighborPositions.reduce((sum, value) => sum + value, 0) / neighborPositions.length;
    cost += Math.abs(center(positioned.rect)[crossAxis] - target);
  }
  return cost;
}

/** Put connected Interface cards in the order of their real routed target ports. */
export type EnvironmentGraphLayoutOptions = {
  interfaceGap?: number;
  minimumNodeSizes?: Record<string, { width: number; height: number }>;
  /** Route all candidates once before spending time on bounded order search. */
  searchInterfaceOrder?: boolean;
  /** Candidate lane order for root boundary routes sharing a peer container. */
  alternatePeerLaneOrder?: boolean;
  /** Which relation class claims shared corridors first. */
  routeFanoutFirst?: boolean;
  /** A complete route pass already evaluated by the caller before order search. */
  routedBaseline?: boolean;
  routedBaselineErrors?: string[];
};

/** Assign Port cards to predeclared fixed slots without resizing their owner. */
function fitInterfaceContainer(
  container: ElkNode,
  order: ElkNode[],
  _gap: number,
  _minimumSize?: { width: number; height: number },
): boolean {
  void _gap;
  void _minimumSize;
  const slots = [...((container as ElkNode & { graphPortSlots?: Array<{ id: string; x: number; y: number; side: string }> }).graphPortSlots || [])]
    .sort((a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id));
  if (slots.length !== order.length) return false;
  const assignments = order.map((child, index) => {
    const constraint = (child as ElkNode & { graphPortConstraint?: { side: string; slotId: string } }).graphPortConstraint;
    const slot = slots[index];
    if (!constraint || slot.side !== constraint.side || slot.x < 0 || slot.y < 0
      || slot.x + (child.width || 0) > (container.width || 0) + 0.5
      || slot.y + (child.height || 0) > (container.height || 0) + 0.5) return undefined;
    return { child, slot, constraint };
  });
  if (assignments.some(item => !item)) return false;
  for (const item of assignments) {
    const { child, slot, constraint } = item!;
    child.x = slot.x;
    child.y = slot.y;
    constraint.slotId = slot.id;
  }
  container.children = order;
  return true;
}

/** Compact Domain children even when no connected Interface needs reordering. */
export function compactEnvironmentDomainInterfaceGroups(
  layout: ElkNode,
  interfaceGap = DEFAULT_DOMAIN_INTERFACE_GAP,
  minimumNodeSizes: EnvironmentGraphLayoutOptions["minimumNodeSizes"] = {},
): void {
  // Domain cards are fixed input rectangles. Port positions come from the
  // host's declared slot set; never derive card bounds from child content.
  for (const { node } of childrenWithin(layout).values()) {
    if (!node.id?.startsWith("domain:") || !node.children?.length) continue;
    const ordered = [...node.children].sort((a, b) => (a.y || 0) - (b.y || 0));
    fitInterfaceContainer(node, ordered, interfaceGap, minimumNodeSizes?.[node.id]);
  }
}

function applyAnchorInterfaceOrder(
  layout: ElkNode,
  interfaceGap = DEFAULT_DOMAIN_INTERFACE_GAP,
  minimumNodeSizes: EnvironmentGraphLayoutOptions["minimumNodeSizes"] = {},
): boolean {
  const connections = interfaceConnections(layout);
  if (!connections) return false;
  const { nodes, scores } = connections;
  let changed = false;
  for (const { node: container } of nodes.values()) {
    if (!isInterfaceContainerId(container.id || "")) continue;
    const row = [...(container.children || [])].sort((a, b) => (a.y || 0) - (b.y || 0));
    const connected = row.filter(child => scores.has(child.id || ""));
    const gap = container.id?.startsWith("domain:") ? interfaceGap : ENVIRONMENT_INTERFACE_CARD_GAP;
    let next = row;
    if (connected.length >= 2) {
      const averageAnchor = (node: ElkNode) => {
        const anchors = scores.get(node.id || "") || [];
        return anchors.reduce((sum, value) => sum + value, 0) / Math.max(1, anchors.length);
      };
      const sorted = [...connected].sort((a, b) => averageAnchor(a) - averageAnchor(b));
      const alreadyInOrder = sorted.every((node, index) => node === connected[index]);
      const hasRequiredGap = connected.slice(1).every((node, index) =>
        (node.y || 0) - ((connected[index].y || 0) + (connected[index].height || 0)) >= gap);
      if (!alreadyInOrder || !hasRequiredGap) {
        const connectedIds = new Set(connected.map(node => node.id));
        const orderBySlot = new Map(connected.map((slot, index) => [slot.id, sorted[index]]));
        next = row.map(node => connectedIds.has(node.id) ? orderBySlot.get(node.id) || node : node);
      }
    }
    const before = { width: container.width || 0, height: container.height || 0,
      positions: row.map(node => `${node.id}:${node.x || 0},${node.y || 0}`).join("|") };
    const applied = fitInterfaceContainer(container, next, gap, minimumNodeSizes?.[container.id || ""]);
    const after = { width: container.width || 0, height: container.height || 0,
      positions: next.map(node => `${node.id}:${node.x || 0},${node.y || 0}`).join("|") };
    changed ||= applied && (before.width !== after.width || before.height !== after.height || before.positions !== after.positions);
  }
  return changed;
}

function setInterfaceCardOrder(
  layout: ElkNode,
  domainId: string,
  order: string[],
  interfaceGap = DEFAULT_DOMAIN_INTERFACE_GAP,
  minimumNodeSizes: EnvironmentGraphLayoutOptions["minimumNodeSizes"] = {},
): boolean {
  const container = findNodeById(layout, domainId);
  if (!container) return false;
  const row = [...(container.children || [])].sort((a, b) => (a.y || 0) - (b.y || 0));
  if (row.length !== order.length || new Set(order).size !== row.length) return false;
  const byId = new Map(row.map(card => [card.id || "", card]));
  const next = order.map(id => byId.get(id));
  if (next.some(card => !card)) return false;
  const gap = container.id?.startsWith("domain:") ? interfaceGap : ENVIRONMENT_INTERFACE_CARD_GAP;
  return fitInterfaceContainer(container, next as ElkNode[], gap, minimumNodeSizes?.[domainId]);
}

function interfaceSwapCandidates(layout: ElkNode): Array<{ domainId: string; firstIndex: number; secondIndex: number }> {
  const connections = interfaceConnections(layout);
  if (!connections) return [];
  const connectedIds = new Set(connections.scores.keys());
  return [...childrenWithin(layout).values()].flatMap(({ node: container }) => {
    const cards = [...(container.children || [])].sort((a, b) => (a.y || 0) - (b.y || 0));
    if (!isInterfaceContainerId(container.id || "") || cards.length < 2) return [];
    return cards.flatMap((first, firstIndex) => cards.slice(firstIndex + 1)
      .map((second, offset) => ({ first, second, firstIndex, secondIndex: firstIndex + offset + 1 }))
      .filter(pair => connectedIds.has(pair.first.id || "") && connectedIds.has(pair.second.id || ""))
      .map(({ firstIndex: candidateFirst, secondIndex }) => ({
        domainId: container.id!, firstIndex: candidateFirst, secondIndex,
      })));
  });
}

function interfaceOrderCandidates(
  layout: ElkNode,
  exhaustiveCardLimit = 4,
  interfaceGap = DEFAULT_DOMAIN_INTERFACE_GAP,
  minimumNodeSizes: EnvironmentGraphLayoutOptions["minimumNodeSizes"] = {},
): Array<{ domainId: string; order: string[]; alignment: number }> {
  const connections = interfaceConnections(layout);
  if (!connections) return [];
  const connectedIds = new Set(connections.scores.keys());
  const output: Array<{ domainId: string; order: string[]; alignment: number }> = [];
  const collectPermutations = (values: string[], prefix: string[] = [], rest = values): string[][] => {
    if (!rest.length) return [prefix];
    return rest.flatMap((value, index) => collectPermutations(
      values,
      [...prefix, value],
      [...rest.slice(0, index), ...rest.slice(index + 1)],
    ));
  };
  for (const { node: container } of childrenWithin(layout).values()) {
    const cards = [...(container.children || [])].sort((a, b) => (a.y || 0) - (b.y || 0));
    if (!isInterfaceContainerId(container.id || "")) continue;
    const connectedSlots = cards.flatMap((card, index) => connectedIds.has(card.id || "") ? [index] : []);
    if (connectedSlots.length < 2) continue;
    const currentOrder = cards.map(card => card.id || "");
    const connectedOrder = connectedSlots.map(index => currentOrder[index]);
    const orders = connectedOrder.length <= exhaustiveCardLimit
      ? collectPermutations(connectedOrder)
      : interfaceSwapCandidates(layout)
        .filter(candidate => candidate.domainId === container.id)
        .map(candidate => {
          const next = [...currentOrder];
          [next[candidate.firstIndex], next[candidate.secondIndex]] = [next[candidate.secondIndex], next[candidate.firstIndex]];
          return connectedSlots.map(index => next[index]);
        });
    for (const connectedCandidate of orders) {
      if (connectedCandidate.every((id, index) => id === connectedOrder[index])) continue;
      const order = [...currentOrder];
      connectedSlots.forEach((slot, index) => { order[slot] = connectedCandidate[index]; });
      const candidate = structuredClone(layout);
      if (!setInterfaceCardOrder(candidate, container.id!, order, interfaceGap, minimumNodeSizes)) continue;
      output.push({ domainId: container.id!, order, alignment: interfaceAlignmentCost(candidate) });
    }
  }
  return output;
}

/** Explore generic Domain slot assignments as complete, freshly routed layouts. */
function domainPositionCandidates(layout: ElkNode): ElkNode[] {
  const frame = findNodeById(layout, "environment-frame");
  const domains = (frame?.children || []).filter(node => node.id?.startsWith("domain:"));
  if (domains.length < 2) return [];
  const slots = domains.map(node => ({ x: node.x || 0, y: node.y || 0 }));
  const swaps = domains.flatMap((_, first) => domains.slice(first + 1).map((_, offset) => {
    const swapped = [...domains];
    const second = first + offset + 1;
    [swapped[first], swapped[second]] = [swapped[second], swapped[first]];
    return swapped;
  }));
  const assignments = domains.length <= 3
    ? [...swaps, ...(domains.length === 3 ? [[domains[1], domains[2], domains[0]], [domains[2], domains[0], domains[1]]] : [])]
    : swaps.slice(0, 3);
  return assignments.flatMap(assignment => {
    if (assignment.every((node, index) => node === domains[index])) return [];
    const candidate = structuredClone(layout);
    const candidateFrame = findNodeById(candidate, "environment-frame");
    const byId = new Map((candidateFrame?.children || []).filter(node => node.id?.startsWith("domain:"))
      .map(node => [node.id!, node]));
    const positioned = assignment.map((node, index) => {
      const clone = byId.get(node.id || "");
      if (!clone) return undefined;
      clone.x = slots[index].x;
      clone.y = slots[index].y;
      return clone;
    });
    if (positioned.some(node => !node)) return [];
    const rectangles = positioned as ElkNode[];
    for (let first = 0; first < rectangles.length; first += 1) for (let second = first + 1; second < rectangles.length; second += 1) {
      const a = rectangles[first], b = rectangles[second];
      if ((a.x || 0) < (b.x || 0) + (b.width || 0) && (a.x || 0) + (a.width || 0) > (b.x || 0)
        && (a.y || 0) < (b.y || 0) + (b.height || 0) && (a.y || 0) + (a.height || 0) > (b.y || 0)) return [];
    }
    candidateFrame!.children = (candidateFrame!.children || []).map(node => byId.get(node.id || "") || node);
    return [candidate];
  });
}

function isInterfaceContainerId(id: string): boolean {
  return id.startsWith("domain:") || id.startsWith("peer-environment:")
    || id.startsWith("peer-external-environment:");
}

/** Compare card order candidates only after rebuilding the complete route set. */
function optimizeInterfaceCardOrder(
  layout: ElkNode,
  layoutErrors: string[],
  hardBaseline: { crossings: number; nodeIntersections: number; errorCount: number; fanoutBends: number; fanoutReversalDistance: number },
  fallbackLayout: ElkNode,
  fallbackErrors: string[],
  interfaceGap = DEFAULT_DOMAIN_INTERFACE_GAP,
  minimumNodeSizes: EnvironmentGraphLayoutOptions["minimumNodeSizes"] = {},
  alternatePeerLaneOrder = false,
  routeFanoutFirst = false,
): { layout: ElkNode; errors: string[]; crossings: number; nodeIntersections: number } {
  let best = fallbackLayout;
  let bestErrors = fallbackErrors;
  let bestCrossings = hardBaseline.crossings;
  let bestNodeIntersections = hardBaseline.nodeIntersections;
  // The incoming layout already has anchor-ordered Interfaces. Evaluate
  // non-adjacent exchanges from that baseline without rerunning an identical
  // full-graph route pass first.
  // In a multi-interface Domain the
  // useful exchange can be several rows apart, so limiting search to adjacent
  // cards silently rules out valid orders. Route only the strongest bounded
  // set after cheaply ranking every connected pair by endpoint alignment.
  let improved: ReturnType<typeof optimizeInterfaceCardOrder> | undefined;
  const searchSeeds = [layout];
  if (best !== layout) searchSeeds.push(best);
  const candidates = searchSeeds.flatMap(seed => interfaceOrderCandidates(seed, 4, interfaceGap, minimumNodeSizes).map(orderCandidate => ({ ...orderCandidate, seed })))
    .sort((a, b) => a.alignment - b.alignment);
  const uniqueCandidates = candidates.filter((candidate, index) => candidates.findIndex(item => item.domainId === candidate.domainId
    && item.order.join("\u0000") === candidate.order.join("\u0000")) === index);
  // Route scoring is expensive and failures can be coupled across containers.
  // Compose the strongest independent order for every container into one
  // topology candidate, then route and verify the complete graph once.
  const candidatesByContainer = new Map<string, typeof uniqueCandidates>();
  for (const candidate of uniqueCandidates) {
    const group = candidatesByContainer.get(candidate.domainId) || [];
    group.push(candidate);
    candidatesByContainer.set(candidate.domainId, group);
  }
  const orderGroups = [...candidatesByContainer.values()]
    .map(group => group.sort((a, b) => a.alignment - b.alignment).slice(0, 4))
    .filter(group => group.length > 0);
  const preferredOrders = orderGroups.map(group => group[0]);
  const orderTrials = preferredOrders.length ? [preferredOrders] : [];
  // Independent Domain orders can be ranked per container, but selecting only
  // the single strongest order can miss a crossing-free joint topology. Try a
  // small bounded neighborhood where one container advances to its next legal
  // Port-slot order at a time; every trial reroutes and verifies the complete
  // edge set before it can replace the current candidate.
  for (let groupIndex = 0; groupIndex < orderGroups.length; groupIndex += 1) {
    for (const alternate of orderGroups[groupIndex].slice(1)) {
      const trial = [...preferredOrders];
      trial[groupIndex] = alternate;
      orderTrials.push(trial);
    }
  }
  for (const selectedCandidates of orderTrials) {
    const candidate = structuredClone(selectedCandidates[0].seed);
    const applied = selectedCandidates.every(orderCandidate => setInterfaceCardOrder(
      candidate, orderCandidate.domainId, orderCandidate.order, interfaceGap, minimumNodeSizes,
    ));
    if (!applied) continue;
    const candidateErrors: string[] = [];
    refineEnvironmentGraphLayoutInPlace(candidate, candidateErrors, false, alternatePeerLaneOrder, routeFanoutFirst);
    const crossings = edgeCrossingCount(candidate);
    const nodeIntersections = edgeNodeIntersectionCount(candidate);
    const fanoutReversalDistance = fanoutRouteReversalDistance(candidate);
    if (hasCompleteEdgeRoutes(candidate) && candidateErrors.length <= hardBaseline.errorCount
      && crossings === 0 && nodeIntersections === 0
      && fanoutReversalDistance <= hardBaseline.fanoutReversalDistance
      && (candidateErrors.length < bestErrors.length
        || (candidateErrors.length === bestErrors.length
          && compareEnvironmentQuality(candidate, best, interfaceGap) < 0))) {
      improved = { layout: candidate, errors: candidateErrors, crossings, nodeIntersections };
      best = candidate;
      bestErrors = candidateErrors;
      bestCrossings = crossings;
      bestNodeIntersections = nodeIntersections;
      if (!candidateErrors.length) break;
    }
  }
  if (improved) {
    best = improved.layout;
    bestErrors = improved.errors;
    bestCrossings = improved.crossings;
    bestNodeIntersections = improved.nodeIntersections;
  }

  // Domain placement and Interface order affect one another. Try generic
  // assignments of the existing Domain slots, rebuilding every route before
  // comparing them under the same crossings-first objective.
  // Missing routes are also evidence that the current Domain placement blocks
  // a legal corridor. Requiring an already detected crossing here skipped
  // placement search precisely when the router could not produce a path.
  // Domain slots are finite and retain each fixed-size Domain as a whole.
  for (const candidate of bestErrors.length > 0 || bestCrossings > 0 || bestNodeIntersections > 0
    ? domainPositionCandidates(best).slice(0, 1) : []) {
    const candidateErrors: string[] = [];
    refineEnvironmentGraphLayoutInPlace(candidate, candidateErrors, true, alternatePeerLaneOrder, routeFanoutFirst);
    const crossings = edgeCrossingCount(candidate);
    const nodeIntersections = edgeNodeIntersectionCount(candidate);
    if (!hasCompleteEdgeRoutes(candidate) || candidateErrors.length !== 0
      || crossings !== 0 || nodeIntersections !== 0) continue;
    if (crossings === bestCrossings && compareEnvironmentQuality(candidate, best, interfaceGap) >= 0) continue;
    best = candidate;
    bestErrors = candidateErrors;
    bestCrossings = crossings;
    bestNodeIntersections = nodeIntersections;
  }

  return { layout: best, errors: bestErrors, crossings: bestCrossings, nodeIntersections: bestNodeIntersections };
}

function crossingCost(start: Point, end: Point, routes: Point[][]): number {
  let crossings = 0;
  for (const route of routes) for (let index = 1; index < route.length; index += 1) {
    if (segmentsCross(start, end, route[index - 1], route[index])) crossings += 1;
  }
  // Crossings are a hard routing constraint. A finite penalty can be outweighed
  // by a long detour, which lets a shorter crossed path win.
  return crossings ? Infinity : 0;
}

function routeCrossingCost(route: Point[], routed: Point[][]): number {
  return routeCrossingCount(route, routed);
}

function routeCrossingCount(route: Point[], routed: Point[][]): number {
  let crossings = 0;
  for (let index = 1; index < route.length; index += 1) {
    for (const other of routed) for (let otherIndex = 1; otherIndex < other.length; otherIndex += 1) {
      if (segmentsCross(route[index - 1], route[index], other[otherIndex - 1], other[otherIndex])) crossings += 1;
    }
  }
  return crossings;
}

class MinHeap {
  private values: Array<{ key: string; score: number }> = [];

  get size() { return this.values.length; }

  push(value: { key: string; score: number }) {
    this.values.push(value);
    let index = this.values.length - 1;
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (this.values[parent].score <= value.score) break;
      this.values[index] = this.values[parent];
      index = parent;
    }
    this.values[index] = value;
  }

  pop() {
    const first = this.values[0];
    const last = this.values.pop();
    if (!first || !last || this.values.length === 0) return first;
    let index = 0;
    while (true) {
      const left = index * 2 + 1, right = left + 1;
      if (left >= this.values.length) break;
      const child = right < this.values.length && this.values[right].score < this.values[left].score ? right : left;
      if (this.values[child].score >= last.score) break;
      this.values[index] = this.values[child];
      index = child;
    }
    this.values[index] = last;
    return first;
  }
}

function simplify(points: Point[]): Point[] {
  const distinct = points.filter((point, index) => index === 0
    || Math.hypot(point.x - points[index - 1].x, point.y - points[index - 1].y) > 0.01);
  return distinct.filter((point, index) => index === 0 || index === distinct.length - 1
    || Math.abs((point.x - distinct[index - 1].x) * (distinct[index + 1].y - point.y)
      - (point.y - distinct[index - 1].y) * (distinct[index + 1].x - point.x)) > 0.01);
}

function routeContainerGuides(nodes: Map<string, PositionedNode>, ...endpoints: PositionedNode[]): Rect[] {
  const guides = new Map<string, Rect>();
  for (const endpoint of endpoints) {
    let parent = endpoint.parent;
    while (parent?.id) {
      const positioned = nodes.get(parent.id);
      if (positioned) guides.set(parent.id, positioned.rect);
      parent = positioned?.parent;
    }
  }
  return [...guides.values()];
}

function orthogonalRoute(
  start: Point,
  end: Point,
  obstacles: Rect[],
  bounds: Rect,
  routed: Point[][],
  guides: Rect[] = [],
  monotonicAxis?: "x" | "y",
): Point[] {
  const blocked = obstacles.map(expanded);
  const routedPoints = routed.flat();
  const xs = [...new Set([
    start.x, end.x, bounds.x, bounds.x + bounds.width,
    ...blocked.flatMap(rect => [rect.x, rect.x + rect.width]),
    // Containers are not obstacles, but their outside edges are useful lanes
    // when a route must leave the source Domain or Environment.
    ...guides.flatMap(rect => [rect.x - CLEARANCE, rect.x + rect.width + CLEARANCE]),
    ...routedPoints.flatMap(point => [point.x - CLEARANCE, point.x + CLEARANCE]),
  ])].sort((a, b) => a - b);
  const ys = [...new Set([
    start.y, end.y, bounds.y, bounds.y + bounds.height,
    ...blocked.flatMap(rect => [rect.y, rect.y + rect.height]),
    ...guides.flatMap(rect => [rect.y - CLEARANCE, rect.y + rect.height + CLEARANCE]),
    ...routedPoints.flatMap(point => [point.y - CLEARANCE, point.y + CLEARANCE]),
  ])].sort((a, b) => a - b);

  const vertices: PositionedNode[] = [];
  const vertexByPoint = new Map<string, PositionedNode>();
  const key = (point: Point) => `${point.x},${point.y}`;
  for (const x of xs) for (const y of ys) {
    const point = { x, y };
    if ((x === start.x && y === start.y) || (x === end.x && y === end.y) || !blocked.some(rect => pointInside(point, rect))) {
      const vertex = { node: { id: key(point) }, rect: { ...point, width: 0, height: 0 } };
      vertices.push(vertex);
      vertexByPoint.set(key(point), vertex);
    }
  }
  const startVertex = vertexByPoint.get(key(start)), endVertex = vertexByPoint.get(key(end));
  if (!startVertex || !endVertex) return [];

  const neighbors = new Map<string, Array<{ vertex: PositionedNode; direction: Exclude<Direction, "">; distance: number }>>();
  const rows = new Map<number, PositionedNode[]>(), columns = new Map<number, PositionedNode[]>();
  for (const vertex of vertices) {
    const { x, y } = vertex.rect;
    rows.set(y, [...(rows.get(y) || []), vertex]);
    columns.set(x, [...(columns.get(x) || []), vertex]);
  }
  const connect = (a: PositionedNode, b: PositionedNode, direction: Exclude<Direction, "">) => {
    if (!clearSegment(a.rect, b.rect, blocked)) return;
    const distance = Math.abs(a.rect.x - b.rect.x) + Math.abs(a.rect.y - b.rect.y);
    neighbors.set(a.node.id!, [...(neighbors.get(a.node.id!) || []), { vertex: b, direction, distance }]);
    neighbors.set(b.node.id!, [...(neighbors.get(b.node.id!) || []), { vertex: a, direction, distance }]);
  };
  for (const row of rows.values()) {
    row.sort((a, b) => a.rect.x - b.rect.x);
    for (let index = 1; index < row.length; index += 1) connect(row[index - 1], row[index], "H");
  }
  for (const column of columns.values()) {
    column.sort((a, b) => a.rect.y - b.rect.y);
    for (let index = 1; index < column.length; index += 1) connect(column[index - 1], column[index], "V");
  }

  const stateKey = (vertex: PositionedNode, direction: Direction) => `${vertex.node.id}|${direction}`;
  const states = new Map<string, SearchState>();
  const startKey = stateKey(startVertex, "");
  states.set(startKey, { node: startVertex, direction: "", cost: 0 });
  const pending = new MinHeap();
  pending.push({ key: startKey, score: Math.abs(end.x - start.x) + Math.abs(end.y - start.y) });
  const visited = new Set<string>();
  let destinationKey: string | undefined;

  while (pending.size) {
    const current = pending.pop();
    if (!current || visited.has(current.key)) continue;
    visited.add(current.key);
    const state: SearchState = states.get(current.key)!;
    if (state.node === endVertex) { destinationKey = current.key; break; }
    for (const neighbor of neighbors.get(state.node.node.id!) || []) {
      if (monotonicAxis === "x" && neighbor.direction === "H"
        && (neighbor.vertex.rect.x - state.node.rect.x) * Math.sign(end.x - start.x || 1) < -0.01) continue;
      if (monotonicAxis === "y" && neighbor.direction === "V"
        && (neighbor.vertex.rect.y - state.node.rect.y) * Math.sign(end.y - start.y || 1) < -0.01) continue;
      const nextKey = stateKey(neighbor.vertex, neighbor.direction);
      const startPoint = state.node.rect, endPoint = neighbor.vertex.rect;
      const crossingPenalty = crossingCost(startPoint, endPoint, routed);
      if (!Number.isFinite(crossingPenalty)) continue;
      const cost = state.cost + neighbor.distance + (state.direction && state.direction !== neighbor.direction ? TURN_COST : 0)
        + crossingPenalty;
      if (states.has(nextKey) && states.get(nextKey)!.cost <= cost) continue;
      states.set(nextKey, { node: neighbor.vertex, direction: neighbor.direction, cost, previous: current.key });
      pending.push({ key: nextKey, score: cost + Math.abs(end.x - endPoint.x) + Math.abs(end.y - endPoint.y) });
    }
  }

  if (!destinationKey) return [];
  const result: Point[] = [];
  let cursor: string | undefined = destinationKey;
  while (cursor) {
    const state: SearchState = states.get(cursor)!;
    result.push({ x: state.node.rect.x, y: state.node.rect.y });
    cursor = state.previous;
  }
  return simplify(result.reverse());
}

function routingBounds(bounds: Rect, nodes: PositionedNode[]): Rect {
  const right = Math.max(bounds.x + bounds.width, ...nodes.map(node => node.rect.x + node.rect.width));
  const bottom = Math.max(bounds.y + bounds.height, ...nodes.map(node => node.rect.y + node.rect.height));
  return { ...bounds, width: right + ROUTE_MARGIN - bounds.x, height: bottom + ROUTE_MARGIN - bounds.y };
}

function routeExtents(routes: Point[][]) {
  const points = routes.flat();
  return points.length ? points.reduce((extent, point) => ({
    left: Math.min(extent.left, point.x - CLEARANCE),
    top: Math.min(extent.top, point.y - CLEARANCE),
    right: Math.max(extent.right, point.x + CLEARANCE),
    bottom: Math.max(extent.bottom, point.y + CLEARANCE),
  }), { left: Infinity, top: Infinity, right: 0, bottom: 0 }) : { left: 0, top: 0, right: 0, bottom: 0 };
}

function hasCompleteEdgeRoutes(layout: ElkNode): boolean {
  let complete = true;
  const visit = (node: ElkNode) => {
    for (const edge of node.edges || []) {
      if (!edge.sources?.length || !edge.targets?.length) continue;
      if (!edge.sections?.length || edge.sections.some(section => {
        const points = [section.startPoint, ...(section.bendPoints || []), section.endPoint];
        return points.length < 2 || points.some(point => !Number.isFinite(point.x) || !Number.isFinite(point.y));
      })) complete = false;
    }
    for (const child of node.children || []) visit(child);
  };
  visit(layout);
  return complete;
}

/** ELK can place compound children beyond the root dimensions; keep every node and route in the SVG viewBox. */
function includeGraphContentInBounds(layout: ElkNode): ElkNode {
  let maxRight = 0, maxBottom = 0;
  for (const item of childrenWithin(layout).values()) {
    maxRight = Math.max(maxRight, item.rect.x + item.rect.width);
    maxBottom = Math.max(maxBottom, item.rect.y + item.rect.height);
  }
  const visit = (node: ElkNode, origin: Point) => {
    for (const edge of node.edges || []) for (const section of edge.sections || []) {
      for (const point of [section.startPoint, ...(section.bendPoints || []), section.endPoint]) {
        maxRight = Math.max(maxRight, point.x + origin.x);
        maxBottom = Math.max(maxBottom, point.y + origin.y);
      }
    }
    for (const child of node.children || []) visit(child, { x: origin.x + (child.x || 0), y: origin.y + (child.y || 0) });
  };
  visit(layout, { x: 0, y: 0 });
  layout.width = Math.max(layout.width || 0, maxRight + ROUTE_MARGIN);
  layout.height = Math.max(layout.height || 0, maxBottom + ROUTE_MARGIN);
  return layout;
}

function shiftChildren(parent: ElkNode, offset: Point) {
  for (const child of parent.children || []) {
    child.x = (child.x || 0) + offset.x;
    child.y = (child.y || 0) + offset.y;
  }
}

function shiftEdges(edges: ElkExtendedEdge[] | undefined, offset: Point) {
  for (const edge of edges || []) {
    for (const section of edge.sections || []) {
      section.startPoint.x += offset.x;
      section.startPoint.y += offset.y;
      section.endPoint.x += offset.x;
      section.endPoint.y += offset.y;
      for (const point of section.bendPoints || []) {
        point.x += offset.x;
        point.y += offset.y;
      }
    }
    for (const label of edge.labels || []) {
      if (label.x !== undefined) label.x += offset.x;
      if (label.y !== undefined) label.y += offset.y;
    }
  }
}

function sectionPoints(edge: ElkExtendedEdge): Point[][] {
  return (edge.sections || []).map(section => [section.startPoint, ...(section.bendPoints || []), section.endPoint]);
}

function fanoutBendCount(layout: ElkNode): number {
  let bends = 0;
  const junctionIds = new Set(graphEdgeRefs(layout).map(({ edge }) => edge.id?.startsWith("interface-fanout-trunk:")
    ? edge.targets?.[0] : undefined).filter((id): id is string => Boolean(id)));
  const visit = (node: ElkNode) => {
    for (const edge of node.edges || []) {
      if (!edge.id?.startsWith("interface-fanout-trunk:")
        && !junctionIds.has(edge.sources?.[0] || "")) continue;
      for (const route of sectionPoints(edge)) bends += routeBendCount(route);
    }
    for (const child of node.children || []) visit(child);
  };
  visit(layout);
  return bends;
}

function fanoutRouteReversalDistance(layout: ElkNode): number {
  let distance = 0;
  const junctionIds = new Set(graphEdgeRefs(layout).map(({ edge }) => edge.id?.startsWith("interface-fanout-trunk:")
    ? edge.targets?.[0] : undefined).filter((id): id is string => Boolean(id)));
  for (const { edge, origin } of graphEdgeRefs(layout)) {
    if (!junctionIds.has(edge.sources?.[0] || "") || edge.id?.startsWith("interface-fanout-trunk:")) continue;
    for (const section of edge.sections || []) {
      const points = [section.startPoint, ...(section.bendPoints || []), section.endPoint];
      for (let index = 1; index < points.length; index += 1) {
        const previousX = points[index - 1].x + origin.x;
        const nextX = points[index].x + origin.x;
        distance += Math.max(0, previousX - nextX);
      }
    }
  }
  return distance;
}

function graphEdgeRefs(layout: ElkNode): Array<{ edge: ElkExtendedEdge; origin: Point }> {
  const refs: Array<{ edge: ElkExtendedEdge; origin: Point }> = [];
  const visit = (node: ElkNode, origin: Point) => {
    for (const edge of node.edges || []) refs.push({ edge, origin });
    for (const child of node.children || []) visit(child,
      { x: origin.x + (child.x || 0), y: origin.y + (child.y || 0) });
  };
  visit(layout, { x: 0, y: 0 });
  return refs;
}

function recordCrossingRoutes(layout: ElkNode, errors: string[]): void {
  const refs = graphEdgeRefs(layout).flatMap(({ edge, origin }) => (edge.sections || []).map(section => ({
    edge,
    id: edge.id || "未命名",
    source: edge.sources?.[0],
    points: [section.startPoint, ...(section.bendPoints || []), section.endPoint]
      .map(point => ({ x: point.x + origin.x, y: point.y + origin.y })),
  })));
  const crossingIds = new Set<string>();
  for (let first = 0; first < refs.length; first += 1) {
    for (let second = first + 1; second < refs.length; second += 1) {
      const a = refs[first], b = refs[second];
      if (a.edge === b.edge) continue;
      const sharedSourceStem = a.source === b.source && a.points[0]?.x === b.points[0]?.x && a.points[0]?.y === b.points[0]?.y;
      if (a.points.slice(1).some((point, index) => b.points.slice(1).some((other, otherIndex) =>
        segmentsCross(a.points[index], point, b.points[otherIndex], other)
          && !(sharedSourceStem && (collinearSegmentsOverlap(a.points[index], point, b.points[otherIndex], other)
            || isSharedSourceBranchJunction(a.points, b.points, a.points[index], point, b.points[otherIndex], other)))))) {
        crossingIds.add(a.id);
        crossingIds.add(b.id);
      }
    }
  }
  if (!crossingIds.size) return;
  for (const { edge } of graphEdgeRefs(layout)) {
    if (!crossingIds.has(edge.id || "未命名")) continue;
    errors.push(`Edge "${edge.id || "unnamed"}" crosses another route; candidate is infeasible.`);
  }
}

/**
 * Extend an existing straight trunk toward the receiver group before trying
 * general reroutes. This keeps the branch on the already-proven clear lane,
 * shortens the receiver stubs, and avoids asking the local router to invent a
 * new route around the whole Environment graph.
 */
function improveStraightFanoutLane(layout: ElkNode): ElkNode {
  const originalBends = fanoutBendCount(layout);
  if (originalBends === 0) return layout;
  const originalLength = (graph: ElkNode) => {
    let length = 0;
    for (const { edge } of graphEdgeRefs(graph)) {
      if (!edge.id?.startsWith("interface-fanout-trunk:")
        && !edge.sources?.[0]?.startsWith("interface-junction:")
        && !edge.targets?.[0]?.startsWith("interface-junction:")) continue;
      for (const route of sectionPoints(edge)) {
        for (let index = 1; index < route.length; index += 1) {
          length += Math.abs(route[index].x - route[index - 1].x) + Math.abs(route[index].y - route[index - 1].y);
        }
      }
    }
    return length;
  };
  const baselineLength = originalLength(layout);
  let best = layout;
  let bestScore = originalBends * 10000 + baselineLength;
  const refs = graphEdgeRefs(layout);
  const rootNodes = childrenWithin(layout);

  for (const trunkRef of refs.filter(ref => ref.edge.id?.startsWith("interface-fanout-trunk:"))) {
    if (trunkRef.origin.x !== 0 || trunkRef.origin.y !== 0) continue;
    const trunk = trunkRef.edge;
    const junctionId = trunk.targets?.[0];
    const source = trunk.sources?.[0] ? rootNodes.get(trunk.sources[0]) : undefined;
    const junction = junctionId ? rootNodes.get(junctionId) : undefined;
    const branches = refs.filter(ref => ref.edge.sources?.[0] === junctionId);
    if (!source || !junction || branches.length < 2) continue;
    const targets = branches.map(ref => ref.edge.targets?.[0] ? rootNodes.get(ref.edge.targets[0]) : undefined);
    if (targets.some(target => !target)) continue;
    const targetNodes = targets as PositionedNode[];
    const sourceCenter = center(source.rect);
    const targetCenters = targetNodes.map(target => center(target.rect));
    const targetMedian = {
      x: median(targetCenters.map(point => point.x)),
      y: median(targetCenters.map(point => point.y)),
    };
    const horizontal = Math.abs(targetMedian.x - sourceCenter.x) >= Math.abs(targetMedian.y - sourceCenter.y);
    const direction = Math.sign(horizontal ? targetMedian.x - sourceCenter.x : targetMedian.y - sourceCenter.y) || 1;
    const trunkRoute = sectionPoints(trunk)[0];
    if (!trunkRoute || trunkRoute.length < 2) continue;
    const last = trunkRoute.at(-1)!;
    const previous = trunkRoute.at(-2)!;
    if (horizontal ? Math.abs(last.y - previous.y) > 0.5 : Math.abs(last.x - previous.x) > 0.5) continue;
    const ingress = horizontal
      ? (direction > 0 ? Math.min(...targetNodes.map(target => target.rect.x))
        : Math.max(...targetNodes.map(target => target.rect.x + target.rect.width)) )
      : (direction > 0 ? Math.min(...targetNodes.map(target => target.rect.y))
        : Math.max(...targetNodes.map(target => target.rect.y + target.rect.height)) );
    const half = horizontal ? junction.rect.width / 2 : junction.rect.height / 2;
    const desiredAxis = ingress - direction * (FANOUT_MIN_ENDPOINT_GAP + half + 2);
    const currentEdge = horizontal ? last.x : last.y;
    const desiredEdge = desiredAxis;
    if ((desiredEdge - currentEdge) * direction <= 8) continue;
    const crossAxis = horizontal ? last.y : last.x;

    const clone = structuredClone(layout);
    const cloneJunction = findNodeById(clone, junctionId!);
    if (!cloneJunction) continue;
    if (horizontal) cloneJunction.x = desiredAxis - cloneJunction.width! / 2;
    else cloneJunction.y = desiredAxis - cloneJunction.height! / 2;
    const cloneRefs = graphEdgeRefs(clone);
    const cloneTrunk = cloneRefs.find(ref => ref.edge.id === trunk.id);
    if (!cloneTrunk) continue;
    const trunkPoints = sectionPoints(cloneTrunk.edge)[0];
    const trunkEnd = horizontal
      ? { x: desiredEdge, y: crossAxis }
      : { x: crossAxis, y: desiredEdge };
    const alignedTrunk = trunkPoints.map((point, index) => {
      const nearLane = horizontal ? Math.abs(point.y - crossAxis) <= 2 : Math.abs(point.x - crossAxis) <= 2;
      return index === trunkPoints.length - 1 ? trunkEnd
        : nearLane ? (horizontal ? { x: point.x, y: crossAxis } : { x: crossAxis, y: point.y }) : point;
    });
    applyRoute(cloneTrunk.edge, simplify(alignedTrunk));

    const cloneBranches = cloneRefs.filter(ref => ref.edge.sources?.[0] === junctionId);
    const startsAt = horizontal ? { x: desiredAxis, y: crossAxis } : { x: crossAxis, y: desiredAxis };
    const chooseBranches = (index: number): void => {
      if (index >= cloneBranches.length) {
        const crossings = edgeCrossingCount(clone);
        const nodeIntersections = edgeNodeIntersectionCount(clone);
        const bends = fanoutBendCount(clone);
        const length = originalLength(clone);
        if (crossings === 0 && nodeIntersections === 0
          && bends * 10000 + length < bestScore) {
          best = structuredClone(clone);
          bestScore = bends * 10000 + length;
        }
        return;
      }
      const branch = cloneBranches[index];
      const route = sectionPoints(branch.edge)[0];
      if (!route) return;
      const end = route.at(-1)!;
      const branchStart = { x: startsAt.x - branch.origin.x, y: startsAt.y - branch.origin.y };
      const elbows = horizontal
        ? [
          [branchStart, { x: end.x, y: branchStart.y }, end],
          [branchStart, { x: branchStart.x, y: end.y }, end],
        ]
        : [
          [branchStart, { x: branchStart.x, y: end.y }, end],
          [branchStart, { x: end.x, y: branchStart.y }, end],
        ];
      for (const points of elbows) {
        const previousRoute = sectionPoints(branch.edge)[0];
        applyRoute(branch.edge, simplify(points));
        chooseBranches(index + 1);
        if (previousRoute) applyRoute(branch.edge, previousRoute);
      }
    };
    chooseBranches(0);
  }
  return best;
}

function applyRoute(edge: ElkExtendedEdge, points: Point[]) {
  const section = edge.sections?.[0];
  if (!section || points.length < 2) return;
  section.startPoint = points[0];
  section.endPoint = points[points.length - 1];
  section.bendPoints = points.slice(1, -1);
}

/** Route a modeled Environment boundary link through exactly one frame side. */
function routeAcrossEnvironmentFrame(
  source: Rect,
  target: Rect,
  allNodes: PositionedNode[],
  bounds: Rect,
  routed: Point[][],
  sourceContainer: Rect | undefined,
  targetContainer: Rect | undefined,
  frame: Rect,
  sourceInside: boolean,
  sourceSide?: BoundaryPort["side"],
  targetSide?: BoundaryPort["side"],
  targetPoint?: Point,
  sourceJunction = false,
  allowTargetSideLanes = false,
  sourceNodeId?: string,
  targetNodeId?: string,
): Point[] {
  const margin = CLEARANCE + ROUTE_STROKE_HALF_WIDTH + OBSTACLE_EPSILON + 1;
  const sourceCenter = center(source), targetCenter = center(target);
  const frameCenter = center(frame);
  const outsideCenter = sourceInside ? targetCenter : sourceCenter;
  // Select the frame side in the direction of the external endpoint. Choosing
  // the geometrically nearest edge is wrong for peers placed far to the left
  // or right but close to a top/bottom corner: it can send a horizontal
  // boundary relationship around a perpendicular frame side.
  const nearestSide = (point: Point): BoundaryPort["side"] => {
    const dx = point.x - frameCenter.x, dy = point.y - frameCenter.y;
    return Math.abs(dx) >= Math.abs(dy)
      ? (dx < 0 ? "left" : "right")
      : (dy < 0 ? "top" : "bottom");
  };
  const portalSide = nearestSide(outsideCenter);
  const sideFacingFrame = (point: Point): BoundaryPort["side"] => {
    const dx = point.x - frameCenter.x, dy = point.y - frameCenter.y;
    return Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? "left" : "right") : (dy >= 0 ? "top" : "bottom");
  };
  const sourcePorts: BoundaryPort[] = sourceJunction
    ? [{ point: center(source), outside: center(source), side: portalSide, rank: 0 }]
    : boundaryPorts(source, targetCenter, sourceSide).map(port => sourceContainer
      ? { ...port, containerExit: portalExit(port, sourceContainer, margin) } : port);
  const targetPorts: BoundaryPort[] = targetPoint
    ? [{ point: targetPoint, side: targetSide || sideFacingFrame(targetCenter), rank: 0,
      outside: portalExit({ point: targetPoint, side: targetSide || sideFacingFrame(targetCenter) }, target, margin),
      containerExit: targetContainer ? portalExit({ point: targetPoint, side: targetSide || sideFacingFrame(targetCenter) }, targetContainer, margin) : undefined }]
    : boundaryPorts(target, sourceCenter, targetSide, allowTargetSideLanes).map(port => targetContainer
      ? { ...port, containerExit: portalExit(port, targetContainer, margin) } : port);
  const isEndpoint = (node: PositionedNode) => node.node.id === sourceNodeId || node.node.id === targetNodeId
    || node.rect === source || node.rect === target;
  const insideNodes = allNodes.filter(node => node.node.id !== "environment-frame" && pointInside(center(node.rect), frame)
    && !isEndpoint(node)).map(node => node.rect);
  const outsideNodes = allNodes.filter(node => node.node.id !== "environment-frame" && !pointInside(center(node.rect), frame)
    && !isEndpoint(node)).map(node => node.rect);
  // A Port is nested inside its owner Domain, so its short fixed-side lead is
  // expected to cross that Domain. Check it against sibling obstacles only;
  // ownerEscape carries it through the fixed wall, and the A* route starts
  // beyond the owner while retaining the owner as an obstacle against reentry.
  const innerObstacles = insideNodes.filter(rect => rect !== sourceContainer && rect !== targetContainer);
  const clearLead = (points: Point[], obstacles: Rect[]) => {
    const blocked = obstacles.map(expanded);
    return points.slice(1).every((point, index) => clearSegment(points[index], point, blocked));
  };
  // Endpoints may sit one extra unit closer to the Environment border than a
  // portal. Keep the visibility search inside the actual expanded-obstacle
  // clearance, while portal crossings retain the larger routing margin.
  const insideInset = CLEARANCE + ROUTE_STROKE_HALF_WIDTH + OBSTACLE_EPSILON;
  const insideBounds = { x: frame.x + insideInset, y: frame.y + insideInset,
    width: Math.max(1, frame.width - insideInset * 2), height: Math.max(1, frame.height - insideInset * 2) };
  const clampCoordinate = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);
  const portal = (side: BoundaryPort["side"], cross: number, inside: boolean): Point => {
    const offset = inside ? margin : -margin;
    if (side === "left") return { x: frame.x + offset, y: clampCoordinate(cross, frame.y + margin, frame.y + frame.height - margin) };
    if (side === "right") return { x: frame.x - offset + frame.width, y: clampCoordinate(cross, frame.y + margin, frame.y + frame.height - margin) };
    if (side === "top") return { x: clampCoordinate(cross, frame.x + margin, frame.x + frame.width - margin), y: frame.y + offset };
    return { x: clampCoordinate(cross, frame.x + margin, frame.x + frame.width - margin), y: frame.y - offset + frame.height };
  };
  let best: { route: Point[]; score: number } | undefined;
  for (const sourcePort of sourcePorts) for (const targetPort of targetPorts) {
    const sourceOutside = sourcePort.containerExit || sourcePort.outside;
    const targetOutside = targetPort.containerExit || targetPort.outside;
    // Keep the fixed Port's own escape point distinct from the owner boundary
    // exit. The first orthogonal run must follow the constrained side through
    // the entire owner Domain before the portal search starts.
    const sourceLead = simplify([sourcePort.point, sourcePort.outside, sourceOutside]);
    const targetLead = simplify([targetOutside, targetPort.outside, targetPort.point]);
    const sourcePortLead = [sourcePort.point, sourcePort.outside];
    const targetPortLead = [targetPort.outside, targetPort.point];
    const sourceLeadObstacles = sourceInside
      ? innerObstacles
      : outsideNodes.filter(rect => rect !== sourceContainer && rect !== targetContainer);
    const targetLeadObstacles = sourceInside
      ? outsideNodes.filter(rect => rect !== sourceContainer && rect !== targetContainer)
      : innerObstacles;
    if (!sourceJunction && sourceSide && !clearLead(sourcePortLead, sourceLeadObstacles)) continue;
    if (targetSide && !clearLead(targetPortLead, targetLeadObstacles)) continue;
    const preferredCross = sourceInside
      ? (portalSide === "left" || portalSide === "right" ? targetPort.point.y : targetPort.point.x)
      : (portalSide === "left" || portalSide === "right" ? sourcePort.point.y : sourcePort.point.x);
    const minimum = portalSide === "left" || portalSide === "right" ? frame.y + margin : frame.x + margin;
    const maximum = portalSide === "left" || portalSide === "right" ? frame.y + frame.height - margin : frame.x + frame.width - margin;
    const possible = new Set<number>([preferredCross,
      portalSide === "left" || portalSide === "right" ? sourcePort.point.y : sourcePort.point.x,
      portalSide === "left" || portalSide === "right" ? targetPort.point.y : targetPort.point.x,
      (minimum + maximum) / 2]);
    for (const node of allNodes) if (insideNodes.includes(node.rect)) {
      const rect = node.rect;
      if (portalSide === "left" || portalSide === "right") {
        possible.add(rect.y - margin);
        possible.add(rect.y + rect.height + margin);
      } else {
        possible.add(rect.x - margin);
        possible.add(rect.x + rect.width + margin);
      }
    }
    for (const route of routed) for (const point of route) {
      const coordinate = portalSide === "left" || portalSide === "right" ? point.y : point.x;
      possible.add(coordinate - margin);
      possible.add(coordinate + margin);
    }
    const crossCoordinates = [...possible].filter(value => value >= minimum && value <= maximum)
      .sort((a, b) => Math.abs(a - preferredCross) - Math.abs(b - preferredCross)).slice(0, 8);
    for (const crossCoordinate of crossCoordinates) {
      const portalInside = portal(portalSide, crossCoordinate, true);
      const portalOutside = portal(portalSide, crossCoordinate, false);
      const insideStart = sourceInside ? sourceOutside : portalInside;
      const insideEnd = sourceInside ? portalInside : targetOutside;
      const outsideStart = sourceInside ? portalOutside : sourceOutside;
      const outsideEnd = sourceInside ? targetOutside : portalOutside;
      const allowZeroLength = (start: Point, end: Point, route: Point[]) => route.length >= 2
        || (route.length === 1 && Math.hypot(start.x - end.x, start.y - end.y) < 0.01);
      const interiorRoute = orthogonalRoute(insideStart, insideEnd, insideNodes, insideBounds, routed);
      if (!allowZeroLength(insideStart, insideEnd, interiorRoute)) continue;
      const exteriorRoute = orthogonalRoute(outsideStart, outsideEnd, outsideNodes, bounds, routed);
      if (!allowZeroLength(outsideStart, outsideEnd, exteriorRoute)) continue;
      const points = sourceInside
        ? simplify([...sourceLead, ...interiorRoute.slice(1), portalOutside,
          ...exteriorRoute.slice(1), ...targetLead.slice(1)])
        : simplify([...sourceLead, ...exteriorRoute.slice(1), portalInside,
          ...interiorRoute.slice(1), ...targetLead.slice(1)]);
      if (points.length < 2 || routeCrossingCost(points, routed) > 0) {
        continue;
      }
      const score = routeLength(points) + routeBendCount(points) * TURN_COST
        + targetPortCrowdingCost(targetPort.point, target, routed) + (sourcePort.rank + targetPort.rank) * 2;
      if (!best || score < best.score) best = { route: points, score };
      // A shared branch to an unconstrained peer container has no fixed
      // receiver slot. Port-side and portal ordering already ranks its legal
      // channels; keep the first obstacle-clear, crossing-free tree branch
      // instead of rebuilding the same visibility graph for every lane.
      if (sourceJunction && allowTargetSideLanes) return points;
    }
  }
  return best?.route || [];
}

function portalExit(port: { point: Point; side: BoundaryPort["side"] }, container: Rect, margin: number): Point {
  return port.side === "left" ? { x: container.x - margin, y: port.point.y }
    : port.side === "right" ? { x: container.x + container.width + margin, y: port.point.y }
      : port.side === "top" ? { x: port.point.x, y: container.y - margin }
        : { x: port.point.x, y: container.y + container.height + margin };
}

function routeEdges(edges: ElkExtendedEdge[], nodes: Map<string, PositionedNode>, allNodes: PositionedNode[], bounds: Rect, routed: Point[][], errors: string[], forceReroute = false, environmentFrame?: Rect, alternatePeerLaneOrder = false) {
  const guideNodes = new Map(allNodes.flatMap(node => node.node.id ? [[node.node.id, node] as const] : []));
  const edgesToRoute = edges.flatMap(edge => {
    const sourceId = edge.sources?.[0], targetId = edge.targets?.[0];
    const source = sourceId ? nodes.get(sourceId) : undefined;
    const target = targetId ? nodes.get(targetId) : undefined;
    return source && target && edge.sections?.length ? [{ edge, source, target }] : [];
  }).sort((a, b) => {
    const peerOwnerId = (item: typeof a, endpoint: "source" | "target") => {
      const node = endpoint === "source" ? item.source.node : item.target.node;
      const parent = endpoint === "source" ? item.source.parent : item.target.parent;
      return node.id?.startsWith("peer-environment:") || node.id?.startsWith("peer-external-environment:")
        ? node.id : parent?.id?.startsWith("peer-environment:") || parent?.id?.startsWith("peer-external-environment:")
          ? parent.id : undefined;
    };
    const aSourcePeer = peerOwnerId(a, "source"), bSourcePeer = peerOwnerId(b, "source");
    const aTargetPeer = peerOwnerId(a, "target"), bTargetPeer = peerOwnerId(b, "target");
    if (aSourcePeer && aSourcePeer === bSourcePeer) {
      return alternatePeerLaneOrder
        ? center(a.target.rect).y - center(b.target.rect).y || center(a.source.rect).y - center(b.source.rect).y
        : center(a.source.rect).y - center(b.source.rect).y
        || center(a.target.rect).y - center(b.target.rect).y
        || (a.edge.id || "").localeCompare(b.edge.id || "");
    }
    if (aTargetPeer && aTargetPeer === bTargetPeer) {
      const targetY = (item: typeof a) => sectionPoints(item.edge)[0]?.at(-1)?.y ?? center(item.target.rect).y;
      return (alternatePeerLaneOrder ? -1 : 1) * (targetY(a) - targetY(b)) || center(a.source.rect).y - center(b.source.rect).y
        || (a.edge.id || "").localeCompare(b.edge.id || "");
    }
    const length = (edge: typeof a) => Math.hypot(center(edge.source.rect).x - center(edge.target.rect).x, center(edge.source.rect).y - center(edge.target.rect).y);
    return length(b) - length(a);
  });

  for (const item of edgesToRoute) {
    const source = item.source.rect, target = item.target.rect;
    if (item.source.parent?.id === item.target.node.id) {
      const route = childToContainerRoute(source, target);
      applyRoute(item.edge, route);
      routed.push(route);
      continue;
    }
    const containsEndpoint = (container: Rect, endpoint: Rect) => {
      const point = center(endpoint);
      return point.x >= container.x && point.x <= container.x + container.width
        && point.y >= container.y && point.y <= container.y + container.height;
    };
    const isEndpointContainer = (node: PositionedNode) => node.node === item.source.parent || node.node === item.target.parent;
    const obstacles = allNodes.filter(node => node !== item.source && node !== item.target
      // A nested interface's containing Domain and Environment are ancestry,
      // but its local terminal segment may only exit straight through the
      // parent boundary. The parent becomes a hard obstacle after that exit.
      && (isEndpointContainer(node) || (!containsEndpoint(node.rect, source) && !containsEndpoint(node.rect, target))))
      .map(node => node.rect);
    const sourceContainer = allNodes.find(node => node.node === item.source.parent
      && (node.node.id?.startsWith("domain:") || node.node.id?.startsWith("peer-environment:")
        || node.node.id?.startsWith("peer-external-environment:")))?.rect;
    const targetContainer = allNodes.find(node => node.node === item.target.parent
      && (node.node.id?.startsWith("domain:") || node.node.id?.startsWith("peer-environment:")
        || node.node.id?.startsWith("peer-external-environment:")))?.rect;
    const currentRoutes = sectionPoints(item.edge);
    const blocked = obstacles.map(expanded);
    const currentStart = currentRoutes[0]?.[0];
    const currentEnd = currentRoutes.at(-1)?.at(-1);
    const endpointMoved = !liesOnBoundary(currentStart, source) || !liesOnBoundary(currentEnd, target);
    const routeIsBlocked = currentRoutes.some(route => route.some((point, index) => index > 0 && !clearSegment(route[index - 1], point, blocked)));
    const routeCrossesAnother = currentRoutes.some(route => routeCrossingCost(route, routed) > 0);
    const routeViolatesContainerTerminal = currentRoutes.some(route =>
      routeContainerIntersectionCount({ edge: item.edge, points: route }, nodes) > 0);
    if (!forceReroute && !endpointMoved && !routeIsBlocked && !routeCrossesAnother && !routeViolatesContainerTerminal) {
      routed.push(...currentRoutes);
      continue;
    }
    const sourceSharedRoutes = routed.filter(route => !route.length || !liesOnBoundary(route[0], source));
    const sourceSide = (item.source.node as ElkNode & { graphPortConstraint?: { side?: BoundaryPort["side"] } }).graphPortConstraint?.side;
    const targetSide = (item.target.node as ElkNode & { graphPortConstraint?: { side?: BoundaryPort["side"] } }).graphPortConstraint?.side;
    const isPeerContainer = (node: ElkNode | undefined) => node?.id?.startsWith("peer-environment:")
      || node?.id?.startsWith("peer-external-environment:");
    const sourcePeer = isPeerContainer(item.source.node) || isPeerContainer(item.source.parent);
    const targetPeer = isPeerContainer(item.target.node) || isPeerContainer(item.target.parent);
    // Only preserve an ELK terminal when the target has a fixed Port side.
    // An unconstrained Domain endpoint may use any legal boundary point;
    // retaining ELK's arbitrary point can collapse several incoming routes
    // onto one narrow wall lane and make a valid fixed-card topology appear
    // infeasible.
    const targetPoint = targetPeer || !targetSide ? undefined
      : currentEnd && liesOnBoundary(currentEnd, target) ? currentEnd : undefined;
    const exhaustivePortSearch = Boolean(sourceContainer || targetContainer) && !item.edge.id?.startsWith("boundary-link:");
    // Root peer containers do not declare a fixed Port side. Prefer the side
    // facing the source through boundaryPorts ordering, but keep all legal
    // sides available when a neighboring peer blocks that ingress.
    const effectiveTargetSide = targetSide;
    const sourceInsideFrame = environmentFrame ? pointInside(center(source), environmentFrame) : false;
    const targetInsideFrame = environmentFrame ? pointInside(center(target), environmentFrame) : false;
    const crossesEnvironmentFrame = environmentFrame && sourceInsideFrame !== targetInsideFrame && (sourcePeer || targetPeer);
    const route = crossesEnvironmentFrame
      ? routeAcrossEnvironmentFrame(source, target, allNodes, routingBounds(bounds, allNodes), sourceSharedRoutes,
        sourceContainer, targetContainer, environmentFrame, sourceInsideFrame, sourceSide, effectiveTargetSide, targetPoint,
        false, targetPeer)
      : orthogonalRouteBetweenNodes(source, target, obstacles, routingBounds(bounds, allNodes), sourceSharedRoutes,
        routeContainerGuides(guideNodes, item.source, item.target), exhaustivePortSearch, sourceContainer, targetContainer, sourceSide,
        effectiveTargetSide, targetPoint, targetPeer);
    if (route.length < 2) {
      errors.push(`Edge "${item.edge.id || "unnamed"}" has no obstacle-clear, crossing-free route in the bounded search.`);
      continue;
    }
    applyRoute(item.edge, route);
    routed.push(...sectionPoints(item.edge));
  }
}

function findNodeById(graph: ElkNode, id: string): ElkNode | undefined {
  if (graph.id === id) return graph;
  for (const child of graph.children || []) {
    const found = findNodeById(child, id);
    if (found) return found;
  }
  return undefined;
}

function median(values: number[]): number {
  const ordered = [...values].sort((left, right) => left - right);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
}

function routeBendCount(route: Point[]): number {
  let previousDirection: "H" | "V" | undefined;
  let bends = 0;
  for (let index = 1; index < route.length; index += 1) {
    const previous = route[index - 1];
    const point = route[index];
    const dx = point.x - previous.x;
    const dy = point.y - previous.y;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
    const direction = Math.abs(dx) >= Math.abs(dy) ? "H" : "V";
    if (previousDirection && direction !== previousDirection) bends += 1;
    previousDirection = direction;
  }
  return bends;
}

export type EnvironmentRouteMetrics = {
  routeBends: number;
  totalRouteLength: number;
  minimumInterfaceGap: number;
  minimumRouteClearance: number;
  clearancePenalty: number;
};

/** Metrics used to compare complete Environment layouts and to keep the
 * ordering search honest about visible detours and cramped routes. */
export function environmentRouteMetrics(graph: ElkNode, interfaceGap = DEFAULT_DOMAIN_INTERFACE_GAP): EnvironmentRouteMetrics {
  const refs = graphEdgeRefs(graph);
  const nodes = childrenWithin(graph);
  let routeBends = 0;
  let totalRouteLength = 0;
  let minimumInterfaceGap = Infinity;
  let minimumRouteClearance = Infinity;
  let clearancePenalty = 0;

  for (const { edge, origin } of refs) {
    for (const section of edge.sections || []) {
      const route = [section.startPoint, ...(section.bendPoints || []), section.endPoint]
        .map(point => ({ x: point.x + origin.x, y: point.y + origin.y }));
      routeBends += routeBendCount(route);
      for (let index = 1; index < route.length; index += 1) {
        totalRouteLength += Math.abs(route[index].x - route[index - 1].x) + Math.abs(route[index].y - route[index - 1].y);
      }

      const source = edge.sources?.[0] ? nodes.get(edge.sources[0]) : undefined;
      const target = edge.targets?.[0] ? nodes.get(edge.targets[0]) : undefined;
      const contains = (container: Rect, endpoint: Rect) => {
        const point = center(endpoint);
        return point.x >= container.x && point.x <= container.x + container.width
          && point.y >= container.y && point.y <= container.y + container.height;
      };
      const obstacles = [...nodes.values()].filter(node => node !== source && node !== target
        && !(source && contains(node.rect, source.rect)) && !(target && contains(node.rect, target.rect)));
      for (let index = 1; index < route.length; index += 1) {
        const a = route[index - 1], b = route[index];
        for (const obstacle of obstacles) {
          const rect = obstacle.rect;
          const dx = Math.abs(a.y - b.y) < 0.5
            ? Math.max(rect.x - Math.max(a.x, b.x), 0, Math.min(a.x, b.x) - (rect.x + rect.width))
            : Math.max(rect.x - Math.min(a.x, b.x), 0, Math.max(a.x, b.x) - (rect.x + rect.width));
          const dy = Math.abs(a.x - b.x) < 0.5
            ? Math.max(rect.y - Math.max(a.y, b.y), 0, Math.min(a.y, b.y) - (rect.y + rect.height))
            : Math.max(rect.y - Math.min(a.y, b.y), 0, Math.max(a.y, b.y) - (rect.y + rect.height));
          const clearance = Math.hypot(dx, dy);
          minimumRouteClearance = Math.min(minimumRouteClearance, clearance);
          clearancePenalty += Math.max(0, ROUTE_CLEARANCE_TARGET - clearance);
        }
      }
    }
  }

  for (const { node: container } of nodes.values()) {
    if (!isInterfaceContainerId(container.id || "")) continue;
    const cards = [...(container.children || [])].sort((a, b) => (a.y || 0) - (b.y || 0));
    for (let index = 1; index < cards.length; index += 1) {
      const gap = (cards[index].y || 0) - ((cards[index - 1].y || 0) + (cards[index - 1].height || 0));
      minimumInterfaceGap = Math.min(minimumInterfaceGap, gap);
      const requiredGap = container.id?.startsWith("domain:") ? interfaceGap : ENVIRONMENT_INTERFACE_CARD_GAP;
      clearancePenalty += Math.max(0, requiredGap - gap) * 20;
    }
  }
  return {
    routeBends,
    totalRouteLength,
    minimumInterfaceGap: Number.isFinite(minimumInterfaceGap) ? minimumInterfaceGap : Infinity,
    minimumRouteClearance: Number.isFinite(minimumRouteClearance) ? minimumRouteClearance : Infinity,
    clearancePenalty,
  };
}

export function environmentRouteScore(layout: ElkNode, interfaceGap = DEFAULT_DOMAIN_INTERFACE_GAP): number {
  const metrics = environmentRouteMetrics(layout, interfaceGap);
  // Keep candidate-order scoring consistent with the orthogonal router: a
  // turn has a real but bounded cost, so a shorter, clearer route can outweigh
  // one extra bend instead of being rejected by an arbitrary 1000px penalty.
  return metrics.routeBends * TURN_COST + metrics.totalRouteLength + metrics.clearancePenalty * 5
    + interfaceAlignmentCost(layout) * 0.05;
}

function environmentSpaceUtilization(layout: ElkNode, interfaceGap = DEFAULT_DOMAIN_INTERFACE_GAP): number {
  const visibleNodes = [...childrenWithin(layout).values()].filter(item => !(item.node.children || []).length);
  const nodeArea = visibleNodes.reduce((sum, item) => sum + item.rect.width * item.rect.height, 0);
  const boundsArea = Math.max(1, (layout.width || 1) * (layout.height || 1));
  const routedArea = environmentRouteMetrics(layout, interfaceGap).totalRouteLength * CLEARANCE * 2;
  return Math.min(1, (nodeArea + routedArea) / boundsArea);
}

/** Lexicographic quality applied only after the candidate crossing count ties. */
function environmentRouteQuality(layout: ElkNode, interfaceGap = DEFAULT_DOMAIN_INTERFACE_GAP): number[] {
  const metrics = environmentRouteMetrics(layout, interfaceGap);
  return [
    metrics.totalRouteLength,
    metrics.routeBends,
    -environmentSpaceUtilization(layout, interfaceGap),
    interfaceAlignmentCost(layout),
  ];
}

function compareEnvironmentQuality(first: ElkNode, second: ElkNode, interfaceGap = DEFAULT_DOMAIN_INTERFACE_GAP): number {
  const a = environmentRouteQuality(first, interfaceGap), b = environmentRouteQuality(second, interfaceGap);
  for (let index = 0; index < a.length; index += 1) {
    if (Math.abs(a[index] - b[index]) > 0.5) return a[index] - b[index];
  }
  return 0;
}

/**
 * Route a shared Interface as one orthogonal tree. Choosing a junction from
 * endpoint medians alone can put it behind one of its consumers; each edge
 * then routes independently and creates the visible detour the junction is
 * meant to remove. Score candidate junctions using the actual obstacle-aware
 * routes for the trunk and every branch instead.
 */
function positionInterfaceFanoutJunctions(layout: ElkNode, frame: ElkNode, acceptedRoutes?: Point[][], alternateTargetOrder = false): Set<ElkExtendedEdge> {
  const rootNodes = childrenWithin(layout);
  const frameOrigin = { x: frame.x || 0, y: frame.y || 0 };
  const frameEdges = frame.edges || [];
  const rootEdges = layout.edges || [];
  const allEdges = [...frameEdges, ...rootEdges];
  const fanoutSourceIds = new Set(allEdges.filter(edge => edge.id?.startsWith("interface-fanout-trunk:"))
    .map(edge => edge.sources?.[0]).filter((id): id is string => Boolean(id)));
  const routedFanoutEdges = new Set<ElkExtendedEdge>();
  const existingRoutes: Point[][] = acceptedRoutes || [
    ...rootEdges.filter(edge => !edge.id?.startsWith("interface-fanout-trunk:")
      && !edge.sources?.[0]?.startsWith("interface-junction:")
      && !edge.targets?.[0]?.startsWith("interface-junction:")
      && !fanoutSourceIds.has(edge.sources?.[0] || "")).flatMap(sectionPoints),
    ...frameEdges.filter(edge => !edge.id?.startsWith("interface-fanout-trunk:")
      && !edge.sources?.[0]?.startsWith("interface-junction:")
      && !edge.targets?.[0]?.startsWith("interface-junction:")
      && !fanoutSourceIds.has(edge.sources?.[0] || "")).flatMap(sectionPoints)
      .map(route => route.map(point => ({ x: point.x + frameOrigin.x, y: point.y + frameOrigin.y }))),
  ];
  const bounds = routingBounds({ x: 0, y: 0, width: layout.width || 1, height: layout.height || 1 }, [...rootNodes.values()]);

  for (const trunk of allEdges.filter(edge => edge.id?.startsWith("interface-fanout-trunk:"))) {
    const interfaceId = trunk.sources?.[0];
    const junctionId = trunk.targets?.[0];
    const junction = junctionId ? rootNodes.get(junctionId) : undefined;
    const source = interfaceId ? rootNodes.get(interfaceId) : undefined;
    if (!junction || !source || !junctionId) continue;
    const branches = allEdges.filter(edge => edge.sources?.[0] === junctionId);
    const endpoints = [source, ...branches.map(edge => edge.targets?.[0] ? rootNodes.get(edge.targets[0]) : undefined)]
      .filter((node): node is PositionedNode => Boolean(node));
    if (endpoints.length < 3) continue;
    const junctionHalfWidth = (junction.rect.width || 0) / 2;
    const junctionHalfHeight = (junction.rect.height || 0) / 2;
    const junctionInsideFrame = frame.children?.includes(junction.node) === true;
    const targetNodes = branches.map(edge => edge.targets?.[0] ? rootNodes.get(edge.targets[0]) : undefined)
      .filter((node): node is PositionedNode => Boolean(node));
    if (targetNodes.length !== branches.length) continue;
    const targetCenters = targetNodes.map(node => center(node.rect));
    const sourceCenter = center(source.rect);
    const targetMedian = {
      x: median(targetCenters.map(point => point.x)),
      y: median(targetCenters.map(point => point.y)),
    };
    // Place the split relative to the whole receiver cluster. Anchoring it to
    // the nearest receiver makes the trunk chase one card and leaves the other
    // branch to take a needless detour. For the common left-to-right flow,
    // split just before the cluster's shared ingress and at its median height.
    const flowX = targetMedian.x - sourceCenter.x;
    const flowY = targetMedian.y - sourceCenter.y;
    const horizontalFlow = Math.abs(flowX) >= Math.abs(flowY);
    const clusterIngress = horizontalFlow
      ? (flowX >= 0
        ? Math.min(...targetNodes.map(node => node.rect.x))
        : Math.max(...targetNodes.map(node => node.rect.x + node.rect.width)))
      : (flowY >= 0
        ? Math.min(...targetNodes.map(node => node.rect.y))
        : Math.max(...targetNodes.map(node => node.rect.y + node.rect.height)));
    const branchAnchor = horizontalFlow
      ? { x: clusterIngress - Math.sign(flowX || 1) * (FANOUT_MIN_ENDPOINT_GAP + junctionHalfWidth + 2), y: targetMedian.y }
      : { x: targetMedian.x, y: clusterIngress - Math.sign(flowY || 1) * (FANOUT_MIN_ENDPOINT_GAP + junctionHalfHeight + 2) };
    const current = center(junction.rect);

    // Candidate points follow the likely split corridor and nearby obstacle
    // corners. Keep the search compact; every candidate is evaluated by the
    // same router that will draw it.
    const obstacleNodes = [...rootNodes.values()].filter(node => node.node.id !== junctionId && node.node.id !== frame.id);
    const clamp = (value: number, axis: "x" | "y") => {
      const halfSize = axis === "x" ? junctionHalfWidth : junctionHalfHeight;
      const fallbackMax = (axis === "x" ? layout.width : layout.height) || Number.MAX_SAFE_INTEGER;
      if (!junctionInsideFrame) return Math.max(halfSize + CLEARANCE, Math.min(fallbackMax, value));
      const frameStart = axis === "x" ? frameOrigin.x : frameOrigin.y;
      const frameSize = (axis === "x" ? frame.width : frame.height) || 1;
      const inset = CLEARANCE + ROUTE_STROKE_HALF_WIDTH + OBSTACLE_EPSILON + 1;
      const minimum = frameStart + inset + halfSize;
      const maximum = frameStart + frameSize - inset - halfSize;
      return Math.max(minimum, Math.min(maximum, value));
    };
    const candidatePoints = new Map<string, Point>();
    const addCandidate = (x: number, y: number) => {
      const point = { x: clamp(x, "x"), y: clamp(y, "y") };
      candidatePoints.set(`${point.x},${point.y}`, point);
    };
    const midpointX = (sourceCenter.x + targetMedian.x) / 2;
    const midpointY = (sourceCenter.y + targetMedian.y) / 2;
    addCandidate(branchAnchor.x, branchAnchor.y);
    // Keep a left-to-right split on the provider's exit lane when that lane
    // reaches the receiver cluster safely. This turns the shared trunk into a
    // straight run and lets each receiver peel off with one elbow.
    if (horizontalFlow) addCandidate(branchAnchor.x, sourceCenter.y);
    else addCandidate(sourceCenter.x, branchAnchor.y);
    addCandidate(midpointX, targetMedian.y);
    addCandidate(midpointX, sourceCenter.y);
    addCandidate(targetMedian.x, midpointY);
    addCandidate(targetMedian.x, sourceCenter.y);
    addCandidate(midpointX, midpointY);
    addCandidate(targetMedian.x, targetMedian.y);
    // The most legible split is commonly just before the first consumer's
    // nearest side, where the trunk can continue naturally and another branch
    // can peel away at the corner. Include those practical points explicitly.
    for (const target of targetNodes) {
      const targetCenter = center(target.rect);
      const dx = sourceCenter.x - targetCenter.x, dy = sourceCenter.y - targetCenter.y;
      if (Math.abs(dx) >= Math.abs(dy)) {
        const x = targetCenter.x + Math.sign(dx || -1) * (target.rect.width / 2 + FANOUT_MIN_ENDPOINT_GAP + junctionHalfWidth + 2);
        addCandidate(x, targetCenter.y);
        addCandidate(x, targetCenter.y + Math.sign(dy || 1) * Math.min(target.rect.height / 2, 24));
        addCandidate(x, sourceCenter.y);
      } else {
        const y = targetCenter.y + Math.sign(dy || -1) * (target.rect.height / 2 + FANOUT_MIN_ENDPOINT_GAP + junctionHalfHeight + 2);
        addCandidate(targetCenter.x, y);
        addCandidate(targetCenter.x + Math.sign(dx || 1) * Math.min(target.rect.width / 2, 32), y);
      }
    }
    // If a card blocks the direct split corridor, test the nearby outer corner
    // instead of sending the whole shared trunk around the card.
    for (const { rect: obstacle } of obstacleNodes) {
      const centerX = (obstacle.x + obstacle.width / 2), centerY = obstacle.y + obstacle.height / 2;
      if (centerX >= Math.min(sourceCenter.x, targetMedian.x) && centerX <= Math.max(sourceCenter.x, targetMedian.x)
        && centerY >= Math.min(sourceCenter.y, targetMedian.y) && centerY <= Math.max(sourceCenter.y, targetMedian.y)) {
        addCandidate(obstacle.x - FANOUT_CLEARANCE, Math.min(Math.max(targetMedian.y, obstacle.y - FANOUT_CLEARANCE), obstacle.y + obstacle.height + FANOUT_CLEARANCE));
        addCandidate(obstacle.x + obstacle.width + FANOUT_CLEARANCE, Math.min(Math.max(targetMedian.y, obstacle.y - FANOUT_CLEARANCE), obstacle.y + obstacle.height + FANOUT_CLEARANCE));
        addCandidate(branchAnchor.x, obstacle.y - FANOUT_CLEARANCE - junctionHalfHeight - 2);
        addCandidate(branchAnchor.x, obstacle.y + obstacle.height + FANOUT_CLEARANCE + junctionHalfHeight + 2);
        addCandidate(obstacle.x - FANOUT_CLEARANCE - junctionHalfWidth - 2, branchAnchor.y);
        addCandidate(obstacle.x + obstacle.width + FANOUT_CLEARANCE + junctionHalfWidth + 2, branchAnchor.y);
      }
    }
    // A shared split is a real node: an unrelated relationship may not run
    // through it. Add legal lanes just beyond existing route segments so the
    // bounded junction search can move the split around otherwise valid direct
    // links instead of accepting a visually hidden node collision.
    const junctionRouteClearance = CLEARANCE + ROUTE_STROKE_HALF_WIDTH + OBSTACLE_EPSILON
      + Math.max(junctionHalfWidth, junctionHalfHeight) + 2;
    for (const route of existingRoutes) for (let index = 1; index < route.length; index += 1) {
      const start = route[index - 1], end = route[index];
      if (Math.abs(start.y - end.y) < 0.01 && branchAnchor.x >= Math.min(start.x, end.x)
        && branchAnchor.x <= Math.max(start.x, end.x)) {
        addCandidate(branchAnchor.x, start.y - junctionRouteClearance);
        addCandidate(branchAnchor.x, start.y + junctionRouteClearance);
      } else if (Math.abs(start.x - end.x) < 0.01 && branchAnchor.y >= Math.min(start.y, end.y)
        && branchAnchor.y <= Math.max(start.y, end.y)) {
        addCandidate(start.x - junctionRouteClearance, branchAnchor.y);
        addCandidate(start.x + junctionRouteClearance, branchAnchor.y);
      }
    }

    const pathFor = (from: PositionedNode, to: PositionedNode, routed: Point[][], pinnedTarget?: Point): Point[] => {
      const containsEndpoint = (container: Rect, endpoint: Rect) => {
        const point = center(endpoint);
        return point.x >= container.x && point.x <= container.x + container.width
          && point.y >= container.y && point.y <= container.y + container.height;
      };
      const startsAtJunction = from.node.id?.startsWith("interface-junction:");
      const endsAtJunction = to.node.id?.startsWith("interface-junction:");
      const fromCenter = center(from.rect), toCenter = center(to.rect);
      const fromRect = startsAtJunction ? { ...fromCenter, width: 0, height: 0 } : from.rect;
      const toRect = endsAtJunction ? { ...toCenter, width: 0, height: 0 } : to.rect;
      const obstacles = obstacleNodes.filter(node => node.rect !== from.rect && node.rect !== to.rect
        && !containsEndpoint(node.rect, from.rect) && !containsEndpoint(node.rect, to.rect)).map(node => node.rect);
      const endpointContainer = (endpoint: PositionedNode) => endpoint.parent?.id
        && (endpoint.parent.id.startsWith("domain:") || endpoint.parent.id.startsWith("peer-environment:")
          || endpoint.parent.id.startsWith("peer-external-environment:"))
        ? rootNodes.get(endpoint.parent.id)?.rect : undefined;
      const guides = routeContainerGuides(rootNodes, from, to);
      const frameRect = { x: frameOrigin.x, y: frameOrigin.y, width: frame.width || 1, height: frame.height || 1 };
      const fromInside = pointInside(fromCenter, frameRect), toInside = pointInside(toCenter, frameRect);
      const frameInset = CLEARANCE + ROUTE_STROKE_HALF_WIDTH + OBSTACLE_EPSILON + 1;
      // A shared trunk can start at a real Interface Port inside the frame,
      // while a branch starts at the junction. Both must stay in the frame
      // whenever both endpoints belong to it; using root bounds for the trunk
      // lets the search escape the frame and loop back around unrelated peers.
      const branchStaysInFrame = fromInside && toInside;
      const fromSide = (from.node as ElkNode & { graphPortConstraint?: { side?: BoundaryPort["side"] } }).graphPortConstraint?.side;
      const toSide = (to.node as ElkNode & { graphPortConstraint?: { side?: BoundaryPort["side"] } }).graphPortConstraint?.side;
      if (fromInside !== toInside) {
        return routeAcrossEnvironmentFrame(startsAtJunction ? from.rect : fromRect, toRect, [...rootNodes.values()], bounds, routed,
          startsAtJunction ? undefined : endpointContainer(from), endsAtJunction ? endpointContainer(to) : undefined,
          frameRect, fromInside, fromSide, toSide, pinnedTarget, startsAtJunction,
          to.node.id?.startsWith("peer-environment:") || to.node.id?.startsWith("peer-external-environment:"),
          from.node.id, to.node.id);
      }
      const frameBounds = branchStaysInFrame
        ? { x: frameOrigin.x + frameInset, y: frameOrigin.y + frameInset,
          width: Math.max(1, (frame.width || 1) - frameInset * 2),
          height: Math.max(1, (frame.height || 1) - frameInset * 2) }
        : bounds;
      const route = orthogonalRouteBetweenNodes(fromRect, toRect, obstacles, frameBounds, routed, guides, true,
        startsAtJunction ? undefined : endpointContainer(from), endsAtJunction ? undefined : endpointContainer(to), fromSide, toSide);
      return route;
    };
    const routeCost = (route: Point[]) => route.slice(1).reduce((sum, point, index) =>
      sum + Math.abs(point.x - route[index].x) + Math.abs(point.y - route[index].y), 0)
      + routeBendCount(route) * FANOUT_TURN_COST;
    let best: { point: Point; routes: Map<ElkExtendedEdge, Point[]>; score: number; crossings: number } | undefined;
    const preferredAnchor = `${targetMedian.x},${sourceCenter.y}`;
    const eligibleCandidatePoints = [...candidatePoints.values()]
      .filter(point => {
        const rect = expanded({ x: point.x - junctionHalfWidth, y: point.y - junctionHalfHeight,
          width: junction.rect.width || 0, height: junction.rect.height || 0 });
        return !existingRoutes.some(route => route.some((end, index) => index > 0
          && segmentIntersectsRect(route[index - 1], end, rect)));
      });
    const anchorDistance = (point: Point) => Math.hypot(point.x - branchAnchor.x, point.y - branchAnchor.y);
    const rankedCandidatePoints = eligibleCandidatePoints.sort((left, right) => {
        if (`${left.x},${left.y}` === preferredAnchor) return -1;
        if (`${right.x},${right.y}` === preferredAnchor) return 1;
        return anchorDistance(left) - anchorDistance(right)
          || Math.hypot(left.x - current.x, left.y - current.y) - Math.hypot(right.x - current.x, right.y - current.y);
      }).slice(0, 8);
    for (const point of rankedCandidatePoints) {
      const junctionRect = {
        x: point.x - junctionHalfWidth,
        y: point.y - junctionHalfHeight,
        width: junction.rect.width || 0,
        height: junction.rect.height || 0,
      };
      const junctionSafeRect = expanded(junctionRect);
      if (existingRoutes.some(route => route.some((segmentEnd, index) => index > 0
        && segmentIntersectsRect(route[index - 1], segmentEnd, junctionSafeRect)))) continue;
      const overlapsNode = endpoints.some(endpoint => {
        const rect = endpoint.rect;
        return junctionRect.x < rect.x + rect.width + FANOUT_MIN_ENDPOINT_GAP
          && junctionRect.x + junctionRect.width > rect.x - FANOUT_MIN_ENDPOINT_GAP
          && junctionRect.y < rect.y + rect.height + FANOUT_MIN_ENDPOINT_GAP
          && junctionRect.y + junctionRect.height > rect.y - FANOUT_MIN_ENDPOINT_GAP;
      });
      const blockingNodes = obstacleNodes.filter(node => {
        const obstacle = node.rect;
        const safe = { x: obstacle.x - FANOUT_CLEARANCE, y: obstacle.y - FANOUT_CLEARANCE,
          width: obstacle.width + FANOUT_CLEARANCE * 2, height: obstacle.height + FANOUT_CLEARANCE * 2 };
        return junctionRect.x < safe.x + safe.width && junctionRect.x + junctionRect.width > safe.x
          && junctionRect.y < safe.y + safe.height && junctionRect.y + junctionRect.height > safe.y;
      });
      if (overlapsNode || blockingNodes.length) continue;

      const junctionNode: PositionedNode = { node: junction.node, rect: junctionRect };
      const routed = [...existingRoutes];
      const candidateRoutes = new Map<ElkExtendedEdge, Point[]>();
      const trunkRoute = pathFor(source, junctionNode, routed);
      if (trunkRoute.length < 2) continue;
      candidateRoutes.set(trunk, trunkRoute);
      routed.push(trunkRoute);
      let score = routeCost(trunkRoute);
      const orderedTargets = [...targetNodes].sort((a, b) =>
        (alternateTargetOrder ? -1 : 1) * (Math.hypot(center(a.rect).x - point.x, center(a.rect).y - point.y)
        - Math.hypot(center(b.rect).x - point.x, center(b.rect).y - point.y)));
      let valid = true;
      for (const target of orderedTargets) {
        const branch = branches.find(edge => edge.targets?.[0] === target.node.id);
        if (!branch) { valid = false; break; }
        const branchRoute = pathFor(junctionNode, target, routed);
        if (branchRoute.length < 2) { valid = false; break; }
        candidateRoutes.set(branch, branchRoute);
        score += routeCost(branchRoute);
        routed.push(branchRoute);
      }
      if (!valid) continue;
      // Route selection is greedy, but junction selection must compare the
      // complete candidate tree. A short tree that crosses an existing route
      // must lose to a slightly longer crossing-free tree.
      let crossings = 0;
      for (const route of candidateRoutes.values()) crossings += routeCrossingCount(route, existingRoutes);
      const candidateRouteList = [...candidateRoutes.values()];
      for (let first = 0; first < candidateRouteList.length; first += 1) {
        crossings += routeCrossingCount(candidateRouteList[first], candidateRouteList.slice(0, first));
      }
      const candidateNodes = new Map(rootNodes);
      candidateNodes.set(junctionId, {
        node: junction.node,
        parent: junction.parent,
        rect: { x: point.x - junctionHalfWidth, y: point.y - junctionHalfHeight,
          width: junction.rect.width, height: junction.rect.height },
      });
      const invalidContainerRoute = [...candidateRoutes].some(([edge, route]) =>
        routeContainerIntersectionCount({ edge, points: route }, candidateNodes) > 0);
      if (invalidContainerRoute) continue;
      // A tiny tie-breaker keeps otherwise identical solutions stable.
      score += Math.hypot(point.x - current.x, point.y - current.y) * 0.001;
      // Prefer a split beside the nearest consumer's ingress corner. The
      // complete routed tree can still choose another point when that corner
      // would add an obstacle detour or cross an existing relation.
      score += Math.hypot(point.x - branchAnchor.x, point.y - branchAnchor.y) * FANOUT_ANCHOR_COST;
      if (crossings === 0) {
        best = { point, routes: candidateRoutes, score, crossings };
        // Candidate points are already ranked by the trunk/receiver anchor.
        // Once the first complete tree clears all route and container checks,
        // evaluating every remaining junction multiplies the same expensive
        // A* searches without improving feasibility. The final independent
        // verifier still decides whether this whole layout is acceptable.
        break;
      }
    }
    if (!best) continue;
    const junctionOffset = frame.children?.includes(junction.node) ? frameOrigin : { x: 0, y: 0 };
    junction.node.x = best.point.x - junctionOffset.x - junctionHalfWidth;
    junction.node.y = best.point.y - junctionOffset.y - junctionHalfHeight;
    const treeEdges = [trunk, ...branches];
    treeEdges.forEach(edge => routedFanoutEdges.add(edge));
    treeEdges.forEach(edge => {
      const route = best!.routes.get(edge);
      if (!route) return;
      const completeRoute = route;
      applyRoute(edge, frameEdges.includes(edge)
        ? completeRoute.map(point => ({ x: point.x - frameOrigin.x, y: point.y - frameOrigin.y }))
        : completeRoute);
    });
    existingRoutes.push(...best.routes.values());
  }
  return routedFanoutEdges;
}

/** Refine ELK's environment layout using the actual Domain and Interface nodes in its graph. */
function refineEnvironmentGraphLayoutInPlace(layout: ElkNode, errors: string[] = [], forceReroute = false, alternatePeerLaneOrder = false, routeFanoutFirst = false): ElkNode {
  const frame = findNodeById(layout, "environment-frame");
  if (!frame) return layout;

  const frameNodes = childrenWithin(frame);
  const byId = new Map(frameNodes);
  const frameRoutes: Point[][] = [];
  for (const edge of frame.edges || []) {
    // The shared branches are routed as one complete tree below. Running
    // them through the ordinary per-edge router first can hide a branch from
    // the renderer before its junction-aware route is selected.
    if (edge.sources?.[0]?.startsWith("interface-junction:")
      || edge.targets?.[0]?.startsWith("interface-junction:")) continue;
    const sourceId = edge.sources?.[0] || "";
    const targetId = edge.targets?.[0] || "";
    const sourceInterface = byId.get(sourceId);
    const targetInterface = byId.get(targetId);
    const sourceDomain = sourceInterface?.parent?.id?.startsWith("domain:") ? byId.get(sourceInterface.parent.id) : byId.get(sourceId);
    const targetDomain = targetInterface?.parent?.id?.startsWith("domain:") ? byId.get(targetInterface.parent.id) : byId.get(targetId);
    if (!sourceDomain || !targetDomain) continue;
    const sourceNode = sourceInterface || sourceDomain;
    const targetNode = targetInterface || targetDomain;
    const routable = new Map([[sourceId, sourceNode], [targetId, targetNode]]);
    const obstacles = [...frameNodes.values()];
    routeEdges([edge], routable, obstacles, { x: 0, y: 0, width: frame.width || 1, height: frame.height || 1 }, frameRoutes, errors, forceReroute);
  }
  const frameExtents = routeExtents(frameRoutes);
  const frameOffset = { x: Math.max(0, -frameExtents.left), y: Math.max(0, -frameExtents.top) };
  if (frameOffset.x || frameOffset.y) {
    shiftChildren(frame, frameOffset);
    shiftEdges(frame.edges, frameOffset);
  }
  // Environment frame dimensions are input geometry. If the resulting route
  // does not fit, the independent validator reports infeasible; never grow the
  // container to make an invalid candidate appear to fit.

  const frameOrigin = { x: frame.x || 0, y: frame.y || 0 };
  // Boundary routes live in the root graph while Domain-to-Domain routes live
  // inside the Environment frame. Convert the latter to root coordinates and
  // seed both routers with accepted ordinary routes. ELK's provisional shared
  // tree is not an obstacle to its replacement route.
  const fanoutSources = new Set([...(layout.edges || []), ...(frame.edges || [])]
    .filter(edge => edge.id?.startsWith("interface-fanout-trunk:"))
    .map(edge => edge.sources?.[0]).filter((id): id is string => Boolean(id)));
  const isFanoutEdge = (edge: ElkExtendedEdge) => edge.id?.startsWith("interface-fanout-trunk:")
    || edge.sources?.[0]?.startsWith("interface-junction:")
    || edge.targets?.[0]?.startsWith("interface-junction:")
    || fanoutSources.has(edge.sources?.[0] || "");
  const boundaryRoutes: Point[][] = (frame.edges || []).filter(edge => !isFanoutEdge(edge)).flatMap(edge => (edge.sections || []).map(section =>
    [section.startPoint, ...(section.bendPoints || []), section.endPoint]
      .map(point => ({ x: point.x + frameOrigin.x, y: point.y + frameOrigin.y }))));
  // Shared trees and direct links can each consume a narrow frame portal.
  // Search both deterministic route orders and accept only a globally verified
  // result; the active schedule is part of the candidate geometry search.
  let routedFanoutEdges = new Set<ElkExtendedEdge>();
  if (routeFanoutFirst) {
    routedFanoutEdges = positionInterfaceFanoutJunctions(layout, frame, boundaryRoutes, alternatePeerLaneOrder);
    boundaryRoutes.push(...[...routedFanoutEdges].flatMap(edge => sectionPoints(edge)));
  }

  const rootNodes = childrenWithin(layout);
  const boundaryEdges = (layout.edges || []).filter(edge => edge.id?.startsWith("boundary-link:")
    || edge.id?.startsWith("interface-fanout-trunk:")
    || edge.sources?.[0]?.startsWith("interface-junction:")
    || edge.targets?.[0]?.startsWith("interface-junction:")
    || fanoutSources.has(edge.sources?.[0] || ""));
  const domainTitleObstacles: PositionedNode[] = [...rootNodes.values()]
    .filter(node => node.node.id?.startsWith("domain:"))
    .map(node => ({
      node: { id: `domain-title-obstacle:${node.node.id}`, parent: node.parent } as ElkNode,
      rect: { x: node.rect.x, y: node.rect.y, width: node.rect.width, height: Math.min(22, node.rect.height) },
      parent: node.parent,
    }));
  // Route ordinary edges around the already selected shared tree. The
  // independent verifier still checks every edge and junction together below.
  routeEdges(
    boundaryEdges.filter(edge => !isFanoutEdge(edge)),
    rootNodes,
    [...rootNodes.values()].filter(node => node.node.id?.startsWith("domain:")
      || node.node.id?.startsWith("interface:")
      || node.node.id?.startsWith("boundary-interface:")
      || node.node.id?.startsWith("peer-environment:")
      || node.node.id?.startsWith("peer-external-environment:")).concat(domainTitleObstacles),
    { x: 0, y: 0, width: layout.width || 1, height: layout.height || 1 },
    boundaryRoutes,
    errors,
    forceReroute,
    rootNodes.get("environment-frame")?.rect,
    alternatePeerLaneOrder,
  );
  if (!routeFanoutFirst) {
    routedFanoutEdges = positionInterfaceFanoutJunctions(layout, frame, boundaryRoutes, alternatePeerLaneOrder);
    boundaryRoutes.push(...[...routedFanoutEdges].flatMap(edge => sectionPoints(edge)));
  }
  const boundaryExtents = routeExtents(boundaryRoutes);
  const rootOffset = { x: Math.max(0, -boundaryExtents.left), y: Math.max(0, -boundaryExtents.top) };
  if (rootOffset.x || rootOffset.y) {
    shiftChildren(layout, rootOffset);
    shiftEdges(layout.edges, rootOffset);
  }
  const shiftedBoundaryExtents = routeExtents(boundaryRoutes);
  const allEdgeRoutes = [
    ...(layout.edges || []).flatMap(edge => sectionPoints(edge)),
    ...(frame.edges || []).flatMap(edge => sectionPoints(edge).map(route => route.map(point => ({ x: point.x + (frame.x || 0), y: point.y + (frame.y || 0) })))),
  ];
  const allEdgeExtents = routeExtents(allEdgeRoutes);
  layout.width = Math.max((layout.width || 1) + rootOffset.x, shiftedBoundaryExtents.right, (frame.x || 0) + (frame.width || 0));
  layout.height = Math.max((layout.height || 1) + rootOffset.y, shiftedBoundaryExtents.bottom, (frame.y || 0) + (frame.height || 0));
  layout.width = Math.max(layout.width, allEdgeExtents.right);
  layout.height = Math.max(layout.height, allEdgeExtents.bottom);
  recordInvalidContainerRoutes(layout, errors);
  return layout;
}

/** Refine an existing ELK result, used for the compact fallback layout. */
export function refineEnvironmentGraphLayout(
  layout: ElkNode,
  errors: string[] = [],
  forceReroute = false,
  options: EnvironmentGraphLayoutOptions = {},
): ElkNode {
  compactEnvironmentDomainInterfaceGroups(layout, options.interfaceGap ?? DEFAULT_DOMAIN_INTERFACE_GAP, options.minimumNodeSizes);
  return refineEnvironmentGraphLayoutInPlace(layout, errors, forceReroute, options.alternatePeerLaneOrder, options.routeFanoutFirst);
}

/** Search interface order from an existing ELK arrangement. This allows tests
 * to feed in a known counterexample instead of relying on ELK to reproduce
 * the same initial order on every version. */
export function optimizeEnvironmentGraphLayout(
  layout: ElkNode,
  errors: string[] = [],
  options: EnvironmentGraphLayoutOptions = {},
): ElkNode {
  const interfaceGap = options.interfaceGap ?? DEFAULT_DOMAIN_INTERFACE_GAP;
  const raw = options.routedBaseline
    ? structuredClone(layout)
    : improveStraightFanoutLane(structuredClone(layout));
  if (!options.routedBaseline) {
    compactEnvironmentDomainInterfaceGroups(raw, interfaceGap, options.minimumNodeSizes);
    applyAnchorInterfaceOrder(raw, interfaceGap, options.minimumNodeSizes);
  }
  const completeRouteBaseline = structuredClone(raw);
  const completeRouteErrors = options.routedBaseline
    ? [...(options.routedBaselineErrors || [])]
    : [];
  if (!options.routedBaseline) {
    refineEnvironmentGraphLayoutInPlace(completeRouteBaseline, completeRouteErrors, false, options.alternatePeerLaneOrder, options.routeFanoutFirst);
  }
  // A raw ELK route is never a legal fallback: it has not passed the same
  // obstacle, endpoint, and crossing checks as the refined candidate.
  const fallbackLayout = completeRouteBaseline;
  const fallbackErrors = completeRouteErrors;
  // Candidate orders are compared only after every visible edge has been
  // rebuilt against the complete hard-obstacle set.
  const candidateBaseline = fallbackLayout;
  const hardBaseline = {
    crossings: edgeCrossingCount(candidateBaseline),
    nodeIntersections: edgeNodeIntersectionCount(candidateBaseline),
    errorCount: fallbackErrors.length,
    fanoutBends: fanoutBendCount(candidateBaseline),
    fanoutReversalDistance: fanoutRouteReversalDistance(candidateBaseline),
  };
  if (options.searchInterfaceOrder === false) {
    const baselineErrors = [...fallbackErrors];
    recordCrossingRoutes(candidateBaseline, baselineErrors);
    recordInvalidContainerRoutes(candidateBaseline, baselineErrors);
    errors.push(...new Set(baselineErrors));
    return includeGraphContentInBounds(candidateBaseline);
  }
  // A failed initial route is evidence that the current ordering is bad, not
  // that other legal Port assignments are infeasible. Search them even when
  // ELK's first complete routing reports obstacles or crossings; every trial
  // is rebuilt and checked against the same hard constraints below.
  const optimizedInterfaces = optimizeInterfaceCardOrder(
    completeRouteBaseline,
    completeRouteErrors,
    hardBaseline,
    fallbackLayout,
    fallbackErrors,
    interfaceGap,
    options.minimumNodeSizes,
    options.alternatePeerLaneOrder,
    options.routeFanoutFirst,
  );
  const bestErrors = optimizedInterfaces.errors;
  const best = optimizedInterfaces.layout;
  recordCrossingRoutes(best, bestErrors);
  recordInvalidContainerRoutes(best, bestErrors);
  errors.push(...bestErrors);
  return includeGraphContentInBounds(best);
}

