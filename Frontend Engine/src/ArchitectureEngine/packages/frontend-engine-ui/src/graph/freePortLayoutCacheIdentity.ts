import { freePortLayoutSnapshotKey } from "./freePortLayout.ts";
import type { FreePortGraph } from "./freePortCore/freePortTypes.ts";

/** Version of the Node.js Algorithm B implementation used for persisted snapshots. */
export const FREE_PORT_LAYOUT_ENGINE_VERSION = "algorithm-b-node-typescript-v24";

/** Shared identity used by browser requests and backend persisted caches. */
export function freePortLayoutCacheKey(graph: FreePortGraph): string {
  return `${FREE_PORT_LAYOUT_ENGINE_VERSION}:${freePortLayoutSnapshotKey(graph)}`;
}
