import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../src/", import.meta.url);

test("021 exports one dark semantic theme that hosts can override by palette or Domain accent", async () => {
  const [theme, manifest, globals, showcase, usage] = await Promise.all([
    readFile(new URL("ArchitectureEngine/packages/frontend-engine-ui/src/theme.css", root), "utf8"),
    readFile(new URL("ArchitectureEngine/packages/frontend-engine-ui/package.json", root), "utf8"),
    readFile(new URL("app/globals.css", root), "utf8"),
    readFile(new URL("app/StyleShowcase.tsx", root), "utf8"),
    readFile(new URL("ArchitectureEngine/packages/frontend-engine-ui/USAGE.md", root), "utf8"),
  ]);
  const exports = JSON.parse(manifest).exports;

  assert.equal(exports["./theme.css"], "./src/theme.css", "theme stylesheet is a public package resource");
  assert.match(globals, /@import\s+"@021\/frontend-engine-ui\/theme\.css"/);
  assert.match(theme, /color-scheme:\s*dark/);
  assert.match(theme, /--ui-canvas:\s*#18181b/);
  assert.match(theme, /--ui-surface:\s*#11151b/);
  assert.match(theme, /--ui-text:\s*#f4f4f5/);
  assert.match(theme, /--ui-text-muted:\s*#8b949e/);
  assert.match(theme, /--fe-card-accent:\s*var\(--domain-accent, var\(--ui-accent\)\)/);
  assert.match(theme, /--fe-focus-color:\s*var\(--domain-accent, var\(--ui-accent\)\)/);
  assert.match(theme, /--fe-detail-background:\s*var\(--ui-surface\)/);
  assert.match(theme, /--fe-free-port-background:\s*var\(--ui-surface\)/);
  assert.match(theme, /--ui-scroll-track-opacity:\s*0/);
  assert.match(theme, /--ui-scroll-thumb-hover-opacity:\s*\.62/);
  assert.match(showcase, /@021\/frontend-engine-ui\/theme\.css/);
  assert.match(showcase, /--domain-accent/);
  assert.match(usage, /--color-domain-\*/);
  assert.doesNotMatch(showcase, /"--ui-canvas": "#f3f1ec"/);
});
