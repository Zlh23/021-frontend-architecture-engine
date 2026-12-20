import type { ElkExtendedEdge, ElkNode } from "elkjs";
import { countEnvironmentCrossings, validateEnvironmentLayout } from "./environmentLayoutValidator.ts";
import type { GraphInputNode, GraphLayoutDiagnostic, GraphLayoutRequest, GraphLayoutResult, GraphOptimizationReport, GraphPortSide, GraphPortSlot } from "./graphTypes.ts";

type Point = { x: number; y: number };
type Rect = Point & { width: number; height: number };
type NodeRef = { node: GraphInputNode; parent?: GraphInputNode; rect: Rect };
type EdgeRef = { edge: ElkExtendedEdge; origin: Point };
type Terminal = { point: Point; outside: Point; owner?: Rect; side?: GraphPortSide; node: NodeRef };
type RouteCost = { crossings: number; bends: number; length: number };
type SearchCounters = { expanded: number; routeBudget: number; exhausted: boolean };
type QueueRoute = { key: string; cost: RouteCost; estimate: RouteCost };
type PermutationResult<T> = { values: T[][]; complete: boolean };
type PlacementResult = {
  values: Array<Array<{ id: string; x: number; y: number }>>;
  complete: boolean;
  reasons: string[];
};
type PortStateResult = {
  values: Array<Map<string, { slotId: string; x: number; y: number }>>;
  complete: boolean;
  reasons: string[];
};
type CandidateResult = {
  values: ElkNode[];
  complete: boolean;
  reasons: string[];
  placementCount: number;
  portStateCount: number;
};

const CLEARANCE = 8;
const DOMAIN_GAP = 40;
const PEER_GAP = 36;
const FRAME_INSET = 20;
const FRAME_TITLE_INSET = 48;
const EPSILON = 0.01;

function childrenOf(root: ElkNode): Map<string, NodeRef> {
  const nodes = new Map<string, NodeRef>();
  const visit = (node: GraphInputNode, parent: GraphInputNode | undefined, x: number, y: number) => {
    const px = x + (node.x || 0), py = y + (node.y || 0);
    if (node.id) nodes.set(node.id, { node, parent, rect: { x: px, y: py, width: node.width || 0, height: node.height || 0 } });
    for (const child of (node.children || []) as GraphInputNode[]) visit(child, node, px, py);
  };
  for (const child of (root.children || []) as GraphInputNode[]) visit(child, root as GraphInputNode, 0, 0);
  return nodes;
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

function center(rect: Rect): Point { return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }; }
function equal(a: Point, b: Point): boolean { return Math.abs(a.x - b.x) < EPSILON && Math.abs(a.y - b.y) < EPSILON; }
function inside(point: Point, rect: Rect): boolean {
  return point.x > rect.x + EPSILON && point.x < rect.x + rect.width - EPSILON
    && point.y > rect.y + EPSILON && point.y < rect.y + rect.height - EPSILON;
}
function ancestorId(node: NodeRef | undefined, prefix: string, nodes: Map<string, NodeRef>): string | undefined {
  let current = node;
  while (current?.node.id) {
    if (current.node.id.startsWith(prefix)) return current.node.id;
    current = current.parent?.id ? nodes.get(current.parent.id) : undefined;
  }
  return undefined;
}
function isDescendant(node: NodeRef | undefined, ancestor: NodeRef, nodes: Map<string, NodeRef>): boolean {
  let current = node?.parent;
  while (current?.id) {
    if (current === ancestor.node) return true;
    current = nodes.get(current.id)?.parent;
  }
  return false;
}

function permutations<T>(items: T[], limit: number): PermutationResult<T> {
  const result: T[][] = [];
  const used = new Array(items.length).fill(false);
  const current: T[] = [];
  const visit = () => {
    if (result.length >= limit) return;
    if (current.length === items.length) { result.push([...current]); return; }
    for (let index = 0; index < items.length && result.length < limit; index += 1) {
      if (used[index]) continue;
      used[index] = true; current.push(items[index]); visit(); current.pop(); used[index] = false;
    }
  };
  visit();
  let total = 1;
  for (let value = 2; value <= items.length; value += 1) {
    total *= value;
    if (total > limit) break;
  }
  return { values: result, complete: total <= limit };
}

function environmentFrameInsets(frame: GraphInputNode): { left: number; top: number; right: number; bottom: number } {
  const padding = String(frame.layoutOptions?.["elk.padding"] || "");
  const read = (side: "left" | "top" | "right" | "bottom") => {
    const value = padding.match(new RegExp(`(?:^|[,\\[\\s])${side}\\s*=\\s*(-?\\d+(?:\\.\\d+)?)`, "i"))?.[1];
    return Math.max(FRAME_INSET, value === undefined ? FRAME_INSET : Number(value));
  };
  // The renderer places the fixed Environment title inside the frame at y=18.
  // Keep a stable title-clearance band even when caller padding is smaller;
  // otherwise auto-fit can scale a legal 40px inset until the first Domain
  // overlaps the rendered title bounds.
  return { left: read("left"), top: Math.max(FRAME_TITLE_INSET, read("top")), right: read("right"), bottom: read("bottom") };
}

