import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { after, before, describe, test } from "node:test";
import { chromium } from "playwright";

const baseUrl = process.env.FE_TEST_BASE_URL || "http://127.0.0.1:3221";
const ownsServer = !process.env.FE_TEST_BASE_URL;
const testDistDir = ".next-test-release";
let server;
let browser;
let page;
let setupError;
let serverOutput = "";

describe("Browser component contracts", () => {
before(async () => {
  if (ownsServer) {
    server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", "3221"], {
      env: { ...process.env, FE_TEST_DIST_DIR: testDistDir },
      stdio: ["ignore", "pipe", "pipe"],
    });
    server.on("error", error => { setupError = error; });
    server.stdout.setEncoding("utf8");
    server.stdout.on("data", chunk => { serverOutput += chunk; });
    server.stderr.setEncoding("utf8");
    server.stderr.on("data", chunk => { serverOutput += chunk; });
  }
  let serverReady = false;
  for (let attempt = 0; attempt < 90; attempt += 1) {
    if (setupError) break;
    if (server && server.exitCode !== null) { setupError = new Error(`Next dev server exited with ${server.exitCode}: ${serverOutput.trim()}`); break; }
    try {
      if ((await fetch(baseUrl)).ok) { serverReady = true; break; }
    } catch { /* Wait for the dev server to start. */ }
    await delay(500);
  }
  if (!setupError && !serverReady) setupError = new Error(`Next dev server did not become ready at ${baseUrl}.`);
  if (!setupError) {
    try {
      browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_BIN, args: ["--no-sandbox"] });
      page = await browser.newPage({ viewport: { width: 1100, height: 850 } });
      await page.goto(`${baseUrl}/style-showcase`);
    } catch (error) { setupError = error; }
  }
  if (setupError) throw setupError;
});

after(async () => {
  await browser?.close();
  if (ownsServer && server?.pid && server.exitCode === null) {
    server.kill("SIGTERM");
    await new Promise(resolve => server.once("exit", resolve));
  }
  if (ownsServer) rmSync(testDistDir, { recursive: true, force: true });
});

test("ScrollFadeViewport tracks deeply nested mutations, scroll position, and overflow mode", async () => {
  await page.getByRole("button", { name: /ScrollFadeViewport/ }).click();
  const viewport = page.locator('[data-testid="scroll-fade-demo"]');
  const region = viewport.locator("xpath=..");
  await page.getByRole("button", { name: "展开嵌套内容" }).click();
  await page.waitForFunction(() => document.querySelector('[data-testid="scroll-fade-demo"]')?.parentElement?.dataset.edgeBottom === "true");

  await viewport.evaluate(element => {
    element.scrollTop = 0;
    const nested = element.querySelector("article div div");
    nested.style.height = "300px";
    nested.setAttribute("data-layout-state", "expanded");
  });
  await page.waitForFunction(() => document.querySelector('[data-testid="scroll-fade-demo"]')?.parentElement?.dataset.edgeBottom === "true");
  await viewport.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await page.waitForFunction(() => document.querySelector('[data-testid="scroll-fade-demo"]')?.parentElement?.dataset.edgeTop === "true");

  await viewport.evaluate(element => { element.style.overflowY = "hidden"; element.scrollTop = 0; });
  await page.waitForFunction(() => {
    const regionNode = document.querySelector('[data-testid="scroll-fade-demo"]')?.parentElement;
    return regionNode?.dataset.edgeTop === "false" && regionNode?.dataset.edgeBottom === "false";
  });
  assert.equal(await region.getAttribute("data-edge-top"), "false");
});

