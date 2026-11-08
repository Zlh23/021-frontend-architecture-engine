# 021 Frontend Architecture Engine

- Keep project source, package configuration, tests, and runtime instructions inside `Frontend Engine/`.
- Read and update `.Superwork/**/*.json` only through the configured Core MCP at `http://127.0.0.1:9664/api/mcp`.
- Use Next.js App Router as the base. Keep framework-specific routing and server behavior in Next.js unless a documented requirement proves its built-in capabilities insufficient.
- Keep reusable public React components in `Frontend Engine/src/ArchitectureEngine/packages/frontend-engine-ui`; export supported components from that package's `src/index.ts`.
- Component defaults should speed up common work without imposing a product-wide visual system. Expose controlled values, CSS variables, and scoped class hooks where useful.
- Before implementation work, update the current Plan with the intended architecture and acceptance criteria.
