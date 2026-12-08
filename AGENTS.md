# 021 Frontend Architecture Engine

- Keep frontend source, package configuration, tests, and runtime instructions inside `Frontend Engine/`.
- Read and update `.Superwork/**/*.json` only through the configured Core MCP at `http://127.0.0.1:9664/api/mcp`.
- Keep browser UI, React components, presentation, and the same-origin API proxy in `Frontend Engine/`.
- Keep reusable public React components in `Frontend Engine/src/ArchitectureEngine/packages/frontend-engine-ui`; export supported components from that package's `src/index.ts`.
- Algorithm B's active service path is the Node.js backend. Its worker imports the shared TypeScript layout engine, scores candidates in Node.js, performs exact routing and hard-geometry acceptance, and persists versioned snapshots. Do not introduce a native runtime dependency or silently substitute another algorithm.
- Component defaults should speed up common work without imposing a product-wide visual system. Expose controlled values, CSS variables, and scoped class hooks where useful.
- Before implementation work, update the current Plan with the intended architecture and acceptance criteria.