test("API directory exposes one API per space and nested workspace dividers resize", async () => {
  const apiNames = ["WorkspaceLayout", "Tabs", "SelectMenu", "ScrollFadeViewport", "SelectableCard", "DetailPanel", "Disclosure", "ActionButton", "GraphCanvas", "FreePortGraphCanvas", "Graph Layout Client", "Theme CSS"];
  const apiButtons = page.locator('aside[aria-label="公开 API 目录"] nav button');
  const sharedWorkspaceFrame = page.locator('main > div[class*="workspace"]');
  const outerFrameContract = await sharedWorkspaceFrame.evaluate(element => ({
    border: getComputedStyle(element).borderTopWidth,
    panes: [...element.children].filter(child => child.getAttribute("role") !== "separator").map(child => ({
      border: getComputedStyle(child).borderTopWidth,
      paddingInline: getComputedStyle(child).paddingInline,
      borderRadius: getComputedStyle(child).borderTopLeftRadius,
      shadow: getComputedStyle(child).boxShadow,
    })),
  }));
  assert.equal(outerFrameContract.border, "1px", "the complete API directory split shares the outer workspace frame");
  assert.deepEqual(outerFrameContract.panes.map(pane => pane.border), ["0px", "0px"], "navigation and content panes do not draw separate frames");
  assert.deepEqual(outerFrameContract.panes.map(pane => pane.borderRadius), ["0px", "0px"], "split regions are not individually rounded cards");
  assert.equal(await apiButtons.count(), apiNames.length, "the directory has one entry for each public API");
  const labels = await apiButtons.allTextContents();
  for (const [index, name] of apiNames.entries()) assert.match(labels[index], new RegExp(name), `${name} has one API directory entry`);
  assert.equal(await page.getByRole("link", { name: "ModuCut" }).count(), 0, "algorithm details are not global navigation entries");
  const shellDivider = page.getByRole("separator").first();
  const shellBefore = await shellDivider.getAttribute("aria-valuenow");
  const shellBox = await shellDivider.boundingBox();
  assert.ok(shellBox, "the capability workspace divider is visible");
  await page.mouse.move(shellBox.x + shellBox.width / 2, shellBox.y + shellBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(shellBox.x + 70, shellBox.y + shellBox.height / 2, { steps: 5 });
  await page.mouse.up();
  assert.notEqual(await shellDivider.getAttribute("aria-valuenow"), shellBefore, "pointer drag resizes the capability navigation pane");
  const pointerValue = await shellDivider.getAttribute("aria-valuenow");
  await shellDivider.focus();
  await page.keyboard.press("ArrowLeft");
  assert.notEqual(await shellDivider.getAttribute("aria-valuenow"), pointerValue, "keyboard arrows also resize the capability navigation pane");

  await apiButtons.nth(0).click();
  const workbench = page.getByTestId("api-workspace-layout");
  const apiContent = workbench.locator("xpath=..");
  const scrollContract = await apiContent.evaluate(element => {
    const content = element.parentElement;
    const scroll = content.querySelector('[class*="apiContent"]');
    const preview = content.querySelector('[class*="apiPreview"]');
    const frame = content.querySelector('[data-testid="workbench-layout-frame"]');
    const editor = content.querySelector('[aria-label="辅助区域"]');
    const layoutFrame = content.querySelector('[data-testid="workbench-layout-frame"]');
    return {
      apiScroll: getComputedStyle(scroll).overflowY,
      previewOverflow: getComputedStyle(preview).overflowY,
      previewBorder: getComputedStyle(preview).borderTopWidth,
      frameBorder: getComputedStyle(frame).borderTopWidth,
      editorBorder: getComputedStyle(editor).borderTopWidth,
      editorBackground: getComputedStyle(editor).backgroundColor,
      frameHeight: layoutFrame.getBoundingClientRect().height,
    };
  });
  assert.equal(scrollContract.apiScroll, "auto", "the API content body is the single scrolling region");
  assert.equal(scrollContract.previewOverflow, "visible", "the preview does not capture wheel scrolling in a nested viewport");
  assert.equal(scrollContract.previewBorder, "0px", "the preview does not add a card frame around split content");
  assert.equal(scrollContract.frameBorder, "1px", "all workspace regions share the workspace frame");
  assert.equal(scrollContract.editorBorder, "0px", "the auxiliary workspace region has no private frame");
  assert.ok(scrollContract.frameHeight >= 450, `the workspace demo has enough height for its regions: ${scrollContract.frameHeight}`);
  assert.notEqual(scrollContract.editorBackground, "rgb(238, 236, 230)", "the auxiliary region does not form a separate filled card");
  const contentMetrics = await page.locator('section[aria-live="polite"] [class*="apiContent"]').evaluate(element => {
    element.scrollTop = element.scrollHeight;
    return { top: element.scrollTop, max: element.scrollHeight - element.clientHeight };
  });
  assert.ok(contentMetrics.max > 0 && contentMetrics.top > 0, "wheel-driven page content can scroll through the only API content viewport");
  const nestedDivider = page.getByRole("separator", { name: /导航与内容/ });
  const nestedBefore = await nestedDivider.getAttribute("aria-valuenow");
  const nestedBox = await nestedDivider.boundingBox();
  assert.ok(nestedBox, "the nested workspace divider is visible");
  await page.mouse.move(nestedBox.x + nestedBox.width / 2, nestedBox.y + nestedBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(nestedBox.x + 65, nestedBox.y + nestedBox.height / 2, { steps: 5 });
  await page.mouse.up();
  assert.notEqual(await nestedDivider.getAttribute("aria-valuenow"), nestedBefore, "pointer drag resizes the nested workspace region");

  await apiButtons.nth(1).click();
  assert.equal(await page.getByTestId("api-tabs").getByRole("tab", { name: "当前计划" }).count(), 1, "Tabs has a separate plan-tabs API space");
  await apiButtons.nth(4).click();
  const cardDemo = page.getByTestId("api-selectable-card");
  await cardDemo.getByRole("button", { name: /研究笔记/ }).click();
  assert.match(await cardDemo.getByRole("status").innerText(), /研究笔记/, "SelectableCard updates its own selection state");
  await apiButtons.nth(5).click();
  assert.equal(await page.getByTestId("api-detail-panel").getByRole("heading", { name: "项目文档记录" }).count(), 1, "DetailPanel has its own spacious example");
  await apiButtons.nth(6).click();
  const disclosure = page.getByTestId("api-disclosure").locator("details").first();
  await disclosure.locator("summary").click();
  assert.equal(await disclosure.getAttribute("open") !== null, true, "Disclosure toggles independently");
  await apiButtons.nth(7).click();
  const actions = page.getByTestId("api-action-button");
  await actions.getByRole("button", { name: "保存更改" }).click();
  assert.equal(await actions.getByRole("button", { name: "已保存" }).count(), 1, "ActionButton reports completed action state");
  for (const [index, id] of [[10, "graph-client"], [11, "theme-css"]]) {
    await apiButtons.nth(index).click();
    assert.equal(await page.getByTestId(`api-${id}`).count(), 1, `${apiNames[index]} opens its own API space`);
  }
});

test("SelectMenu keeps custom content, constrains its portal, and restores focus on Escape", async () => {
  await page.locator('aside[aria-label="公开 API 目录"] nav button').nth(2).click();
  const trigger = page.getByRole("button", { name: "选择项目视图", exact: true });
  await trigger.click();
  const menu = page.getByRole("listbox", { name: "选择项目视图" });
  await menu.waitFor();
  const selectedOptions = await menu.getByRole("option").evaluateAll(elements => elements.filter(element => element.getAttribute("aria-selected") === "true").length);
  assert.equal(selectedOptions, 1, "the menu exposes one selected workspace option");
  const bounds = await menu.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const triggerRect = document.querySelector('button[aria-label="选择项目视图"]')?.getBoundingClientRect();
    return { left: rect.left, right: rect.right, triggerLeft: triggerRect?.left, triggerRight: triggerRect?.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height, viewportWidth: innerWidth, viewportHeight: innerHeight };
  });
  assert.ok(bounds.left >= 0 && bounds.right <= bounds.viewportWidth, JSON.stringify(bounds));
  assert.ok(bounds.top >= 0 && bounds.bottom <= bounds.viewportHeight, JSON.stringify(bounds));
  assert.equal(Math.round(bounds.width), 300);
  assert.ok(Math.abs(bounds.right - bounds.triggerRight) <= 1, JSON.stringify(bounds));

  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });
  assert.equal(await trigger.evaluate(element => element === document.activeElement), true);

  await trigger.click();
  await page.locator("h1").click();
  await menu.waitFor({ state: "detached" });
});

