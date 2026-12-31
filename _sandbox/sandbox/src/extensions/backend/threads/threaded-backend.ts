import type { Logger } from "pino";
import type { ExtensionHost } from "../../../capabilities/extension-inventory/installed-extensions.js";
import { createBackendRoster } from "../backend-roster.js";
import { createExtensionBackend, type ExtensionBackend } from "../backend-supervisor.js";
import { createThreadsBackend, type ThreadsBackendOptions } from "./threads-supervisor.js";

/* THE REBUILT EXTENSION HOST, WITH ITS WAY BACK. Where it cannot start, today's host runs the same extensions until the
 * daemon starts again, and their processes run by their commands; one log line says so and why. */

// A host's entry is JavaScript that Node runs with threads V8 can limit and pause: a checkout run by bun has neither.
const cannotRunHere = (options: ThreadedBackendOptions): string | undefined =>
    options.command === undefined && process.versions["bun"] !== undefined ? "this daemon runs under bun, whose threads cannot be limited or looked into" : undefined;

export type ThreadedBackendOptions = Pick<ThreadsBackendOptions, "command" | "startTimeoutMs">;

export const createThreadedBackend = (services: () => ExtensionHost, daemonPort: number, logger: Logger, options: ThreadedBackendOptions = {}): ExtensionBackend => {
    const roster = createBackendRoster(services, logger);
    const today = (why: string): ExtensionBackend => {
        logger.warn({ why }, "extension-threads: the rebuilt extension host cannot run here; extensions run in today's host until the sandbox restarts");
        return createExtensionBackend(services, daemonPort, logger, { roster });
    };
    const unable = cannotRunHere(options);
    if (unable !== undefined) {
        return today(unable);
    }
    let started = false;
    const listeners = new Set<() => void>();
    const tell = (): void => {
        // oxlint-disable-next-line unicorn/no-useless-spread -- The spread snapshots the listeners, each of which may remove itself.
        for (const listener of [...listeners]) {
            listener();
        }
    };
    const threads = createThreadsBackend(services, daemonPort, logger, {
        ...options,
        roster,
        gaveUp: (why) => {
            current = today(why);
            current.onStateChange(tell);
            threads.stop();
            if (started) {
                void current.start();
            }
        },
    });
    let current: ExtensionBackend = threads;
    threads.onStateChange(tell);
    return {
        start: () => {
            started = true;
            return current.start();
        },
        restart: () => current.restart(),
        respawn: () => current.respawn(),
        stop: () => {
            started = false;
            current.stop();
        },
        status: () => current.status(),
        onStateChange: (listener) => {
            listeners.add(listener);
            return () => void listeners.delete(listener);
        },
        statusOf: (id) => current.statusOf(id),
        proxyTarget: () => current.proxyTarget(),
        isToolPath: roster.isToolPath,
        verifyExtensionToken: roster.verifyExtensionToken,
        grantFor: roster.grantFor,
        startAgain: (id, processes) => current.startAgain(id, processes),
        processes: threads.processes,
    };
};
