import type { BootProgress } from "@intentic/sandbox-contract/events/system-events";
import type { BootReport } from "@intentic/sandbox-contract/netd-wire";
import { BOOT_AREAS, type BootArea, bootAreaState, type BootAreaState, type BootStepFault } from "@intentic/sandbox-contract/protocol/boot-areas";
import { opt } from "../../opt.js";

// Which steps of a boot each area waits for (sandbox-contract boot-areas.ts), and what can be said of an area while they
// run. Pure: boot.ts holds the steps' states and the clocks.

/**
 * What netd is told with every pong while an area is closed (netd-wire `BootReport`): the areas, and the step they wait
 * for, the one that ran out of its time where one did. Undefined once every area is open.
 */
export const bootReport = (boot: BootProgress): BootReport | undefined => {
    const opening = BOOT_AREAS.filter((area) => bootAreaState(boot, area) === "opening");
    if (opening.length === 0) {
        return undefined;
    }
    const step = boot.steps.find(({ overdue }) => overdue === true) ?? boot.steps.find(({ state }) => state === "running");
    return { opening, overdue: step?.overdue === true, ...opt("step", step?.label) };
};

/** What a step declares of the areas and of its own time, beside the order boot-order.ts reads. */
export interface BootStepPlan {
    readonly key: string;
    readonly label: string;
    // The steps above this one it waits for; absent waits for every one of them, as in boot-order.ts.
    readonly after?: readonly string[];
    // The areas that read or run something this step leaves; they wait for it, and for what it waits for. Absent is every
    // area: a step nobody thought about holds them all, as every step did before the areas.
    readonly opens?: readonly BootArea[];
    // How long it may run before it is named, and, where the areas are on, failed. Absent is no limit.
    readonly deadlineMs?: number;
    // Why nothing may start beside it when it runs on past its deadline and could not be stopped: its areas then stay
    // closed, saying this. Absent where a late end is harmless.
    readonly keepsClosed?: string;
    // Left out of this boot, so no area waits for it on its own account. What waits for it still waits for its waits.
    readonly skipped?: boolean;
}

/** How a step stands, as far as an area cares. */
export type StepStanding = "waiting" | "overdue" | "well" | "failed" | "timed out";

export type StepStandings = ReadonlyMap<string, StepStanding>;

const over = (standing: StepStanding | undefined): boolean => standing === "well" || standing === "failed" || standing === "timed out";

/** Each step with everything it waits for, directly and through `after`, itself included. */
export const stepReach = (steps: readonly BootStepPlan[]): ReadonlyMap<string, ReadonlySet<string>> => {
    const reach = new Map<string, ReadonlySet<string>>();
    for (const { key, after } of steps) {
        const waits = after ?? [...reach.keys()];
        const reached = waits.flatMap((name) => {
            const through = reach.get(name);
            if (through === undefined) {
                throw new Error(`boot step '${key}' waits for '${name}', which is not a step above it`);
            }
            return [...through];
        });
        reach.set(key, new Set([key, ...reached]));
    }
    return reach;
};

/** Every step each area waits for: the ones that name it, and whatever those wait for. */
export const areaWaits = (steps: readonly BootStepPlan[]): ReadonlyMap<BootArea, ReadonlySet<string>> => {
    const reach = stepReach(steps);
    return new Map(
        BOOT_AREAS.map((area) => {
            const named = steps.filter(({ opens, skipped }) => skipped !== true && (opens === undefined || opens.includes(area)));
            return [area, new Set(named.flatMap(({ key }) => [...(reach.get(key) ?? [])]))] as const;
        }),
    );
};

export const areaState = (waits: ReadonlySet<string>, standings: StepStandings): BootAreaState => {
    const all = [...waits].map((key) => standings.get(key));
    if (!all.every(over)) {
        return "opening";
    }
    return all.some((standing) => standing === "failed" || standing === "timed out") ? "degraded" : "open";
};

/** A time a person reads: "45 seconds", "10 minutes". */
export const spokenTime = (ms: number): string => {
    const [count, unit] = ms < 120_000 ? [Math.round(ms / 1000), "second"] : [Math.round(ms / 60_000), "minute"];
    return `${String(count)} ${unit}${count === 1 ? "" : "s"}`;
};

// What went wrong with one step, or undefined while nothing has.
const faultOf = ({ label, deadlineMs, keepsClosed }: BootStepPlan, standing: StepStanding | undefined, byArea: boolean): string | undefined => {
    const limit = spokenTime(deadlineMs ?? 0);
    if (standing === "failed") {
        return `“${label}” failed.`;
    }
    if (standing === "timed out") {
        return `“${label}” did not finish in ${limit} and was stopped.`;
    }
    if (standing === "overdue") {
        const still = `“${label}” is still running past its ${limit}`;
        return byArea && keepsClosed !== undefined ? `${still} and could not be stopped: ${keepsClosed}.` : `${still}.`;
    }
    return undefined;
};

/** The steps that failed or ran out of time, each with the areas that waited for it. */
export const bootFaults = (
    steps: readonly BootStepPlan[],
    waits: ReadonlyMap<BootArea, ReadonlySet<string>>,
    standings: StepStandings,
    byArea: boolean,
): readonly BootStepFault[] =>
    steps.flatMap((step) => {
        const why = faultOf(step, standings.get(step.key), byArea);
        return why === undefined ? [] : [{ step: step.key, areas: BOOT_AREAS.filter((area) => waits.get(area)?.has(step.key) === true), why }];
    });