test("individual API demonstrations retain usable space at tablet width", async () => {
  await page.setViewportSize({ width: 760, height: 850 });
  await page.goto(`${baseUrl}/style-showcase`);
  const directory = page.locator('main > div[class*="workspace"]');
  const dimensions = await directory.evaluate(element => ({ width: element.getBoundingClientRect().width, scrollWidth: document.documentElement.scrollWidth, viewport: innerWidth }));
  assert.ok(dimensions.width <= dimensions.viewport, JSON.stringify(dimensions));
  assert.ok(dimensions.scrollWidth <= dimensions.viewport + 1, `the tablet layout does not overflow horizontally: ${JSON.stringify(dimensions)}`);
  const apis = page.locator('aside[aria-label="公开 API 目录"] nav button');
  await apis.nth(7).click();
  const preview = page.getByTestId("api-action-button");
  assert.ok(await preview.isVisible());
  const previewHeight = await preview.evaluate(element => element.getBoundingClientRect().height);
  assert.ok(previewHeight >= 580, `the API example keeps a readable showcase area: ${previewHeight}px`);
  await preview.getByRole("button", { name: "保存更改" }).click();
  assert.equal(await preview.getByRole("button", { name: "已保存" }).count(), 1);
});

test("the entire API sidebar owns its vertical scroll independently", async () => {
  await page.setViewportSize({ width: 760, height: 700 });
  await page.goto(`${baseUrl}/style-showcase`);
  const sidebar = page.getByTestId("api-sidebar");
  const content = page.locator('section[aria-live="polite"] [class*="apiContent"]');
  const initial = await sidebar.evaluate(element => ({ scrollHeight: element.scrollHeight, clientHeight: element.clientHeight, innerScroll: element.querySelector("nav").scrollHeight - element.querySelector("nav").clientHeight }));
  assert.ok(initial.scrollHeight > initial.clientHeight, `the whole sidebar has overflow to scroll: ${JSON.stringify(initial)}`);
  assert.ok(initial.innerScroll <= 1, `the API list does not create a second scroll region: ${JSON.stringify(initial)}`);
  await sidebar.evaluate(element => { element.scrollTop = element.scrollHeight; });
  const leftScrolled = await sidebar.evaluate(element => element.scrollTop);
  assert.ok(leftScrolled > 0, "scrolling the API sidebar moves its complete contents");
  const rightBefore = await content.evaluate(element => element.scrollTop);
  await content.evaluate(element => { element.scrollTop = element.scrollHeight; });
  const rightAfter = await content.evaluate(element => element.scrollTop);
  assert.ok(rightAfter > rightBefore, "the API content keeps its own independent scroll");
  assert.equal(await sidebar.evaluate(element => element.scrollTop), leftScrolled, "scrolling API content does not move the sidebar");
});

