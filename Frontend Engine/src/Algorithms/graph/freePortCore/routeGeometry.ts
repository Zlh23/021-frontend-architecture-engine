export type PortPoint = { x: number; y: number };
export type PortRouteSection = { id: string; role: "trunk" | "branch"; targetPortId?: string; points: PortPoint[] };
export type PortRoute = { id: string; points: PortPoint[]; sections?: PortRouteSection[]; junctions?: PortPoint[] };

function routeSections(route: PortRoute): PortRouteSection[] {
  return route.sections ?? [{ id: route.id, role: "trunk", points: route.points }];
}

export type OrthogonalRouteSetMetrics = {
  crossings: number;
  crossingRouteIds: string[];
  atMostOneIntersectionPerPair: boolean;
  laneViolationRouteIds: string[];
  spacingPreference: number;
};

function segmentsMeetAtSinglePoint(a1: PortPoint, a2: PortPoint, b1: PortPoint, b2: PortPoint): boolean {
  const aHorizontal = Math.abs(a1.y - a2.y) < 0.01;
  const bHorizontal = Math.abs(b1.y - b2.y) < 0.01;
  if (aHorizontal !== bHorizontal) {
    const horizontal = aHorizontal ? [a1, a2] : [b1, b2];
    const vertical = aHorizontal ? [b1, b2] : [a1, a2];
    const x = vertical[0].x, y = horizontal[0].y;
    return x >= Math.min(horizontal[0].x, horizontal[1].x) - 0.01
      && x <= Math.max(horizontal[0].x, horizontal[1].x) + 0.01
      && y >= Math.min(vertical[0].y, vertical[1].y) - 0.01
      && y <= Math.max(vertical[0].y, vertical[1].y) + 0.01;
  }
  const sameTrack = aHorizontal ? Math.abs(a1.y - b1.y) < 0.01 : Math.abs(a1.x - b1.x) < 0.01;
  if (!sameTrack) return false;
  const aStart = aHorizontal ? Math.min(a1.x, a2.x) : Math.min(a1.y, a2.y);
  const aEnd = aHorizontal ? Math.max(a1.x, a2.x) : Math.max(a1.y, a2.y);
  const bStart = aHorizontal ? Math.min(b1.x, b2.x) : Math.min(b1.y, b2.y);
  const bEnd = aHorizontal ? Math.max(b1.x, b2.x) : Math.max(b1.y, b2.y);
  return Math.min(aEnd, bEnd) - Math.max(aStart, bStart) <= 0.01;
}

/**
 * Analyze every pair of routed sections in one pass. Crossings, hard lane
 * clearance, and the soft clearance penalty all use the same segment geometry.
 */
