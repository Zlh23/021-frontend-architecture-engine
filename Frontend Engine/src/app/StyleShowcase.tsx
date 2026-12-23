"use client";

import { useMemo, useState } from "react";
import { ActionButton, DetailPanel, Disclosure, SelectableCard, SelectMenu, Tabs, WorkspaceLayoutProvider, WorkspaceLayoutTree, type SelectMenuOption, type WorkspaceSplitDefinition } from "@021/frontend-engine-ui";
import { WorkspaceLayoutExample } from "./WorkspaceLayoutExample";
import { GraphExamples } from "./GraphExamples";
import { ScrollContentExample } from "./ScrollContentExample";
import styles from "./styleShowcase.module.css";

const options: SelectMenuOption[] = [
  { value: "overview", label: "项目概览", description: "查看项目的主要信息" },
  { value: "components", label: "组件目录", description: "浏览项目中的可复用组件" },
  { value: "activity", label: "活动记录", description: "查看最近的项目变更" },
];

const tokens: Record<string, string> = {
  "--ui-canvas": "#f3f1ec", "--ui-surface": "#fbfaf7", "--ui-surface-raised": "#fffefa", "--ui-surface-recessed": "#eeece6",
  "--ui-text": "#292a27", "--ui-text-muted": "#696b65", "--ui-border": "#dedbd3", "--ui-border-strong": "#c9c6be",
  "--ui-accent": "#a85f45", "--ui-accent-subtle": "#f3e9e3", "--ui-success": "#557c63", "--ui-warning": "#a77335", "--ui-danger": "#ad5148",
  "--ui-space-1": "4px", "--ui-space-2": "8px", "--ui-space-3": "12px", "--ui-space-4": "16px", "--ui-space-6": "24px", "--ui-space-8": "32px",
  "--ui-radius-sm": "4px", "--ui-radius-md": "8px", "--ui-radius-lg": "12px", "--ui-radius-pill": "999px",
  "--ui-shadow-panel": "0 1px 2px rgba(28,29,26,.05), 0 12px 28px rgba(28,29,26,.06)",
  "--fe-graph-background": "#fffefa", "--fe-graph-border": "1px solid #dedbd3", "--fe-graph-edge-color": "#4b504a", "--fe-graph-edge-width": "2.25", "--fe-graph-color": "#292a27",
  "--ui-scroll-track-opacity": "0", "--ui-scroll-thumb-opacity": ".38", "--ui-scroll-thumb-hover-opacity": ".62", "--ui-scroll-thumb-active-opacity": ".82",
  "--fe-tabs-border": "#dedbd3", "--fe-tab-hover-background": "#f3e9e3", "--fe-tab-hover-color": "#292a27", "--fe-tab-active-background": "#fbfaf7", "--fe-tab-active-color": "#292a27", "--fe-tab-color": "#696b65", "--fe-focus-color": "#a85f45",
  "--fe-select-border": "#c9c6be", "--fe-select-active-border": "#a85f45", "--fe-select-chevron": "#696b65", "--fe-select-background": "#fffefa", "--fe-select-menu-background": "#fffefa", "--fe-select-option-active": "#f3e9e3", "--fe-select-color": "#292a27", "--fe-select-description": "#696b65",
  "--fe-card-border": "#d8d5cc", "--fe-card-accent": "#9ca6aa", "--fe-card-selected-border": "#c9a897", "--fe-card-selected-accent": "#a85f45", "--fe-card-selected-background": "#f3e9e3", "--fe-card-color": "#292a27", "--fe-card-muted": "#696b65",
  "--fe-detail-border": "#d8d5cc", "--fe-detail-background": "#fffefa", "--fe-detail-color": "#292a27", "--fe-detail-muted": "#696b65",
  "--fe-disclosure-border": "#d8d5cc", "--fe-disclosure-color": "#292a27", "--fe-disclosure-muted": "#696b65",
  "--fe-action-border": "#c9c6be", "--fe-action-background": "#fffefa", "--fe-action-color": "#292a27", "--fe-action-hover-border": "#a85f45", "--fe-action-primary-background": "#a85f45", "--fe-action-primary-hover": "#874b37", "--fe-action-primary-color": "#fffefa",
  "--fe-splitter-line-color": "#dedbd3", "--fe-splitter-active-color": "#a85f45", "--fe-splitter-focus-color": "#a85f45", "--fe-splitter-grip-color": "#696b65", "--fe-splitter-grip-opacity": ".38", "--fe-fade-background": "#fbfaf7",
};

