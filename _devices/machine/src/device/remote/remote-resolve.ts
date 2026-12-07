import { errorMessage } from "@intentic/base/errors";
import type { Log } from "@intentic/local-agent";
import type { RemotedStatus } from "./remoted-files.js";

/* RESOLVING A DOWN UPLINK'S SANDBOX AGAIN. The loopback a sandbox on this machine answers on comes and goes with its
   container, and the public address is the floor, so an uplink down for RESOLVE_AGAIN_AFTER_MS has its sandbox's address
   resolved again (remote.ts `resolveAgain`). (2026-12-07) The resolve is armed from remoted's own status lines: a 5 s
   timer used to look whether any uplink had been down that long, all day, with every uplink up. Now nothing runs while
   every uplink is up, and one timer waits for the resolve owed soonest. */

// How long an uplink may stay down before the sandbox's address is resolved again, and how far apart two resolves of it are.
export const RESOLVE_AGAIN_AFTER_MS = 30_000;

type Uplink = RemotedStatus["uplinks"][number];

const down = (uplink: Uplink): boolean => uplink.state !== "up" && uplink.state !== "withdrawn";

// When an uplink that is down is owed its resolve: down that long, and not resolved for as long. Pure.
const owedAt = (uplink: Uplink, resolvedAt: ReadonlyMap<string, number>): number => Math.max(uplink.since, resolvedAt.get(uplink.id) ?? 0) + RESOLVE_AGAIN_AFTER_MS;

// The uplinks owed a resolve at `now`. Pure.
export const staleUplinks = (status: RemotedStatus | undefined, resolvedAt: ReadonlyMap<string, number>, now: number): Uplink[] =>
    (status?.uplinks ?? []).filter((uplink) => down(uplink) && now >= owedAt(uplink, resolvedAt));

// When the uplink owed soonest is owed its resolve; undefined while none is down. Pure.
export const nextResolveAt = (status: RemotedStatus | undefined, resolvedAt: ReadonlyMap<string, number>): number | undefined => {
    let soonest: number | undefined;
    for (const uplink of (status?.uplinks ?? []).filter(down)) {
        const at = owedAt(uplink, resolvedAt);
        soonest = soonest === undefined ? at : Math.min(soonest, at);
    }
    return soonest;
};

export interface ResolveWatchSeams {
    readonly status: () => RemotedStatus | undefined;
    readonly resolvedAt: ReadonlyMap<string, number>;
    readonly now: () => number;
    // Resolves every uplink owed one now (remote.ts `resolveAgain`).
    readonly resolve: () => Promise<void>;
    readonly log: Log;
}

export interface ResolveWatch {
    // Sets the one timer again from the status as it is: on every status line, and after every resolve.
    readonly arm: () => void;
    readonly stop: () => void;
}

export const resolveWatch = ({ status, resolvedAt, now, resolve, log }: ResolveWatchSeams): ResolveWatch => {
    let timer: NodeJS.Timeout | undefined;
    const stop = (): void => {
        clearTimeout(timer);
        timer = undefined;
    };
    const arm = (): void => {
        stop();
        const at = nextResolveAt(status(), resolvedAt);
        if (at === undefined) {
            return;
        }
        // allow(product-polling): armed only while an uplink is down, for when it is owed a resolve (a retry of the failure,
        // RESOLVE_AGAIN_AFTER_MS apart); remoted's next status line arms it again, and none runs while every uplink is up
        timer = setTimeout(() => {
            timer = undefined;
            void resolve()
                .catch((cause: unknown) => log(`remoted: could not resolve a sandbox again (${errorMessage(cause)})`))
                .finally(arm);
        }, Math.max(0, at - now()));
        timer.unref();
    };
    return { arm, stop };
};