function domainPlacements(frame: GraphInputNode, domains: GraphInputNode[]): PlacementResult {
  const width = frame.width || 1, height = frame.height || 1;
  const insets = environmentFrameInsets(frame);
  const usableWidth = width - insets.left - insets.right;
  const usableHeight = height - insets.top - insets.bottom;
  if (!domains.length) return { values: [[]], complete: false, reasons: ["placement generator does not enumerate arbitrary coordinates"] };
  const permutationLimit = domains.length <= 5 ? 120 : 12;
  const permutationResult = permutations(domains, permutationLimit);
  const orders = permutationResult.values;
  const reasons = ["placement generator covers input, diagonal/staggered, split-column, single-row and single-column templates, not all in-frame coordinates"];
  if (!permutationResult.complete) reasons.push(`Domain order permutations were truncated at ${permutationLimit}`);
  const placements: Array<Array<{ id: string; x: number; y: number }>> = [];
  if (domains.every(node => Number.isFinite(node.x) && Number.isFinite(node.y))) {
    const original = domains.map(node => ({ id: node.id || "", x: node.x || 0, y: node.y || 0 }));
    const within = original.every((item, index) => {
      const node = domains[index];
      return item.x >= insets.left && item.y >= insets.top
        && item.x + (node.width || 0) <= width - insets.right
        && item.y + (node.height || 0) <= height - insets.bottom;
    });
    const disjoint = domains.every((a, index) => domains.slice(index + 1).every(b => {
      const first = original[index], second = original[domains.indexOf(b)];
      return first.x + (a.width || 0) <= second.x || second.x + (b.width || 0) <= first.x
        || first.y + (a.height || 0) <= second.y || second.y + (b.height || 0) <= first.y;
    }));
    if (within && disjoint) placements.push(original);
  }
  // A wide card with several smaller Domains often fits beside a stacked
  // column even when neither a single row nor a single column fits. Enumerate
  // each two-column split in every Domain order and vertically center each
  // stack inside the fixed frame.
  for (const order of orders) for (let split = 1; domains.length >= 3 && split < order.length; split += 1) {
    const columns = [order.slice(0, split), order.slice(split)];
    const columnWidths = columns.map(column => Math.max(...column.map(node => node.width || 0)));
    const columnHeights = columns.map(column => column.reduce((sum, node) => sum + (node.height || 0), 0)
      + DOMAIN_GAP * Math.max(0, column.length - 1));
    if (columnWidths.reduce((sum, value) => sum + value, 0) + DOMAIN_GAP > usableWidth
      || Math.max(...columnHeights) > usableHeight) continue;
    const splitPlacement: Array<{ id: string; x: number; y: number }> = [];
    let x = insets.left;
    columns.forEach((column, columnIndex) => {
      const columnHeight = columnHeights[columnIndex];
      let y = insets.top + (usableHeight - columnHeight) / 2;
      for (const node of column) {
        splitPlacement.push({ id: node.id || "", x, y });
        y += (node.height || 0) + DOMAIN_GAP;
      }
      x += columnWidths[columnIndex] + DOMAIN_GAP;
    });
    placements.push(splitPlacement);
  }
  // Diagonal/staggered rows keep inter-Domain links near their natural ports.
  // A single row or column removes this degree of freedom and can force avoidable
  // route crossings even when the fixed cards and Port ranks admit a planar draw.
  for (const order of orders) for (const direction of [1, -1]) for (const startFraction of [0.04, 0, 0.12]) {
    let x = insets.left;
    let y = insets.top + usableHeight * startFraction;
    const diagonal: Array<{ id: string; x: number; y: number }> = [];
    const ordered = direction > 0 ? order : [...order].reverse();
    for (let index = 0; index < ordered.length; index += 1) {
      const node = ordered[index];
      if (x < insets.left || x + (node.width || 0) > width - insets.right
        || y < insets.top || y + (node.height || 0) > height - insets.bottom) break;
      diagonal.push({ id: node.id || "", x, y });
      x += (node.width || 0) + DOMAIN_GAP;
      if (index < ordered.length - 1) y += direction * (node.height || 0) * 0.57;
    }
    if (diagonal.length === domains.length) placements.push(diagonal);
  }
  for (const order of orders) {
    const rowWidth = order.reduce((sum, node) => sum + (node.width || 0), 0) + DOMAIN_GAP * Math.max(0, order.length - 1);
    const rowHeight = Math.max(0, ...order.map(node => node.height || 0));
    if (rowWidth <= usableWidth && rowHeight <= usableHeight) {
      let x = insets.left;
      placements.push(order.map(node => {
        const y = insets.top + Math.max(0, (usableHeight - (node.height || 0)) / 2);
        const position = { id: node.id || "", x, y };
        x += (node.width || 0) + DOMAIN_GAP;
        return position;
      }));
    }
    const columnWidth = Math.max(0, ...order.map(node => node.width || 0));
    const columnHeight = order.reduce((sum, node) => sum + (node.height || 0), 0) + DOMAIN_GAP * Math.max(0, order.length - 1);
    if (columnWidth <= usableWidth && columnHeight <= usableHeight) {
      let y = insets.top;
      placements.push(order.map(node => {
        const x = insets.left + Math.max(0, (usableWidth - (node.width || 0)) / 2);
        const position = { id: node.id || "", x, y };
        y += (node.height || 0) + DOMAIN_GAP;
        return position;
      }));
    }
  }
  const seen = new Set<string>();
  const unique = placements.filter(placement => {
    const key = placement.map(item => `${item.id}:${item.x},${item.y}`).join("|");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { values: unique, complete: false, reasons };
}

function portAssignmentStates(graph: ElkNode, limit: number): PortStateResult {
  const groups: Array<Array<{ ownerId: string; children: GraphInputNode[]; slots: GraphPortSlot[] }>> = [];
  const owners: GraphInputNode[] = [];
  const visit = (node: GraphInputNode) => { if (node.graphPortSlots?.length) owners.push(node); for (const child of (node.children || []) as GraphInputNode[]) visit(child); };
  visit(graph as GraphInputNode);
  for (const owner of owners) {
    const children = (owner.children || []) as GraphInputNode[];
    const byGroup = new Map<string, GraphInputNode[]>();
    for (const child of children) {
      const constraint = child.graphPortConstraint;
      if (!constraint) continue;
      const key = `${constraint.side}:${constraint.reorderGroup || "default"}`;
      byGroup.set(key, [...(byGroup.get(key) || []), child]);
    }
    const ownerGroups = [...byGroup.entries()].map(([key, members]) => {
      const side = key.split(":")[0];
      const slots = (owner.graphPortSlots || []).filter(slot => slot.side === side);
      return { ownerId: owner.id || "", children: members, slots };
    }).filter(group => group.children.length === group.slots.length && group.children.length > 0);
    if (ownerGroups.length) groups.push(ownerGroups);
  }
  let states: Array<Map<string, { slotId: string; x: number; y: number }>> = [new Map()];
  let complete = true;
  const reasons: string[] = [];
  for (const ownerGroups of groups) for (const group of ownerGroups) {
    const assignmentLimit = Math.min(limit, 24);
    const permutationResult = permutations(group.slots, assignmentLimit);
    if (!permutationResult.complete) {
      complete = false;
      reasons.push(`Port slot permutations for ${group.ownerId} were truncated at ${assignmentLimit}`);
    }
    const assignments = permutationResult.values;
    const next: typeof states = [];
    for (const state of states) for (const slots of assignments) {
      const updated = new Map(state);
      group.children.forEach((child, index) => {
        // A port's cross-axis position belongs to that fixed-size port. Reordering
        // exchanges only its rank along the owner side; it must not exchange the
        // x alignment of differently sized ports on a vertical side (or y on a
        // horizontal side).
        const verticalSide = group.slots[index]?.side === "left" || group.slots[index]?.side === "right";
        updated.set(child.id || "", { slotId: slots[index].id,
          x: verticalSide ? (child.x || 0) : slots[index].x,
          y: verticalSide ? slots[index].y : (child.y || 0) });
      });
      next.push(updated);
      if (next.length >= limit) { complete = false; break; }
    }
    if (next.length >= limit && states.length * assignments.length > limit) reasons.push(`Combined Port assignments were truncated at ${limit}`);
    states = next.slice(0, limit);
  }
  return { values: states.length ? states : [new Map()], complete, reasons };
}

function applyPortAssignments(graph: ElkNode, assignments: Map<string, { slotId: string; x: number; y: number }>): void {
  const visit = (node: GraphInputNode) => {
    const assignment = node.id ? assignments.get(node.id) : undefined;
    if (assignment && node.graphPortConstraint) {
      node.x = assignment.x; node.y = assignment.y; node.graphPortConstraint.slotId = assignment.slotId;
    }
    for (const child of (node.children || []) as GraphInputNode[]) visit(child);
  };
  visit(graph as GraphInputNode);
}

type PeerPlacementPolicy = "directional" | "top" | "bottom";
function placePeers(graph: ElkNode, frame: GraphInputNode, nodesBefore: Map<string, NodeRef>, policy: PeerPlacementPolicy): void {
  const peers = (graph.children || []).filter(node => node.id?.startsWith("peer-environment:")
    || node.id?.startsWith("peer-external-environment:")) as GraphInputNode[];
  const intents = new Map<string, { side: "left" | "right"; anchors: number[] }>();
  for (const { edge } of edgesOf(graph)) {
    const source = edge.sources?.[0] ? nodesBefore.get(edge.sources[0]) : undefined;
    const target = edge.targets?.[0] ? nodesBefore.get(edge.targets[0]) : undefined;
    const sourcePeer = ancestorId(source, "peer-", nodesBefore);
    const targetPeer = ancestorId(target, "peer-", nodesBefore);
    const peerId = sourcePeer || targetPeer;
    const internal = sourcePeer ? target : targetPeer ? source : undefined;
    const peerSide = sourcePeer ? "left" : "right";
    if (!peerId || !internal || !isDescendant(internal, nodesBefore.get("environment-frame")!, nodesBefore)) continue;
    const anchor = center(internal.rect).y;
    const previous = intents.get(peerId) || { side: peerSide, anchors: [] };
    previous.anchors.push(anchor);
    intents.set(peerId, previous);
  }
  const frameY = frame.y || 0;
  const left = peers.filter(peer => (intents.get(peer.id || "")?.side || "right") === "left")
    .sort((a, b) => (average(intents.get(a.id || "")?.anchors || []) || frameY) - (average(intents.get(b.id || "")?.anchors || []) || frameY));
  const right = peers.filter(peer => !left.includes(peer))
    .sort((a, b) => (average(intents.get(a.id || "")?.anchors || []) || frameY) - (average(intents.get(b.id || "")?.anchors || []) || frameY));
  if (policy !== "directional") {
    const ordered = [...peers].sort((a, b) => {
      const aAnchor = average(intents.get(a.id || "")?.anchors || []);
      const bAnchor = average(intents.get(b.id || "")?.anchors || []);
      return aAnchor - bAnchor || (a.id || "").localeCompare(b.id || "");
    });
    frame.x = 0;
    if (policy === "top") {
      frame.y = Math.max(0, ...ordered.map(peer => peer.height || 0)) + PEER_GAP;
      let cursor = 0;
      for (const peer of ordered) { peer.x = cursor; peer.y = 0; cursor += (peer.width || 0) + PEER_GAP; }
    } else {
      frame.y = 0;
      let cursor = 0;
      for (const peer of ordered) { peer.x = cursor; peer.y = (frame.height || 0) + PEER_GAP; cursor += (peer.width || 0) + PEER_GAP; }
    }
    return;
  }
  frame.x = Math.max(0, ...left.map(peer => peer.width || 0)) + PEER_GAP;
  frame.y = Math.max(0, frame.y || 0);
  const placedFrameX = frame.x;
  const positionGroup = (group: GraphInputNode[], side: "left" | "right") => {
    let cursor = frameY;
    for (const peer of group) {
      const anchors = intents.get(peer.id || "")?.anchors || [];
      const preferred = anchors.length ? average(anchors) : cursor + (peer.height || 0) / 2;
      peer.x = side === "left" ? Math.max(0, ...left.map(item => item.width || 0)) - (peer.width || 0)
        : placedFrameX + (frame.width || 0) + PEER_GAP;
      peer.y = Math.max(cursor, preferred - (peer.height || 0) / 2);
      cursor = peer.y + (peer.height || 0) + PEER_GAP;
    }
  };
  positionGroup(left, "left"); positionGroup(right, "right");
}

function average(values: number[]): number { return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0; }

function endpointTerminals(node: NodeRef, toward: Point, nodes: Map<string, NodeRef>): Terminal[] {
  const constraint = node.node.graphPortConstraint;
  const rect = node.rect;
  if (node.node.id?.startsWith("interface-junction:")) return [{ point: center(rect), outside: center(rect), node }];
  const sides: GraphPortSide[] = constraint ? [constraint.side] : ["left", "right", "top", "bottom"];
  const terminals = sides.map(side => {
    const point = side === "left" ? { x: rect.x, y: rect.y + rect.height / 2 }
      : side === "right" ? { x: rect.x + rect.width, y: rect.y + rect.height / 2 }
        : side === "top" ? { x: rect.x + rect.width / 2, y: rect.y }
          : { x: rect.x + rect.width / 2, y: rect.y + rect.height };
    const parent = node.parent?.id ? nodes.get(node.parent.id) : undefined;
    const hasOwner = Boolean(constraint && parent && /^(domain:|peer-environment:|peer-external-environment:)/.test(parent.node.id || ""));
    const outside = hasOwner ? side === "left" ? { x: parent!.rect.x - CLEARANCE, y: point.y }
      : side === "right" ? { x: parent!.rect.x + parent!.rect.width + CLEARANCE, y: point.y }
        : side === "top" ? { x: point.x, y: parent!.rect.y - CLEARANCE }
          : { x: point.x, y: parent!.rect.y + parent!.rect.height + CLEARANCE } : point;
    return { point, outside, owner: hasOwner ? parent!.rect : undefined, side, node };
  });
  const score = (item: Terminal) => Math.abs(item.point.x - toward.x) + Math.abs(item.point.y - toward.y);
  return terminals.sort((a, b) => score(a) - score(b));
}

function expanded(rect: Rect): Rect { return { x: rect.x - CLEARANCE, y: rect.y - CLEARANCE, width: rect.width + CLEARANCE * 2, height: rect.height + CLEARANCE * 2 }; }
function clearSegment(a: Point, b: Point, obstacles: Rect[]): boolean {
  if (Math.abs(a.y - b.y) < EPSILON) return obstacles.every(rect => a.y <= rect.y || a.y >= rect.y + rect.height
    || Math.max(Math.min(a.x, b.x), rect.x) >= Math.min(Math.max(a.x, b.x), rect.x + rect.width));
  if (Math.abs(a.x - b.x) < EPSILON) return obstacles.every(rect => a.x <= rect.x || a.x >= rect.x + rect.width
    || Math.max(Math.min(a.y, b.y), rect.y) >= Math.min(Math.max(a.y, b.y), rect.y + rect.height));
  return false;
}
function crossing(a: Point, b: Point, c: Point, d: Point): boolean {
  const h1 = Math.abs(a.y - b.y) < EPSILON, v1 = Math.abs(a.x - b.x) < EPSILON;
  const h2 = Math.abs(c.y - d.y) < EPSILON, v2 = Math.abs(c.x - d.x) < EPSILON;
  if (h1 && v2) {
    const x = c.x, y = a.y;
    return x > Math.min(a.x, b.x) + EPSILON && x < Math.max(a.x, b.x) - EPSILON
      && y > Math.min(c.y, d.y) + EPSILON && y < Math.max(c.y, d.y) - EPSILON;
  }
  if (v1 && h2) return crossing(c, d, a, b);
  if (h1 && h2 && Math.abs(a.y - c.y) < EPSILON) return Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x))
    - Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x)) > EPSILON;
  if (v1 && v2 && Math.abs(a.x - c.x) < EPSILON) return Math.min(Math.max(a.y, b.y), Math.max(c.y, d.y))
    - Math.max(Math.min(a.y, b.y), Math.min(c.y, d.y)) > EPSILON;
  return false;
}
function crossingCost(a: Point, b: Point, routes: Point[][]): number {
  let count = 0;
  for (const route of routes) for (let index = 1; index < route.length; index += 1) if (crossing(a, b, route[index - 1], route[index])) count += 1;
  return count;
}

