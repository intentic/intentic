import type { AgentJob, AgentWatch } from "@intentic/sandbox-contract/schemas/agents";
import type { IconName } from "@intentic/ui";

/** One thing a finished turn left going, as its line and its presses read it (ChatLeftRunning, LeftRunningPresses). */
export interface LeftRunningRow {
    readonly key: string;
    readonly icon: IconName;
    readonly spin: boolean;
    readonly label: string;
    readonly detail: string;
    // Said in the warning hue: a command at a prompt, which only a press or a person typing ends.
    readonly warn: boolean;
    readonly job?: AgentJob;
    readonly watch?: AgentWatch;
}

// The port Preview opens a server left for the person on; none while the sandbox has not seen it listen.
export const portOf = (job: AgentJob): number | undefined => job.ports?.[0];

// Offered only with a port to open: on 2026-11-05 four servers handed over with `ports: []` each showed the button, and
// a press did nothing at all.
export const previewable = (job: AgentJob | undefined): job is AgentJob => job?.handed === true && job.stoppedBy === undefined && portOf(job) !== undefined;
