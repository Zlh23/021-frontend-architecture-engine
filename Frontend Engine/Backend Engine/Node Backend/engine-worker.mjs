import { parentPort } from "node:worker_threads";

if (!parentPort) throw new Error("Algorithm B engine worker requires a parent thread.");

const [{ layoutFreePortGraphGpu }, { scoreFreePortCandidatesOnNode }] = await Promise.all([
  import("../../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/algorithmGpu/freePortLayoutGpu.ts"),
  import("../../src/ArchitectureEngine/packages/frontend-engine-ui/src/graph/algorithmGpu/freePortLayoutNodeScorer.ts"),
]);
const executor = "Node.js CPU candidate scorer";
parentPort.postMessage({ type: "ready", executor });

function toScorerInput(request) {
  return {
    ...request,
    nodeData: new Float32Array(request.nodeData),
    groupMembers: new Float32Array(request.groupMembers),
    edgePairs: new Uint32Array(request.edgePairs),
  };
}

parentPort.on("message", async message => {
  try {
    if (message.type === "layout") {
      const request = message.request;
      const result = await layoutFreePortGraphGpu(request.graph, {
        ...(request.options || {}),
        candidateScorer: scoreFreePortCandidatesOnNode,
      });
      parentPort.postMessage({ type: "layout-result", id: message.id, result: { ...result, algorithm: "B" } });
    } else if (message.type === "score") {
      const result = scoreFreePortCandidatesOnNode(toScorerInput(message.request));
      parentPort.postMessage({
        type: "score-result",
        id: message.id,
        result: { ...result, scores: Array.from(result.scores), valid: Array.from(result.valid) },
      });
    }
  } catch (error) {
    parentPort.postMessage({ type: "command-error", id: message.id, message: error instanceof Error ? error.message : String(error) });
  }
});