function costLess(a: RouteCost, b: RouteCost): boolean { return a.crossings < b.crossings || (a.crossings === b.crossings
  && (a.bends < b.bends || (a.bends === b.bends && a.length < b.length - EPSILON))); }
function stateKey(index: number, direction: number): string { return `${index}:${direction}`; }
function routeLength(points: Point[]): number {
  return points.slice(1).reduce((sum, point, index) => sum + Math.abs(point.x - points[index].x) + Math.abs(point.y - points[index].y), 0);
}

function routeGrid(start: Point, end: Point, obstaclesRaw: Rect[], bounds: Rect, accepted: Point[][], counters: SearchCounters): { points: Point[]; cost: RouteCost } | undefined {
  const obstacles = obstaclesRaw.map(expanded);
  const withinBounds = (point: Point) => point.x >= bounds.x - EPSILON && point.x <= bounds.x + bounds.width + EPSILON
    && point.y >= bounds.y - EPSILON && point.y <= bounds.y + bounds.height + EPSILON;
  const alignedRoutes = Math.abs(start.x - end.x) < EPSILON || Math.abs(start.y - end.y) < EPSILON
    ? [[start, end]] : [[start, { x: end.x, y: start.y }, end], [start, { x: start.x, y: end.y }, end]];
  const direct = alignedRoutes.filter(route => route.every(withinBounds)
    && route.slice(1).every((point, index) => clearSegment(route[index], point, obstacles)
      && crossingCost(route[index], point, accepted) === 0))
    .sort((a, b) => Math.max(0, a.length - 2) - Math.max(0, b.length - 2)
      || routeLength(a) - routeLength(b))[0];
  if (direct) return { points: simplifyPoints(direct), cost: { crossings: 0, bends: Math.max(0, direct.length - 2), length: routeLength(direct) } };
  const xs = new Set<number>([start.x, end.x, bounds.x, bounds.x + bounds.width]);
  const ys = new Set<number>([start.y, end.y, bounds.y, bounds.y + bounds.height]);
  for (const rect of obstacles) { xs.add(rect.x); xs.add(rect.x + rect.width); ys.add(rect.y); ys.add(rect.y + rect.height); }
  for (const route of accepted) for (const point of route) { xs.add(point.x); ys.add(point.y); }
  const xValues = [...xs].filter(value => value >= bounds.x - EPSILON && value <= bounds.x + bounds.width + EPSILON).sort((a, b) => a - b);
  const yValues = [...ys].filter(value => value >= bounds.y - EPSILON && value <= bounds.y + bounds.height + EPSILON).sort((a, b) => a - b);
  const points: Point[] = [];
  const byKey = new Map<string, number>();
  const keyPoint = (point: Point) => `${point.x},${point.y}`;
  for (const x of xValues) for (const y of yValues) {
    const point = { x, y };
    if (!obstacles.some(rect => inside(point, rect)) || equal(point, start) || equal(point, end)) {
      byKey.set(keyPoint(point), points.length); points.push(point);
    }
  }
  const startIndex = byKey.get(keyPoint(start)), endIndex = byKey.get(keyPoint(end));
  if (startIndex === undefined || endIndex === undefined) return undefined;
  const rows = new Map<number, number[]>(), columns = new Map<number, number[]>();
  points.forEach((point, index) => { rows.set(point.y, [...(rows.get(point.y) || []), index]); columns.set(point.x, [...(columns.get(point.x) || []), index]); });
  const neighbors = new Map<number, Array<{ to: number; dir: number }>>();
  const connect = (a: number, b: number, direction: number) => {
    if (clearSegment(points[a], points[b], obstacles)) {
      neighbors.set(a, [...(neighbors.get(a) || []), { to: b, dir: direction }]);
      neighbors.set(b, [...(neighbors.get(b) || []), { to: a, dir: direction }]);
    }
  };
  for (const row of rows.values()) { row.sort((a, b) => points[a].x - points[b].x); for (let i = 1; i < row.length; i += 1) connect(row[i - 1], row[i], 1); }
  for (const column of columns.values()) { column.sort((a, b) => points[a].y - points[b].y); for (let i = 1; i < column.length; i += 1) connect(column[i - 1], column[i], 2); }

  const costs = new Map<string, RouteCost>();
  const previous = new Map<string, string>();
  const queue: QueueRoute[] = [];
  const startKey = stateKey(startIndex, 0);
  const startCost = { crossings: 0, bends: 0, length: 0 };
  costs.set(startKey, startCost);
  queue.push({ key: startKey, cost: startCost, estimate: { ...startCost, length: Math.abs(start.x - end.x) + Math.abs(start.y - end.y) } });
  const estimateFor = (cost: RouteCost, point: Point): RouteCost => ({ ...cost,
    length: cost.length + Math.abs(end.x - point.x) + Math.abs(end.y - point.y) });
  const insert = (item: QueueRoute) => {
    let low = 0, high = queue.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (costLess(queue[mid].estimate, item.estimate)) low = mid + 1; else high = mid;
    }
    queue.splice(low, 0, item);
  };
  let finalKey: string | undefined;
  while (queue.length && counters.expanded < counters.routeBudget) {
    const current = queue.shift()!;
    const currentCost = costs.get(current.key);
    if (!currentCost || costLess(currentCost, current.cost) || costLess(current.cost, currentCost)) continue;
    counters.expanded += 1;
    const [rawIndex, rawDirection] = current.key.split(":").map(Number);
    if (rawIndex === endIndex) { finalKey = current.key; break; }
    for (const neighbor of neighbors.get(rawIndex) || []) {
      const from = points[rawIndex], to = points[neighbor.to];
      const distance = Math.abs(to.x - from.x) + Math.abs(to.y - from.y);
      const nextCost = { crossings: currentCost.crossings + crossingCost(from, to, accepted),
        bends: currentCost.bends + (rawDirection !== 0 && rawDirection !== neighbor.dir ? 1 : 0), length: currentCost.length + distance };
      const nextKey = stateKey(neighbor.to, neighbor.dir);
      const old = costs.get(nextKey);
      if (old && !costLess(nextCost, old)) continue;
      costs.set(nextKey, nextCost); previous.set(nextKey, current.key);
      insert({ key: nextKey, cost: nextCost, estimate: estimateFor(nextCost, to) });
    }
  }
  if (!finalKey) { if (counters.expanded >= counters.routeBudget) counters.exhausted = true; return undefined; }
  const path: Point[] = [];
  let current: string | undefined = finalKey;
  while (current) {
    const [index] = current.split(":").map(Number); path.push(points[index]); current = previous.get(current);
  }
  path.reverse();
  const simplified = path.filter((point, index) => index === 0 || !equal(point, path[index - 1]));
  return { points: simplified, cost: costs.get(finalKey)! };
}