export function analyzeOrthogonalRouteSet(
  routes: PortRoute[],
  minimumSpacing = 0,
  options: { crossings?: boolean; laneClearance?: boolean; spacingPreference?: boolean; comparePairsContaining?: ReadonlySet<string> } = {},
): OrthogonalRouteSetMetrics {
  const checkCrossings = options.crossings ?? true;
  const checkLaneClearance = options.laneClearance ?? minimumSpacing > 0;
  const checkSpacingPreference = options.spacingPreference ?? minimumSpacing > 0;
  const sections = routes.map(route => routeSections(route));
  const intersections = new Map<string, PortPoint[]>();
  const crossingRouteIds = new Set<string>();
  const crowded = new Set<string>();
  let spacingPreference = 0;
  for (let first = 0; first < routes.length; first += 1) for (let second = first + 1; second < routes.length; second += 1) {
    const a = routes[first], b = routes[second];
    if (options.comparePairsContaining
      && !options.comparePairsContaining.has(a.id)
      && !options.comparePairsContaining.has(b.id)) continue;
    const key = checkCrossings ? `${a.id}|${b.id}` : "";
    let laneViolation = false;
    for (const aSection of sections[first]) for (const bSection of sections[second]) for (let ai = 1; ai < aSection.points.length; ai += 1) for (let bi = 1; bi < bSection.points.length; bi += 1) {
      const a1 = aSection.points[ai - 1], a2 = aSection.points[ai], b1 = bSection.points[bi - 1], b2 = bSection.points[bi];
      const ah = Math.abs(a1.y - a2.y) < 0.01, bh = Math.abs(b1.y - b2.y) < 0.01;
      const aMinX = Math.min(a1.x, a2.x), aMaxX = Math.max(a1.x, a2.x);
      const aMinY = Math.min(a1.y, a2.y), aMaxY = Math.max(a1.y, a2.y);
      const bMinX = Math.min(b1.x, b2.x), bMaxX = Math.max(b1.x, b2.x);
      const bMinY = Math.min(b1.y, b2.y), bMaxY = Math.max(b1.y, b2.y);
      const needsClearance = minimumSpacing > 0 && (checkLaneClearance || checkSpacingPreference);
      const gapX = needsClearance ? Math.max(0, aMinX - bMaxX, bMinX - aMaxX) : 0;
      const gapY = needsClearance ? Math.max(0, aMinY - bMaxY, bMinY - aMaxY) : 0;
      const aLength = needsClearance ? Math.hypot(a2.x - a1.x, a2.y - a1.y) : 0;
      const bLength = needsClearance ? Math.hypot(b2.x - b1.x, b2.y - b1.y) : 0;

      if (minimumSpacing > 0) {
        if (checkLaneClearance && aLength >= 0.01 && bLength >= 0.01
          && !segmentsMeetAtSinglePoint(a1, a2, b1, b2)
          && Math.hypot(gapX, gapY) + 0.001 < minimumSpacing) laneViolation = true;
        if (checkSpacingPreference && gapX < minimumSpacing && gapY < minimumSpacing) {
          const parallel = ah === bh;
          let intersects = false;
          if (!parallel) {
            const horizontal = ah ? [a1, a2] : [b1, b2];
            const vertical = ah ? [b1, b2] : [a1, a2];
            const x = vertical[0].x, y = horizontal[0].y;
            intersects = x >= Math.min(horizontal[0].x, horizontal[1].x) - 0.01
              && x <= Math.max(horizontal[0].x, horizontal[1].x) + 0.01
              && y >= Math.min(vertical[0].y, vertical[1].y) - 0.01
              && y <= Math.max(vertical[0].y, vertical[1].y) + 0.01;
          }
          if (!intersects) {
            const overlap = parallel
              ? ah
                ? Math.max(0, Math.min(aMaxX, bMaxX) - Math.max(aMinX, bMinX))
                : Math.max(0, Math.min(aMaxY, bMaxY) - Math.max(aMinY, bMinY))
              : 0;
            const interactionLength = overlap > 0 ? overlap : Math.min(minimumSpacing, aLength, bLength);
            spacingPreference += Math.max(0, minimumSpacing - Math.hypot(gapX, gapY)) * interactionLength;
          }
        }
      }

      if (!checkCrossings || ah === bh) continue;
      const h1 = ah ? a1 : b1, h2 = ah ? a2 : b2, v1 = ah ? b1 : a1, v2 = ah ? b2 : a2;
      const x = v1.x, y = h1.y;
      if (x < Math.min(h1.x, h2.x) - 0.01 || x > Math.max(h1.x, h2.x) + 0.01
        || y < Math.min(v1.y, v2.y) - 0.01 || y > Math.max(v1.y, v2.y) + 0.01) continue;
      const isEndpoint = (route: PortRoute) => [route.points[0], route.points.at(-1)!]
        .some(endpoint => Math.abs(endpoint.x - x) < 0.01 && Math.abs(endpoint.y - y) < 0.01);
      // Shared graph endpoints are joins, not crossings. A bend or endpoint of one
      // route meeting the interior of another remains a visible intersection.
      if (isEndpoint(a) && isEndpoint(b)) continue;
      crossingRouteIds.add(a.id);
      crossingRouteIds.add(b.id);
      intersections.set(key, [...(intersections.get(key) ?? []), { x, y }]);
    }
    if (laneViolation) { crowded.add(a.id); crowded.add(b.id); }
  }
  let count = 0;
  let atMostOneIntersectionPerPair = true;
  for (const points of intersections.values()) {
    // Count every distinct crossing point for each pair of logical routes.
    // Adjacent segments can report the same point twice when it lands on a bend,
    // but nearby crossings are still separate and must not be merged by a pixel
    // radius. A 0.01-unit key matches the geometric tolerance used above.
    const distinctPoints = new Set(points.map(point => `${Math.round(point.x * 100)},${Math.round(point.y * 100)}`)).size;
    count += distinctPoints;
    if (distinctPoints > 1) atMostOneIntersectionPerPair = false;
  }
  return { crossings: count, crossingRouteIds: [...crossingRouteIds], atMostOneIntersectionPerPair, laneViolationRouteIds: [...crowded], spacingPreference };
}

/** Counts distinct visual intersections, including a route bend touching another route. */
export function countOrthogonalRouteCrossings(routes: PortRoute[]): number {
  return analyzeOrthogonalRouteSet(routes, 0, { laneClearance: false, spacingPreference: false }).crossings;
}
