import denseBackend from "../../Test/fixtures/moducut-windows-backend.json";
import capturedBackend from "../../Test/fixtures/superwork-backend-019.json";
import fixture from "../../Test/fixtures/project-graph-019.json";
import moducutFixture from "../../Test/fixtures/moducut-backend-route-failure.json";
import cursorBridgeGroupBoundary from "../../Test/fixtures/cursor-bridge-group-boundary.json";
import { measureFreePortNodeSize, type FreePortGraph } from "@021/frontend-engine-ui/algorithms";
import { buildAlgorithmBExamples, algorithmBExampleSearch } from "./algorithmBExamples.shared.mjs";

type AlgorithmBExample = { id: string; label: string; graph: FreePortGraph };

const displayWords: Record<string, string> = {
  ProjectData: "项目数据", ProjectValidation: "项目校验", Workspace: "工作区", Identity: "身份服务",
  Catalog: "素材目录", Activity: "动态服务", Backend: "后端", Frontend: "前端",
  "Project Agent": "项目代理", "Test Index": "测试索引", "Test Runner": "测试运行器",
  "GitHub history": "GitHub 历史版本", "Project Data": "项目数据", "Notification service": "通知服务",
  "Mail provider": "邮件服务", "Workspace API": "工作区 API", "Node size": "节点尺寸",
  "Project workbench": "项目工作台", "Event distribution": "事件分发", "Data pipeline": "数据流水线",
  "Release automation": "发布自动化", "Checkout flow": "结账流程", "Cursor Bridge": "Cursor 桥接",
  "Windows Backend": "Windows 后端", "Linux Frontend": "Linux 前端", "Project Validation": "项目校验",
  "Media Library": "素材库", "Timeline Engine": "时间线引擎", "Playback Session": "播放会话", "Application Logging": "应用日志", "External Agent": "外部代理",
};

function chineseText(value: string) {
  let result = displayWords[value] ?? value;
  for (const [english, chinese] of Object.entries(displayWords)) {
    if (english === value) continue;
    result = result.replaceAll(english, chinese);
  }
  result = result.replace(/\bEnvironment\b/g, "环境").replace(/\bInterface\b/g, "接口").replace(/\bPort\b/g, "端口").replace(/\bDomain\b/g, "领域").replace(/\bNodes?\b/g, "节点").replace(/\bRelations?\b/g, "关系").replace(/\bRandom sample\b/gi, "随机样本");
  return result.replace(/(\d+) 节点\b/g, "$1 个节点").replace(/(\d+) 关系\b/g, "$1 条关系");
}

function chineseGraph(graph: FreePortGraph): FreePortGraph {
  return {
    ...graph,
    nodes: graph.nodes.map(node => ({ ...node, label: node.label ? chineseText(node.label) : node.label, groups: node.groups.map(group => ({
      ...group,
      portLabels: group.portLabels ? Object.fromEntries(Object.entries(group.portLabels).map(([id, label]) => [id, chineseText(label)])) : group.portLabels,
    })) })),
    edges: graph.edges.map(edge => ({ ...edge, ...(edge.label ? { label: chineseText(edge.label) } : {}) })),
    containerGroups: graph.containerGroups?.map(group => ({ ...group, label: chineseText(group.label) })),
  };
}

export const algorithmBExamples = [
  ...buildAlgorithmBExamples(fixture, measureFreePortNodeSize, moducutFixture, capturedBackend, denseBackend),
  { id: "cursor-bridge-group-boundary", label: "Cursor 桥接 · 分组内部连线边界回归", graph: cursorBridgeGroupBoundary },
].map(example => ({ ...example, label: chineseText(example.label), graph: chineseGraph(example.graph) })) as AlgorithmBExample[];
export const ALGORITHM_B_EXAMPLE_SEARCH = algorithmBExampleSearch;