export function assembleBoundaryRoutePoints(input: {
  sourceInside: boolean;
  sourcePoint: Point;
  sourceOutside: Point;
  targetOutside: Point;
  targetPoint: Point;
  innerRoute: Point[];
  outerRoute: Point[];
  borderPortal: Point;
  outsidePortal: Point;
}): Point[] {
  const { sourceInside, sourcePoint, sourceOutside, targetOutside, targetPoint, innerRoute, outerRoute, borderPortal, outsidePortal } = input;
  return sourceInside
    ? simplifyPoints([sourcePoint, sourceOutside, ...innerRoute.slice(1), borderPortal, outsidePortal, ...outerRoute.slice(1, -1), targetOutside, targetPoint])
    // Keep innerRoute[0]: it is the fixed inside portal. Dropping it can connect
    // the frame border directly to an off-axis next point and create a diagonal.
    : simplifyPoints([sourcePoint, sourceOutside, ...outerRoute.slice(1), outsidePortal, borderPortal, ...innerRoute, targetOutside, targetPoint]);
}

function terminalOptions(nodes: Map<string, NodeRef>, id: string, toward: Point): Terminal[] {
  const node = nodes.get(id);
  if (!node) return [];
  return endpointTerminals(node, toward, nodes);
}

function routeRelationship(
  edgeRef: EdgeRef,
  graph: ElkNode,
  nodes: Map<string, NodeRef>,
  accepted: Point[][],
  counters: SearchCounters,
): Point[] | undefined {
  const edge = edgeRef.edge, sourceId = edge.sources?.[0] || "", targetId = edge.targets?.[0] || "";
  const sourceNode = nodes.get(sourceId), targetNode = nodes.get(targetId);
  const frameNode = nodes.get("environment-frame");
  if (!sourceNode || !targetNode) return undefined;
  const sourceCenter = center(sourceNode.rect), targetCenter = center(targetNode.rect);
  let sources = terminalOptions(nodes, sourceId, targetCenter).slice(0, 4);
  let targets = terminalOptions(nodes, targetId, sourceCenter).slice(0, 4);
  const frame = frameNode?.rect;
  const sourceInside = frameNode ? isDescendant(sourceNode, frameNode, nodes) : false;
  const targetInside = frameNode ? isDescendant(targetNode, frameNode, nodes) : false;
  // An unconstrained peer node has no Port. Its facing boundary is determined
  // by its already-selected frame side; routing to its other three sides adds
  // large duplicate A* searches and can make a valid candidate exhaust budget.
  if (sourceInside !== targetInside) {
    const facingPeerTerminals = (peer: NodeRef, toward: Point): Terminal[] | undefined => {
      if (!peer.node.id?.startsWith("peer-") || peer.node.graphPortConstraint || !frame) return undefined;
      const rect = peer.rect;
      const centerPoint = center(rect);
      let side: GraphPortSide;
      if (rect.x >= frame.x + frame.width - EPSILON) side = "left";
      else if (rect.x + rect.width <= frame.x + EPSILON) side = "right";
      else if (rect.y >= frame.y + frame.height - EPSILON) side = "top";
      else if (rect.y + rect.height <= frame.y + EPSILON) side = "bottom";
      else {
        const distances: Array<[GraphPortSide, number]> = [
          ["left", Math.abs(centerPoint.x - frame.x)], ["right", Math.abs(centerPoint.x - frame.x - frame.width)],
          ["top", Math.abs(centerPoint.y - frame.y)], ["bottom", Math.abs(centerPoint.y - frame.y - frame.height)],
        ];
        const nearest = distances.sort((a, b) => a[1] - b[1])[0][0];
        side = nearest === "left" ? "right" : nearest === "right" ? "left" : nearest === "top" ? "bottom" : "top";
      }
      const isVerticalSide = side === "left" || side === "right";
      const alignedAxis = isVerticalSide ? toward.y : toward.x;
      const laneStart = isVerticalSide ? rect.y : rect.x;
      const laneLength = isVerticalSide ? rect.height : rect.width;
      const fractions = [...new Set([0.14, 0.27, 0.5, 0.73, 0.86,
        Math.max(0, Math.min(1, (alignedAxis - laneStart) / Math.max(1, laneLength)))])];
      return fractions.map(fraction => {
        const point = side === "left" ? { x: rect.x, y: rect.y + rect.height * fraction }
          : side === "right" ? { x: rect.x + rect.width, y: rect.y + rect.height * fraction }
            : side === "top" ? { x: rect.x + rect.width * fraction, y: rect.y }
              : { x: rect.x + rect.width * fraction, y: rect.y + rect.height };
        return { point, outside: point, side, node: peer };
      }).sort((a, b) => Math.abs(a.point.x - toward.x) + Math.abs(a.point.y - toward.y)
        - (Math.abs(b.point.x - toward.x) + Math.abs(b.point.y - toward.y)));
    };
    const sourcePeer = !sourceInside ? facingPeerTerminals(sourceNode, targetCenter) : undefined;
    const targetPeer = !targetInside ? facingPeerTerminals(targetNode, sourceCenter) : undefined;
    if (sourcePeer) sources = sourcePeer;
    if (targetPeer) targets = targetPeer;
  }
  const obstaclesAll = [...nodes.values()].filter(node => node.node.id !== sourceId && node.node.id !== targetId
    && node.node.id !== "environment-frame").map(node => node.rect);
  const routes: Array<{ points: Point[]; cost: RouteCost }> = [];
  const bounds = { x: 0, y: 0, width: graph.width || 1, height: graph.height || 1 };
  for (const source of sources) for (const target of targets) {
    const terminalAlreadyUsed = [source, target].some(terminal => {
      // Fanout branches may share only their explicit Junction terminal. They
      // still need distinct peer boundary lanes; exempting the whole edge lets
      // a branch reuse an ordinary relationship's peer endpoint.
      if (terminal.node.node.id?.startsWith("interface-junction:")) return false;
      return accepted.some(route => equal(route[0], terminal.point) || equal(route.at(-1)!, terminal.point));
    });
    if (terminalAlreadyUsed) continue;
    const sourceLead = source.outside, targetLead = target.outside;
    if (sourceInside === targetInside || !frame) {
      const localObstacles = obstaclesAll.filter(rect => {
        if (!frame) return true;
        const mid = center(rect); return sourceInside ? inside(mid, frame) : !inside(mid, frame);
      });
      if (!sourceInside && frame) localObstacles.push(frame);
      const region = sourceInside && frame
        ? { x: frame.x + FRAME_INSET, y: frame.y + FRAME_INSET, width: Math.max(1, frame.width - FRAME_INSET * 2), height: Math.max(1, frame.height - FRAME_INSET * 2) }
        : bounds;
      const routed = routeGrid(sourceLead, targetLead, localObstacles, region, accepted, counters);
      if (!routed) continue;
      const points = simplifyPoints([source.point, source.outside, ...routed.points.slice(1, -1), target.outside, target.point]);
      routes.push({ points, cost: { ...routed.cost, bends: Math.max(0, points.length - 2) } });
      continue;
    }
    if (!frame) continue;
    const insideTerminal = sourceInside ? source : target;
    const outsideTerminal = sourceInside ? target : source;
    const routeBounds = bounds;
    const portalSide = (outside: NodeRef): GraphPortSide => {
      const centerPoint = center(outside.rect);
      if (outside.rect.x >= frame.x + frame.width - EPSILON) return "right";
      if (outside.rect.x + outside.rect.width <= frame.x + EPSILON) return "left";
      if (outside.rect.y >= frame.y + frame.height - EPSILON) return "bottom";
      if (outside.rect.y + outside.rect.height <= frame.y + EPSILON) return "top";
      const distances: Array<[GraphPortSide, number]> = [
        ["left", Math.abs(centerPoint.x - frame.x)],
        ["right", Math.abs(centerPoint.x - frame.x - frame.width)],
        ["top", Math.abs(centerPoint.y - frame.y)],
        ["bottom", Math.abs(centerPoint.y - frame.y - frame.height)],
      ];
      return distances.sort((a, b) => a[1] - b[1])[0][0];
    };
    const side = portalSide(outsideTerminal.node);
    {
      const laneValues = side === "left" || side === "right"
        ? [insideTerminal.outside.y, outsideTerminal.outside.y, frame.y + frame.height / 2]
        : [insideTerminal.outside.x, outsideTerminal.outside.x, frame.x + frame.width / 2];
      for (const lane of [...new Set(laneValues)]) {
        const laneCoordinate = side === "left" || side === "right"
          ? Math.min(frame.y + frame.height - FRAME_INSET, Math.max(frame.y + FRAME_INSET, lane))
          : Math.min(frame.x + frame.width - FRAME_INSET, Math.max(frame.x + FRAME_INSET, lane));
        const borderPortal = side === "left" ? { x: frame.x, y: laneCoordinate }
          : side === "right" ? { x: frame.x + frame.width, y: laneCoordinate }
            : side === "top" ? { x: laneCoordinate, y: frame.y }
              : { x: laneCoordinate, y: frame.y + frame.height };
        const insidePortal = side === "left" ? { x: frame.x + FRAME_INSET, y: laneCoordinate }
          : side === "right" ? { x: frame.x + frame.width - FRAME_INSET, y: laneCoordinate }
            : side === "top" ? { x: laneCoordinate, y: frame.y + FRAME_INSET }
              : { x: laneCoordinate, y: frame.y + frame.height - FRAME_INSET };
        const outsidePortal = side === "left" ? { x: frame.x - CLEARANCE * 2, y: laneCoordinate }
          : side === "right" ? { x: frame.x + frame.width + CLEARANCE * 2, y: laneCoordinate }
            : side === "top" ? { x: laneCoordinate, y: frame.y - CLEARANCE * 2 }
              : { x: laneCoordinate, y: frame.y + frame.height + CLEARANCE * 2 };
        const innerObstacles = obstaclesAll.filter(rect => inside(center(rect), frame));
        const outerObstacles = obstaclesAll.filter(rect => !inside(center(rect), frame));
        outerObstacles.push(frame);
        const innerBounds = { x: frame.x + FRAME_INSET, y: frame.y + FRAME_INSET,
          width: Math.max(1, frame.width - FRAME_INSET * 2), height: Math.max(1, frame.height - FRAME_INSET * 2) };
        const innerStart = sourceInside ? insideTerminal.outside : insidePortal;
        const innerEnd = sourceInside ? insidePortal : insideTerminal.outside;
        const outerStart = sourceInside ? outsidePortal : outsideTerminal.outside;
        const outerEnd = sourceInside ? outsideTerminal.outside : outsidePortal;
        const innerRoute = routeGrid(innerStart, innerEnd, innerObstacles, innerBounds, accepted, counters);
        const outerRoute = routeGrid(outerStart, outerEnd, outerObstacles, routeBounds, accepted, counters);
        if (!innerRoute || !outerRoute) continue;
        const points = assembleBoundaryRoutePoints({ sourceInside, sourcePoint: source.point, sourceOutside: source.outside,
          targetOutside: target.outside, targetPoint: target.point, innerRoute: innerRoute.points, outerRoute: outerRoute.points,
          borderPortal, outsidePortal });
        const cost = { crossings: innerRoute.cost.crossings + outerRoute.cost.crossings
            + crossingCost(insidePortal, borderPortal, accepted) + crossingCost(borderPortal, outsidePortal, accepted),
          bends: Math.max(0, points.length - 2), length: innerRoute.cost.length + outerRoute.cost.length + CLEARANCE * 2 + FRAME_INSET };
        routes.push({ points, cost });
      }
    }
  }
  routes.sort((a, b) => compareRouteCost(a.cost, b.cost));
  return routes[0]?.points;
}