const apiItems = [
  { id: "workspace-layout", label: "WorkspaceLayout", kind: "布局 API", summary: "用 Provider 和 Tree 一次定义完整工作区，分隔条、嵌套比例和尺寸保存由布局统一处理。", call: "<WorkspaceLayoutProvider definitions={tree}><WorkspaceLayoutTree ... /></WorkspaceLayoutProvider>", boundary: "适用于工作台布局；宿主只需定义区域与渲染内容，不需要逐个拼装分隔条。" },
  { id: "tabs", label: "Tabs", kind: "交互 API", summary: "在同一计划面板内切换当前计划、发布记录和比较视图。", call: "<Tabs ariaLabel=\"计划视图\" items={items} />", boundary: "受控场景传 value/onValueChange；否则用 defaultValue。" },
  { id: "select-menu", label: "SelectMenu", kind: "交互 API", summary: "提供单选菜单，并让弹层按触发器左边或右边对齐。", call: "<SelectMenu menuAlign=\"end\" ... />", boundary: "选择 start/end 边缘；空间不够时自动换到另一边并限制在视口内。" },
  { id: "scroll-fade", label: "ScrollFadeViewport", kind: "交互 API", summary: "创建独立滚动区域，并在真实溢出时显示边缘渐隐。", call: "<ScrollFadeViewport>{content}</ScrollFadeViewport>", boundary: "滚动策略由 viewport CSS 控制；渐隐由所在区域表面色过渡到透明。" },
  { id: "selectable-card", label: "SelectableCard", kind: "交互 API", summary: "用整张卡片表达一个可选择项，并向辅助技术公开选择状态。", call: "<SelectableCard title={title} selected={selected} onClick={select} />", boundary: "负责单张卡片的内容和状态呈现；列表筛选和数据归属由宿主管理。" },
  { id: "detail-panel", label: "DetailPanel", kind: "展示 API", summary: "用统一结构呈现当前对象的标题、正文、操作入口和底部信息。", call: "<DetailPanel title={title} action={action} footer={footer}>...</DetailPanel>", boundary: "只安排详情内容区域；详情数据与内部 Tab 由调用方提供。" },
  { id: "disclosure", label: "Disclosure", kind: "交互 API", summary: "让补充说明按需展开或收起，并保留原生键盘操作。", call: "<Disclosure title=\"更多说明\">...</Disclosure>", boundary: "适合次要说明；重要操作和主要内容不应隐藏在展开区。" },
  { id: "action-button", label: "ActionButton", kind: "交互 API", summary: "提供统一尺寸、焦点和主次层级的操作按钮。", call: "<ActionButton variant=\"primary\" onClick={save}>保存</ActionButton>", boundary: "按钮只呈现操作意图；动作结果由调用方控制。" },
  { id: "graph-canvas", label: "GraphCanvas", kind: "关系图 API", summary: "在 SVG 画布中呈现关系图，并用布局客户端计算位置和路线。", call: "<GraphCanvas request={request} renderNode={...} />", boundary: "节点内容和业务数据由宿主提供；布局、诊断和算法示例归属于此 API。" },
  { id: "free-port-canvas", label: "FreePortGraphCanvas", kind: "关系图 API", summary: "呈现自由端口图，支持选择、缩放、平移和布局快照。", call: "<FreePortGraphCanvas graph={graph} onSelectionChange={...} />", boundary: "使用端口感知布局；组件保留固定视觉表现。" },
  { id: "graph-client", label: "Graph Layout Client", kind: "关系图 API", summary: "在 Worker 中运行图布局，返回布局结果或明确的不可行诊断。", call: "const client = createGraphLayoutClient()", boundary: "请求必须可序列化；画布尺寸和节点测量由宿主适配。" },
  { id: "theme-css", label: "Theme CSS", kind: "样式资源 API", summary: "导出共享主题变量与透明滚动条样式。", call: "transparent-scrollbars.css + 021-unified-theme.css", boundary: "颜色和透明度分别控制；FreePortGraphCanvas 不读取主题变量。" },
];

function cssForTokens() {
  return `/* 021 统一主题变量 */\n:root {\n${Object.entries(tokens).map(([key, value]) => `  ${key}: ${value};`).join("\n")}\n}`;
}

