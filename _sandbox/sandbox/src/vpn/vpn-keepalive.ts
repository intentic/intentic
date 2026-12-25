import { access } from "node:fs/promises";
import { errorMessage } from "@intentic/base/errors";
import type { CapabilitiesStore } from "../capabilities/capabilities-store.js";
import { tunnelEntries } from "../tunnel/tunnel-links.js";
import { vpnDrivers } from "./vpn-drivers.js";
import { connectVpn, onVpnIntent, type VpnEntry } from "./vpn-links.js";
import { upMarkerPath } from "./vpn-paths.js";

/* Keeps auto-connect VPNs up while the sandbox runs, not only at boot. A tunnel that dies mid-session (the host lost its
 * network, the gateway restarted, an IPsec SA whose single DPD re-key fell into the outage) otherwise stays down until
 * the next restart, and every private host behind it silently goes elsewhere: in eg-infra a Komodo login page lost its
 * OIDC button because 192.168.0.x fell through to the owner's home LAN.
 *
 * Redials only what the owner still wants up: auto-connect on AND its up marker still there. connectVpn writes the
 * marker on success and disconnectVpn removes it, so a tunnel taken down on purpose stays down, and one that never came
 * up is left to the boot restore and the owner. Failed redials back off, so a gateway rejecting the stored sign-in is
 * asked at most a handful of times an hour, never in a tight loop.
 *
 * Watched only while some tunnel is wanted up (2026-12-07): with no up marker there is nothing to redial, and every
 * sandbox, VPN or none, used to read the manifest every 30 s. A tunnel dialled or taken down says so (vpn-links.ts
 * onVpnIntent), which starts or ends the watch. While one is up, its state is the OS's, which pushes nothing. */

const CHECK_INTERVAL_MS = 30_000;
const FIRST_RETRY_MS = 30_000;
const MAX_RETRY_MS = 10 * 60_000;

export interface VpnKeepAliveDeps {
    readonly entries: () => Promise<readonly VpnEntry[]>;
    // The owner's standing intent: the tunnel was up and nobody took it down.
    readonly marked: (entry: VpnEntry) => Promise<boolean>;
    // Down with nothing bringing it back. Up or on its way up (charon's own DPD restart, a dial from the card) is not,
    // and neither is a client not installed yet, which a redial would only answer with "rebuild first".
    readonly down: (entry: VpnEntry) => Promise<boolean>;
    readonly dial: (entry: VpnEntry) => Promise<void>;
    // Hears a tunnel dialled or taken down, answering its stop; absent, the watch runs throughout.
    readonly intent?: (listener: () => void) => () => void;
}

export interface VpnKeepAlive {
    // One pass, as the timer runs it; a call made while a pass is in flight waits for that pass.
    readonly check: () => Promise<void>;
    readonly stop: () => void;
}

interface Backoff {
    readonly failures: number;
    readonly nextAt: number;
}

export const retryDelayMs = (failures: number): number => Math.min(FIRST_RETRY_MS * 2 ** Math.max(0, failures - 1), MAX_RETRY_MS);

// A beat that runs only while it is wanted.
const watchBeat = (run: () => void, everyMs: number): ((wanted: boolean) => void) => {
    let timer: ReturnType<typeof setInterval> | undefined;
    return (wanted) => {
        if (wanted) {
            // allow(product-polling): a tunnel's state is the OS's (a probe of the client), which pushes nothing when it drops.
            timer ??= setInterval(run, everyMs);
            timer.unref();
        } else {
            clearInterval(timer);
            timer = undefined;
        }
    };
};