function simplifyPoints(points: Point[]): Point[] {
  const result: Point[] = [];
  for (const point of points) {
    if (result.length && equal(result.at(-1)!, point)) continue;
    result.push(point);
    while (result.length >= 3) {
      const [a, b, c] = result.slice(-3);
      if ((Math.abs(a.x - b.x) < EPSILON && Math.abs(b.x - c.x) < EPSILON)
        || (Math.abs(a.y - b.y) < EPSILON && Math.abs(b.y - c.y) < EPSILON)) result.splice(result.length - 2, 1);
      else break;
    }
  }
  return result;
}
function compareRouteCost(a: RouteCost, b: RouteCost): number { return a.crossings - b.crossings || a.bends - b.bends || a.length - b.length; }

function placeJunctions(graph: ElkNode, frame: GraphInputNode, nodes: Map<string, NodeRef>, escapeMultiplier: number): void {
  const insets = environmentFrameInsets(frame);
  for (const { edge } of edgesOf(graph).filter(ref => ref.edge.id?.startsWith("interface-fanout-trunk:"))) {
    const source = nodes.get(edge.sources?.[0] || ""), junction = nodes.get(edge.targets?.[0] || "");
    if (!source || !junction) continue;
    const branches = edgesOf(graph).filter(ref => ref.edge.sources?.[0] === junction.node.id);
    const targets = branches.map(ref => nodes.get(ref.edge.targets?.[0] || "")).filter((node): node is NodeRef => Boolean(node));
    if (!targets.length) continue;
    const sourceCenter = center(source.rect);
    const sourceConstraint = source.node.graphPortConstraint;
    const owner = source.parent?.id ? nodes.get(source.parent.id) : undefined;
    const escape = CLEARANCE * escapeMultiplier;
    const side = sourceConstraint?.side || "right";
    const x = side === "right" ? (owner ? owner.rect.x + owner.rect.width + escape : source.rect.x + source.rect.width + escape)
      : side === "left" ? (owner ? owner.rect.x - escape : source.rect.x - escape)
        : sourceCenter.x;
    const y = side === "bottom" ? (owner ? owner.rect.y + owner.rect.height + escape : source.rect.y + source.rect.height + escape)
      : side === "top" ? (owner ? owner.rect.y - escape : source.rect.y - escape)
        : sourceCenter.y;
    const parentFrame = junction.parent?.id === frame.id;
    const origin = parentFrame ? { x: frame.x || 0, y: frame.y || 0 } : { x: 0, y: 0 };
    junction.node.x = Math.max(insets.left, Math.min((frame.width || 1) - (junction.node.width || 0) - insets.right, x - origin.x - (junction.node.width || 0) / 2));
    junction.node.y = Math.max(insets.top, Math.min((frame.height || 1) - (junction.node.height || 0) - insets.bottom, y - origin.y - (junction.node.height || 0) / 2));
  }
}

