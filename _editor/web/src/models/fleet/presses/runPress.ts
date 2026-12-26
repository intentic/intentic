import { type AgentRunPick, runPickOf } from "@intentic/sandbox-contract/schemas/agent-run-pick";
import type { AgentRunPicker } from "@intentic/ui";

/** What a run button's press carries to a route that starts the agent itself. */
export interface RunPress {
    readonly pick?: NonNullable<AgentRunPick>;
    readonly sendAt?: number;
    readonly sendAtReopen?: true;
}

/**
 * The press as the wire takes it. The job's own model is left for the sandbox to resolve, which can then go down the
 * job's list; it is named only where the reader chose another, or where the run is booked for that model's reopen.
 */
export const runPressOf = (picker: Pick<AgentRunPicker, `model` | `overridden` | `booking`>): RunPress => {
    const model = picker.model.value;
    const booking = picker.booking.value;
    const named = picker.overridden.value || (booking !== undefined && model.model !== ``);
    return { ...(named ? { pick: runPickOf(model) } : {}), ...booking };
};
