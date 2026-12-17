import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { Worker } from "node:worker_threads";
import path from "node:path";
import { fileURLToPath } from "node:url";

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const frontendRoot = path.resolve(backendRoot, "..");
const host = process.env.ALGORITHM_B_HOST || "127.0.0.1";
const port = Number(process.env.ALGORITHM_B_PORT || "3022");
const maxBodyBytes = 12 * 1024 * 1024;
const maxQueuedJobs = 32;
const cacheFormats = {
  B: "algorithm-b-node-job-v1",
};
const algorithmCacheVersions = {
  B: "algorithm-b-node-packing-v82",
};
const cacheRoot = path.resolve(process.env.ALGORITHM_B_CACHE_DIR || path.join(backendRoot, "data", "layout-cache"));
const jobsRoot = path.join(cacheRoot, "jobs");
const records = new Map();
const pending = [];
const waitingCommands = new Map();
let commandSequence = 0;
let activeCommand = null;
let queueInitialized = false;
let executor = null;
let workerError = null;
const { buildAlgorithmBExamples, algorithmBExampleSearch } = await import(path.join(frontendRoot, "src", "app", "algorithmBExamples.shared.mjs"));
const { measureFreePortNodeSize } = await import(path.join(frontendRoot, "src", "ArchitectureEngine", "packages", "frontend-engine-ui", "src", "graph", "freePortCore", "freePortNodeSize.mjs"));
const projectGraphFixture = JSON.parse(await readFile(path.join(frontendRoot, "Test", "fixtures", "project-graph-019.json"), "utf8"));
const moducutFixture = JSON.parse(await readFile(path.join(frontendRoot, "Test", "fixtures", "moducut-backend-route-failure.json"), "utf8"));
const capturedBackend = JSON.parse(await readFile(path.join(frontendRoot, "Test", "fixtures", "superwork-backend-019.json"), "utf8"));
const denseBackend = JSON.parse(await readFile(path.join(frontendRoot, "Test", "fixtures", "moducut-windows-backend.json"), "utf8"));
const exampleCatalog = buildAlgorithmBExamples(projectGraphFixture, measureFreePortNodeSize, moducutFixture, capturedBackend, denseBackend).map(example => {
  const layoutRequest = { contractVersion: 1, graph: example.graph, options: algorithmBExampleSearch };
  return { id: example.id, label: example.label, graph: example.graph, options: algorithmBExampleSearch, request: layoutRequest, hash: requestHash(layoutRequest) };
});
const selectedSeedExampleIds = new Set((process.env.ALGORITHM_B_SEED_EXAMPLES || "").split(",").map(id => id.trim()).filter(Boolean));
const shouldSeedExample = example => selectedSeedExampleIds.size === 0 || selectedSeedExampleIds.has(example.id);
const selectedSeedHashes = new Set(exampleCatalog.filter(shouldSeedExample).map(example => example.hash));

const worker = new Worker(new URL("./engine-worker.mjs", import.meta.url), {
  execArgv: ["--experimental-strip-types", "--disable-warning=ExperimentalWarning"],
  resourceLimits: { maxOldGenerationSizeMb: 512, stackSizeMb: 8 },
});

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function requestHash(request, algorithm = "B") {
  return createHash("sha256").update(cacheFormats[algorithm]).update("\0").update(algorithmCacheVersions[algorithm]).update("\0").update(canonical(request)).digest("hex");
}

function jobPath(hash) { return path.join(jobsRoot, `${hash}.json`); }

async function persist(record) {
  const temporary = path.join(jobsRoot, `.${record.hash}.${process.pid}.tmp`);
  await writeFile(temporary, JSON.stringify(record));
  await rename(temporary, jobPath(record.hash));
}

function snapshot(record, cacheHit = false) {
  return {
    hash: record.hash,
    status: record.status,
    cacheHit,
    ...(record.result === undefined ? {} : { result: record.result }),
    ...(record.error === undefined ? {} : { error: record.error }),
  };
}