function setEdgeRoute(ref: EdgeRef, points: Point[]): void {
  const local = points.map(point => ({ x: point.x - ref.origin.x, y: point.y - ref.origin.y }));
  ref.edge.sections = [{ id: `${ref.edge.id || "relationship"}:route`, startPoint: local[0], bendPoints: local.slice(1, -1), endPoint: local.at(-1)! }];
}

function routeAll(graph: ElkNode, counters: SearchCounters, schedule: number): void {
  const nodes = childrenOf(graph), refs = edgesOf(graph);
  for (const ref of refs) ref.edge.sections = [];
  const trunkSources = new Set(refs.filter(ref => ref.edge.id?.startsWith("interface-fanout-trunk:"))
    .map(ref => ref.edge.sources?.[0]).filter((id): id is string => Boolean(id)));
  const isTreeEdge = (ref: EdgeRef) => ref.edge.id?.startsWith("interface-fanout-trunk:")
    || ref.edge.sources?.[0]?.startsWith("interface-junction:")
    || ref.edge.targets?.[0]?.startsWith("interface-junction:")
    || trunkSources.has(ref.edge.sources?.[0] || "");
  const tree = refs.filter(isTreeEdge), ordinary = refs.filter(ref => !isTreeEdge(ref));
  const distance = (ref: EdgeRef) => {
    const source = ref.edge.sources?.[0] ? nodes.get(ref.edge.sources[0]) : undefined;
    const target = ref.edge.targets?.[0] ? nodes.get(ref.edge.targets[0]) : undefined;
    return source && target ? Math.hypot(center(source.rect).x - center(target.rect).x, center(source.rect).y - center(target.rect).y) : 0;
  };
  const trunk = tree.filter(ref => ref.edge.id?.startsWith("interface-fanout-trunk:"));
  const branches = tree.filter(ref => !trunk.includes(ref));
  const ordered = schedule === 0 ? [...tree, ...ordinary]
    : schedule === 1 ? [...ordinary, ...tree]
      : schedule === 2 ? [...refs].sort((a, b) => distance(b) - distance(a) || (a.edge.id || "").localeCompare(b.edge.id || ""))
        : schedule === 3 ? [...trunk, ...branches.reverse(), ...ordinary]
          : [...ordinary.reverse(), ...trunk, ...branches];
  const accepted: Point[][] = [];
  for (const ref of ordered) {
    const route = routeRelationship(ref, graph, nodes, accepted, counters);
    if (!route || route.length < 2) continue;
    setEdgeRoute(ref, route); accepted.push(route);
  }
}

