import { STARTER_APP, STARTER_REPO } from "@intentic/sandbox-contract/state/starter";
import type { Logger } from "pino";
import { type StarterReadiness, waitForStarter } from "../system/boot/prewarm.js";
import { answers } from "../ports/port-probe.js";
import { anyConnected } from "../ports/established.js";
import { autostartKeys, runAutostart } from "../scaffold/autostart.js";
import { appInUse, installAppRest, startAppRest } from "../scaffold/app-rest.js";
import { connectedCount, subscribePresence } from "../system/presence.js";
import { appPanelKey } from "../workspace/layout/app-previews.js";
import type { BootPhase } from "./boot-phase.js";

// Runs past the data gate, after the stale-session sweep and after the baseline commit a dev server's first build would dirty.

// Observed, never awaited: the starter answering is a preview concern, not a readiness one.
const noteStarterReadiness = (logger: Logger, pending: Promise<StarterReadiness>): void => {
    void pending
        .then((readiness) => {
            if (readiness !== "ready") {
                logger.warn(
                    { key: appPanelKey(STARTER_REPO, STARTER_APP), readiness },
                    "autostart: starter did not answer before the readiness window closed",
                );
            }
        })
        .catch((error: unknown) => logger.warn({ err: error }, "autostart: the starter's readiness could not be observed"));
};

// Fifteen minutes with no consumer connected and no visit to its preview: a dev server comes back in seconds, which is
// why this is shorter than the window after which a whole local sandbox sleeps.
const APP_REST_IDLE_MS = 15 * 60_000;

export const startWorkspaceApps = async ({ logger, traits, role, services, shutdown }: BootPhase, prewarm: boolean): Promise<void> => {
    if (!role.roots || !traits.ownsWorkspaceConfig) {
        return;
    }
    await services.processes.restore({
        INTENTIC_DAEMON: `http://127.0.0.1:${services.config.sandbox.port}`,
        INTENTIC_PANEL_TOKEN: services.panelToken,
    });
    const outcome = await runAutostart(services).catch((error: unknown) => {
        logger.warn({ err: error }, "autostart: the list could not be read, nothing started");
        return undefined;
    });
    if (outcome !== undefined && (outcome.started.length > 0 || outcome.skipped.length > 0)) {
        logger.info(outcome, "autostart: workspace apps");
    }
    // A prewarm boot exits once the starter is warm; nothing would be around to rest anything for.
    if (!prewarm) {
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
    }
    const starterKey = appPanelKey(STARTER_REPO, STARTER_APP);
    // A prewarm boot stops once the starter is warm, so nothing would be alive to hear the answer.
    if (prewarm || outcome?.started.includes(starterKey) !== true) {
        return;
    }
    noteStarterReadiness(
        logger,
        waitForStarter({ starterKey, processes: services.processes, answers: (port) => answers("http", port) }, { maxMs: 30_000 }),
    );
};
