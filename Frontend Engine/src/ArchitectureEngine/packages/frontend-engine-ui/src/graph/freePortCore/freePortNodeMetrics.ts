import { FREE_PORT_NODE_BASE_HEIGHT, FREE_PORT_VERTICAL_PITCH, isFreePortNodeEdgeAnchorGroup } from "./freePortGraph.ts";
import type { FreePortNode } from "./freePortTypes.ts";

/** Shared rendered height contract used by Algorithm B's placement and router. */
export function layoutNodeHeight(node: FreePortNode): number {
  const visiblePortCount = node.groups.filter(group => !isFreePortNodeEdgeAnchorGroup(group)).reduce((sum, group) => sum + group.portIds.length, 0);
  return Math.max(node.height, visiblePortCount ? FREE_PORT_NODE_BASE_HEIGHT + Math.max(0, visiblePortCount - 1) * FREE_PORT_VERTICAL_PITCH : 0);
}
