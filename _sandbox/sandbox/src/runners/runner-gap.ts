import type { RunnerFacts } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { hardwareLackWords, readHardwareNeeds, runnerHardware } from "../environment/hardware/hardware-needs.js";
import { lackingRunners, parentNixPackages } from "../environment/nix/nix-runner-gap.js";

/**
 * Every runner known to lack what this sandbox's environment provides or needs, by id, with the clause that says what:
 * its hardware (environment/hardware/hardware-needs.ts) and its Nix packages (environment/nix/nix-runner-gap.ts). No work
 * nobody placed goes to one, whoever places it: a child, a heavy command, a session the composer would start there.
 * `root` is this sandbox's workspace.
 */
export const runnersLacking = async (
    root: string,
    runners: readonly { readonly id: string; readonly facts?: RunnerFacts | undefined }[],
): Promise<ReadonlyMap<string, string>> => {
    if (runners.length === 0) {
        return new Map();
    }
    const [parentNix, needs] = await Promise.all([parentNixPackages(), readHardwareNeeds(root)]);
    const nix = lackingRunners(parentNix, runners);
    return new Map(
        runners.flatMap(({ id, facts }) => {
            const clauses = [facts === undefined ? undefined : hardwareLackWords(needs, runnerHardware(facts)), nix.get(id)].filter((clause) => clause !== undefined);
            return clauses.length === 0 ? [] : [[id, clauses.join(", and ")] as const];
        }),
    );
};
