import { freePortEdgeTargets } from "./freePortGraph.ts";
import { layoutSatisfiesHardGeometry, nodesPairwiseClearAt } from "./freePortRouteQuality.ts";
import { routeGraph } from "./freePortRouteSearch.ts";
import { containerGroupBounds, geometryFor, resolveDynamicOverlaps, type IndexedGraph } from "./freePortGeometry.ts";
import { footprintOverflowAmount, footprintSize, isMoreCompactLayout, layoutScore, totalRouteBends } from "./freePortScoring.ts";
import { flowRanks, layoutNodeHeight } from "./freePortSeeds.ts";
import { measureAtomicLayoutStep } from "./freePortTiming.ts";
import type { FreePortNode, FreePortRoutedGraph, FreePortSide } from "./freePortTypes.ts";
import type { PortPoint } from "./portOrdering.ts";



/** Documented minimum orthognal pull (px) for iterative compact fixed-point search. */
export const MIN_COMPACT_STEP = 1;

/**
 * Emergency evaluation ceiling only — iterative compact must stop on a local
 * fixed point (full sweep at MIN_COMPACT_STEP with no footprint-reducing
 * accept). Hitting this ceiling reports stopReason "incomplete", never "settled".
 */
export const COMPACT_EMERGENCY_EVAL_CEILING = 8192;


/**
 * Compact refine: coarse gap shrink, then iterative inward geometric pulls.
 * Each accepted iterative step fully re-routes; crossings/bends must not rise.
 * Accept either a smaller content footprint or a shorter route set at an equal
 * or smaller footprint (so interior Nodes can approach connected neighbors).
 * Terminates on fixed point at MIN_COMPACT_STEP; emergency eval ceiling ≠ settled.
 */
