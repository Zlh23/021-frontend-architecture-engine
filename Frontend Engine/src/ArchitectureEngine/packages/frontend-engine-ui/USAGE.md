# Reusable UI package

`@021/frontend-engine-ui` contains React building blocks for Next.js projects. The included `theme.css` establishes the shared dark theme used by the 021 pages and matches 019's dark surfaces and text contrast. Hosts can override semantic tokens globally or on a component subtree; graph node and edge identity colors remain data-driven.

The public API catalog at `/style-showcase` has one entry per public component or stylesheet export: `WorkspaceLayout`, `Tabs`, `SelectMenu`, `ScrollFadeViewport`, `SelectableCard`, `DetailPanel`, `Disclosure`, `ActionButton`, `GraphCanvas`, `FreePortGraphCanvas`, `Graph Layout Client`, and `Theme CSS`. Each entry has its own readable example space. Workspace layout is one Provider/Tree API. Graph algorithms, route diagnostics, ModuCut, and fan-out examples stay inside the graph API spaces because they describe those APIs' behavior.

## Package entry points

Import the workspace layout tree from `@021/frontend-engine-ui/layout`. This entry exports only `WorkspaceLayoutProvider`, `WorkspaceLayoutTree`, and their layout state/definition types. It does not load or re-export either graph canvas. Import `GraphCanvas` from `@021/frontend-engine-ui/graph-canvas`, and `FreePortGraphCanvas` from `@021/frontend-engine-ui/free-port-graph-canvas`. Graph data types and layout algorithms come from `@021/frontend-engine-ui/algorithms`; controls come from `@021/frontend-engine-ui/controls`. The package root is an aggregate entry point when a host intentionally wants several APIs together.

## Transparent scrollbars

Import `@021/frontend-engine-ui/transparent-scrollbars.css` once from the host application's root stylesheet entry to apply the shared scrollbar appearance to native scroll containers. Scroll tracks and corners stay transparent; the thumb remains visible and gains contrast on hover and active drag. The browser continues to provide scrolling, pointer dragging, touchpad/touch, and keyboard behavior. The stylesheet is opt-in and does not change overflow or layout.

## Shared dark theme and color API

Import `@021/frontend-engine-ui/theme.css` once at the host application's root. It supplies dark surface, text, border, accent, focus, component-state, graph-canvas, fade, and scrollbar tokens. `theme.css` and `transparent-scrollbars.css` are separate opt-in resources; import the theme to enable the default colors and import scrollbar styling when the host wants the package's transparent native scrollbar treatment.

The `--ui-*` variables are the host palette: `--ui-canvas`, `--ui-surface`, `--ui-surface-raised`, and `--ui-surface-recessed`; `--ui-text` and `--ui-text-muted`; `--ui-border` and `--ui-border-strong`; `--ui-accent` and `--ui-accent-subtle`; status colors; spacing/radius/shadow; and separate scrollbar thumb opacity values. The `--fe-*` variables tune a component's semantic roles: `--fe-tab-*`, `--fe-select-*`, `--fe-card-*`, `--fe-detail-*`, `--fe-disclosure-*`, `--fe-action-*`, `--fe-splitter-*`, `--fe-fade-*`, and `--fe-graph-*`. Defaults connect component tokens to `--ui-*` tokens, so changing the palette updates the whole package. Set a `--fe-*` value on a wrapper to override just that control subtree.

For per-Domain or per-Environment colors, define `--domain-accent` on the matching host container. Tabs, card selection borders, focus rings, splitters, and primary actions resolve their accent from `--domain-accent` before falling back to `--ui-accent`. This lets an existing color system such as 019's `--color-domain-*` palette flow into 021 without copying the palette into each component:

```css
.domain-project-data { --domain-accent: var(--color-domain-7); }
.domain-project-validation { --domain-accent: var(--color-domain-2); }
```

## Components

