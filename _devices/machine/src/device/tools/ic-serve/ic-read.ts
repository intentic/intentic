import { askIcServe } from "./ic-serve.js";
import { type IcRun, runIc, spanOf } from "../ic-run.js";

// One of the reads a background round repeats (`engine disk --json`): the resident ic's answer when it has one
// (ic-serve.ts), else runIc as before. Bounded by the same deadline either way, and a timeout says so the same way.
export const runIcRead = async (args: readonly string[], deadlineMs: number): Promise<IcRun> => {
    const served = await askIcServe(args, deadlineMs);
    if (served === "timeout") {
        return { code: 1, output: `ic did not finish within ${spanOf(deadlineMs)} and was stopped.`, timedOut: true };
    }
    return served ?? (await runIc(args, () => undefined, {}, { deadlineMs }));
};