export const startVpnKeepAlive = (
    deps: VpnKeepAliveDeps,
    options: {
        readonly logger: { info: (message: string) => void; warn: (message: string) => void };
        readonly checkMs?: number;
        readonly now?: () => number;
    },
): VpnKeepAlive => {
    const now = options.now ?? Date.now;
    const backoffs = new Map<string, Backoff>();
    let flight: Promise<void> | undefined;
    let stopped = false;
    // A tunnel dialled or taken down since the running pass began, which that pass may have looked at before it was.
    let moved = false;

    // Whether the tunnel is wanted up (marked), whatever its switch: an owner turning auto-connect on says nothing here.
    const tend = async (entry: VpnEntry): Promise<boolean> => {
        const wanted = await deps.marked(entry);
        if (entry.config.autoConnect !== "on" || !wanted || !(await deps.down(entry))) {
            backoffs.delete(entry.id);
            return wanted;
        }
        const held = backoffs.get(entry.id);
        if (held !== undefined && now() < held.nextAt) {
            return true;
        }
        try {
            await deps.dial(entry);
            backoffs.delete(entry.id);
            options.logger.info(`vpn ${entry.id}: the tunnel had dropped, redialled it`);
        } catch (error) {
            const failures = (held?.failures ?? 0) + 1;
            const delay = retryDelayMs(failures);
            backoffs.set(entry.id, { failures, nextAt: now() + delay });
            options.logger.warn(
                `vpn ${entry.id}: the tunnel dropped and redial ${failures} failed, next try in ${Math.round(delay / 1000)}s: ${errorMessage(error)}`,
            );
        }
        return true;
    };

    // One tunnel at a time, each failure its own: one that cannot be read or dialled never strands the rest. Answers
    // whether any is wanted up; one that cannot be read counts as wanted, so the watch keeps trying it.
    const pass = async (): Promise<boolean> => {
        const entries = await deps.entries();
        const ids = new Set(entries.map((entry) => entry.id));
        for (const id of backoffs.keys()) {
            if (!ids.has(id)) {
                backoffs.delete(id);
            }
        }
        let wanted = false;
        for (const entry of entries) {
            if (stopped) {
                return wanted;
            }
            try {
                wanted = (await tend(entry)) || wanted;
            } catch (error) {
                wanted = true;
                options.logger.warn(`vpn ${entry.id}: its state could not be read: ${errorMessage(error)}`);
            }
        }
        return wanted;
    };

    // The watch's beat, only while a tunnel is wanted up, or throughout where nothing says when one is.
    const beat = watchBeat(() => void check(), options.checkMs ?? CHECK_INTERVAL_MS);
    const pace = (wanted: boolean): void => beat((wanted || deps.intent === undefined) && !stopped);

    const guarded = async (): Promise<void> => {
        moved = false;
        try {
            const wanted = await pass();
            pace(wanted || moved);
        } catch (error) {
            // The manifest could not be read: kept watching, so the next beat reads it again.
            pace(true);
            options.logger.warn(`vpn: the configured tunnels could not be read: ${errorMessage(error)}`);
        } finally {
            flight = undefined;
        }
    };

    const check = (): Promise<void> => {
        flight ??= guarded();
        return flight;
    };

    const unhear = deps.intent?.(() => {
        moved = true;
        void check();
    });
    // Beating from boot, its first pass a beat on as before (the boot restore dials first); that pass ends it if no
    // tunnel is wanted up.
    pace(true);
    return {
        check,
        stop: () => {
            stopped = true;
            unhear?.();
            pace(false);
        },
    };
};

// The daemon's own wiring: the manifest for what exists, the driver's probe for what the OS holds, connectVpn to dial.
export const vpnKeepAliveDeps = (capabilities: Pick<CapabilitiesStore, "list">): VpnKeepAliveDeps => ({
    entries: async () => tunnelEntries(await capabilities.list(), "vpn"),
    marked: (entry) =>
        access(upMarkerPath(entry.id)).then(
            () => true,
            () => false,
        ),
    down: async (entry) => {
        const { state } = await vpnDrivers[entry.config.provider].probe(entry.id, entry.config);
        return state === "disconnected" || state === "failed";
    },
    // Nobody watches a redial: one that stops at a sign-in link ends there, and stops being wanted (connectVpn).
    dial: async (entry) => {
        for await (const line of connectVpn(entry, { unattended: true })) {
            void line;
        }
    },
    intent: onVpnIntent,
});