- `WorkspaceLayoutProvider` and `WorkspaceLayoutTree` are the public workspace layout API. The tree creates accessible, pointer-draggable and keyboard-adjustable dividers from one nested definition; the host renders named regions and can optionally persist the `{ splits }` state. There is no separate public divider or two-pane splitter API.
- `Tabs` accepts an `items` list with an `id`, `label`, and `content`. Use `defaultValue` for internal state or `value` with `onValueChange` for parent-controlled state. Labels and panel content are React nodes.
- `SelectableCard` is a semantic button with title, optional subtitle/description, and a `selected` state. Use `onClick` to update selection in the host; the component exposes the state through `aria-pressed` and `data-state`.
- `DetailPanel` provides a header, optional eyebrow and action slot, body, and optional footer. The host supplies its data and any nested controls.
- `Disclosure` wraps native expandable details. It accepts a React-node `title`, children, and an optional `defaultOpen`; each disclosure controls its own open state.
- `ActionButton` is a styled native button. It supports primary/secondary variants and forwards standard button attributes, including `disabled`, event handlers, and accessible labels.
- `ScrollFadeViewport` provides an independently scrolling viewport and shows top/bottom fades only when the viewport's computed `overflow-y` is `auto` or `scroll` and content overflows. It tracks scroll, window resize, viewport and descendant size changes, and nested content/text/attribute mutations. Its ref targets the scrolling `HTMLDivElement`; div attributes and `onScroll` are forwarded to it.
- `SelectMenu` accepts options with a label, optional description, and optional disabled state. Use `value` plus `onValueChange` for a controlled value, or `defaultValue` for internal state. The portal menu follows viewport scroll and resize, fits the available viewport, opens above when that side has more useful space, closes on outside pointer or Escape, and restores focus to its trigger after selection or Escape. `menuWidth` accepts `"trigger"`, `"content"` (default; at least trigger width, capped at 420px when the trigger fits), or a pixel number. `menuAlign="start"|"end"` aligns the matching trigger edge and switches edges when viewport space requires it. `menuMaxHeight`, `viewportPadding`, and `menuGap` tune placement constraints; defaults are 320px, 12px, and 5px.

## Build one usable workspace

Import `WorkspaceLayoutProvider` and `WorkspaceLayoutTree` from `@021/frontend-engine-ui/layout`; import controls used inside the regions from `@021/frontend-engine-ui/controls`.

Use `WorkspaceLayoutProvider` and `WorkspaceLayoutTree` as the workbench structure. Define the navigation, editor, and activity regions in one nested split tree; the tree creates its accessible dividers between those regions. Put `Tabs`, `SelectMenu`, and `ScrollFadeViewport` inside the regions they serve. This makes separators part of the working layout and gives each control a place in the same workflow, instead of displaying isolated control cards. Persist the provider's `{ splits }` value in host storage and give every split a stable `id`.

```tsx
const activityLayout = {
  id: "editor-activity", axis: "vertical", sizes: [.7, .3], minSizes: [320, 140],
  cascade: true, labels: ["编辑器", "活动"],
  children: [{ region: "editor" }, { region: "activity" }],
};
const workbench = {
  id: "workbench", axis: "horizontal", sizes: [.24, .76], minSizes: [200, 500],
  cascade: true, labels: ["导航", "工作区"],
  children: [{ region: "navigation" }, { region: "workspace", layout: activityLayout }],
};

<WorkspaceLayoutProvider
  definitions={workbench}
  readPersistedLayout={() => JSON.parse(localStorage.getItem("workbench-layout") ?? "null")}
  writePersistedLayout={value => localStorage.setItem("workbench-layout", JSON.stringify(value))}
>
  <WorkspaceLayoutTree definition={workbench} renderRegion={renderRegion} />
</WorkspaceLayoutProvider>
```

In `renderRegion`, return the supplied nested tree for `workspace`, place a `Tabs` editor in `editor`, and put a scrolling activity/history view in `activity`. Keep enough height and width around the tree to satisfy its declared `minSizes`. The Provider and Tree own the divider mechanics so callers define regions and content instead of assembling low-level layout controls.

