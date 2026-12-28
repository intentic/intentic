import { RUNNER_PAIR_TOKEN_ENV, RUNNER_PARENT_URL_ENV } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { Services } from "../composition.js";
import { opt } from "../opt.js";
import { parentCredentialSource } from "./runner-credentials.js";
import { ensureRunnerIdentity, readRunnerIdentity } from "./runner-identity.js";
import { startRunnerLink } from "./runner-link.js";
import type { RunnerCardStops } from "./live/runner-live-wiring.js";
import { parentUplink } from "./uplink/parent-uplink.js";
import { parentWake } from "./ownership/wake.js";
import { parentNeedReply } from "./ownership/need-replies.js";
import { parentFilesCall } from "./files/parent-files.js";
import { parentFleetCall } from "./fleet/parent-fleet.js";
import { parentSubagentCall } from "./fleet/parent-subagents.js";
import { parentSignIns } from "./sign-ins/parent-sign-ins.js";
import { seedRunnerPresentation } from "./naming/runner-presentation.js";
import { filePresentationStore } from "../system/presentation/presentation-store.js";
import { lendDiskAs, runnerSlugOf } from "../system/resources/storage/disk-room/disk-room.js";

// The same image, told at container creation that it's a parent's execution container, not a person's. A posture, not a
// fork: the daemon boots as any loopback sandbox, less what a sandbox does by itself for its person and its main lines
// (system/boot/profile.ts), then adds the one thing a runner has, an outbound link to its parent. A dispatched turn still
// runs through streamAgent, tmux, deps and isolation exactly as a local one.

// Both env vars or neither; one without the other is a misassembled container, refused loudly rather than guessed at.
export interface RunnerModeEnv {
    readonly parentUrl: string;
    readonly pairToken: string;
}

export const runnerModeRequested = (env: NodeJS.ProcessEnv): RunnerModeEnv | undefined => {
    const parentUrl = env[RUNNER_PARENT_URL_ENV]?.trim() ?? "";
    const pairToken = env[RUNNER_PAIR_TOKEN_ENV]?.trim() ?? "";
    if (parentUrl === "" && pairToken === "") {
        return undefined;
    }
    if (parentUrl === "" || pairToken === "") {
        throw new Error(`runner mode needs both ${RUNNER_PARENT_URL_ENV} and ${RUNNER_PAIR_TOKEN_ENV}; got one without the other`);
    }
    return { parentUrl, pairToken };
};

// Whether this boot is a runner's: asked for by its env, or one that ever was, since an identity on /history outlives an
// env-stripping rebuild.
export const bootsAsRunner = async (env: RunnerModeEnv | undefined, historyRoot: string): Promise<boolean> =>
    env !== undefined || (historyRoot !== "" && (await readRunnerIdentity(historyRoot)) !== undefined);

// Redeems the pairing on first boot (later boots read identity off /history), then holds the parent link for the
// daemon's life. A failed enrollment is fatal-by-log, not fatal-by-exit: no crash loop against an already-burned
// pairing.
// `stops`: a person's stops on a card, the agent layer's, handed in by main.ts for the parent's card of a conversation here.
export const startRunnerMode = async (services: Services, env: RunnerModeEnv | undefined, working: () => number, stops?: RunnerCardStops): Promise<void> => {
    // A stripped env still has its stored identity; neither present means an ordinary sandbox boot, a no-op.
    const identity = env !== undefined ? await ensureRunnerIdentity(services.config.historyRoot, env) : await readRunnerIdentity(services.config.historyRoot);
    if (identity === undefined) {
        return;
    }
    // From here its disk is lent: judged by its host's reserve where the host keeps one (storage/disk-room/disk-room.ts).
    lendDiskAs(runnerSlugOf(identity.id));
    // Named on its machine before the link is up: by its id and its parent's address until the parent says more
    // (runner-presentation.ts). Never fatal: a runner that cannot write it is still a runner, listed by its slug.
    await seedRunnerPresentation(filePresentationStore(services.config.historyRoot), identity).catch((err: Error) =>
        services.logger.warn({ err }, "runner: could not keep its name for its machine's listing"),
    );
    const waking = parentWake({ identity, historyRoot: services.config.historyRoot, turns: services.turns, logger: services.logger });
    // Before the link, so the very first dispatched turn already resolves against the origin's providers.
    // And the owner of every conversation it runs: its own wakes go there (runners/ownership/wake.ts).
    // Its turns' fleet reads and writes go there too: the parent holds every conversation's record (runners/fleet/parent-fleet.ts).
    services.runnerParent.current = {
        ...parentCredentialSource(identity, services.logger),
        // Its accounts, model lists and model requests are the parent's too, for every loop there is.
        signIns: parentSignIns(identity),
        replyNeed: parentNeedReply(identity, services.logger),
        wake: waking.wake,
        fleet: parentFleetCall(identity),
        // And the subagents its turns supervise are the parent's: spawned, placed, supervised and landed there.
        subagents: parentSubagentCall(identity),
        // And the files git does not carry here are the parent's to hand over, by path, to a turn that asks (`bring`).
        files: parentFilesCall(identity),
    };
    // What waited for the parent, from before a restart too, goes to it each time the link is up.
    startRunnerLink(services, identity, working, { ...opt("stops", stops), connected: waking.queue.kick });
    // The parent reaches this runner's netd only down the uplink netd dials with the runner's own token (netd's
    // parent.blood): its terminals, browser and desktop views and previews, for the parent's people (parent-uplink.ts).
    parentUplink.want(identity);
};