async function seedExampleJobs() {
  for (const example of exampleCatalog) {
    if (!shouldSeedExample(example)) continue;
    let record = records.get(example.hash);
    if (!record) {
      try { record = JSON.parse(await readFile(jobPath(example.hash), "utf8")); }
      catch {}
    }
    if (record?.algorithm === "B" && record.hash === example.hash && requestHash(record.request) === example.hash) {
      if (record.status === "queued" || record.status === "running") {
        record.status = "queued";
        delete record.error;
        await persist(record);
        if (!pending.some(item => item.kind === "layout" && item.hash === example.hash)) pending.push({ kind: "layout", id: ++commandSequence, hash: example.hash, request: example.request });
      }
      records.set(example.hash, record);
      continue;
    }
    record = { algorithm: "B", hash: example.hash, status: "queued", request: example.request };
    await persist(record);
    records.set(example.hash, record);
    pending.push({ kind: "layout", id: ++commandSequence, hash: example.hash, request: example.request });
  }
  const reproductionHash = exampleCatalog.find(example => example.id === "moducut-windows-backend")?.hash;
  if (reproductionHash) pending.sort((a, b) => Number(b.hash === reproductionHash) - Number(a.hash === reproductionHash));
  void pump();
}

function exampleSnapshots() {
  return exampleCatalog.map(example => {
    const record = records.get(example.hash);
    return {
      id: example.id,
      label: example.label,
      graph: example.graph,
      options: example.options,
      hash: example.hash,
      status: record?.status || "queued",
      ...(record?.status === "completed" && record.result ? { result: record.result } : {}),
      ...(record?.status === "failed" && record.error ? { error: record.error } : {}),
    };
  });
}

function validateRequest(request) {
  if (!request || typeof request !== "object" || Array.isArray(request)) return "Request body must be a JSON object.";
  if (request.contractVersion !== 1) return `unsupported Algorithm B contractVersion ${String(request.contractVersion)}; expected 1`;
  const graph = request.graph;
  if (!graph || !Array.isArray(graph.nodes) || graph.nodes.length < 1 || graph.nodes.length > 64) return "Algorithm B accepts 1 to 64 Nodes.";
  if (!Array.isArray(graph.edges) || graph.edges.length < 1 || graph.edges.length > 256) return "Algorithm B accepts 1 to 256 relationships.";
  if (graph.containerGroups !== undefined && !Array.isArray(graph.containerGroups)) return "graph.containerGroups must be an array.";
  const options = request.options ?? {};
  if (!options || typeof options !== "object" || Array.isArray(options)) return "options must be a JSON object.";
  if (options.spacing !== undefined && (!Number.isFinite(options.spacing) || options.spacing <= 0)) return "options.spacing must be a finite positive number.";
  const population = options.population ?? 512, generations = options.generations ?? 6, finalists = options.finalists ?? 8;
  if (!Number.isInteger(population) || population < 64 || population > 2048 || !Number.isInteger(generations) || generations < 1 || generations > 12 || !Number.isInteger(finalists) || finalists < 1 || finalists > 12) return "Algorithm B options exceed the supported search bounds.";
  return null;
}

function sendCommand(type, request) {
  return new Promise((resolve, reject) => {
    const id = ++commandSequence;
    waitingCommands.set(id, { resolve, reject });
    pending.push({ kind: type, id, request });
    void pump();
  });
}

async function pump() {
  if (!queueInitialized || activeCommand || !executor || workerError) return;
  const command = pending.shift();
  if (!command) return;
  activeCommand = command;
  if (command.kind === "layout") {
    const record = records.get(command.hash);
    if (!record) { activeCommand = null; void pump(); return; }
    record.status = "running";
    record.error = undefined;
    try { await persist(record); }
    catch (error) { record.status = "failed"; record.error = `cannot persist running Algorithm B job: ${error instanceof Error ? error.message : String(error)}`; activeCommand = null; void persist(record).finally(pump); return; }
  }
  worker.postMessage({ type: command.kind, id: command.id, request: command.request });
}