The components that support styling expose scoped class hooks. For `ScrollFadeViewport`, `className` targets its wrapper, `viewportClassName` the scroll container, `contentClassName` the inner content, and `edgeClassName`/`topEdgeClassName`/`bottomEdgeClassName` the fade overlays. `--fe-fade-background` and `--fe-fade-size` configure the fade. `SelectMenu` exposes root, trigger, menu, and option class hooks; `renderTriggerContent(state)` and `renderOption(option, state)` customize inner presentation while the component retains button/listbox behavior. Trigger content state contains `selectedOption`, `placeholder`, and `open`. Option state (`SelectMenuOptionState`, also exported from the package root) contains `selected`, `active`, and `disabled`. Select border, radius, colors, focus ring, option highlight, description color, and menu shadow use scoped `--fe-*` variables. Menu width, max height, viewport padding, and trigger-to-menu gap use the props above. `FreePortGraphCanvas` accepts `className` and `style`; its canvas surface, control surface, text, borders, focus, and status colors use `--fe-free-port-*` variables, while node/edge colors remain part of graph data.

## Apply the 021 theme

The live unified theme can be previewed from `/style-showcase` → **Theme CSS**. Import the theme and transparent scrollbar resources from the host's root stylesheet:

```css
@import "@021/frontend-engine-ui/transparent-scrollbars.css";
@import "@021/frontend-engine-ui/theme.css";
```

The theme defines the `--ui-*` host palette and component tokens. Keep it at the host's root to share defaults; define `--domain-accent` or selected `--fe-*` variables on a component wrapper for local colors. Scrollbar track opacity remains `0` (transparent); thumb opacity is controlled separately by `--ui-scroll-thumb-opacity`, `--ui-scroll-thumb-hover-opacity`, and `--ui-scroll-thumb-active-opacity`. Fade color and opacity are separate: `--fe-fade-background` supplies the local surface and the fade gradient ends at `transparent`.

`GraphCanvas` accepts the exported `--fe-graph-*` variables and also supports per-instance `className`, `svgClassName`, and `style`. `FreePortGraphCanvas` accepts per-instance `className` and `style` for frame and control colors; graph node and edge colors remain supplied by graph data. The theme supplies UI tokens, not host data or a complete application shell.

```tsx
import { ScrollFadeViewport, SelectMenu } from "@021/frontend-engine-ui/controls";

<ScrollFadeViewport
  className="activity"
  viewportClassName="activity__viewport"
  contentClassName="activity__content"
  edgeClassName="activity__fade"
>
  {items.map(item => <ActivityItem key={item.id} item={item} />)}
</ScrollFadeViewport>

<SelectMenu
  ariaLabel="Choose a workspace"
  options={workspaces}
  value={workspaceId}
  onValueChange={setWorkspaceId}
  menuWidth={260}
  menuAlign="end"
  menuMaxHeight={320}
  menuClassName="workspace-menu"
/>
```

The sample page gives every component a separate API entry and a readable demonstration area. The WorkspaceLayout example only demonstrates named regions, nested resizing, and saved proportions; selection cards, detail panels, disclosure, and action buttons are shown on their own pages. The menu example is aligned to the end edge like a right-side workbench toolbar.

## Relationship graph engine

`@021/frontend-engine-ui/graph-canvas` exports `GraphCanvas` and its rendering types. `@021/frontend-engine-ui/algorithms` exports `createGraphLayoutClient`, `GraphLayoutRequest`, `GraphLayoutResult`, and geometry helpers. The graph API accepts ELK-compatible serializable candidates. The host adapts business records into nodes and edges, supplies measured sizes and available viewport dimensions, and owns every label, node renderer, color, and style.

```tsx
"use client";

import { GraphCanvas } from "@021/frontend-engine-ui/graph-canvas";
import type { GraphLayoutRequest } from "@021/frontend-engine-ui/algorithms";

const request: GraphLayoutRequest = {
  mode: "project",
  viewport: { width: 920, height: 520 },
  candidates: [projectGraphCandidate],
  measuredNodeSizes: { "environment:workspace": { width: 180, height: 64 } },
  options: { strategy: "layered-project-map" },
};

<GraphCanvas
  request={request}
  ariaLabel="Project relationships"
  renderNode={(node, bounds) => <ProjectNode node={node} bounds={bounds} />}
  className="project-graph"
  edgeClassName="project-graph__edge"
/>;
```

`renderNode(node, bounds, phase)` is called in two SVG passes. The `background` pass is drawn before routes and should return only opaque fills; the `content` pass is drawn after routes and should return card outlines, labels, and interactive content. This keeps routes visible over Environment/Domain fills while keeping text and card edges readable. The graph root is a layout wrapper and is not emitted as a visible node. Without a custom renderer, GraphCanvas uses the same background/route/content order with its default node styles.

