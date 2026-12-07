# Algorithm B Rust backend

The Rust service owns Algorithm B's candidate search and exact layout acceptance. `wgpu` scores candidate Node placements on the selected hardware GPU; Rust performs exact Port geometry, orthogonal route search, lane and Group clearance checks, Port-order/side refinement, compaction, and snapshot serialization. The browser sends a versioned graph request and renders the returned snapshot through the shared FreePort canvas.

## Development

From `Frontend Engine/`, run:

```sh
npm run dev
```

This starts the Rust service, waits for `/health` to report a ready GPU-backed Algorithm B, and then starts Next.js. Ctrl+C stops both processes. `npm run dev:next` starts only Next.js and is intended for frontend-only work when a Rust backend is already running.

The Rust service listens on `127.0.0.1:3022` by default. Set `ALGORITHM_B_PORT` to change its port and `ALGORITHM_B_BACKEND_URL` to change the same-origin Next.js proxy target.

Completed Algorithm B results are stored as one JSON file per normalized request hash under `Backend Engine/data/layout-cache/jobs/` by default. Set `ALGORITHM_B_CACHE_DIR` to place this local cache elsewhere. The hash includes the complete graph, options, contract version, and the Algorithm B cache version. Repeated identical requests reuse the persisted result. A cache miss is enqueued as a backend job and returns immediately; queued/running requests are deduplicated by hash. Queued or running jobs are recovered after a backend restart, and result writes use an atomic rename.

## API

- `GET /health` reports service readiness, algorithm identity, and selected GPU.
- `POST /v1/algorithm-b/layout` accepts `contractVersion: 1`, a FreePort graph, and bounded search options; it returns `{ hash, status, cacheHit, result?, error? }` immediately. A cache hit returns `completed`; a miss returns `queued` or `running`.
- `GET /v1/algorithm-b/layout/{hash}` returns the persisted job state and, when complete, the complete Algorithm B layout snapshot and timing metadata.
- `POST /v1/algorithm-b/score-candidates` scores a bounded candidate batch with the GPU compute pipeline.

The job becomes `failed` when no candidate passes exact geometry checks. It does not substitute a browser layout or another algorithm.

## Production build

Build the standalone service from this directory with `cargo build --release`. Run `target/release/algorithm-b-backend` alongside the Next.js server and set `ALGORITHM_B_BACKEND_URL` on the Next.js process when the service is not at its default local address.
