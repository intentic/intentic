import { performance } from "node:perf_hooks";
import type { EndpointConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import { publishRuntimeChange } from "../../seams/runtime-feed.js";
import type { DecisionRequest } from "../../engines/decision.js";
import { askSystemOne } from "./systemone.js";

// How long one decision takes on this machine, measured on the model as it finished loading rather than promised from a
// table: the jobs it is for hold somebody up (a chat waiting to open, a subagent waiting to start), and the same weights
// answer in half a second on a quiet machine and in several on a busy one.

// The size of what the jobs ask: a task of a few sentences, two questions.
const SAMPLE: DecisionRequest = {
    state: "Task handed to a subagent: read the three competitor landing pages, list what each one promises and to whom, note any price that is named, and write it up as one table with a row for each page. Change nothing in the repository.",
    questions: {
        weight: { instructions: "How much CPU and memory will this need?", options: { heavy: "Builds, tests or installs", light: "Reads, searches or writes text" } },
        kind: { instructions: "What kind of work is it?", options: { research: null, code: null, operations: null } },
    },
};
// The first answer after a load pays for paging the weights in, so it is asked and not counted; the middle of three is
// what one costs.
const TIMED = 3;
const SAMPLE_TIMEOUT_MS = 60_000;

// By weights file, since that is what the lane lists; a second entry on the same weights is the same speed.
const measured = new Map<string, number>();
export const decisionMsOf = (weights: string): number | undefined => measured.get(weights);

/** Times a decision model that has just started serving; throws where it does not answer at all. */
export const measureDecisions = async (weights: string, config: EndpointConfig, model: string, fetchImpl?: typeof fetch): Promise<number> => {
    const once = async (): Promise<number> => {
        const from = performance.now();
        await askSystemOne(config, model, SAMPLE, { signal: AbortSignal.timeout(SAMPLE_TIMEOUT_MS), ...(fetchImpl === undefined ? {} : { fetchImpl }) });
        return performance.now() - from;
    };
    await once();
    const times: number[] = [];
    for (let run = 0; run < TIMED; run += 1) {
        // one at a time: the server has one slot, and two at once would each time the other's wait
        times.push(await once());
    }
    const ms = Math.round(times.toSorted((left, right) => left - right)[Math.floor(TIMED / 2)] ?? 0);
    measured.set(weights, ms);
    publishRuntimeChange("local-models");
    return ms;
};
