import { anyConnected } from "../ports/established.js";
import { autostartKeys, runAutostart } from "../scaffold/autostart.js";
import { appInUse, installAppRest, startAppRest } from "../scaffold/app-rest.js";
import { connectedCount, subscribePresence } from "../system/presence.js";
import type { BootPhase } from "./boot-phase.js";

// Runs past the data gate, after the stale-session sweep and after the baseline commit a dev server's first build would dirty.

// Fifteen minutes with no consumer connected and no visit to its preview: a dev server comes back in seconds, which is
// why this is shorter than the window after which a whole local sandbox sleeps.
const APP_REST_IDLE_MS = 15 * 60_000;

export const startWorkspaceApps = async ({ logger, traits, role, services, shutdown }: BootPhase): Promise<void> => {
    if (!role.roots || !traits.ownsWorkspaceConfig) {
        return;
    }
    await services.processes.restore({
        INTENTIC_DAEMON: `http://127.0.0.1:${services.config.sandbox.port}`,
        INTENTIC_PANEL_TOKEN: services.panelToken,
    });
    // The apps a sandbox starts with are its person's to look at, and what a runner's turn starts is the turn's own.
    if (!traits.residentAutomation) {
        return;
    }
    const outcome = await runAutostart(services).catch((error: unknown) => {
        logger.warn({ err: error }, "autostart: the list could not be read, nothing started");
        return undefined;
    });
    if (outcome !== undefined && (outcome.started.length > 0 || outcome.skipped.length > 0)) {
        logger.info(outcome, "autostart: workspace apps");
    }
    shutdown.push(
        installAppRest(
            startAppRest(
                {
                    connected: connectedCount,
                    subscribeConnected: (listener) => subscribePresence(() => listener()),
                    listed: () => autostartKeys(services.workspace.root),
                    running: (key) => services.processes.running(key),
                    inUse: appInUse({
                        assigned: (key) => services.processes.portOf(key),
                        upstreamOf: services.panelUpstreamOf,
                        connected: (ports) => anyConnected(ports),
                    }),
                    stop: (key) => services.processes.stop(key),
                    start: async (keys) => {
                        const woken = await runAutostart(services, keys);
                        if (woken.skipped.length > 0) {
                            throw new Error(`rested apps did not start again: ${woken.skipped.map(({ key, why }) => `${key}: ${why}`).join("; ")}`);
                        }
                    },
                    subscribeStarted: (listener) => services.processes.onStarted(() => listener()),
                    logger,
                },
                { idleMs: APP_REST_IDLE_MS, consumerOnly: true },
            ),
        ),
    );
};
