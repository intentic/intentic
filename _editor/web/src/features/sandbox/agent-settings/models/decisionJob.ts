import { jobPins, type ModelSource, pinKinds, readyChain } from "@intentic/sandbox-contract/models/model-pins";
import type { ModelRole } from "@intentic/sandbox-contract/models/model-roles";
import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import type { SetupView } from "./modelSetups";

/**
 * The decision model a job asks before its setup's own models, as the daemon orders them (contract model-pins.ts jobPins),
 * or undefined where it asks none. A setup written empty switches its jobs off, whatever is installed.
 */
export const firstDecider = (role: ModelRole, setup: Pick<SetupView, "pins" | "derived">, sources: readonly ModelSource[]): ModelPin | undefined => {
    if (setup.pins.length === 0 && !setup.derived) {
        return undefined;
    }
    const [first] = readyChain(sources, jobPins(role, setup.pins, sources));
    return first !== undefined && pinKinds(sources, first).includes(`decisions`) ? first : undefined;
};
