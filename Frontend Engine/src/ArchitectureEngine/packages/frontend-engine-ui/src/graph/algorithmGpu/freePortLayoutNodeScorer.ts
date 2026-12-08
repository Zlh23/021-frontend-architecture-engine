import type { CandidateScorerInput, CandidateScorerOutput } from "./freePortLayoutGpu.ts";

function hash32(value: number): number {
  let x = value >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b);
  return (x ^ (x >>> 16)) >>> 0;
}

function random01(seed: number, candidate: number, node: number, channel: number): number {
  const value = (seed + Math.imul(candidate, 747796405) + Math.imul(node, 2891336453) + Math.imul(channel, 277803737)) >>> 0;
  return hash32(value) / 4294967295;
}

function orient(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

/** Deterministic Node.js candidate scorer used by the server-side Algorithm B path. */
export function scoreFreePortCandidatesOnNode(input: CandidateScorerInput): CandidateScorerOutput {
  const started = performance.now();
  const { nodeData, groupMembers, edgePairs, nodeCount, seed, sigma, spacing, population, center } = input;
  const scores = new Float32Array(population);
  const valid = new Uint8Array(population);
  const edgeCount = edgePairs.length / 2;

  for (let candidate = 0; candidate < population; candidate++) {
    const xs = new Float64Array(nodeCount);
    const ys = new Float64Array(nodeCount);
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;

    for (let node = 0; node < nodeCount; node++) {
      const offset = node * 4;
      const scaleX = candidate === 0 ? 1 : 0.45 + random01(seed, candidate, 64, 3) * 1.1;
      const scaleY = candidate === 0 ? 1 : 0.45 + random01(seed, candidate, 64, 4) * 1.1;
      const x = candidate === 0 ? nodeData[offset] : center.x + (nodeData[offset] - center.x) * scaleX + (random01(seed, candidate, node, 1) * 2 - 1) * sigma;
      const y = candidate === 0 ? nodeData[offset + 1] : center.y + (nodeData[offset + 1] - center.y) * scaleY + (random01(seed, candidate, node, 2) * 2 - 1) * sigma;
      xs[node] = x;
      ys[node] = y;
      const halfWidth = nodeData[offset + 2] / 2;
      const halfHeight = nodeData[offset + 3] / 2;
      left = Math.min(left, x - halfWidth);
      right = Math.max(right, x + halfWidth);
      top = Math.min(top, y - halfHeight);
      bottom = Math.max(bottom, y + halfHeight);
    }

    let feasible = true;
    let overlapPenalty = 0;
    for (let a = 0; a < nodeCount; a++) {
      const aOffset = a * 4;
      for (let b = a + 1; b < nodeCount; b++) {
        const bOffset = b * 4;
        const overlapX = nodeData[aOffset + 2] / 2 + nodeData[bOffset + 2] / 2 + 2 * spacing - Math.abs(xs[a] - xs[b]);
        const overlapY = nodeData[aOffset + 3] / 2 + nodeData[bOffset + 3] / 2 + 2 * spacing - Math.abs(ys[a] - ys[b]);
        if (overlapX > 0 && overlapY > 0) {
          overlapPenalty += Math.min(overlapX, overlapY);
          feasible = false;
        }
      }
    }

    let groupLeft = Infinity, groupRight = -Infinity, groupTop = Infinity, groupBottom = -Infinity;
    let hasGroup = false;
    for (let node = 0; node < nodeCount; node++) {
      if (groupMembers[node] < 0.5) continue;
      const offset = node * 4;
      const halfWidth = nodeData[offset + 2] / 2;
      const halfHeight = nodeData[offset + 3] / 2;
      groupLeft = Math.min(groupLeft, xs[node] - halfWidth);
      groupRight = Math.max(groupRight, xs[node] + halfWidth);
      groupTop = Math.min(groupTop, ys[node] - halfHeight);
      groupBottom = Math.max(groupBottom, ys[node] + halfHeight);
      hasGroup = true;
    }
    if (hasGroup) {
      const clearLeft = groupLeft - 2 * spacing;
      const clearRight = groupRight + 2 * spacing;
      const clearTop = groupTop - 2 * spacing - 26;
      const clearBottom = groupBottom + 2 * spacing;
      for (let node = 0; node < nodeCount; node++) {
        if (groupMembers[node] > 0.5) continue;
        const offset = node * 4;
        const halfWidth = nodeData[offset + 2] / 2;
        const halfHeight = nodeData[offset + 3] / 2;
        if (xs[node] + halfWidth > clearLeft && xs[node] - halfWidth < clearRight && ys[node] + halfHeight > clearTop && ys[node] - halfHeight < clearBottom) feasible = false;
      }
    }

    let lineLength = 0;
    let crossings = 0;
    for (let edge = 0; edge < edgeCount; edge++) {
      const source = edgePairs[edge * 2];
      const target = edgePairs[edge * 2 + 1];
      lineLength += Math.abs(xs[source] - xs[target]) + Math.abs(ys[source] - ys[target]);
      for (let other = edge + 1; other < edgeCount; other++) {
        const otherSource = edgePairs[other * 2];
        const otherTarget = edgePairs[other * 2 + 1];
        if (source === otherSource || source === otherTarget || target === otherSource || target === otherTarget) continue;
        const o1 = orient(xs[source], ys[source], xs[target], ys[target], xs[otherSource], ys[otherSource]);
        const o2 = orient(xs[source], ys[source], xs[target], ys[target], xs[otherTarget], ys[otherTarget]);
        const o3 = orient(xs[otherSource], ys[otherSource], xs[otherTarget], ys[otherTarget], xs[source], ys[source]);
        const o4 = orient(xs[otherSource], ys[otherSource], xs[otherTarget], ys[otherTarget], xs[target], ys[target]);
        if (o1 * o2 < -0.01 && o3 * o4 < -0.01) crossings++;
      }
    }

    const width = Math.max(1, right - left + 2 * spacing);
    const height = Math.max(1, bottom - top + 2 * spacing);
    scores[candidate] = feasible
      ? lineLength / 1000 + width * height / 500000 + 0.18 * (((width - 600) / 600) ** 2 + ((height - 400) / 400) ** 2) + overlapPenalty * 1200 + crossings * 50000
      : 1000;
    valid[candidate] = feasible ? 1 : 0;
  }

  return { scores, valid, renderer: "Node.js CPU scorer", elapsedMs: performance.now() - started };
}
