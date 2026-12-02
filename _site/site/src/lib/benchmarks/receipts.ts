// The benchmark receipts as text, read from the repository at build so the pages and the published runs are one set of
// files (_sandbox/sandbox/bench/ademark/results/). Only what figures.ts reads: rows, manifests, ADEMark's figures and
// the C1 request logs (for each run's length). Keys are paths under results/, the shape its tests hand it too.

import type { BenchFigures } from "@intentic/site-content/benchmarks";
import { benchFigures } from "./figures";

const RESULTS = "../../../../../_sandbox/sandbox/bench/ademark/results/";

const raw = import.meta.glob<string>(
    [
        "../../../../../_sandbox/sandbox/bench/ademark/results/ademark-v1.json",
        "../../../../../_sandbox/sandbox/bench/ademark/results/runs/*/rows.jsonl",
        "../../../../../_sandbox/sandbox/bench/ademark/results/runs/*/manifest.json",
        "../../../../../_sandbox/sandbox/bench/ademark/results/runs/*/*/C1*.capture.jsonl",
    ],
    { query: "?raw", import: "default", eager: true },
);

const files = Object.fromEntries<string>(Object.entries(raw).map(([path, text]) => [path.slice(path.indexOf(RESULTS) + RESULTS.length), text]));

/** Worked out once per build and shared by every page that quotes it. */
export const benchmarkFigures: BenchFigures = benchFigures(files);
