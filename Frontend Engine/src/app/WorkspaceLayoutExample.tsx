"use client";

import { useCallback, useState } from "react";
import { WorkspaceLayoutProvider, WorkspaceLayoutTree, type WorkspaceSplitDefinition } from "@021/frontend-engine-ui/layout";
import styles from "./workspaceLayoutExample.module.css";

const storageKey = "021-workspace-layout-example-v3";
const definition: WorkspaceSplitDefinition = {
  id: "demo-workbench", axis: "horizontal", sizes: [.23, .77], minSizes: [185, 475], cascade: true,
  labels: ["导航", "内容"], children: [
    { region: "navigation" },
    { id: "demo-content", axis: "horizontal", sizes: [.68, .32], minSizes: [315, 170], cascade: true,
      labels: ["主区域", "辅助区域"], children: [{ region: "main" }, { region: "inspector" }] },
  ],
};

export function WorkspaceLayoutExample() {
  const [revision, setRevision] = useState(0);
  const [active, setActive] = useState("工作区");
  const readPersistedLayout = useCallback(() => {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return null;
    try { return JSON.parse(raw); } catch { return null; }
  }, []);
  const writePersistedLayout = useCallback((value: unknown) => window.localStorage.setItem(storageKey, JSON.stringify(value)), []);
  const reset = () => { window.localStorage.removeItem(storageKey); setRevision(current => current + 1); };
  const renderRegion = (region: string) => {
    if (region === "navigation") return <nav className={styles.navigation} aria-label="工作区导航">
      <span className={styles.label}>工作区</span>
      {["工作区", "文档", "活动"].map(item => <button key={item} type="button" aria-current={active === item ? "page" : undefined} onClick={() => setActive(item)}>{item}</button>)}
    </nav>;
    if (region === "main") return <section className={styles.main} aria-label="主区域"><span className={styles.label}>主区域</span><h3>{active}</h3><p>这个 API 只负责定义区域、嵌套关系与可调整尺寸。拖动两条分隔线，区域会即时重新分配空间。</p><div className={styles.placeholder}><span>内容按区域渲染</span><span>WorkspaceLayoutTree</span></div></section>;
    return <aside className={styles.inspector} aria-label="辅助区域"><span className={styles.label}>辅助区域</span><h3>布局状态</h3><dl><div><dt>根布局</dt><dd>左右分栏</dd></div><div><dt>内容区</dt><dd>主区 + 辅助区</dd></div><div><dt>尺寸</dt><dd>可持久化</dd></div></dl></aside>;
  };
  return <section id="workspace-layout" className={styles.showcase} aria-labelledby="workspace-layout-title">
    <header className={styles.showcaseHeader}><div><span>布局 API / Provider + Tree</span><h2 id="workspace-layout-title">WorkspaceLayout</h2><p>只展示布局本身：导航区、主内容区和辅助区。其他控件各自在独立 API 页面展示。</p></div><button type="button" onClick={reset}>重置尺寸</button></header>
    <div className={styles.frame} data-testid="workbench-layout-frame">
      <WorkspaceLayoutProvider key={revision} definitions={definition} readPersistedLayout={readPersistedLayout} writePersistedLayout={writePersistedLayout}>
        <WorkspaceLayoutTree definition={definition} renderRegion={renderRegion} />
      </WorkspaceLayoutProvider>
    </div>
    <p className={styles.hint}>分隔条由布局内部管理；拖动或聚焦后按方向键、Home、End 调整区域大小。</p>
  </section>;
}