worker.on("message", async message => {
  if (message.type === "ready") {
    executor = message.executor;
    workerError = null;
    void pump();
    return;
  }
  if (message.type === "startup-error") {
    workerError = message.message;
    return;
  }
  const command = activeCommand;
  if (!command || command.id !== message.id) return;
  activeCommand = null;
  const waiting = waitingCommands.get(message.id);
  waitingCommands.delete(message.id);
  if (message.type === "command-error") {
    if (command.kind === "layout") {
      const record = records.get(command.hash);
      if (record) {
        record.status = "failed";
        record.error = message.message;
        record.result = undefined;
        try { await persist(record); } catch {}
      }
    }
    waiting?.reject(new Error(message.message));
  } else if (message.type === "layout-result") {
    const record = records.get(command.hash);
    if (record) {
      record.status = "completed";
      record.result = message.result;
      record.error = undefined;
      try { await persist(record); }
      catch (error) { record.status = "failed"; record.result = undefined; record.error = `layout finished but cache persistence failed: ${error instanceof Error ? error.message : String(error)}`; }
    }
    waiting?.resolve(message.result);
  } else if (message.type === "score-result") waiting?.resolve(message.result);
  void pump();
});

worker.on("error", error => {
  workerError = error.message;
  const command = activeCommand;
  activeCommand = null;
  if (command?.kind === "layout") {
    const record = records.get(command.hash);
    if (record) { record.status = "failed"; record.error = `Algorithm B worker failed: ${error.message}`; void persist(record); }
  }
  for (const [id, waiting] of waitingCommands) { waiting.reject(error); waitingCommands.delete(id); }
});

