import fixture from "../../Test/fixtures/project-graph-019.json";
import { measureFreePortNodeSize, type FreePortGraph } from "@021/frontend-engine-ui";
import { buildAlgorithmBExamples, algorithmBExampleSearch } from "./algorithmBExamples.shared.mjs";

type AlgorithmBExample = { id: string; label: string; graph: FreePortGraph };

export const algorithmBExamples = buildAlgorithmBExamples(fixture, measureFreePortNodeSize) as AlgorithmBExample[];
export const ALGORITHM_B_EXAMPLE_SEARCH = algorithmBExampleSearch;
