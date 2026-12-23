"use client";

import { useMemo, useState } from "react";
import { ActionButton, DetailPanel, Disclosure, SelectableCard, SelectMenu, Tabs, type SelectMenuOption } from "@021/frontend-engine-ui/controls";
import { WorkspaceLayoutProvider, WorkspaceLayoutTree, type WorkspaceSplitDefinition } from "@021/frontend-engine-ui/layout";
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
  "--ui-canvas": "#18181b", "--ui-surface": "#11151b", "--ui-surface-raised": "#161b22", "--ui-surface-recessed": "#0d1117",
  "--ui-text": "#f4f4f5", "--ui-text-muted": "#8b949e", "--ui-border": "#30363d", "--ui-border-strong": "#484f58",
  "--ui-accent": "#7dd3fc", "--ui-accent-subtle": "rgb(125 211 252 / 12%)", "--ui-success": "#39d98a", "--ui-warning": "#f4d27b", "--ui-danger": "#fca5a5",
  "--ui-space-1": "4px", "--ui-space-2": "8px", "--ui-space-3": "12px", "--ui-space-4": "16px", "--ui-space-6": "24px", "--ui-space-8": "32px", "--ui-space-12": "48px",
  "--ui-radius-sm": "4px", "--ui-radius-md": "8px", "--ui-radius-lg": "12px", "--ui-radius-pill": "999px",
  "--ui-shadow-panel": "0 12px 32px rgb(0 0 0 / 38%)",
  "--ui-scroll-track-opacity": "0", "--ui-scroll-thumb-opacity": ".38", "--ui-scroll-thumb-hover-opacity": ".62", "--ui-scroll-thumb-active-opacity": ".82",
  "--fe-focus-color": "var(--domain-accent, var(--ui-accent))", "--fe-card-accent": "var(--domain-accent, var(--ui-accent))", "--fe-card-selected-accent": "var(--domain-accent, var(--ui-accent))",
  "--fe-detail-background": "var(--ui-surface)", "--fe-detail-color": "var(--ui-text)", "--fe-detail-muted": "var(--ui-text-muted)",
  "--fe-tab-active-background": "var(--ui-surface)", "--fe-tab-active-color": "var(--ui-text)", "--fe-tab-active-accent": "var(--domain-accent, var(--ui-accent))",
  "--fe-select-background": "var(--ui-surface-raised)", "--fe-select-menu-background": "var(--ui-surface-raised)", "--fe-select-color": "var(--ui-text)",
  "--fe-splitter-active-color": "var(--domain-accent, var(--ui-accent))", "--fe-splitter-focus-color": "var(--domain-accent, var(--ui-accent))", "--fe-fade-background": "var(--ui-surface)",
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
  { id: "free-port-canvas", label: "FreePortGraphCanvas", kind: "关系图 API", summary: "呈现自由端口图，支持选择、缩放、平移和布局快照。", call: "<FreePortGraphCanvas graph={graph} style={{ '--fe-free-port-background': surface }} />", boundary: "图节点与边的语义颜色来自图数据；画布表面、工具栏和状态文字支持宿主主题变量。" },
  { id: "graph-client", label: "Graph Layout Client", kind: "关系图 API", summary: "在 Worker 中运行图布局，返回布局结果或明确的不可行诊断。", call: "const client = createGraphLayoutClient()", boundary: "请求必须可序列化；画布尺寸和节点测量由宿主适配。" },
  { id: "theme-css", label: "Theme CSS", kind: "样式资源 API", summary: "导出与 019 暗色工作区一致的共享主题变量，并保留宿主和 Domain 颜色覆写。", call: "theme.css + transparent-scrollbars.css", boundary: "导入一次提供暗色默认值；宿主可在根节点覆写语义色，并用 --domain-accent 设置局部强调色。" },
];

function cssForTokens() {
  return `@import "@021/frontend-engine-ui/theme.css";\n@import "@021/frontend-engine-ui/transparent-scrollbars.css";\n\n/* 019 的颜色系统会在 Domain/Environment 容器上覆写 accent */\n:root {\n${Object.entries(tokens).map(([key, value]) => `  ${key}: ${value};`).join("\n")}\n}\n\n.domain-panel { --domain-accent: var(--color-domain-1); }\n.domain-panel[data-domain="ProjectData"] { --domain-accent: var(--color-domain-7); }`;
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
  const download = () => { const url = URL.createObjectURL(new Blob([css], { type: "text/css;charset=utf-8" })); const anchor = document.createElement("a"); anchor.href = url; anchor.download = "021-theme-host-overrides.css"; anchor.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000); setNotice("宿主主题覆盖示例已导出"); };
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
