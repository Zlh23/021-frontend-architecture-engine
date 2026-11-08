# Reusable UI package

`@021/frontend-engine-ui` contains React building blocks for Next.js projects. It provides behavior and useful visual defaults while leaving product structure, content, colors, and business logic to the consuming project.

## Components

- `ResizableSplit` lays out two regions side by side or vertically. `defaultSize` is the first region's initial share from `0` to `1`; `minFirst` and `minSecond` set minimum sizes in pixels. Pass `size` and `onSizeChange` when the parent owns the layout state. Pointer and keyboard resizing are supported.
- `Tabs` accepts an `items` list with an `id`, `label`, and `content`. Use `defaultValue` for internal state or `value` with `onValueChange` for parent-controlled state. Labels and panel content are React nodes.
- `ScrollFadeViewport` provides an independently scrolling viewport and shows top/bottom fades only when the viewport's computed `overflow-y` is `auto` or `scroll` and content overflows. It tracks scroll, window resize, viewport and descendant size changes, and nested content/text/attribute mutations. Its ref targets the scrolling `HTMLDivElement`; div attributes and `onScroll` are forwarded to it.
- `SelectMenu` accepts options with a label, optional description, and optional disabled state. Use `value` plus `onValueChange` for a controlled value, or `defaultValue` for internal state. The portal menu follows viewport scroll and resize, fits the available viewport, opens above when that side has more useful space, closes on outside pointer or Escape, and restores focus to its trigger after selection or Escape. `menuWidth` accepts `"trigger"`, `"content"` (default; at least trigger width, capped at 420px when the trigger fits), or a pixel number. `menuMaxHeight`, `viewportPadding`, and `menuGap` tune placement constraints; defaults are 320px, 12px, and 5px.

All components accept scoped class hooks. For `ScrollFadeViewport`, `className` targets its wrapper, `viewportClassName` the scroll container, `contentClassName` the inner content, and `edgeClassName`/`topEdgeClassName`/`bottomEdgeClassName` the fade overlays. `--fe-fade-background` and `--fe-fade-size` configure the fade. `SelectMenu` exposes root, trigger, menu, and option class hooks; `renderTriggerContent(state)` and `renderOption(option, state)` customize inner presentation while the component retains button/listbox behavior. Trigger content state contains `selectedOption`, `placeholder`, and `open`. Option state (`SelectMenuOptionState`, also exported from the package root) contains `selected`, `active`, and `disabled`. Select border, radius, colors, focus ring, option highlight, description color, and menu shadow use scoped `--fe-*` variables. Menu width, max height, viewport padding, and trigger-to-menu gap use the props above. No global theme is required.

```tsx
import { ScrollFadeViewport, SelectMenu } from "@021/frontend-engine-ui";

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
  menuMaxHeight={320}
  menuClassName="workspace-menu"
/>
```

The sample page includes a nested-content toggle and a custom SelectMenu option renderer to show these extension points.

## Add 021 as a Git submodule

Add the 021 repository as a Git submodule at a stable path such as `vendor/021-frontend-architecture-engine`. Include `vendor/021-frontend-architecture-engine/Frontend Engine/src/ArchitectureEngine/packages/*` in the consuming project's npm `workspaces`, add `"@021/frontend-engine-ui": "0.1.0"` to dependencies, and run `npm install`. These two components are public exports from `@021/frontend-engine-ui`; their CSS Modules are bundled through the component imports, so no separate stylesheet import is needed. In a Next.js App Router project, add the package name to `transpilePackages` if that project’s bundler does not already transpile workspace packages. React and React DOM 19 or newer are peer dependencies.

Import the needed components from `@021/frontend-engine-ui`. Keep project-specific styling and behavior in the consuming project.

## Contribute a reusable improvement

From the consuming project, enter the 021 submodule and create a branch from its current commit. Make and verify the change in the consuming project, then commit and push the reusable change to the 021 repository. Return to the consuming project and commit the updated submodule reference. Project-specific adaptations stay in the consuming repository; only changes that make sense for other projects go upstream.
