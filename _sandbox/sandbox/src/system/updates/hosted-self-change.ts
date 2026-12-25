import type { HostedBuildState, HostedBuildStatus, HostedSelfChangeBody, HostedSelfChanged } from "@intentic/api-contract/ingress";
import { sleep } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import type { DeviceFlowLine } from "@intentic/sandbox-contract/schemas/devices";
import { HOSTED_REBUILD_HOST } from "@intentic/sandbox-contract/schemas/environment";
import type { Config } from "../../env.config.js";
import { callIngress, type IngressAnswer } from "../platform-client.js";

/* A HOSTED SANDBOX CHANGING ITSELF (2026-12-19). On a sandbox the owner's own computer runs, the daemon hands an update
   or a rebuild to that computer once nothing a restart would cut is in flight (system/updates/auto-update.ts,
   hosts/idle/rebuild-when-idle.ts), and the computer's `ic` does it. A hosted sandbox has no such computer: the platform
   runs its machine, and it now takes the same two asks under the sandbox's connect token (api-contract
   hosted-self-schemas.ts, the platform's hosted-self-change.ts). This speaks that door in the device relay's own lines, so
   both waits hand a hosted sandbox's change over exactly as they hand a device's:
   - `line` frames while it goes, then
   - a terminal `error` frame when the platform refuses (in its words) or cannot be reached, which is the change not
     happening: the wait says why, and the restart's resume ask is withdrawn;
   - no terminal frame when the restart is under way, which is the cutover: this process is about to stop, and the next
     boot resumes what the restart cut.
   A change that is a build (an approved environment, or an environment rebuilt on a new base for an update) is followed
   on `hostedSelfBuild` until it ends: failed is an `error`, built is the cutover, since the swap at its end restarts this
   sandbox. Followed for at most FOLLOW_MS, past the platform's own build timeout; then left to end as a cutover would,
   which the wait reads as lost contact after its grace. */

// The name the platform goes by where a device's would stand: the machine an update or a rebuild names, and who
// restarted this sandbox in its boot record. The editor asks a hosted rebuild of it by the same name.
export const HOSTED_MACHINE = HOSTED_REBUILD_HOST;

const POLL_MS = 15_000;
const FOLLOW_MS = 90 * 60_000;

export interface HostedSelfDoor {
    readonly change: (body: HostedSelfChangeBody) => Promise<IngressAnswer<HostedSelfChanged>>;
    readonly build: () => Promise<IngressAnswer<HostedBuildStatus>>;
    readonly wait: (ms: number) => Promise<void>;
    readonly now: () => number;
    readonly pollMs?: number;
    readonly followMs?: number;
}

/** The platform's door for this sandbox. */
export const platformSelfDoor = (config: Config): HostedSelfDoor => ({
    change: (body) => callIngress(config, { route: "hostedSelfChange", input: body, signal: AbortSignal.timeout(60_000) }),
    build: () => callIngress(config, { route: "hostedSelfBuild", signal: AbortSignal.timeout(30_000) }),
    wait: (ms) => sleep(ms, { unref: true }),
    now: Date.now,
});

/** Whether this daemon is a hosted sandbox that can ask the platform for its own changes. */
export const hostedSelfChangeable = (config: Config): boolean => config.sandbox.vm && config.connectToken !== "" && config.platform.url !== "";

const UNREACHABLE = (message: string): string => `intentic could not be reached to ask for it: ${message}`;

// A build's end as a frame: undefined while it still runs; a failed one, or one built whose swap did not take (the build
// row then says why the machine kept its version), in the platform's words.
const buildEnd = (build: HostedBuildState): DeviceFlowLine | "built" | undefined => {
    if (build.state === "building") {
        return undefined;
    }
    if (build.state === "failed") {
        return { kind: "error", message: build.error ?? "The build failed." };
    }
    return build.error === undefined ? "built" : { kind: "error", message: build.error };
};

// Follows the build `started` to its end (see above).
async function* followBuild(door: HostedSelfDoor, started: HostedBuildState): AsyncGenerator<DeviceFlowLine> {
    yield { kind: "line", text: "intentic is building the new image on a machine of its own; this sandbox keeps working and restarts onto it once it is built." };
    const until = door.now() + (door.followMs ?? FOLLOW_MS);
    let build = started;
    for (;;) {
        const end = buildEnd(build);
        if (end === "built") {
            yield { kind: "line", text: "Built. intentic is restarting this sandbox onto it." };
            return;
        }
        if (end !== undefined) {
            yield end;
            return;
        }
        if (door.now() >= until) {
            return;
        }
        await door.wait(door.pollMs ?? POLL_MS);
        // allow(silent-catch): a read that fails is not a verdict on the build: the next one asks again, until FOLLOW_MS.
        const status = await door.build().catch(() => undefined);
        const now = status?.data?.build ?? undefined;
        if (now === undefined) {
            continue;
        }
        // Another build replaced this one (the owner pressed Rebuild meanwhile): theirs is the one that restarts it.
        if (now.hash !== started.hash || now.startedAt !== started.startedAt) {
            return;
        }
        build = now;
    }
}

// Whether the platform's last build was of this recipe and failed. Unread, it is tried: a build that fails restarts nothing.
const failedBefore = async (door: HostedSelfDoor, hash: string): Promise<boolean> => {
    // allow(silent-catch): an unreadable status is no verdict on the recipe
    const status = await door.build().catch(() => undefined);
    const build = status?.data?.build ?? undefined;
    return build?.hash === hash && build.state === "failed";
};

/**
 * The update a hosted sandbox takes by itself, with the approved recipe still waiting for a rebuild when there is one. A
 * plain update keeps the overlay last built and leaves that recipe behind, a second restart away; its build is made on
 * the newest image, so asking for it instead brings both (the contract's one-swap.ts). Not a recipe that failed to build:
 * the release would wait behind it for as long as nobody mends it.
 */
export async function* hostedUpdate(door: HostedSelfDoor, recipe: { readonly hash: string; readonly content: string } | undefined): AsyncGenerator<DeviceFlowLine> {
    const both = recipe !== undefined && !(await failedBefore(door, recipe.hash));
    yield* hostedSelfChange(door, both ? { op: "rebuild", hash: recipe.hash, content: recipe.content } : { op: "update" });
}

/** Asks the platform for this sandbox's own change, in the device relay's lines (see above). */
export async function* hostedSelfChange(door: HostedSelfDoor, body: HostedSelfChangeBody): AsyncGenerator<DeviceFlowLine> {
    let answer: IngressAnswer<HostedSelfChanged>;
    try {
        answer = await door.change(body);
    } catch (error) {
        yield { kind: "error", message: UNREACHABLE(errorMessage(error)) };
        return;
    }
    if (answer.refusal !== undefined) {
        yield { kind: "error", message: answer.status === 404 && answer.refusal.startsWith("the platform answered") ? "intentic cannot change this sandbox by itself yet; press the button instead." : answer.refusal };
        return;
    }
    const changed = answer.data;
    if (changed === undefined) {
        yield { kind: "error", message: "intentic answered in a way this sandbox does not read." };
        return;
    }
    if (changed.change === "restart" || changed.build === undefined) {
        yield { kind: "line", text: "intentic is restarting this sandbox onto the new image." };
        return;
    }
    yield* followBuild(door, changed.build);
}
