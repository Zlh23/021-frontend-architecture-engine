# Algorithm B Node.js backend

The active Algorithm B service is a Node.js HTTP server. It owns request validation, job scheduling and deduplication, progress snapshots, persistent hash caching, cache clearing, and health reporting. CPU-heavy layout work runs off the HTTP event loop in a Node.js `worker_threads` worker.

The worker loads the existing Algorithm B GPU/layout engine through a Node-API native module. This keeps the current `wgpu` search and exact routing implementation intact while moving the service runtime and job lifecycle to Node.js. There is no Rust REST server in the active path. Algorithm D remains archived outside this project and is not part of this service.

## Development

From `Frontend Engine/`, run:

```sh
npm run dev
```

The launcher builds the native Algorithm B module, starts the Node.js service, waits until `/health` reports a ready GPU engine, and then starts Next.js. Ctrl+C stops both child processes. `npm run dev:next` starts only Next.js for frontend work when a Node.js backend is already running.

The backend listens on `127.0.0.1:3022` by default. Set `ALGORITHM_B_HOST` and `ALGORITHM_B_PORT` to configure its bind address. `ALGORITHM_B_BACKEND_URL` configures the Next.js proxy target.

Completed results are stored as one JSON file per normalized request hash under `Backend Engine/data/layout-cache/jobs/` by default. Set `ALGORITHM_B_CACHE_DIR` to place the local cache elsewhere. The hash includes the full graph, options, contract version, and Algorithm B cache version. Identical requests reuse the saved result. A cache miss is queued and returns immediately; queued and running jobs are deduplicated by hash. Queued or running jobs resume after a backend restart, and result writes use an atomic rename.

## API

- `GET /health` reports service readiness, Algorithm B identity, and selected GPU.
- `POST /v1/algorithm-b/layout` accepts `contractVersion: 1`, a FreePort graph, and bounded search options; it immediately returns `{ hash, status, cacheHit, result?, error? }`. A cache hit returns `completed`; a miss returns `queued` or `running`.
- `GET /v1/algorithm-b/layout/{hash}` returns the saved job state and, when complete, the full Algorithm B snapshot and timing metadata.
- `POST /v1/algorithm-b/layout/cache/clear` clears one inactive request result.
- `POST /v1/algorithm-b/score-candidates` sends a bounded candidate batch to the GPU engine.

The job becomes `failed` when the exact Algorithm B engine cannot find a valid layout within its configured search budget. It does not substitute a browser layout or another algorithm.

## Build and run

From `Frontend Engine/`:

```sh
npm run backend:build
npm run backend:start
```

`backend:build` uses Cargo to produce the Node-API module under `Backend Engine/native/`. `backend:start` runs only the Node.js HTTP/job service; the standalone Rust REST entry point is no longer part of the build or startup path.