test("Environment graph preserves fixed Domain size and renders Ports only in declared slots", async () => {
  await page.locator('aside[aria-label="公开 API 目录"] nav button').nth(8).click();
  const graphApi = page.getByTestId("api-graph-canvas");
  assert.equal(await graphApi.getByRole("link", { name: /ModuCut 实图诊断/ }).count(), 1, "ModuCut is nested inside the GraphCanvas API");
  assert.equal(await graphApi.getByRole("link", { name: /共享分叉渲染/ }).count(), 1, "fanout rendering is nested inside the GraphCanvas API");
  await page.waitForFunction(() => {
    const svg = document.querySelector('svg[aria-label="环境依赖图"]');
    return svg?.closest("[data-layout-state]")?.getAttribute("data-layout-state") === "ready"
      && document.fonts.status === "loaded";
  });
  await page.evaluate(() => document.fonts.ready);
  const nodeRect = async id => {
    const node = page.locator(`[data-graph-node-id="${id}"]`);
    await node.waitFor();
    return node.evaluate(element => {
      const rect = element.querySelector(":scope > rect");
      const label = element.querySelector(":scope > text")?.getBBox();
      return {
        x: Number(rect?.getAttribute("x")),
        y: Number(rect?.getAttribute("y")),
        width: Number(rect?.getAttribute("width")),
        height: Number(rect?.getAttribute("height")),
        side: element.getAttribute("data-graph-port-side"),
        slotId: element.getAttribute("data-graph-port-slot-id"),
        label: label ? { x: label.x, y: label.y, width: label.width, height: label.height } : undefined,
      };
    });
  };
  const domain = await nodeRect("domain:workspace");
  const interfaces = await Promise.all([
    "interface:workspace-api",
    "interface:preferences-api",
    "interface:workspace-activity-api",
    "interface:settings-api",
  ].map(nodeRect));
  const expectedSlots = new Map([
    ["workspace-slot-1", { x: 10, y: 24 }], ["workspace-slot-2", { x: 10, y: 64 }],
    ["workspace-slot-3", { x: 10, y: 104 }], ["workspace-slot-4", { x: 10, y: 144 }],
  ]);

  assert.deepEqual({ width: domain.width, height: domain.height }, { width: 148, height: 186 });
  assert.ok(interfaces.every(node => node.width === 112 && node.height === 34), JSON.stringify(interfaces));
  assert.ok(interfaces.every(node => node.side === "right"), JSON.stringify(interfaces));
  assert.deepEqual(new Set(interfaces.map(node => node.slotId)), new Set(expectedSlots.keys()));
  assert.ok(interfaces.every(node => {
    const slot = expectedSlots.get(node.slotId);
    return slot && Math.abs(node.x - domain.x - slot.x) < 0.5 && Math.abs(node.y - domain.y - slot.y) < 0.5;
  }), JSON.stringify({ domain, interfaces }));
  assert.ok(interfaces.every(node => node.x >= domain.x && node.y >= domain.y
    && node.x + node.width <= domain.x + domain.width
    && node.y + node.height <= domain.y + domain.height), JSON.stringify({ domain, interfaces }));
  const environmentSvg = page.locator('svg[aria-label="环境依赖图"]');
  await environmentSvg.waitFor();
  const readability = await environmentSvg.evaluate(svg => {
    const frameTitle = svg.querySelector('[data-graph-node-label="environment-frame"]');
    const frameBox = frameTitle?.getBBox();
    const intersects = (a, b) => a.x < b.x + b.width && a.x + a.width > b.x
      && a.y < b.y + b.height && a.y + a.height > b.y;
    const frameTextOverlaps = [...svg.querySelectorAll("text")]
      .filter(text => text !== frameTitle)
      .filter(text => frameBox && intersects(frameBox, text.getBBox()))
      .map(text => text.getAttribute("data-graph-node-label") || "route-label");
    const domainAndPortIds = [...svg.querySelectorAll("[data-graph-node-id]")]
      .map(node => node.getAttribute("data-graph-node-id"))
      .filter(id => id !== "environment-graph" && id !== "environment-frame"
        && (id?.startsWith("domain:") || id?.startsWith("interface:")
        || id?.startsWith("boundary-interface:")));
    const frameNodeOverlaps = domainAndPortIds
      .map(id => svg.querySelector(`[data-graph-node-id="${id}"]`))
      .filter(Boolean)
      .filter(node => {
        const rect = node.querySelector(":scope > rect")?.getBBox();
        return frameBox && rect && intersects(frameBox, rect);
      })
      .map(node => node.getAttribute("data-graph-node-id"));
    const portTextOutOfBounds = ["interface:workspace-api", "interface:preferences-api",
      "interface:workspace-activity-api", "interface:settings-api"].flatMap(id => {
      const node = svg.querySelector(`[data-graph-node-id="${id}"]`);
      const rect = node?.querySelector(":scope > rect")?.getBBox();
      const text = node?.querySelector(":scope > text")?.getBBox();
      const box = value => value && { x: value.x, y: value.y, width: value.width, height: value.height };
      if (!rect || !text) return [{ id, rect: box(rect), text: box(text) }];
      return text.x < rect.x || text.y < rect.y || text.x + text.width > rect.x + rect.width
        || text.y + text.height > rect.y + rect.height ? [{ id, rect: box(rect), text: box(text) }] : [];
    });
    const root = svg.closest("[data-layout-state]");
    const backgroundLayer = svg.querySelector(':scope > g[data-graph-layer="background"]');
    const routesLayer = svg.querySelector(':scope > g[data-graph-layer="routes"]');
    const foregroundLayer = svg.querySelector(':scope > g[data-graph-layer="foreground"]');
    const paths = [...svg.querySelectorAll('g[data-graph-layer="routes"] path[data-graph-edge-id]')];
    const svgChildren = [...svg.children];
    const backgroundLayerIndex = backgroundLayer ? svgChildren.indexOf(backgroundLayer) : -1;
    const routeLayerIndex = routesLayer ? svgChildren.indexOf(routesLayer) : -1;
    const foregroundLayerIndex = foregroundLayer ? svgChildren.indexOf(foregroundLayer) : -1;
    const frameBackgroundExists = Boolean(backgroundLayer?.querySelector('[data-graph-node-background="environment-frame"]'));
    const edgeIds = [...new Set(paths.map(path => path.getAttribute("data-graph-edge-id")))].sort();
    const edgeLayering = {
      backgroundLayerIndex, routeLayerIndex, foregroundLayerIndex, frameBackgroundExists,
      pathsAboveFrame: frameBackgroundExists && backgroundLayerIndex < routeLayerIndex,
      pathsBelowNodeCardsAndText: routeLayerIndex < foregroundLayerIndex,
      visiblePaths: paths.length === 3 && paths.every(path => getComputedStyle(path).visibility !== "hidden"
        && Number(getComputedStyle(path).opacity || 1) > 0 && getComputedStyle(path).stroke !== "none"
        && path.getAttribute("d")?.trim() && path.getTotalLength() > 0),
      edgeIds,
    };
    const paintChildren = [...svg.children];
    const layerOrder = {
      backgroundLayerIndex: paintChildren.findIndex(child => child.matches('g[data-graph-layer="background"]')),
      routeLayerIndex: paintChildren.findIndex(child => child.matches('g[data-graph-layer="routes"]')),
      contentLayerIndex: paintChildren.findIndex(child => child.matches('g[data-graph-layer="foreground"]')),
    };
    const contrastRatio = (foreground, background) => {
      const luminance = color => {
        const channels = color.match(/[\d.]+/g).slice(0, 3).map(Number).map(value => value / 255)
          .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
        return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
      };
      const first = luminance(foreground), second = luminance(background);
      return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
    };
    const themeBackground = root && getComputedStyle(root).backgroundColor;
    const themeLines = paths.map(path => ({ color: getComputedStyle(path).stroke,
      width: Number.parseFloat(getComputedStyle(path).strokeWidth) }));
    const inlineVariables = ["--fe-graph-background", "--fe-graph-edge-color", "--fe-graph-edge-width"]
      .map(name => root?.style.getPropertyValue(name) || "");
    root?.style.setProperty("--fe-graph-background", "#ffffff");
    root?.style.setProperty("--fe-graph-edge-color", "#334155");
    root?.style.setProperty("--fe-graph-edge-width", "2.25");
    const lightBackground = root && getComputedStyle(root).backgroundColor;
    const lightLines = paths.map(path => ({ color: getComputedStyle(path).stroke,
      width: Number.parseFloat(getComputedStyle(path).strokeWidth) }));
    ["--fe-graph-background", "--fe-graph-edge-color", "--fe-graph-edge-width"].forEach((name, index) => {
      if (inlineVariables[index]) root?.style.setProperty(name, inlineVariables[index]);
      else root?.style.removeProperty(name);
    });
    return { frameTitle: frameBox && { x: frameBox.x, y: frameBox.y, width: frameBox.width, height: frameBox.height },
      frameTextOverlaps, frameNodeOverlaps, domainAndPortIds, portTextOutOfBounds, edgeCount: paths.length, edgeLayering,
      layerOrder,
      themeContrast: themeLines.map(line => contrastRatio(line.color, themeBackground)),
      lightContrast: lightLines.map(line => contrastRatio(line.color, lightBackground)),
      themeStrokeWidths: themeLines.map(line => line.width), lightStrokeWidths: lightLines.map(line => line.width) };
  });
  assert.deepEqual(readability.frameTextOverlaps, [], JSON.stringify(readability));
  assert.deepEqual(readability.frameNodeOverlaps, [], JSON.stringify(readability));
  assert.deepEqual(new Set(readability.domainAndPortIds), new Set([
    "domain:workspace", "domain:identity", "domain:activity",
    "interface:workspace-api", "interface:preferences-api", "interface:workspace-activity-api",
    "interface:settings-api", "interface:identity-api", "interface:activity-api",
    "interface:notice-api", // external peer Port: still a real node and route endpoint
  ]), JSON.stringify(readability));
  assert.deepEqual(readability.portTextOutOfBounds, [], JSON.stringify(readability));
  assert.equal(readability.edgeCount, 3, JSON.stringify(readability));
  assert.deepEqual(readability.edgeLayering.edgeIds, ["activity-call", "boundary-link:notice-api", "identity-call"], JSON.stringify(readability.edgeLayering));
  assert.ok(readability.edgeLayering.pathsAboveFrame && readability.edgeLayering.pathsBelowNodeCardsAndText
    && readability.edgeLayering.visiblePaths, JSON.stringify(readability.edgeLayering));
  assert.ok(readability.layerOrder.backgroundLayerIndex >= 0
    && readability.layerOrder.backgroundLayerIndex < readability.layerOrder.routeLayerIndex
    && readability.layerOrder.routeLayerIndex < readability.layerOrder.contentLayerIndex, JSON.stringify(readability.layerOrder));
  assert.ok(readability.themeContrast.every(ratio => ratio >= 7), JSON.stringify(readability));
  assert.ok(readability.lightContrast.every(ratio => ratio >= 7), JSON.stringify(readability));
  assert.ok(readability.themeStrokeWidths.every(width => width >= 2.25), JSON.stringify(readability));
  assert.ok(readability.lightStrokeWidths.every(width => width >= 2.25), JSON.stringify(readability));

  const projectSvg = page.locator('svg[aria-label="项目关系图"]');
  await projectSvg.waitFor();
  const projectLines = await projectSvg.evaluate(svg => {
    const root = svg.closest("[data-layout-state]");
    const background = root && getComputedStyle(root).backgroundColor;
    const paths = [...svg.querySelectorAll("path")];
    const luminance = color => {
      const channels = color.match(/[\d.]+/g).slice(0, 3).map(Number).map(value => value / 255)
        .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
      return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
    };
    return { count: paths.length, background, lines: paths.map(path => {
      const style = getComputedStyle(path);
      const foreground = luminance(style.stroke), backdrop = luminance(background);
      return { contrast: (Math.max(foreground, backdrop) + 0.05) / (Math.min(foreground, backdrop) + 0.05),
        width: Number.parseFloat(style.strokeWidth) };
    }) };
  });
  assert.equal(projectLines.count, 5, JSON.stringify(projectLines));
  assert.ok(projectLines.lines.every(line => line.contrast >= 7 && line.width >= 2.25), JSON.stringify(projectLines));
});

test("FreePortGraphCanvas shows one representative routing example and exposes Worker canvas controls", async () => {
  await page.locator('aside[aria-label="公开 API 目录"] nav button').nth(9).click();
  const canvases = page.locator("section[data-layout-execution='worker']");
  await assert.doesNotReject(() => canvases.first().waitFor({ state: "visible" }));
  assert.equal(await canvases.count(), 1, "the workspace shows one representative port-routing graph");
  const canvas = canvases.first();
  assert.equal(await canvas.getAttribute("data-layout-execution"), "worker");
  await page.waitForFunction(() => {
    const state = document.querySelector("section[data-layout-execution='worker']")?.getAttribute("data-free-port-canvas-state");
    return state === "ready" || state === "error";
  });
  assert.ok(["ready", "error"].includes(await canvas.getAttribute("data-free-port-canvas-state")), await canvas.innerText());
  assert.equal(await canvas.locator("[data-free-port-controls]").count(), 1);
  assert.equal(await canvas.getByRole("button", { name: "Fit graph" }).count(), 1);
  assert.equal(await page.locator('[data-free-port-viewport][aria-label="项目工作台自由端口图"]').count(), 1);
});
});
