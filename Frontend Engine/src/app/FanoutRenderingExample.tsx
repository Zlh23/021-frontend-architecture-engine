import { FreePortGraphCanvas } from "@021/frontend-engine-ui/free-port-graph-canvas";
import { freePortLayoutSnapshotKey, type FreePortGraph, type FreePortLayout, type FreePortLayoutResult } from "@021/frontend-engine-ui/algorithms";
import styles from "./fanoutRendering.module.css";

const graph: FreePortGraph = {
  nodes: [
    { id: "publisher", label: "事件发布者", color: "#8dd3c7", width: 180, height: 86, groups: [{ id: "publisher:out", portIds: ["events:out"], portLabels: { "events:out": "事件" }, order: "fixed", direction: "output" }] },
    { id: "email", label: "邮件处理器", color: "#fb8072", width: 190, height: 76, groups: [{ id: "email:in", portIds: ["email:in"], order: "fixed", direction: "input" }] },
    { id: "push", label: "推送处理器", color: "#80b1d3", width: 190, height: 76, groups: [{ id: "push:in", portIds: ["push:in"], order: "fixed", direction: "input" }] },
    { id: "audit", label: "审计日志", color: "#bc80bd", width: 190, height: 76, groups: [{ id: "audit:in", portIds: ["audit:in"], order: "fixed", direction: "input" }] },
  ],
  edges: [{ id: "events", label: "事件分发", sourcePortId: "events:out", targetPortIds: ["email:in", "push:in", "audit:in"] }],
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
      <span className={styles.kicker}>渲染验收 / 多层级关系分叉</span>
      <h2 id="fanout-rendering-title">每个真实分叉点单独标记</h2>
      <p>固定路线树包含两处分叉：事件发布者之后的第一处分叉，以及推送处理器与审计日志共用主干末端的第二处分叉。共享线段加粗并保留发送方颜色；从分叉点到目标节点的颜色逐段渐变。</p>
      <ul><li>第一处分叉：1 个分叉点</li><li>第二处分叉：1 个分叉点</li><li>预期分叉点总数：2</li></ul>
    </div>
    <div className={styles.canvas}><FreePortGraphCanvas graph={graph} layoutSnapshot={snapshot} ariaLabel="多层级分叉渲染验收示例" /></div>
  </section>;
}