async function restoreJobs() {
  await mkdir(jobsRoot, { recursive: true });
  for (const name of await readdir(jobsRoot)) {
    if (!name.endsWith(".json")) continue;
    try {
      const record = JSON.parse(await readFile(path.join(jobsRoot, name), "utf8"));
      if (!/^[a-f\d]{64}$/iu.test(record.hash) || !record.request) continue;
      if (record.algorithm !== "B" || requestHash(record.request) !== record.hash) continue;
      if (record.status === "queued" || record.status === "running") { record.status = "queued"; delete record.error; await persist(record); }
      records.set(record.hash, record);
      if (record.status === "queued" && (selectedSeedExampleIds.size === 0 || selectedSeedHashes.has(record.hash))) pending.push({ kind: "layout", id: ++commandSequence, hash: record.hash, request: record.request });
    } catch { /* Ignore malformed cache files; a fresh request can regenerate them. */ }
  }
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    request.on("data", chunk => {
      total += chunk.length;
      if (total > maxBodyBytes) { reject(Object.assign(new Error("Request body exceeds 12 MB."), { status: 413 })); request.destroy(); return; }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

function json(response, status, value) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(value));
}

async function handle(request, response) {
  const url = new URL(request.url || "/", `http://${request.headers.host || `${host}:${port}`}`);
  const method = request.method || "GET";
  if (url.pathname === "/health" && method === "GET") {
    return json(response, 200, { service: "021-algorithm-b-node-backend", buildVersion: "0.8.0", algorithm: "B", ready: Boolean(executor && !workerError), executor, error: workerError });
  }
  if (url.pathname === "/v1/algorithm-b/examples" && method === "GET") {
    return json(response, 200, { examples: exampleSnapshots() });
  }
  if (url.pathname === "/v1/algorithm-b/layout" && method === "POST") {
    const body = await readBody(request);
    let layoutRequest;
    try { layoutRequest = JSON.parse(body); } catch { return json(response, 400, { error: "Invalid JSON request." }); }
    const validationError = validateRequest(layoutRequest);
    if (validationError) return json(response, 400, { error: validationError });
    if (!executor || workerError) return json(response, 503, { error: workerError || "Node.js Algorithm B worker is unavailable." });
    const hash = requestHash(layoutRequest);
    let record = records.get(hash);
    if (!record) {
      try {
        record = JSON.parse(await readFile(jobPath(hash), "utf8"));
        records.set(hash, record);
      } catch {}
    }
    if (record) return json(response, 200, snapshot(record, record.status === "completed"));
    if (pending.filter(item => item.kind === "layout").length >= maxQueuedJobs) return json(response, 503, { error: "Algorithm B background queue is full; retry after a queued layout completes." });
    record = { algorithm: "B", hash, status: "queued", request: layoutRequest };
    try { await persist(record); }
    catch (error) { return json(response, 500, { error: `cannot persist Algorithm B job: ${error instanceof Error ? error.message : String(error)}` }); }
    records.set(hash, record);
    const id = ++commandSequence;
    pending.push({ kind: "layout", id, hash, request: layoutRequest });
    void pump();
    return json(response, 202, snapshot(record));
  }
  const layoutMatch = url.pathname.match(/^\/v1\/algorithm-b\/layout\/([a-f\d]{64})$/iu);
  if (layoutMatch && method === "GET") {
    const hash = layoutMatch[1].toLowerCase();
    let record = records.get(hash);
    if (!record) {
      try { record = JSON.parse(await readFile(jobPath(hash), "utf8")); records.set(hash, record); }
      catch { return json(response, 404, { error: `Algorithm B layout job '${hash}' was not found.` }); }
    }
    return json(response, 200, snapshot(record, record.status === "completed"));
  }
  if (url.pathname === "/v1/algorithm-b/layout/cache/clear" && method === "POST") {
    const body = await readBody(request);
    let layoutRequest;
    try { layoutRequest = JSON.parse(body); } catch { return json(response, 400, { error: "Invalid JSON request." }); }
    const validationError = validateRequest(layoutRequest);
    if (validationError) return json(response, 400, { error: validationError });
    const hash = requestHash(layoutRequest), record = records.get(hash);
    if (record && (record.status === "queued" || record.status === "running")) return json(response, 409, { error: "cannot clear an Algorithm B layout while it is queued or running" });
    records.delete(hash);
    try { await rm(jobPath(hash)); return json(response, 200, { hash, cleared: true }); }
    catch (error) { if (error?.code === "ENOENT") return json(response, 200, { hash, cleared: Boolean(record) }); return json(response, 500, { error: `cannot clear Algorithm B cache record: ${error instanceof Error ? error.message : String(error)}` }); }
  }
  if (url.pathname === "/v1/algorithm-b/score-candidates" && method === "POST") {
    const body = await readBody(request);
    let scoreRequest;
    try { scoreRequest = JSON.parse(body); } catch { return json(response, 400, { error: "Invalid JSON request." }); }
    if (!executor || workerError) return json(response, 503, { error: workerError || "Node.js Algorithm B worker is unavailable." });
    try { return json(response, 200, await sendCommand("score", scoreRequest)); }
    catch (error) { return json(response, 422, { error: error instanceof Error ? error.message : String(error) }); }
  }
  return json(response, 404, { error: "Algorithm B backend route not found." });
}

await restoreJobs();
await seedExampleJobs();
queueInitialized = true;
void pump();
const server = createServer((request, response) => {
  void handle(request, response).catch(error => {
    if (response.headersSent) { response.destroy(error); return; }
    json(response, error?.status || 500, { error: error instanceof Error ? error.message : String(error) });
  });
});
server.listen(port, host, () => process.stdout.write(`[backend] Algorithm B Node service listening on http://${host}:${port}\n`));

for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => {
  server.close();
  void worker.terminate();
  process.exit(0);
});

