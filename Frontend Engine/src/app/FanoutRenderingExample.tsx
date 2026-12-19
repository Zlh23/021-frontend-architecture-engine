import { FreePortGraphCanvas, freePortLayoutSnapshotKey, type FreePortGraph, type FreePortLayout, type FreePortLayoutResult } from "@021/frontend-engine-ui";
import styles from "./fanoutRendering.module.css";

const graph: FreePortGraph = {
  nodes: [
    { id: "publisher", label: "Publisher", color: "#8dd3c7", width: 180, height: 86, groups: [{ id: "publisher:out", portIds: ["events:out"], portLabels: { "events:out": "Events" }, order: "fixed", direction: "output" }] },
    { id: "email", label: "Email Worker", color: "#fb8072", width: 190, height: 76, groups: [{ id: "email:in", portIds: ["email:in"], order: "fixed", direction: "input" }] },
    { id: "push", label: "Push Worker", color: "#80b1d3", width: 190, height: 76, groups: [{ id: "push:in", portIds: ["push:in"], order: "fixed", direction: "input" }] },
    { id: "audit", label: "Audit Log", color: "#bc80bd", width: 190, height: 76, groups: [{ id: "audit:in", portIds: ["audit:in"], order: "fixed", direction: "input" }] },
  ],
  edges: [{ id: "events", label: "Events", sourcePortId: "events:out", targetPortIds: ["email:in", "push:in", "audit:in"] }],
};

const route = {
  id: "events",
  points: [{ x: 240, y: 224 }, { x: 360, y: 224 }, { x: 360, y: 78 }, { x: 660, y: 78 }],
  sections: [
    { id: "events:shared-source", role: "trunk" as const, points: [{ x: 240, y: 224 }, { x: 360, y: 224 }] },
    { id: "events:email", role: "branch" as const, targetPortId: "email:in", points: [{ x: 360, y: 224 }, { x: 360, y: 78 }, { x: 660, y: 78 }] },
    { id: "events:push", role: "branch" as const, targetPortId: "push:in", points: [{ x: 360, y: 224 }, { x: 430, y: 224 }, { x: 430, y: 280 }, { x: 520, y: 280 }, { x: 520, y: 214 }, { x: 660, y: 214 }] },
    { id: "events:audit", role: "branch" as const, targetPortId: "audit:in", points: [{ x: 360, y: 224 }, { x: 430, y: 224 }, { x: 430, y: 280 }, { x: 430, y: 350 }, { x: 660, y: 350 }] },
  ],
};

const bounds = {
  publisher: { x: 60, y: 181, width: 180, height: 86 },
  email: { x: 660, y: 40, width: 190, height: 76 },
  push: { x: 660, y: 176, width: 190, height: 76 },
  audit: { x: 660, y: 312, width: 190, height: 76 },
};
const layout = {
  positions: { publisher: { x: 150, y: 224 }, email: { x: 755, y: 78 }, push: { x: 755, y: 214 }, audit: { x: 755, y: 350 } },
  portOrders: { "publisher:out": ["events:out"], "email:in": ["email:in"], "push:in": ["push:in"], "audit:in": ["audit:in"] },
  bounds,
  containerGroupBounds: {},
  graphBounds: { x: 24, y: 22, width: 862, height: 394 },
  ports: { "events:out": { x: 240, y: 224 }, "email:in": { x: 660, y: 78 }, "push:in": { x: 660, y: 214 }, "audit:in": { x: 660, y: 350 } },
  portSides: { "events:out": "east" as const, "email:in": "west" as const, "push:in": "west" as const, "audit:in": "west" as const },
  routes: [route], crossings: 0, improvingNodeSwaps: 0, improvingPortReorders: 0, totalLength: 1286,
} as unknown as FreePortLayout;
const result: FreePortLayoutResult = { initial: layout, optimized: layout };
const snapshot = { key: freePortLayoutSnapshotKey(graph), result };

export function FanoutRenderingExample() {
  return <section className={styles.sample} aria-labelledby="fanout-rendering-title">
    <div className={styles.copy}>
      <span className={styles.kicker}>RENDERING ACCEPTANCE / MULTI-LEVEL FAN-OUT</span>
      <h2 id="fanout-rendering-title">每个真实分叉点独立标记</h2>
      <p>固定路线树包含两处分叉：Publisher 之后的第一处分叉，以及 Push / Audit 共用主干末端的第二处分叉。共享线段加粗并保留发送方颜色；颜色只从各自分叉点开始渐变到目标 Node。</p>
      <ul><li>第一处分叉：1 个 junction</li><li>第二处分叉：1 个 junction</li><li>预期 junction 总数：2</li></ul>
    </div>
    <div className={styles.canvas}><FreePortGraphCanvas graph={graph} layoutSnapshot={snapshot} ariaLabel="Multi-level fan-out rendering acceptance sample" /></div>
  </section>;
}