function routeMetrics(graph: ElkNode): { bends: number; length: number } {
  let bends = 0, length = 0;
  for (const { edge } of edgesOf(graph)) for (const section of edge.sections || []) {
    const points = [section.startPoint, ...(section.bendPoints || []), section.endPoint];
    bends += Math.max(0, points.length - 2);
    for (let index = 1; index < points.length; index += 1) length += Math.abs(points[index].x - points[index - 1].x) + Math.abs(points[index].y - points[index - 1].y);
  }
  return { bends, length };
}
function objective(graph: ElkNode, request: GraphLayoutRequest): GraphOptimizationReport["objective"] {
  const width = Math.max(1, graph.width || 1), height = Math.max(1, graph.height || 1);
  const targetAspect = request.viewport.width / Math.max(1, request.viewport.height);
  const aspectRatioError = Math.abs(Math.log((width / height) / Math.max(0.001, targetAspect)));
  const metrics = routeMetrics(graph);
  let nodeArea = 0;
  for (const item of childrenOf(graph).values()) nodeArea += item.rect.width * item.rect.height;
  return { crossings: countEnvironmentCrossings(graph), aspectRatioError, bends: metrics.bends, routeLength: metrics.length,
    blankArea: Math.max(0, width * height - nodeArea) };
}
export function compareEnvironmentObjectives(a: GraphOptimizationReport["objective"], b: GraphOptimizationReport["objective"]): number {
  return a.crossings - b.crossings || a.aspectRatioError - b.aspectRatioError || a.bends - b.bends
    || a.routeLength - b.routeLength || a.blankArea - b.blankArea;
}

function candidates(request: GraphLayoutRequest, limit: number): CandidateResult {
  const source = structuredClone(request.candidates[0]);
  const applyMeasured = (graph: ElkNode) => {
    const visit = (node: ElkNode) => {
      if (node.id && request.measuredNodeSizes?.[node.id]) {
        node.width = request.measuredNodeSizes[node.id].width; node.height = request.measuredNodeSizes[node.id].height;
      }
      for (const child of node.children || []) visit(child);
    }
    visit(graph);
  };
  applyMeasured(source);
  const frame = source.children?.find(node => node.id === "environment-frame") as GraphInputNode | undefined;
  if (!frame) return { values: [], complete: false, reasons: ["fixed Environment frame is missing"], placementCount: 0, portStateCount: 0 };
  frame.width ||= request.viewport.width; frame.height ||= request.viewport.height;
  const domains = (frame.children || []).filter(node => node.id?.startsWith("domain:")) as GraphInputNode[];
  const placements = domainPlacements(frame, domains);
  const portStates = portAssignmentStates(source, Math.max(1, Math.min(48, limit)));
  const peerPolicies: PeerPlacementPolicy[] = ["directional", "top", "bottom"];
  const output: ElkNode[] = [];
  const reasons = [...placements.reasons, ...portStates.reasons,
    "peer placement uses directional/top/bottom templates rather than enumerating all coordinates",
    "fanout junction placement samples fixed owner-exit offsets rather than enumerating all coordinates"];
  let complete = placements.complete && portStates.complete;
  const routeRegeneratedDiagnostics = new Set(["missing-route", "port-endpoint", "owner-exit", "owner-entry",
    "non-orthogonal", "environment-boundary", "obstacle-hit"]);
  const explicitCandidates = request.candidates.map(candidate => {
    const graph = structuredClone(candidate);
    applyMeasured(graph);
    return graph;
  }).filter(graph => [...childrenOf(graph).values()].every(item => Number.isFinite(item.node.x) && Number.isFinite(item.node.y))
    && validateEnvironmentLayout(request, graph).every(item => routeRegeneratedDiagnostics.has(item.code)));
  for (const graph of explicitCandidates) {
    if (output.length >= limit) {
      complete = false;
      reasons.push(`Explicit positioned input candidates were truncated at ${limit}`);
      break;
    }
    // Every fully positioned caller candidate is a legal state. Keep its
    // Domain, Port, peer and junction decisions intact before normalization.
    output.push(graph);
  }
  const combinations = portStates.values.length * placements.values.length * peerPolicies.length;
  // Stratify the finite budget: offer one placement for every Port ordering
  // before spending the budget on placement/policy variants of the first few
  // orderings. The old nested order silently removed most Port permutations.
  const junctionOffsets = [2, 4, 6];
  const variants: Array<{ placement: PlacementResult["values"][number]; policy: PeerPlacementPolicy; junctionOffset: number }> = [];
  for (const placement of placements.values) for (const junctionOffset of junctionOffsets) {
    variants.push({ placement, policy: "directional", junctionOffset });
  }
  for (const policy of peerPolicies.slice(1)) for (const placement of placements.values) for (const junctionOffset of junctionOffsets) {
    variants.push({ placement, policy, junctionOffset });
  }
  // Round-robin the ordering dimension so each declared slot sequence gets
  // considered before combinations of less important geometric templates.
  for (let variantIndex = 0; variantIndex < variants.length; variantIndex += 1) {
    const { placement, policy, junctionOffset } = variants[variantIndex];
    for (let portIndex = 0; portIndex < portStates.values.length; portIndex += 1) {
    if (output.length >= limit) {
      complete = false;
      reasons.push(`Joint layout candidate generation was truncated at ${limit}`);
      return { values: output, complete: false, reasons: [...new Set(reasons)], placementCount: placements.values.length, portStateCount: portStates.values.length };
    }
    const portState = portStates.values[portIndex];
    const graph = structuredClone(source);
    const candidateFrame = graph.children!.find(node => node.id === "environment-frame") as GraphInputNode;
    const byId = new Map((candidateFrame.children || []).map(node => [node.id || "", node as GraphInputNode]));
    for (const point of placement) { const node = byId.get(point.id); if (node) { node.x = point.x; node.y = point.y; } }
    applyPortAssignments(graph, portState);
    let nodes = childrenOf(graph);
    // Establish the frame origin/peer sides first, then position shared junctions
    // from their fixed source Ports. Peer lane anchors must see those final
    // junction coordinates; anchoring peers before this step routes fanout
    // branches from stale (often zero) junction positions.
    placePeers(graph, candidateFrame, nodes, policy);
    nodes = childrenOf(graph);
    placeJunctions(graph, candidateFrame, nodes, junctionOffset);
    nodes = childrenOf(graph);
    placePeers(graph, candidateFrame, nodes, policy);
    output.push(graph);
    }
  }
  if (output.length < combinations) {
    complete = false;
    reasons.push(`Joint layout candidate generation emitted ${output.length} of ${combinations} combinations`);
  }
  return { values: output, complete, reasons: [...new Set(reasons)], placementCount: placements.values.length, portStateCount: portStates.values.length };
}

