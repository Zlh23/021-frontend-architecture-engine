import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { after, before, describe, test } from "node:test";
import { chromium } from "playwright";

const baseUrl = process.env.FE_TEST_BASE_URL || "http://127.0.0.1:3221";
const ownsServer = !process.env.FE_TEST_BASE_URL;
const testDistDir = `.next-test-${process.pid}`;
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
      await page.goto(baseUrl);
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
  const viewport = page.locator('[data-testid="scroll-fade-demo"]');
  const region = viewport.locator("xpath=..");
  await page.getByRole("button", { name: "Add nested content" }).click();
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

test("SelectMenu keeps custom content, constrains its portal, and restores focus on Escape", async () => {
  const trigger = page.getByRole("button", { name: "Example layout" });
  await trigger.click();
  const menu = page.getByRole("listbox", { name: "Example layout" });
  await menu.waitFor();
  assert.match(await menu.innerText(), /Current/);
  const bounds = await menu.evaluate(element => {
    const rect = element.getBoundingClientRect();
    return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height, viewportWidth: innerWidth, viewportHeight: innerHeight };
  });
  assert.ok(bounds.left >= 0 && bounds.right <= bounds.viewportWidth, JSON.stringify(bounds));
  assert.ok(bounds.top >= 0 && bounds.bottom <= bounds.viewportHeight, JSON.stringify(bounds));
  assert.equal(Math.round(bounds.width), 260);

  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });
  assert.equal(await trigger.evaluate(element => element === document.activeElement), true);

  await trigger.click();
  await page.locator("h1").click();
  await menu.waitFor({ state: "detached" });
});

test("Environment graph preserves fixed Domain size and renders Ports only in declared slots", async () => {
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
  const environmentSvg = page.locator('svg[aria-label="Environment dependency graph"]');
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
      if (!rect || !text) return [id];
      return text.x < rect.x || text.y < rect.y || text.x + text.width > rect.x + rect.width
        || text.y + text.height > rect.y + rect.height ? [id] : [];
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

  const projectSvg = page.locator('svg[aria-label="Project relationship graph"]');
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

test("FreePortGraphCanvas renders every Playground graph from a Worker and exposes host interactions", async () => {
  const canvases = page.locator("section[data-layout-execution='worker']");
  await assert.doesNotReject(() => canvases.first().waitFor({ state: "visible" }));
  await page.waitForFunction(() => [...document.querySelectorAll("section[data-layout-execution='worker']")]
    .every(canvas => canvas.getAttribute("data-free-port-canvas-state") === "ready"), null, { timeout: 30_000 });
  const results = await canvases.evaluateAll(elements => elements.map(canvas => {
    const routes = [...canvas.querySelectorAll("path[data-port-edge-id]")];
    const malformed = routes.flatMap(route => {
      const points = route.getAttribute("data-route-points").split(/\s+/).map(pair => pair.split(",").map(Number));
      return points.slice(1).map((point, index) => Math.abs(point[0] - points[index][0]) > 0.01 && Math.abs(point[1] - points[index][1]) > 0.01 ? route.getAttribute("data-port-edge-id") : null).filter(Boolean);
    });
    const viewport = canvas.querySelector("[data-free-port-viewport]").getBoundingClientRect(), svg = canvas.querySelector("[data-free-port-svg]").getBoundingClientRect();
    const label = canvas.querySelector("[data-free-port-viewport]")?.getAttribute("aria-label") || "";
    return { id: label.replace(/ free-port graph$/, "").toLowerCase().replaceAll(" ", "-"), state: canvas.getAttribute("data-free-port-canvas-state"), routes: routes.length,
      edgeIds: routes.map(route => route.getAttribute("data-port-edge-id")), crossings: Number(canvas.querySelector("[data-crossing-count]")?.getAttribute("data-crossing-count")), malformed,
      hasWorkerMarker: canvas.getAttribute("data-layout-execution") === "worker", hasFrame: Boolean(canvas.querySelector("[data-container-group-id]")), hasControls: Boolean(canvas.querySelector("[data-free-port-controls]")),
      fitBounds: svg.left >= viewport.left - 1 && svg.top >= viewport.top - 1 && svg.right <= viewport.right + 1 && svg.bottom <= viewport.bottom + 1 };
  }));
  assert.deepEqual(results.map(result => result.id), ["project-workbench", "event-distribution", "data-pipeline", "release-automation", "checkout-flow"]);
  assert.deepEqual(results.map(result => result.routes), [11, 7, 4, 4, 6]);
  assert.ok(results.every(result => result.edgeIds.length === new Set(result.edgeIds).size && result.malformed.length === 0 && result.hasWorkerMarker && result.hasControls), JSON.stringify(results));
  assert.ok(results.every(result => result.fitBounds), `every initial fitted SVG must remain inside its measured viewport: ${JSON.stringify(results)}`);
  assert.ok(results.filter(result => result.id !== "project-workbench").every(result => result.hasFrame), JSON.stringify(results));

  const unconnectedPort = canvases.first().locator('[data-port-id="project-data:unconnected-api"]');
  assert.equal(await unconnectedPort.count(), 1);
  assert.equal(await unconnectedPort.isVisible(), true);
  assert.equal(await unconnectedPort.getAttribute("data-port-direction"), "unconnected");
  assert.equal(await unconnectedPort.locator("text").textContent(), "Unconnected API");
  assert.equal(await unconnectedPort.evaluate(port => port.closest("[data-free-port-node-id]")?.getAttribute("data-free-port-node-id")), "project-data");
  assert.equal(results[0].routes, 11, "declaring an unconnected Port does not invent a route");
  assert.ok(results[0].edgeIds.includes("snapshot-workspace"), "an existing caller edge remains rendered");

  const first = canvases.first();
  await first.locator("[data-free-port-node-id]").first().click();
  await page.getByText(/^Free-port selection: Node:/).waitFor();
  const zoom = first.locator("[data-free-port-zoom]");
  const before = await zoom.textContent();
  await first.getByRole("button", { name: "Zoom in" }).click();
  await page.waitForFunction(value => document.querySelector("[aria-label='Project workbench free-port graph'] [data-free-port-zoom]")?.textContent !== value, before);
  await first.getByRole("button", { name: "Fit graph" }).click();
});
});
