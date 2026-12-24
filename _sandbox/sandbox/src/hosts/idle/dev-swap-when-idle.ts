import type { DeviceCommandResult } from "@intentic/sandbox-contract/schemas/devices";
import { readDevRebuildLog } from "@intentic/sandbox-contract/schemas/devices";
import type { EnvironmentDevSwapWait } from "@intentic/sandbox-contract/schemas/environment";
import { errorMessage } from "@intentic/base/errors";
import type { RestartResume } from "../../system/restart-resume.js";
import { createQuietWait, type QuietWaitDeps } from "./quiet-wait.js";

// "RESTART AT A QUIET MOMENT", for a rebuild from the checkout. The build runs for minutes on the machine that holds the
// checkout and ends by swapping this container onto what it built; asked to, it holds at its swap gate with every image
// built and the container untouched (the hold file, dev-rebuild-log.ts in the contract). This sandbox is the one that
// knows what a restart would cut, so it lets the gate through itself: holds it, then, at a quiet moment (quiet-wait.ts),
// reads the build's log, and the moment the gate is holding, removes the hold. This sandbox restarting for anything else
// ends the wait, and the hold file it left keeps the restart waiting for the owner instead.

export type DevSwapCommand = "dev-rebuild-hold" | "dev-rebuild-release" | "dev-rebuild-log";

export interface DevSwapWhenIdleDeps extends QuietWaitDeps {
    // A device command run on that host, as the card runs it (device-commands.ts runDeviceCommand). Throws only when
    // the device cannot be reached; an answer in words comes back as `ok: false`.
    readonly run: (host: string, command: DevSwapCommand) => Promise<DeviceCommandResult>;
    readonly restartResume: RestartResume;
    readonly now?: () => number;
}

export interface DevSwapWhenIdle {
    // What the card shows; undefined when nothing is asked.
    readonly state: () => EnvironmentDevSwapWait | undefined;
    // Holds the rebuild on `host` at its gate and lets it through at a quiet moment, `askedBy` (who pressed for it, their
    // email) not waited for at the editor. A second ask replaces the first. Resolves once the hold is placed (or refused,
    // which the state then says).
    readonly ask: (request: { readonly host: string; readonly askedBy?: string | undefined }) => Promise<void>;
    // Stops waiting, leaving the hold file as it is: the owner's next choice (let it through now, or hold it for
    // them) is the page's to send, and dropping the hold here would restart the sandbox on a choice nobody made.
    readonly cancel: () => void;
    // Stops the timer, for shutdown and tests.
    readonly stop: () => void;
}

type Held = Omit<EnvironmentDevSwapWait, "waitingOn" | "holds">;
type GateLog = ReturnType<typeof readDevRebuildLog>;

// What the build's log says now: the log, the device's refusal in its words, or undefined when this read did not land,
// which is a reason to ask again rather than to stop.
const readGate = async (deps: DevSwapWhenIdleDeps, host: string): Promise<GateLog | { readonly refused: string } | undefined> => {
    try {
        const result = await deps.run(host, "dev-rebuild-log");
        if (result.refused) {
            return { refused: result.message };
        }
        return result.ok ? readDevRebuildLog(result.message) : undefined;
    } catch {
        // allow(silent-catch): a device asleep or a read killed at its deadline; the build carries on, and so does the wait
        return undefined;
    }
};

// Lets the gate through, the next boot asked first to resume whatever a turn started in the gap the restart cuts.
// Answers the device's words when it could not be told, and the ask is withdrawn with them.
const releaseGate = async (deps: DevSwapWhenIdleDeps, host: string, at: number): Promise<string | undefined> => {
    deps.logger.info({ host }, "dev swap when idle: nothing is in the way, letting the checkout rebuild restart this sandbox");
    deps.restartResume.announce?.({ by: "daemon", host, action: "rebuild", reason: "checkout rebuild the owner asked to restart once nothing was in flight" });
    await deps.restartResume.ask(at);
    let failure: string | undefined;
    try {
        const result = await deps.run(host, "dev-rebuild-release");
        failure = result.ok ? undefined : result.message;
    } catch (error) {
        failure = errorMessage(error);
    }
    if (failure !== undefined) {
        await deps.restartResume.withdraw();
    }
    return failure;
};

// Places the hold; the device's words when it could not.
const placeHold = async (deps: DevSwapWhenIdleDeps, host: string): Promise<string | undefined> => {
    try {
        const result = await deps.run(host, "dev-rebuild-hold");
        return result.ok ? undefined : result.message;
    } catch (error) {
        return errorMessage(error);
    }
};

// Where one look at the log leaves a wait: nothing left to let through, let through already, holding at its gate, or
// nothing to do yet.
const verdict = (request: Held, log: GateLog): "clear" | "released" | "holding" | "wait" => {
    // The build ended (built and swapped, failed, cancelled), or never was.
    if (log.missing || log.exitCode !== undefined) {
        return "clear";
    }
    if (request.phase !== "waiting") {
        return "wait";
    }
    // Let through already, by this wait or by the owner's own button: the restart is under way.
    if (log.swapping) {
        return "released";
    }
    return log.waiting ? "holding" : "wait";
};

export const createDevSwapWhenIdle = (deps: DevSwapWhenIdleDeps): DevSwapWhenIdle => {
    const now = deps.now ?? Date.now;
    const failed = (request: Held, message: string): Held => {
        deps.logger.warn({ host: request.host, message }, "dev swap when idle: the device could not be told");
        return { ...request, phase: "failed", message };
    };

    const act = async (request: Held, quiet: () => Promise<boolean>): Promise<void> => {
        const log = await readGate(deps, request.host);
        if (log === undefined) {
            return;
        }
        if ("refused" in log) {
            wait.move(request, failed(request, log.refused));
            return;
        }
        const next = verdict(request, log);
        if (next === "clear") {
            wait.move(request, undefined);
        } else if (next === "released") {
            wait.move(request, { ...request, phase: "released" });
        }
        // Asked again: reading the log may have taken a while.
        if (next === "holding" && (await quiet())) {
            const failure = await releaseGate(deps, request.host, now());
            wait.move(request, failure === undefined ? { ...request, phase: "released" } : failed(request, failure));
        }
    };
    // Let through, it is followed to the build's end, which clears it.
    const wait = createQuietWait<Held>(deps, (phase) => phase === "released", act);

    return {
        state: wait.state,
        ask: async ({ host, askedBy }) => {
            const request: Held = { host, requestedAt: now(), phase: "waiting" };
            await wait.begin(request, askedBy, async () => {
                const failure = await placeHold(deps, host);
                return failure === undefined ? undefined : failed(request, failure);
            });
        },
        cancel: () => wait.put(undefined),
        stop: wait.stop,
    };
};