`GraphCanvas` measures its own inner viewport with `ResizeObserver`. The request's `viewport` is an initial adapter hint; the canvas replaces it with the measured width and height and updates each candidate's `elk.aspectRatio`. Resize changes settle for 220ms before a new Worker request is sent. The measured dimensions are part of the cache key, so a size change reuses a prior matching result or calculates a new layout. Layout initially fits the graph. After a resize or same-graph layout change, the canvas preserves the user's relative zoom and pan as far as the visibility bounds allow; a new graph identity starts fitted. Set `graphKey` when the host needs to define graph identity explicitly.

The default controls support Fit, zoom out, and zoom in. Drag only blank viewport or canvas background to pan; use the wheel to zoom around the pointer. SVG node and edge renderers retain normal pointer hit testing and React event bubbling, so a node can handle its own click without triggering pan. The canvas does not capture pointers that start on rendered content. When the viewport itself is focused, `+`/`=` and `-` zoom, `0` or `Home` fits, and arrow keys pan (`Shift` plus an arrow moves farther). Key events from interactive descendants are left to the host renderer. `showControls={false}` hides the buttons while preserving wheel, pointer, and keyboard controls. The controls expose button labels and a live zoom percentage. Use `controlsClassName`, `buttonClassName`, and `viewportClassName`, plus the scoped `--fe-graph-controls-*`, `--fe-graph-button-*`, and `--fe-graph-focus-color` variables to style them.

SVG paint order is canvas backdrop, container backgrounds, Node fills and borders, Group/Node border cutouts, edge paths, shared junction marks and arrowheads, then Node/Port labels and foreground content. Draw each Node border once, before its cutout and route; redrawing it after paths hides the cutout where an edge crosses the Node boundary. `renderNode(node, bounds, phase)` receives `phase: "background"` for nodes that own children and `phase: "content"` for every node. Render a container's opaque fill/stroke only during `background`, and its title or foreground decoration during `content`; leaf renderers can keep their complete card (including its fill) in `content`. This keeps paths visible over nested container fills while port cards and text remain legible above the paths. The phase is based on graph hierarchy, not node IDs or host business data. `renderEdge(edge, path, index)` keeps the same edge/path/segment inputs and paints in the path layer.

Default Environment edge paths use a 2.25-unit non-scaling stroke in dark slate (`#334155`) for light backgrounds. Hosts can tune `--fe-graph-edge-color` and `--fe-graph-edge-width`; the 021 dark example uses a pale stroke (`#e2e8f0`) against its dark canvas.

Mark an interactive SVG node with `data-graph-interactive` (recommended) or a semantic role/tab stop; the default `interactiveElementSelector` recognizes those markers and common controls. Customize that selector when the renderer uses another host convention. Give keyboard-operable SVG nodes a `tabIndex`, an accessible name and a role, then handle Enter/Space in the renderer. Pan starts only on the blank canvas backdrop or empty viewport, so interactive content never needs to sacrifice click or keyboard behavior to support navigation. The project example makes its nodes focusable and selectable with click, Enter, and Space.

For host-owned navigation, attach the exported `GraphCanvasHandle` ref. `fitView()` restores the fitted view, `setZoom(zoom)` applies an absolute canvas zoom, and `panBy(x, y)` moves by viewport pixels. `onViewChange` receives `{ zoom, panX, panY }`; the exported `graphFitScale`, `graphPanLimits`, `clampGraphViewTransform`, and `graphZoomAtPoint` functions support custom controls with the same fit and visibility rules.

The Next.js examples use this complete canvas interaction for both the project relationship map and the Environment detail graph. Their host code owns business adapters, node content, labels, and colors.

`mode: "project"` lays out candidates and ranks them by route completeness, crossings, overlap, aspect fit, and node density. `mode: "environment"` treats the host's node sizes and Port slot geometry as immutable input, searches bounded Domain placements and legal Port permutations, routes orthogonal paths in the Worker, then runs an independent hard-constraint verifier. These identifiers carry layout semantics only; they do not prescribe the host's business schema or visible content.

