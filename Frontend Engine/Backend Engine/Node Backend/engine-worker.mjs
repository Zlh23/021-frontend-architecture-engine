import { parentPort } from "node:worker_threads";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const addonPath = path.join(backendRoot, "native", "algorithm_b_backend_native.node");
const require = createRequire(import.meta.url);

if (!parentPort) throw new Error("Algorithm B engine worker requires a parent thread.");

try {
  const { AlgorithmBEngine } = require(addonPath);
  const engine = new AlgorithmBEngine();
  parentPort?.postMessage({ type: "ready", gpuDevice: engine.gpuDevice });
  parentPort?.on("message", message => {
    try {
      if (message.type === "layout") {
        const result = engine.layoutJson(JSON.stringify(message.request));
        parentPort?.postMessage({ type: "layout-result", id: message.id, result: JSON.parse(result) });
      } else if (message.type === "score") {
        const result = engine.scoreCandidatesJson(JSON.stringify(message.request));
        parentPort?.postMessage({ type: "score-result", id: message.id, result: JSON.parse(result) });
      }
    } catch (error) {
      parentPort?.postMessage({ type: "command-error", id: message.id, message: error instanceof Error ? error.message : String(error) });
    }
  });
} catch (error) {
  parentPort?.postMessage({ type: "startup-error", message: error instanceof Error ? error.message : String(error) });
}