function setRootBounds(graph: ElkNode): void {
  let right = 1, bottom = 1;
  const visit = (node: ElkNode, x: number, y: number) => {
    const nx = x + (node.x || 0), ny = y + (node.y || 0);
    right = Math.max(right, nx + (node.width || 0)); bottom = Math.max(bottom, ny + (node.height || 0));
    for (const child of node.children || []) visit(child, nx, ny);
  };
  for (const child of graph.children || []) visit(child, 0, 0);
  graph.width = right + PEER_GAP; graph.height = bottom + PEER_GAP;
}

export function solveEnvironmentLayout(request: GraphLayoutRequest, cacheKey: string): GraphLayoutResult {
  const stateBudget = Number.isFinite(request.options?.environmentStateBudget)
    ? Math.max(1, Math.floor(request.options!.environmentStateBudget as number)) : 128;
  const routeBudget = Number.isFinite(request.options?.environmentRouteSearchBudget)
    ? Math.max(1, Math.floor(request.options!.environmentRouteSearchBudget as number)) : 10_000_000;
  const candidateSet = candidates(request, stateBudget);
  const candidatesToTry = candidateSet.values;
  const counters: SearchCounters = { expanded: 0, routeBudget, exhausted: false };
  let best: { graph: ElkNode; objective: GraphOptimizationReport["objective"]; diagnostics: GraphLayoutDiagnostic[] } | undefined;
  let lastAttemptedGraph: ElkNode | undefined;
  let exploredStates = 0;
  const schedules = 5;
  // ELK/caller candidates are also potential verified incumbents. Keep a full
  // routed candidate when it already satisfies the independent hard contract;
  // the optimizer may improve it, but must not erase a known-good baseline
  // before discovering a replacement.
  for (const source of request.candidates) {
    const incumbent = structuredClone(source);
    const visit = (node: ElkNode) => {
      if (node.id && request.measuredNodeSizes?.[node.id]) {
        node.width = request.measuredNodeSizes[node.id].width;
        node.height = request.measuredNodeSizes[node.id].height;
      }
      for (const child of node.children || []) visit(child);
    };
    visit(incumbent);
    const diagnostics = validateEnvironmentLayout(request, incumbent);
    if (diagnostics.length) continue;
    const score = objective(incumbent, request);
    if (!best || compareEnvironmentObjectives(score, best.objective) < 0) best = { graph: incumbent, objective: score, diagnostics };
  }
  for (const seed of candidatesToTry) {
    if (exploredStates >= stateBudget || counters.expanded >= routeBudget) break;
    exploredStates += 1;
    for (let schedule = 0; schedule < schedules; schedule += 1) {
      if (counters.expanded >= routeBudget) break;
      const graph = structuredClone(seed);
      setRootBounds(graph);
      routeAll(graph, counters, schedule);
      lastAttemptedGraph = graph;
      const diagnostics = validateEnvironmentLayout(request, graph);
      if (diagnostics.length) continue;
      const score = objective(graph, request);
      if (!best || compareEnvironmentObjectives(score, best.objective) < 0) best = { graph, objective: score, diagnostics };
    }
  }
  const totalStates = candidatesToTry.length;
  // Routes within each schedule are constructed greedily against already accepted
  // relationships. Comparing these schedules is useful, but it does not exhaust
  // the joint route-combination space. Candidate coordinates are heuristic too.
  const routeCombinationComplete = false;
  const allGeneratedStatesVisited = exploredStates >= totalStates && !counters.exhausted;
  const exact = candidateSet.complete && allGeneratedStatesVisited && routeCombinationComplete;
  const termination = counters.exhausted ? "route-budget-exhausted"
    : !candidateSet.complete || !allGeneratedStatesVisited || !routeCombinationComplete ? "budget-exhausted"
      : best?.objective.crossings === 0 ? "zero-crossing" : "state-space-exhausted";
  if (!best) {
    const diagnostics = lastAttemptedGraph
      ? validateEnvironmentLayout(request, lastAttemptedGraph)
      : candidatesToTry.length
        ? validateEnvironmentLayout(request, candidatesToTry[0])
        : [{ code: "placement-infeasible", message: "No fixed-size Domain placement fits inside the fixed Environment frame.", edgeIds: [], nodeIds: [] }];
    const edgeIds = [...new Set(diagnostics.flatMap(item => item.edgeIds))];
    return { status: "infeasible", cacheKey, diagnostics, conflicts: edgeIds, searchComplete: exact,
      search: { crossingLowerBound: 0, crossingGap: null, candidateGenerationComplete: candidateSet.complete,
        candidateGenerationReasons: candidateSet.reasons, routeOrderSchedules: schedules, routeCombinationComplete,
        exploredStates, stateBudget, routeSearchExpansions: counters.expanded,
        routeSearchBudget: routeBudget, exact, crossingsProvenOptimal: false, termination } };
  }
  const report: GraphOptimizationReport = { objective: best.objective, crossingLowerBound: 0,
    crossingGap: best.objective.crossings, candidateGenerationComplete: candidateSet.complete,
    candidateGenerationReasons: candidateSet.reasons, routeOrderSchedules: schedules, routeCombinationComplete,
    exploredStates, stateBudget, routeSearchExpansions: counters.expanded,
    routeSearchBudget: routeBudget, exact, crossingsProvenOptimal: best.objective.crossings === 0, termination };
  return { status: "success", graph: best.graph, cacheKey, diagnostics: [], errors: [], optimization: report };
}
