import { deriveFreePortJunctions } from "./freePortGraph.ts";
import type { PortPoint, PortRoute, PortRouteSection } from "./routeGeometry.ts";

export type FreePortRouteRenderPiece = {
  id: string;
  role: "trunk" | "branch";
  targetPortId?: string;
  shared: boolean;
  points: PortPoint[];
};

export type FreePortRouteRenderPlan = {
  pieces: FreePortRouteRenderPiece[];
  junctions: PortPoint[];
};

const POINT_TOLERANCE = 0.01;
const pointKey = (point: PortPoint) => `${Math.round(point.x * 1000) / 1000},${Math.round(point.y * 1000) / 1000}`;

function routeSections(route: PortRoute): PortRouteSection[] {
  return route.sections ?? [{ id: route.id, role: "trunk", points: route.points }];
}

function onSegment(point: PortPoint, start: PortPoint, end: PortPoint): boolean {
  const horizontal = Math.abs(start.y - end.y) <= POINT_TOLERANCE;
  const vertical = Math.abs(start.x - end.x) <= POINT_TOLERANCE;
  if (!horizontal && !vertical) return false;
  if (horizontal) return Math.abs(point.y - start.y) <= POINT_TOLERANCE
    && point.x > Math.min(start.x, end.x) + POINT_TOLERANCE
    && point.x < Math.max(start.x, end.x) - POINT_TOLERANCE;
  return Math.abs(point.x - start.x) <= POINT_TOLERANCE
    && point.y > Math.min(start.y, end.y) + POINT_TOLERANCE
    && point.y < Math.max(start.y, end.y) - POINT_TOLERANCE;
}

function splitSectionsAtVertices(sections: PortRouteSection[], vertices: PortPoint[]): PortRouteSection[] {
  return sections.map(section => {
    const points: PortPoint[] = [];
    for (let index = 1; index < section.points.length; index += 1) {
      const start = section.points[index - 1], end = section.points[index];
      if (index === 1) points.push(start);
      const splits = vertices.filter(point => onSegment(point, start, end));
      splits.sort((a, b) => Math.abs(start.x - end.x) >= Math.abs(start.y - end.y)
        ? (start.x <= end.x ? a.x - b.x : b.x - a.x)
        : (start.y <= end.y ? a.y - b.y : b.y - a.y));
      points.push(...splits, end);
    }
    return { ...section, points };
  });
}

function segmentKey(start: PortPoint, end: PortPoint): string {
  return pointKey(start) < pointKey(end) ? `${pointKey(start)}|${pointKey(end)}` : `${pointKey(end)}|${pointKey(start)}`;
}

function polylineKey(points: PortPoint[]): string {
  const forward = points.map(pointKey).join(";");
  const reverse = [...points].reverse().map(pointKey).join(";");
  return forward < reverse ? forward : reverse;
}

/**
 * Converts a route tree into renderable runs. Shared geometry is painted once;
 * all junction vertices are retained as explicit run boundaries so gradients
 * can restart at each real split instead of blending before the branch.
 */
export function buildFreePortRouteRenderPlan(route: PortRoute, targetPortIds: string[]): FreePortRouteRenderPlan {
  const sourceSections = routeSections(route);
  const derived = deriveFreePortJunctions(sourceSections);
  // Sections encode the complete route tree and therefore take precedence over
  // the legacy single-junction hint. The hint remains useful for old snapshots
  // whose sections do not explicitly meet at the split vertex.
  const junctionCandidates = derived.length ? derived : route.junctions ?? [];
  const junctionByKey = new Map(junctionCandidates.map(point => [pointKey(point), point]));
  const junctions = [...junctionByKey.values()];
  // Normalize every route segment against the complete tree vertex set. Two
  // branches may encode the same shared lane with different point granularity.
  const vertices = [...new Map([...sourceSections.flatMap(section => section.points), ...junctions].map(point => [pointKey(point), point])).values()];
  const sections = splitSectionsAtVertices(sourceSections, vertices);
  const coverage = new Map<string, Set<string>>();
  const sectionTargets = (section: PortRouteSection) => section.role === "trunk"
    ? (targetPortIds.length ? targetPortIds : [section.targetPortId || section.id])
    : [section.targetPortId || section.id];

  for (const section of sections) {
    const targets = sectionTargets(section);
    for (let index = 1; index < section.points.length; index += 1) {
      const key = segmentKey(section.points[index - 1], section.points[index]);
      const users = coverage.get(key) ?? new Set<string>();
      targets.forEach(target => users.add(target));
      coverage.set(key, users);
    }
  }

  const pieces: FreePortRouteRenderPiece[] = [];
  const paintedSharedSegments = new Set<string>();
  const isJunction = (point: PortPoint) => junctionByKey.has(pointKey(point));

  sections.forEach((section, sectionIndex) => {
    const sectionTargetsList = sectionTargets(section);
    let activePoints: PortPoint[] = [];
    let activeShared: boolean | null = null;
    let runIndex = 0;
    const flush = () => {
      if (activePoints.length > 1 && activeShared !== null) {
        pieces.push({
          id: `${section.id}:${sectionIndex}:${runIndex++}`,
          role: section.role,
          targetPortId: section.targetPortId || sectionTargetsList[0],
          shared: activeShared,
          points: activePoints,
        });
      }
      activePoints = [];
      activeShared = null;
    };

    for (let index = 1; index < section.points.length; index += 1) {
      const start = section.points[index - 1], end = section.points[index];
      const key = segmentKey(start, end);
      const shared = sectionTargetsList.length > 1 || (coverage.get(key)?.size ?? 0) > 1;
      const duplicateShared = shared && paintedSharedSegments.has(key);
      const splitHere = index > 1 && isJunction(start);
      if (splitHere || activeShared !== null && activeShared !== shared || duplicateShared) flush();
      if (duplicateShared) continue;
      if (shared) paintedSharedSegments.add(key);
      if (activePoints.length === 0) activePoints.push(start);
      activePoints.push(end);
      activeShared = shared;
      if (isJunction(end)) flush();
    }
    flush();
  });

  // Remove duplicate shared runs after all routes have been normalized against
  // the same vertex set, while preserving separate target-specific branches.
  const uniquePieces = new Map<string, FreePortRouteRenderPiece>();
  for (const piece of pieces) {
    const key = `${piece.shared ? "shared" : piece.targetPortId || piece.id}:${polylineKey(piece.points)}`;
    if (!uniquePieces.has(key)) uniquePieces.set(key, piece);
  }
  return { pieces: [...uniquePieces.values()], junctions };
}