function ApiDetail({ id, css, notice, copy, download }: { id: string; css: string; notice: string; copy: () => void; download: () => void }) {
  if (id === "workspace-layout") return <WorkspaceLayoutExample />;
  if (id === "tabs") return <div className={styles.apiDemo}><Tabs ariaLabel="计划视图" items={[{ id: "current", label: "当前计划", content: <div className={styles.planTab}><strong>当前工作</strong><p>查看当前里程碑、待完成任务和验收状态。</p><details><summary>展开当前任务</summary><p>每个任务可继续打开细节、测试范围与关联文档。</p></details></div> }, { id: "released", label: "发布记录", content: <div className={styles.planTab}><strong>已发布版本</strong><p>切换到一个版本后查看当时的任务和里程碑快照。</p></div> }, { id: "compare", label: "比较", content: <div className={styles.planTab}><strong>文档比较</strong><p>比较当前工作区与所选历史版本，突出新增、移除和修改。</p></div> }]} /></div>;
  if (id === "select-menu") return <label className={styles.apiSelector}><span>右侧工具栏菜单示例</span><SelectMenu ariaLabel="选择项目视图" options={options} defaultValue="overview" menuWidth={300} menuAlign="end" /></label>;
  if (id === "scroll-fade") return <div className={styles.apiDemo}><ScrollContentExample /></div>;
  if (id === "selectable-card") return <SelectableCardDemo />;
  if (id === "detail-panel") return <div className={styles.detailApiDemo}><DetailPanel title="项目文档记录" eyebrow="Data / 已选条目" action={<span className={styles.stateBadge}>已同步</span>} footer={<><span>最后更新：今天 14:32</span><span>记录 ID · PR-021</span></>}><p>保存项目目标、Environment 关系以及持续维护的工作流说明。</p><dl><div><dt>来源</dt><dd>本机项目库</dd></div><div><dt>关联</dt><dd>2 个 Environment · 5 个 Feature</dd></div></dl></DetailPanel></div>;
  if (id === "disclosure") return <div className={styles.disclosureDemo}><Disclosure title="展开变更说明"><p>这里显示补充说明、次要字段或较长的背景内容。展开状态由原生 details 元素维护，也可以通过键盘操作。</p></Disclosure><Disclosure title="另一个说明区" defaultOpen><p>多个 Disclosure 可以独立展开和收起，不会互相重置状态。</p></Disclosure></div>;
  if (id === "action-button") return <ActionButtonDemo />;
  if (id === "graph-canvas") return <div className={styles.graphApi}><GraphExamples showPortExample={false} showHeading={false} /><div className={styles.graphInternals}><span>关系图内部能力</span><a href="/algorithm-b">布局计算与节点诊断　→</a><a href="/algorithm-b/moducut">ModuCut 实图诊断　→</a><a href="/algorithm-b/fanout-render">共享分叉渲染　→</a></div></div>;
  if (id === "free-port-canvas") return <div className={styles.graphApi}><GraphExamples showGraphs={false} showHeading={false} /><div className={styles.graphInternals}><span>FreePortGraphCanvas 内部示例</span><a href="/algorithm-b?example=project-workbench">项目工作台端口布局　→</a><a href="/algorithm-b?example=event-distribution">事件分发端口布局　→</a><a href="/algorithm-b/moducut">布局搜索诊断　→</a></div></div>;
  if (id === "graph-client") return <div className={styles.apiDocs}><h3>请求、执行与结果</h3><p>Graph Layout Client 将请求发送到 Worker，并提供可取消的异步计算。Project 与 Environment 使用不同布局模式；不可行结果包含结构化诊断，不静默切换算法。</p><pre><code>{`const client = createGraphLayoutClient();
const result = await client.layout({
  mode: "project",
  viewport: { width: 920, height: 520 },
  candidates: [candidate],
});`}</code></pre><h3>同属 Graph Layout API 的关系图细节</h3><p>GraphCanvas 的 layered 布局、Environment 障碍路由以及端口关系验证都在关系图 API 内部展开。算法和诊断是该 API 的执行方式与示例，不另开顶层空间。</p><div className={styles.graphInternals}><a href="/algorithm-b">查看布局计算结果　→</a><a href="/algorithm-b/moducut">查看 ModuCut 实图诊断　→</a><a href="/algorithm-b/fanout-render">查看分叉路径示例　→</a></div></div>;
  return <section className={styles.exportPanel} aria-labelledby="theme-export-title"><div className={styles.exportHeader}><div><span className={styles.kicker}>CSS API / 样式资源</span><h3 id="theme-export-title">透明滚动条与统一主题</h3><p>样式资源按路径导入，和 React 组件使用同一 API 目录。</p></div><div className={styles.exportActions}><button onClick={copy}>复制主题 CSS</button><button onClick={download}>下载 CSS</button></div></div>{notice ? <p className={styles.notice} role="status">{notice}</p> : null}<pre className={styles.tokenCode}><code>{css}</code></pre></section>;
}