export function refineCompactPositions(
  graph: FreePortRoutedGraph,
  index: IndexedGraph,
  positionsIn: Record<string, PortPoint>,
  portOrders: Record<string, string[]>,
  sideChoicesIn: Record<string, FreePortSide>,
  scoreIn: ReturnType<typeof layoutScore>,
  canvas: { width: number; height: number },
  spacing: number,
  /**
   * Emergency evaluation guard only. Post-landscape should pass
   * COMPACT_EMERGENCY_EVAL_CEILING and expect stopReason fixed_point.
   * Mid-seed warm compact may pass a small bound and end incomplete.
   */
  maxCompactEvaluations = COMPACT_EMERGENCY_EVAL_CEILING,
): { positions: Record<string, PortPoint>; score: ReturnType<typeof layoutScore>; sideChoices: Record<string, FreePortSide>; compactStats?: { evaluations: number; acceptedSteps: number; stopReason: string; finalStep: number; settled: boolean } } {
  let positions = positionsIn;
  let optimizedScore = scoreIn;
  let sideChoices = { ...sideChoicesIn };
  const crossingBaseline = optimizedScore.crossings;
  const bendBaseline = totalRouteBends(optimizedScore);
  // Landscape may leave content slightly outside the static inset. Compact may
  // still run, but a candidate must never increase crossings/bends, and its
  // node/group/route overflow vs the canvas inset must be <= the incumbent's
  // (compact closes gaps; it must not push content further outside the frame).
  const emergencyCeiling = Math.max(1, maxCompactEvaluations);
  let compactEvaluations = 0;
  let acceptedSteps = 0;
  let stopReason = "incomplete";
  let finalStep = 0;
  let candidateSequence = 0;
  const evaluateCompactCandidate = (candidate: Record<string, PortPoint>) => measureAtomicLayoutStep(`压缩候选评分 ${++candidateSequence}`, () => {
    if (compactEvaluations >= emergencyCeiling) return undefined;
    compactEvaluations += 1;
    // Prefer locked sides; if that raises crossings, re-infer sides once.
    // Compact examines hundreds or thousands of geometries. Use crossing
    // refinement plus the normal spacing repair here, but defer the extra
    // global aesthetic rip-up/reroute until the chosen compact result is
    // rescored by its caller. This avoids repeating the most expensive route
    // search for every rejected one-pixel nudge.
    let score = layoutScore(graph, index, candidate, portOrders, sideChoices, true, false, false);
    if (Number.isFinite(score.crossings) && score.crossings <= crossingBaseline) return score;
    const reinferred = layoutScore(graph, index, candidate, portOrders, {}, true, false, false);
    if (Number.isFinite(reinferred.crossings) && reinferred.crossings <= crossingBaseline) return reinferred;
    return score;
  });
  const nodesPairwiseClear = (
    candidate: Record<string, PortPoint>,
    bounds: ReturnType<typeof layoutScore>["geometry"]["bounds"] = optimizedScore.geometry.bounds,
  ) => nodesPairwiseClearAt(graph, candidate, spacing, bounds);
  // Hard lane gate: never accept a compact step whose re-routed trunks glue
  // below spacing — even when the pre-compact baseline was already dirty.
  // Dirty baselines must repair toward clean (or fail unsettled) rather than
  // locking in sub-spacing parallel channels.
  const candidateAllowed = (candidate: Record<string, PortPoint>, score: ReturnType<typeof layoutScore>) => {
    if (!Number.isFinite(score.crossings) || !Number.isFinite(score.bends)) return false;
    if (score.crossings > crossingBaseline || totalRouteBends(score) > bendBaseline) return false;
    if (!nodesPairwiseClear(candidate, score.geometry.bounds)) return false;
    if (score.laneViolations > 0) return false;
    const incumbentOverflow = footprintOverflowAmount(optimizedScore, canvas.width, canvas.height, spacing);
    const candidateOverflow = footprintOverflowAmount(score, canvas.width, canvas.height, spacing);
    // Never make overflow worse. If incumbent is fully inside, candidate must stay inside.
    if (candidateOverflow > incumbentOverflow + 1e-6) return false;
    // Never enlarge the content footprint (reject local-gap wins that grow the bbox).
    const incumbentFp = footprintSize(optimizedScore), candidateFp = footprintSize(score);
    if (candidateFp.area > incumbentFp.area + 0.01) return false;
    return true;
  };
  const connectedPairs = new Map<string, string[]>();
  for (const edge of graph.edges) for (const targetPortId of freePortEdgeTargets(edge)) {
    const source = index.nodeByPort.get(edge.sourcePortId)!.id;
    const target = index.nodeByPort.get(targetPortId)!.id;
    if (source === target) continue;
    const pair = [source, target].sort();
    connectedPairs.set(pair.join("\u0000"), pair);
  }
  const rankMap = flowRanks(graph);
  const rankBundles = [...new Set(graph.nodes.map(node => rankMap.get(node.id) ?? 0))].sort((a, b) => a - b)
    .map(rank => graph.nodes.filter(node => (rankMap.get(node.id) ?? 0) === rank).map(node => node.id))
    .filter(bundle => bundle.length > 1);
  const leftwardBundle = [...connectedPairs.values()].map(moveGroup => {
    const members = new Set(moveGroup);
    const centerX = moveGroup.reduce((sum, nodeId) => sum + positions[nodeId].x, 0) / moveGroup.length;
    let leftPull = 0, rightPull = 0;
    for (const edge of graph.edges) for (const targetPortId of freePortEdgeTargets(edge)) {
      const source = index.nodeByPort.get(edge.sourcePortId)!.id;
      const target = index.nodeByPort.get(targetPortId)!.id;
      if (members.has(source) === members.has(target)) continue;
      const neighborX = positions[members.has(source) ? target : source].x;
      if (neighborX < centerX) leftPull += centerX - neighborX;
      else rightPull += neighborX - centerX;
    }
    return { moveGroup, pressure: leftPull - rightPull };
  }).filter(candidate => candidate.pressure > 0)
    .sort((left, right) => right.pressure - left.pressure)[0]?.moveGroup;
  for (const moveGroup of leftwardBundle ? [leftwardBundle] : []) {
    const basePositions = structuredClone(positions);
    let bestPositions = positions, bestScore = optimizedScore;
    let minimumDelta = -240;
    for (const nodeId of moveGroup) {
      const node = index.nodeById.get(nodeId)!;
      const point = basePositions[nodeId];
      minimumDelta = Math.max(minimumDelta, spacing + node.width / 2 - point.x);
    }
    for (const deltaX of [-240, -168, -96, -24]) {
      if (compactEvaluations >= emergencyCeiling) break;
      if (deltaX < minimumDelta) continue;
      const candidate = structuredClone(basePositions);
      for (const nodeId of moveGroup) candidate[nodeId].x += deltaX;
      let score = evaluateCompactCandidate(candidate);
      if (!score) break;
      for (let pass = 0; pass < 2; pass += 1) {
        let recentered = false;
        for (const nodeId of moveGroup) {
          const bounds = score.geometry.bounds[nodeId];
          const topCorrection = spacing - bounds.y;
          const bottomCorrection = bounds.y + bounds.height - (canvas.height - spacing);
          if (topCorrection > 0) { candidate[nodeId].y += topCorrection; recentered = true; }
          else if (bottomCorrection > 0) { candidate[nodeId].y -= bottomCorrection; recentered = true; }
        }
        if (!recentered) break;
        const recenteredScore = evaluateCompactCandidate(candidate);
        if (!recenteredScore) { score = undefined; break; }
        score = recenteredScore;
      }
      if (!score) break;
      if (!candidateAllowed(candidate, score)) continue;
      if (isMoreCompactLayout(score, bestScore)) { bestPositions = candidate; bestScore = score; }
    }
    if (bestPositions !== positions) {
      positions = bestPositions;
      optimizedScore = bestScore;
      sideChoices = { ...bestScore.geometry.sides };
    }
  }
  // Uniform shrink about centroid, then column/row-gap shrink (inverse of landscape
  // expand). Local ±24 steps cannot close multi-hundred-pixel bands alone.
  {
    const xs = graph.nodes.map(n => positions[n.id].x);
    const ys = graph.nodes.map(n => positions[n.id].y);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
    const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    let bestPositions = positions, bestScore = optimizedScore;
    for (const scale of [0.92, 0.84, 0.76, 0.68, 0.6, 0.52, 0.44, 0.36]) {
      if (compactEvaluations >= emergencyCeiling) break;
      const candidate = structuredClone(positions);
      for (const node of graph.nodes) {
        candidate[node.id].x = cx + (positions[node.id].x - cx) * scale;
        candidate[node.id].y = cy + (positions[node.id].y - cy) * scale;
      }
      const score = evaluateCompactCandidate(candidate);
      if (!score) break;
      if (!candidateAllowed(candidate, score)) continue;
      if (isMoreCompactLayout(score, bestScore)) { bestPositions = candidate; bestScore = score; }
    }
    if (bestPositions !== positions) {
      positions = bestPositions;
      optimizedScore = bestScore;
      sideChoices = { ...bestScore.geometry.sides };
    }
  }
  {
    const sorted = [...graph.nodes].sort((a, b) => positions[a.id].x - positions[b.id].x || positions[a.id].y - positions[b.id].y);
    const columns: FreePortNode[][] = [];
    for (const node of sorted) {
      const last = columns[columns.length - 1];
      if (!last || Math.abs(positions[node.id].x - positions[last[0].id].x) > spacing) columns.push([node]);
      else last.push(node);
    }
    if (columns.length >= 2) {
      let bestPositions = positions, bestScore = optimizedScore;
      for (const gapScale of [0.85, 0.7, 0.55, 0.45, 0.35, 0.25, 0.18]) {
        if (compactEvaluations >= emergencyCeiling) break;
        const candidate = structuredClone(positions);
        let cursor = positions[columns[0][0].id].x;
        columns.forEach((col, colIndex) => {
          const srcX = positions[col[0].id].x;
          if (colIndex > 0) {
            const prevX = positions[columns[colIndex - 1][0].id].x;
            const naturalGap = Math.max(spacing * 2, srcX - prevX);
            cursor += Math.max(spacing * 2, naturalGap * gapScale);
          }
          const dx = cursor - srcX;
          for (const node of col) candidate[node.id].x = positions[node.id].x + dx;
        });
        const score = evaluateCompactCandidate(candidate);
        if (!score) break;
        if (!candidateAllowed(candidate, score)) continue;
        if (isMoreCompactLayout(score, bestScore)) { bestPositions = candidate; bestScore = score; }
      }
      if (bestPositions !== positions) {
        positions = bestPositions;
        optimizedScore = bestScore;
        sideChoices = { ...bestScore.geometry.sides };
      }
    }
  }
  // Row-gap shrink (vertical bands), same acceptance gate as column shrink.
  {
    const sorted = [...graph.nodes].sort((a, b) => positions[a.id].y - positions[b.id].y || positions[a.id].x - positions[b.id].x);
    const rows: FreePortNode[][] = [];
    for (const node of sorted) {
      const last = rows[rows.length - 1];
      if (!last || Math.abs(positions[node.id].y - positions[last[0].id].y) > spacing) rows.push([node]);
      else last.push(node);
    }
    if (rows.length >= 2) {
      let bestPositions = positions, bestScore = optimizedScore;
      for (const gapScale of [0.85, 0.7, 0.55, 0.45, 0.35, 0.25, 0.18]) {
        if (compactEvaluations >= emergencyCeiling) break;
        const candidate = structuredClone(positions);
        let cursor = positions[rows[0][0].id].y;
        rows.forEach((row, rowIndex) => {
          const srcY = positions[row[0].id].y;
          if (rowIndex > 0) {
            const prevY = positions[rows[rowIndex - 1][0].id].y;
            const naturalGap = Math.max(spacing * 2, srcY - prevY);
            cursor += Math.max(spacing * 2, naturalGap * gapScale);
          }
          const dy = cursor - srcY;
          for (const node of row) candidate[node.id].y = positions[node.id].y + dy;
        });
        const score = evaluateCompactCandidate(candidate);
        if (!score) break;
        if (!candidateAllowed(candidate, score)) continue;
        if (isMoreCompactLayout(score, bestScore)) { bestPositions = candidate; bestScore = score; }
      }
      if (bestPositions !== positions) {
        positions = bestPositions;
        optimizedScore = bestScore;
        sideChoices = { ...bestScore.geometry.sides };
      }
    }
  }
  // Iterative inward geometric compaction → local fixed point.
  // Accept when content footprint shrinks, or when route length strictly
  // improves without enlarging the footprint. The latter lets internal Nodes
  // move toward their neighbors even when they are not currently defining the
  // graph's outer bounds.
  // At each step size: repeat full sweeps over all eligible nodes / pair bundles /
  // whole-graph micro-shrink until a sweep accepts nothing; then halve step.
  // Fixed point = a full sweep at MIN_COMPACT_STEP with zero accepts.
  // Emergency eval ceiling → stopReason "incomplete" (not settled).
  {
    let step = Math.max(24, spacing * 1.5);
    finalStep = step;
    let hitEmergency = false;
    const acceptIfImproved = (candidate: Record<string, PortPoint>, score: ReturnType<typeof layoutScore>): boolean => {
      if (!candidateAllowed(candidate, score)) return false;
      const beforeFp = footprintSize(optimizedScore), afterFp = footprintSize(score);
      const incumbentClear = nodesPairwiseClear(positions, optimizedScore.geometry.bounds);
      if (incumbentClear) {
        const footprintShrinks = afterFp.area < beforeFp.area - 0.01;
        const routeShortensWithoutExpansion = score.totalLength < optimizedScore.totalLength - 0.01
          && afterFp.area <= beforeFp.area + 0.01;
        if (!footprintShrinks && !routeShortensWithoutExpansion) return false;
      } else {
        // Repair: candidate already pairwise-clear via candidateAllowed; do not grow footprint.
        if (afterFp.area > beforeFp.area + 0.01) return false;
      }
      positions = candidate;
      optimizedScore = score;
      sideChoices = { ...score.geometry.sides };
      acceptedSteps += 1;
      return true;
    };
    const tryAcceptMove = (moveIds: string[], dx: number, dy: number): boolean => {
      if (compactEvaluations >= emergencyCeiling) { hitEmergency = true; return false; }
      const candidate = structuredClone(positions);
      for (const nodeId of moveIds) {
        const node = index.nodeById.get(nodeId)!;
        const point = candidate[nodeId];
        const currentBounds = optimizedScore.geometry.bounds[nodeId];
        const nextX = point.x + dx, nextY = point.y + dy;
        if (nextX < node.width / 2 + spacing || nextX > canvas.width - node.width / 2 - spacing
          || nextY < currentBounds.height / 2 + spacing || nextY > canvas.height - currentBounds.height / 2 - spacing) {
          return false;
        }
        point.x = nextX; point.y = nextY;
      }
      const score = evaluateCompactCandidate(candidate);
      if (!score) { hitEmergency = true; return false; }
      return acceptIfImproved(candidate, score);
    };
    const tryAcceptPositions = (candidate: Record<string, PortPoint>): boolean => {
      if (compactEvaluations >= emergencyCeiling) { hitEmergency = true; return false; }
      const score = evaluateCompactCandidate(candidate);
      if (!score) { hitEmergency = true; return false; }
      return acceptIfImproved(candidate, score);
    };
    /** One exhaustive sweep of eligible moves at the current step. */
    const sweepOnce = (): boolean => {
      let accepted = false;
      const xs = graph.nodes.map(node => positions[node.id].x);
      const ys = graph.nodes.map(node => positions[node.id].y);
      const left = Math.min(...xs), right = Math.max(...xs);
      const top = Math.min(...ys), bottom = Math.max(...ys);
      const cx = (left + right) / 2, cy = (top + bottom) / 2;
      const span = Math.max(right - left, bottom - top, 1);
      const ranked = [...graph.nodes].map(node => {
        const point = positions[node.id];
        const onLeft = Math.abs(point.x - left) < 1e-6;
        const onRight = Math.abs(point.x - right) < 1e-6;
        const onTop = Math.abs(point.y - top) < 1e-6;
        const onBottom = Math.abs(point.y - bottom) < 1e-6;
        return {
          id: node.id,
          inwardX: cx - point.x,
          inwardY: cy - point.y,
          dist: Math.hypot(cx - point.x, cy - point.y),
          onEdge: onLeft || onRight || onTop || onBottom,
          onLeft, onRight, onTop, onBottom,
        };
      }).sort((a, b) => Number(b.onEdge) - Number(a.onEdge) || b.dist - a.dist);

      // 1) Single-node inward / bbox-edge pulls (incl. explicit right-pull for leftmost).
      for (const item of ranked) {
        if (hitEmergency || compactEvaluations >= emergencyCeiling) { hitEmergency = true; return accepted; }
        const dirs: Array<[number, number]> = [];
        if (item.onLeft) dirs.push([step, 0]);
        if (item.onRight) dirs.push([-step, 0]);
        if (item.onTop) dirs.push([0, step]);
        if (item.onBottom) dirs.push([0, -step]);
        if (Math.abs(item.inwardX) > 0.5) dirs.push([Math.sign(item.inwardX) * step, 0]);
        if (Math.abs(item.inwardY) > 0.5) dirs.push([0, Math.sign(item.inwardY) * step]);
        if (Math.abs(item.inwardX) > 0.5 && Math.abs(item.inwardY) > 0.5) {
          dirs.push([Math.sign(item.inwardX) * step, Math.sign(item.inwardY) * step]);
        }
        // Dedup direction keys
        const seen = new Set<string>();
        for (const [dx, dy] of dirs) {
          const key = `${dx},${dy}`;
          if (seen.has(key)) continue;
          seen.add(key);
          if (tryAcceptMove([item.id], dx, dy)) accepted = true;
          if (hitEmergency) return accepted;
        }
      }

      // 2) Connected-pair / bundle mutual approach (all pairs, not a fixed shortlist).
      for (const pair of connectedPairs.values()) {
        if (hitEmergency || compactEvaluations >= emergencyCeiling) { hitEmergency = true; return accepted; }
        const dx = positions[pair[1]].x - positions[pair[0]].x;
        const dy = positions[pair[1]].y - positions[pair[0]].y;
        if (Math.hypot(dx, dy) <= spacing * 2) continue;
        if (Math.abs(dx) >= Math.abs(dy)) {
          const pull = Math.sign(dx) * step;
          if (tryAcceptMove([pair[0]], pull, 0)) accepted = true;
          else if (tryAcceptMove([pair[1]], -pull, 0)) accepted = true;
          else if (tryAcceptMove(pair, pull / 2, 0)) accepted = true;
          else if (tryAcceptMove(pair, -pull / 2, 0)) accepted = true;
        } else {
          const pull = Math.sign(dy) * step;
          if (tryAcceptMove([pair[0]], 0, pull)) accepted = true;
          else if (tryAcceptMove([pair[1]], 0, -pull)) accepted = true;
          else if (tryAcceptMove(pair, 0, pull / 2)) accepted = true;
          else if (tryAcceptMove(pair, 0, -pull / 2)) accepted = true;
        }
        if (hitEmergency) return accepted;
      }

      // 3) Whole-graph micro-shrink about node centroid (all nodes move inward together).
      if (!hitEmergency && compactEvaluations < emergencyCeiling) {
        const scale = Math.max(0.5, 1 - step / span);
        if (scale < 1 - 1e-9) {
          const candidate = structuredClone(positions);
          for (const node of graph.nodes) {
            candidate[node.id].x = cx + (positions[node.id].x - cx) * scale;
            candidate[node.id].y = cy + (positions[node.id].y - cy) * scale;
          }
          if (tryAcceptPositions(candidate)) accepted = true;
        }
      }

      // 4) Whole-edge-bundle: move all leftmost (resp. right/top/bottom) nodes inward.
      if (!hitEmergency && compactEvaluations < emergencyCeiling) {
        const leftIds = ranked.filter(n => n.onLeft).map(n => n.id);
        const rightIds = ranked.filter(n => n.onRight).map(n => n.id);
        const topIds = ranked.filter(n => n.onTop).map(n => n.id);
        const bottomIds = ranked.filter(n => n.onBottom).map(n => n.id);
        if (leftIds.length) { if (tryAcceptMove(leftIds, step, 0)) accepted = true; }
        if (rightIds.length && !hitEmergency) { if (tryAcceptMove(rightIds, -step, 0)) accepted = true; }
        if (topIds.length && !hitEmergency) { if (tryAcceptMove(topIds, 0, step)) accepted = true; }
        if (bottomIds.length && !hitEmergency) { if (tryAcceptMove(bottomIds, 0, -step)) accepted = true; }
      }

      // 5) Move a whole directed rank together. Single-node and pair-only
      // descent cannot discover a better gap when every member of a layer must
      // move in concert (for example, pulling the A-01 sink layer toward its
      // predecessors). Route length may improve while the outer footprint stays
      // equal, which acceptIfImproved permits as long as the bounds do not grow.
      for (const bundle of rankBundles) {
        if (hitEmergency || compactEvaluations >= emergencyCeiling) { hitEmergency = true; return accepted; }
        for (const [dx, dy] of [[-step, 0], [step, 0], [0, -step], [0, step], [-step, -step], [-step, step], [step, -step], [step, step]] as const) {
          if (tryAcceptMove(bundle, dx, dy)) { accepted = true; break; }
          if (hitEmergency) return accepted;
        }
      }

      // 6) Squeeze both sides of a spatial cut toward one another. Moving one
      // Node at a time cannot cross a narrow routing lane even when a whole
      // left/right (or top/bottom) cluster can translate together without
      // changing its internal geometry. These macro moves expose that valid
      // compact state; the same exact route, clearance, crossing, bend, and
      // footprint gates decide whether it is accepted.
      const squeezeAtCuts = (axis: "x" | "y") => {
        const coordinate = (nodeId: string) => positions[nodeId][axis];
        const orderedIds = [...graph.nodes].sort((a, b) => coordinate(a.id) - coordinate(b.id))
          .map(node => node.id);
        const centers = [...new Set(orderedIds.map(coordinate))];
        if (centers.length < 2) return;
        const center = (Math.min(...centers) + Math.max(...centers)) / 2;
        const seenCuts = new Set<string>();
        for (let cutIndex = 1; cutIndex < centers.length; cutIndex += 1) {
          if (hitEmergency || compactEvaluations >= emergencyCeiling) { hitEmergency = true; return; }
          const cut = (centers[cutIndex - 1] + centers[cutIndex]) / 2;
          const first = orderedIds.filter(id => coordinate(id) < cut);
          const second = orderedIds.filter(id => coordinate(id) > cut);
          if (!first.length || !second.length) continue;
          const key = `${first.join(",")}|${second.join(",")}`;
          if (seenCuts.has(key)) continue;
          seenCuts.add(key);
          const firstCenter = first.reduce((sum, id) => sum + coordinate(id), 0) / first.length;
          const secondCenter = second.reduce((sum, id) => sum + coordinate(id), 0) / second.length;
          if (firstCenter >= center || secondCenter <= center) continue;

          const candidate = structuredClone(positions);
          for (const id of first) candidate[id][axis] += step / 2;
          for (const id of second) candidate[id][axis] -= step / 2;
          if (tryAcceptPositions(candidate)) accepted = true;
          if (hitEmergency) return;
        }
      };
      squeezeAtCuts("x");
      if (hitEmergency) return accepted;
      squeezeAtCuts("y");
      return accepted;
    };

    while (!hitEmergency) {
      finalStep = step;
      // Repeat full sweeps at this step until a sweep accepts nothing.
      let progressed = false;
      for (;;) {
        if (compactEvaluations >= emergencyCeiling) { hitEmergency = true; break; }
        const accepted = sweepOnce();
        if (hitEmergency) break;
        if (!accepted) break;
        progressed = true;
      }
      if (hitEmergency) break;
      if (progressed) continue;
      if (step > MIN_COMPACT_STEP) {
        step = Math.max(MIN_COMPACT_STEP, step / 2);
        continue;
      }
      // Full sweep at MIN_COMPACT_STEP with no accept → local fixed point
      // (only if pairwise clearance holds; otherwise not settled).
      stopReason = nodesPairwiseClear(positions, optimizedScore.geometry.bounds) ? "fixed_point" : "incomplete";
      break;
    }
    if (hitEmergency || compactEvaluations >= emergencyCeiling) {
      stopReason = "incomplete";
    } else if (!nodesPairwiseClear(positions, optimizedScore.geometry.bounds)) {
      stopReason = "incomplete";
    }
  }
  return {
    positions,
    score: optimizedScore,
    sideChoices,
    compactStats: {
      evaluations: compactEvaluations,
      acceptedSteps,
      stopReason,
      finalStep,
      settled: stopReason === "fixed_point",
    },
  };
}
