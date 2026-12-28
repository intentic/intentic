import type { RunnerNixOutcome } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { Services } from "../composition.js";
import { nixDeclarationHash, readNixDeclaration } from "../environment/nix/nix-declaration.js";
import { nixProfileBytes } from "../environment/nix/nix-profile.js";
import { opt } from "../opt.js";
import { stateRelPath } from "../state-paths.js";
import { batchMatters } from "../workspace/watch/batch-relevance.js";
import { olderRunner } from "./live/runner-calls.js";

/* THE NIX DECLARATION REACHES A RUNNER OVER THEIR LINK (2026-12-24). It is untracked (workspace-state.ts), so no pull
   brings it, and a runner without this sandbox's packages is given no work nobody placed (environment/nix/nix-runner-gap.ts),
   so it would not pull either. Said on every connect, and to every connected runner when the declaration changes; the
   runner keeps it and builds what its profile lacks (environment/nix/nix-catch-up.ts). */

type NixPushServices = Pick<Services, "runnerHub" | "workspace" | "logger">;

const SAID = {
    current: { level: "info", line: "runners: this runner's Nix profile has every declared package" },
    building: { level: "info", line: "runners: this runner is building the Nix packages its profile lacks" },
    tried: { level: "warn", line: "runners: this runner could not build the Nix packages its profile lacks" },
    "no-room": { level: "warn", line: "runners: this runner's disk has no room for the Nix packages its profile lacks" },
} as const satisfies Record<RunnerNixOutcome["state"], { readonly level: "info" | "warn"; readonly line: string }>;

/** Sends this sandbox's Nix declaration to a connected runner. Never throws: a runner that cannot take it is still a runner. */
export const pushNixDeclaration = async (
    services: NixPushServices,
    id: string,
    profileBytes: () => Promise<number | undefined> = nixProfileBytes,
): Promise<void> => {
    const client = services.runnerHub.client(id);
    if (client === undefined) {
        return;
    }
    try {
        // an unmeasured profile is sent as that; the runner then asks its disk for any job's room.
        const bytes = await profileBytes().catch(() => undefined);
        // Read last, so of two sends at once the later one carries the newer files.
        const files = await readNixDeclaration(services.workspace.root);
        if (files === undefined) {
            return;
        }
        const outcome = await client.declareNix({ files, ...opt("profileBytes", bytes) });
        const said = SAID[outcome.state];
        services.logger[said.level]({ id, ...opt("detail", outcome.detail) }, said.line);
    } catch (err) {
        // An older runner has no `declareNix` and answers NOT_FOUND; it lacks the packages until it is updated.
        const older = olderRunner(err);
        services.logger[older ? "info" : "warn"](
            { err, id },
            older ? "runners: this runner is too old to be sent the Nix declaration" : "runners: could not send a runner the Nix declaration",
        );
    }
};

const DECLARATION = `${stateRelPath(".intentic/config/nix/")}/`;

/**
 * What the workspace's change batches are fed to: sends the declaration to every connected runner when it changed. A
 * batch that names nothing might hold it, so the files are compared with those last seen before anything is sent.
 */
export const nixDeclarationFollower = (
    services: NixPushServices & Pick<Services, "runners">,
    push: (services: NixPushServices, id: string) => Promise<void> = pushNixDeclaration,
): ((paths: readonly string[]) => void) => {
    let seen: string | undefined;
    const follow = async (): Promise<void> => {
        const online = (await services.runners.list()).filter((runner) => services.runnerHub.client(runner.id) !== undefined);
        if (online.length === 0) {
            return;
        }
        const files = await readNixDeclaration(services.workspace.root);
        const now = files === undefined ? undefined : nixDeclarationHash(files);
        if (now === seen) {
            return;
        }
        seen = now;
        await Promise.all(online.map((runner) => push(services, runner.id)));
    };
    return (paths) => {
        if (batchMatters(paths, (path) => path.startsWith(DECLARATION))) {
            void follow().catch((err: unknown) => services.logger.warn({ err }, "runners: could not read the Nix declaration to send it"));
        }
    };
};