function SelectableCardDemo() {
  const [selected, setSelected] = useState("design");
  const cards = [{ id: "design", title: "界面设计稿", subtitle: "Design / Figma", description: "主工作区的当前页面结构与组件规格。" }, { id: "notes", title: "研究笔记", subtitle: "Notes / Markdown", description: "交互决策、用户反馈和待处理的问题。" }, { id: "prototype", title: "可运行原型", subtitle: "Prototype / Web", description: "可以直接打开并操作的界面版本。" }];
  return <div className={styles.selectableDemo} aria-label="可选择卡片示例">{cards.map(card => <SelectableCard key={card.id} title={card.title} subtitle={card.subtitle} description={card.description} selected={selected === card.id} onClick={() => setSelected(card.id)} />)}<p role="status">当前选中：{cards.find(card => card.id === selected)?.title}</p></div>;
}

function ActionButtonDemo() {
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  return <div className={styles.actionDemo}><div><ActionButton variant="primary" onClick={() => setSaved(value => !value)}>{saved ? "已保存" : "保存更改"}</ActionButton><ActionButton onClick={() => setBusy(true)} disabled={busy}>{busy ? "已发送" : "发送给协作者"}</ActionButton><ActionButton disabled>不可用操作</ActionButton></div><p role="status">主操作、次操作和不可用状态都是同一个 ActionButton API 的不同配置。</p></div>;
}

const directoryLayout: WorkspaceSplitDefinition = { id: "api-directory", axis: "horizontal", sizes: [.26, .74], minSizes: [150, 320], cascade: true, labels: ["API 目录", "API 内容区"], children: [{ region: "navigation" }, { region: "content" }] };

export function StyleShowcase() {
  const [apiId, setApiId] = useState("workspace-layout");
  const [notice, setNotice] = useState("");
  const css = useMemo(cssForTokens, []);
  const copy = async () => { try { await navigator.clipboard.writeText(css); setNotice("统一主题 CSS 已复制"); } catch { setNotice("浏览器未开放剪贴板权限，请下载 CSS 文件"); } };
  const download = () => { const url = URL.createObjectURL(new Blob([css], { type: "text/css;charset=utf-8" })); const anchor = document.createElement("a"); anchor.href = url; anchor.download = "021-unified-theme.css"; anchor.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000); setNotice("CSS 文件已导出"); };
  const selected = apiItems.find(item => item.id === apiId) ?? apiItems[0];
  return <main id="top" className={styles.page}>
    <header className={styles.workspaceHeader}><div><span className={styles.kicker}>021 / 前端引擎</span><h1>公开 API 目录</h1></div><p>每个空间只对应一个公开 API。查看它的用途、调用方式、边界和实际交互。</p></header>
    <WorkspaceLayoutProvider definitions={directoryLayout}>
      <WorkspaceLayoutTree definition={directoryLayout} splitProps={{ "api-directory": { className: styles.workspace } }} renderRegion={region => region === "navigation"
        ? <aside className={styles.capabilityNav} aria-label="公开 API 目录" data-testid="api-sidebar" tabIndex={0}><div className={styles.navHeading}><span>公开 API</span><small>{apiItems.length} 个接口</small></div><nav aria-label="选择公开 API">{apiItems.map((item, index) => <button key={item.id} type="button" className={apiId === item.id ? styles.navActive : ""} aria-current={apiId === item.id ? "page" : undefined} onClick={() => setApiId(item.id)}><span className={styles.navNumber}>{String(index + 1).padStart(2, "0")}</span><span className={styles.navText}><strong>{item.label}</strong><small>{item.kind}</small></span><span className={styles.navChevron}>›</span></button>)}</nav><div className={styles.navFoot}><strong>目录规则</strong><p>入口按公共 API 组织；关系图布局与诊断在 GraphCanvas 内。</p></div></aside>
        : <section className={styles.contentPane} aria-live="polite"><header className={styles.contentHeader}><div><span className={styles.kicker}>API / {String(apiItems.findIndex(item => item.id === apiId) + 1).padStart(2, "0")}　·　{selected.kind}</span><h2>{selected.label}</h2></div><span className={styles.contentMeta}>@021/frontend-engine-ui</span></header><div className={styles.apiContent}><section className={styles.apiIntro}><p>{selected.summary}</p><div><span>调用入口</span><code>{selected.call}</code></div><small>{selected.boundary}</small></section><div className={styles.apiPreview} data-testid={`api-${apiId}`}><ApiDetail id={apiId} css={css} notice={notice} copy={copy} download={download} /></div></div></section>} />
    </WorkspaceLayoutProvider>
  </main>;
}
