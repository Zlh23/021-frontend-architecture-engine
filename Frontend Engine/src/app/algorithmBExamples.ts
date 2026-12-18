import denseBackend from "../../Test/fixtures/moducut-windows-backend.json";
import capturedBackend from "../../Test/fixtures/superwork-backend-019.json";
import fixture from "../../Test/fixtures/project-graph-019.json";
import moducutFixture from "../../Test/fixtures/moducut-backend-route-failure.json";
import cursorBridgeGroupBoundary from "../../Test/fixtures/cursor-bridge-group-boundary.json";
import { measureFreePortNodeSize, type FreePortGraph } from "@021/frontend-engine-ui";
import { buildAlgorithmBExamples, algorithmBExampleSearch } from "./algorithmBExamples.shared.mjs";

type AlgorithmBExample = { id: string; label: string; graph: FreePortGraph };

export const algorithmBExamples = [
  ...buildAlgorithmBExamples(fixture, measureFreePortNodeSize, moducutFixture, capturedBackend, denseBackend),
  { id: "cursor-bridge-group-boundary", label: "Cursor Bridge · Group 内部连线边界回归", graph: cursorBridgeGroupBoundary },
] as AlgorithmBExample[];
export const ALGORITHM_B_EXAMPLE_SEARCH = algorithmBExampleSearch;