`FreePortGraphCanvas` renders the persisted Algorithm B layout and can calculate it in a Web Worker when no backend snapshot is supplied. Declare one optional node container Group with its `id` and visible `label` in `containerGroups`, then assign member Nodes with `containerGroupId`. The stored layout derives the Group bounds from member Node bounds and spacing; Nodes without that ID remain external and preserve clearance from the Group boundary. A Group does not resize Nodes or alter Port groups, sides, slots, or routes. The current contract supports at most one container Group per graph.

Initial Group member positions are seeded as a compact, centered cluster rather than stretched across the available canvas. During zero-crossing compaction, candidate layouts preserve bend count first, then prefer smaller Group bounds before minimizing total route length and overall graph footprint. The Group frame retains the configured spacing and title clearance around its actual member Nodes.

Free-position routing treats the spacing value as the minimum clearance between route centerlines, not only as a parallel-lane gap. Candidate scoring measures closest approach between every pair of horizontal and vertical segments, including perpendicular near-misses at corners; crossing count remains the first routing objective, and clearance penalty breaks ties. Candidate generation also considers offset lanes around nearby route bends so the router can move away from a corner while searching.

The example renderer cuts a small canvas-background rectangle into a Group frame or Node border wherever a routed connection crosses it, then paints the connection over that cutout. Keep the border below the cutout and route; this makes the border read as interrupted by the connection instead of being drawn through it.

Environment graphs use `environment-frame`, `domain:<id>`, `interface:<id>`, `peer-environment:<id>` or `peer-external-environment:<id>`, and `interface-junction:<id>` for an explicit shared branch. Boundary links use edge IDs beginning with `boundary-link:`; shared trunks use `interface-fanout-trunk:`. Mark a modeled boundary Interface with `graphBoundary: true`.

Every Interface Port must declare its fixed side and starting slot. Its owning Domain or peer container declares the immutable legal local slot coordinates:

```ts
const domain: GraphInputNode = {
  id: "domain:orders",
  width: 240,
  height: 160,
  graphPortSlots: [
    { id: "orders-slot-1", x: 12, y: 36, side: "right" },
    { id: "orders-slot-2", x: 12, y: 82, side: "right" },
  ],
  children: [
    { id: "interface:orders-read", x: 12, y: 36, width: 210, height: 32,
      graphPortConstraint: { side: "right", slotId: "orders-slot-1" } },
    { id: "interface:orders-write", x: 12, y: 82, width: 210, height: 32,
      graphPortConstraint: { side: "right", slotId: "orders-slot-2" } },
  ],
};
```

The input `width` and `height` fix the Domain and Port dimensions. The layout may move a whole Domain and may exchange Ports among that owner's declared slots on the same side. It does not resize a Domain, change a Port's dimensions or owner, invent a slot, or slide a Port along a side. The route endpoint is the exact center point on the Port's declared side. Slot coordinates should include the host's desired card spacing; there is no separate spacing-tuning option.

`GraphLayoutResult` is discriminated. `status: "success"` includes `graph` only after all requested relationships have exactly one complete path and the independent verifier finds valid endpoints, unchanged fixed geometry, legal Port slots, no sibling overlap, no route crossing, and no unrelated-node/container hit. `status: "infeasible"` has no graph to render; it includes `diagnostics`, conflicting relationship IDs in `conflicts`, and `searchComplete: false`. This means the bounded search found no verified result; it is not a proof that no continuous-coordinate drawing exists. The engine never converts a missing route into a successful graph by clearing its `sections`.

Search is deliberately bounded and heuristic. ELK Layered provides initial candidate placements; Port permutations are exhaustive only through four connected Ports in one group, larger groups use pairwise exchanges, Domain-slot placement considers a bounded set of permutations, fanout placement tests a bounded set of junction candidates, and orthogonal routing searches a finite obstacle-derived visibility grid. Feasible layouts are ranked only after verification by path length, bends, compactness, and viewport use. A bounded search miss returns infeasible/search exhausted with implicated relationships, not a claim of mathematical infeasibility. A success is guaranteed only to satisfy the verifier's modeled constraints.

