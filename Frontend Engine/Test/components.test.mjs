import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { after, before, test } from "node:test";
import { chromium } from "playwright";

const baseUrl = "http://127.0.0.1:3221";
const testDistDir = `.next-test-${process.pid}`;
let server;
let browser;
let page;
let setupError;
let serverOutput = "";

before(async () => {
  server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", "3221"], {
    env: { ...process.env, FE_TEST_DIST_DIR: testDistDir },
    stdio: ["ignore", "ignore", "pipe"],
  });
  server.stderr.setEncoding("utf8");
  server.stderr.on("data", chunk => { serverOutput += chunk; });
  for (let attempt = 0; attempt < 90; attempt += 1) {
    if (server.exitCode !== null) { setupError = new Error(`Next dev server exited with ${server.exitCode}: ${serverOutput.trim()}`); break; }
    try { if ((await fetch(baseUrl)).ok) break; } catch { /* Wait for the dev server to start. */ }
    await delay(500);
  }
  if (!setupError) {
    try {
      browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_BIN, args: ["--no-sandbox"] });
      page = await browser.newPage({ viewport: { width: 1100, height: 850 } });
      await page.goto(baseUrl);
    } catch (error) { setupError = error; }
  }
});

after(async () => {
  await browser?.close();
  if (server && server.exitCode === null) {
    server.kill("SIGTERM");
    await new Promise(resolve => server.once("exit", resolve));
  }
  rmSync(testDistDir, { recursive: true, force: true });
});

test("ScrollFadeViewport tracks deeply nested mutations, scroll position, and overflow mode", async t => {
  if (setupError) { t.skip(`Browser environment unavailable: ${setupError.message}`); return; }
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

test("SelectMenu keeps custom content, constrains its portal, and restores focus on Escape", async t => {
  if (setupError) { t.skip(`Browser environment unavailable: ${setupError.message}`); return; }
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

test("Environment graph packs interfaces inside their Domain without stretching the frame", async t => {
  if (setupError) { t.skip(`Browser environment unavailable: ${setupError.message}`); return; }
  const nodeRect = async id => {
    const rect = page.locator(`[data-graph-node-id="${id}"] > rect`);
    await rect.waitFor();
    return rect.evaluate(element => ({
      x: Number(element.getAttribute("x")),
      y: Number(element.getAttribute("y")),
      width: Number(element.getAttribute("width")),
      height: Number(element.getAttribute("height")),
    }));
  };
  const domain = await nodeRect("domain:workspace");
  const interfaces = await Promise.all([
    "interface:workspace-api",
    "interface:preferences-api",
    "interface:workspace-activity-api",
    "interface:settings-api",
  ].map(nodeRect));
  const gaps = interfaces.slice(1).map((node, index) => node.y - (interfaces[index].y + interfaces[index].height));
  const domainBottom = domain.y + domain.height;
  const interfaceBottom = interfaces.at(-1).y + interfaces.at(-1).height;

  assert.ok(interfaces.every(node => Math.abs(node.x - interfaces[0].x) < 0.5), JSON.stringify(interfaces));
  assert.ok(gaps.every(gap => gap >= 7.5 && gap <= 8.5), JSON.stringify(gaps));
  assert.ok(interfaces[0].y >= domain.y + 24, JSON.stringify({ domain, interfaces }));
  assert.ok(domainBottom - interfaceBottom <= 12, JSON.stringify({ domain, interfaces }));
  assert.ok(domainBottom - interfaceBottom >= 7, JSON.stringify({ domain, interfaces }));
});