The constraint hierarchy follows the Feature research: ELK Layered's crossing minimization is an optimization heuristic, not a zero-crossing or fixed-port feasibility guarantee ([ELK Layered](https://eclipse.dev/elk/reference/algorithms/org-eclipse-elk-layered.html), [Constraining the Model](https://eclipse.dev/elk/blog/posts/2023/23-01-09-constraining-the-model.html)). Hegemann and Wolff's 2023 pipeline separates initial layout, overlap removal, routing, edge ordering, and nudging, so those stages require joint verification ([A Simple Pipeline for Orthogonal Graph Drawing](https://arxiv.org/abs/2309.01671)). Fixed ports and nested obstacles add their own feasibility constraints; see [Extending Partial Orthogonal Drawings](https://jgaa.info/index.php/jgaa/article/download/paper573/2408/2215).

### Worker, lifecycle, and cache

`GraphCanvas` creates its layout client in `useEffect`, so importing the package from a Next.js Server Component does not construct a Worker or access browser globals. The client starts a dedicated module Worker with `new Worker(new URL("./graphLayout.worker.ts", import.meta.url), { type: "module" })`. The Worker imports ELK and runs both ELK layout and Environment route optimization. The main thread sends cloned serializable requests through `postMessage`; it does not call the ELK or route engine. For direct use, call `createGraphLayoutClient()` from a browser-only effect, call its asynchronous `layout(request, signal)` method, and call `destroy()` during cleanup. One client owns one Worker; request IDs isolate overlapping calls. Aborting suppresses that request's result; destroying the client terminates its Worker and rejects pending calls. Layout search already executing inside the Worker is not preempted by an abort signal, but its result is discarded.

The bounded module-level LRU keeps at most 8 entries and 5 MiB. `graphLayoutCacheKey(request)` canonicalizes object key order and includes the constrained-layout engine version, mode, complete candidate graph (including relation IDs, fixed sizes, Port sides/slots and ELK configuration), viewport width and height, measured node sizes, and caller layout options. Changing any of these inputs produces a cache miss. Cached results are cloned before being returned so consumers cannot mutate later cache hits. Keep the request JSON-serializable; callbacks belong in `renderNode`/`renderEdge`, not in the request.

`GraphCanvas` owns one layout client and Worker for its mounted lifetime, discards responses from aborted or superseded requests, and only renders a result whose full cache key still matches its current input. On unmount it aborts its current request and terminates its Worker. It accepts `renderNode` and `renderEdge` callbacks plus `className`, `svgClassName`, `nodeClassName`, `edgeClassName`, and `style`; the default geometry uses scoped `--fe-graph-*` custom properties and does not impose node content or a product theme.

### Free-position graphs and fixed Ports

`@021/frontend-engine-ui/free-port-graph-canvas` exports `FreePortGraphCanvas`. Import `FreePortGraph` and other graph data types from `@021/frontend-engine-ui/algorithms`. Without a host-provided snapshot, the canvas runs the GPU-native Algorithm B in a dedicated module Worker. The Worker requires WebGL2, `OffscreenCanvas`, and a hardware GPU; if these are unavailable, layout fails visibly and does not switch to another algorithm. Hosts that precompute and persist layouts can pass a matching `layoutSnapshot` and keep `layoutSnapshotLoading` true while waiting; this prevents browser computation. Do not start a layout during render or from a browser event handler.

```tsx
"use client";

import { FreePortGraphCanvas } from "@021/frontend-engine-ui/free-port-graph-canvas";
import type { FreePortGraph } from "@021/frontend-engine-ui/algorithms";

const graph: FreePortGraph = {
  nodes: [
    { id: "client", label: "Client", color: "#8dd3c7", width: 180, height: 72, groups: [{ id: "client-out", portIds: ["request"], portLabels: { request: "Request" }, order: "fixed", direction: "output" }] },
    { id: "service", label: "Service", color: "#80b1d3", width: 180, height: 72, groups: [{ id: "service-in", portIds: ["request-in"], portLabels: { "request-in": "Request" }, order: "fixed", direction: "input" }] },
  ],
  edges: [{ id: "request-link", label: "Request", sourcePortId: "request", targetPortId: "request-in" }],
};

<FreePortGraphCanvas
  graph={graph}
  ariaLabel="Service boundary graph"
  onSelect={({ kind, id }) => setSelection({ kind, id })}
  onLayout={result => recordLayout(result)}
/>
```

The public props are `graph`, optional `className` and `style` hooks, `layoutSnapshot`, `layoutSnapshotLoading`, `layoutSnapshotStatusMessage`, `layoutSnapshotFailed`, `ariaLabel`, `onSelect`, and `onLayout`. `onSelect` receives `{ kind: "node" | "port", id }`: node selections use `FreePortNode.id`, and Port selections use the stable ID declared in its owning group's `portIds`. The graph carries node/Port labels and optional node colors; node and edge identity colors stay data-driven while frame, controls, status, and focus colors use semantic CSS variables. Canvas dimensions and spacing are fixed by the component. The component measures its viewport only for Fit and zoom. It provides pointer panning, wheel zoom, keyboard navigation, Fit, and +/- controls. `onLayout` receives the initial/optimized result and its stable `FreePortLayoutSnapshot` after local Worker completion. A host may pass a precomputed snapshot; `layoutSnapshotLoading` suppresses local computation, and the optional message/failure props describe the host's pending state.

FreePort layout uses Algorithm B as its only layout search. B evaluates node-position populations on WebGL2, then performs exact port assignment, orthogonal routing, geometry acceptance, and compaction in the same Worker. Hard geometry failure is reported to the host; there is no algorithm fallback. The public graph contract permits zero or one Group: ungrouped graphs stay ungrouped, and an explicitly declared Group keeps its members and boundary constraints. Hosts may persist a `FreePortLayoutSnapshot` returned by `onLayout` and pass it back through `layoutSnapshot`. Its stable key covers the normalized graph, Algorithm B version, GPU search settings, and fixed spacing; viewport size does not affect the key. Matching snapshots bypass Worker computation. 021 does not choose the host's filesystem persistence strategy; a host can generate and save snapshots when graph documents are discovered or changed, then expose them as read-only data to the canvas.

Put node labels and colors on each node, Port labels in the owning group's `portLabels`, and relationship labels on edges. `FreePortGraphCanvasProps` has no size, spacing, or renderer overrides; hosts may use the documented / hooks for frame and control colors. The canvas renders fixed Node/Port/Group/Edge shapes, exact Port anchors, route gradients, and border gaps where routes cross Groups or Nodes. A `FreePortEdge` uses either one `targetPortId` for an ordinary relation or `targetPortIds` with at least two distinct IDs for a single-source fanout. Set `bidirectional: true` on either a Port Edge or Node Edge to render an arrow at both ends while keeping one logical edge, one route, one edge ID, and one source-to-target gradient. Without the flag, the existing one-way rendering is unchanged. A fanout remains one logical edge: the layout creates one shared trunk, one private visible junction, and a branch to each real target Port. The junction is route geometry only; it is not a Node, Domain, Interface, selectable item, or separately labeled relation. The same source Port cannot feed multiple logical edges, target Ports cannot be shared by different edges, and many-to-one/many-to-many relations are rejected. Crossing and route scoring compares one fanout as one relationship, while checking its complete sections against other relationships. Node and Port selections share the `onSelect` callback and discriminated `kind` value; callback IDs are the corresponding stable graph IDs.

The Next.js playground demonstrates project and Environment graphs with labels and colors carried in graph data. It uses only the public graph, accessibility, and business callback props.

## Add 021 as a Git submodule

Add the 021 repository as a Git submodule at a stable path such as `vendor/021-frontend-architecture-engine`. Include `vendor/021-frontend-architecture-engine/Frontend Engine/src/ArchitectureEngine/packages/*` in the consuming project's npm `workspaces`, add `"@021/frontend-engine-ui": "0.1.0"` to dependencies, and run `npm install`. These two components are public exports from `@021/frontend-engine-ui`; their CSS Modules are bundled through the component imports, so no separate stylesheet import is needed. In a Next.js App Router project, add the package name to `transpilePackages` if that project’s bundler does not already transpile workspace packages. React and React DOM 19 or newer are peer dependencies.

Import the needed components from `@021/frontend-engine-ui`. Keep project-specific styling and behavior in the consuming project.

## Contribute a reusable improvement

From the consuming project, enter the 021 submodule and create a branch from its current commit. Make and verify the change in the consuming project, then commit and push the reusable change to the 021 repository. Return to the consuming project and commit the updated submodule reference. Project-specific adaptations stay in the consuming repository; only changes that make sense for other projects go upstream.
