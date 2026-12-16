import { type App, computed, effectScope, watch } from "vue";
import type { WindowRole } from "../../lib/windows/windowRole";

// THE SESSION'S RUNNERS, EACH FOR AS LONG AS IT SAYS. A runner is work that belongs to no screen: a commit queued until
// its message lands, the receipts of a draft being written, the browser tab's title. Each used to be started by hand
// from the component it happened to sit under (shell/WorkspaceRuntime.vue, App.vue, the chat's tab strip), and lived as
// long as that component did, which each of them understood a little differently: one checked its own window, one never
// stopped, one stopped when a view closed and took a promise with it. Now each is declared once with the lifetime it
// needs (shell/editorRunners.ts lists them), and this registry starts it in an effect scope of its own, in the app's
// context, and stops it when that lifetime ends:
//
// - `window`: every window, from load to unload: a popped-out panel's, a computer's screen's, the local face's, signed
//   out or in.
// - `session`: a signed-in session with a sandbox open in the workspace's main window. Started when it opens, stopped
//   when it closes (sign-out, no sandbox left, the desktop app's hand-off tab).
// - `sandbox`: as `session`, and stopped and started again whenever the open sandbox changes, so what it follows is only
//   ever the one sandbox it was started for. Stopped at the switch itself, before anything else hears of it.
//
// A runner already running is never started again: not by a second start of the registry, nor by a second entry.

export type RunnerLifetime = `window` | `session` | `sandbox`;

/** What a runner is started with. */
export interface RunnerContext {
    /**
     * The app it runs in. Its start runs in the app's context; a scope it makes later (in a watch) is made outside it, and
     * runs through `app.runWithContext` to find what the app provides by injection (the query client).
     */
    readonly app: App;
    /** The sandbox a `sandbox` runner was started for; undefined for the other lifetimes. */
    readonly sandboxId: string | undefined;
}

export interface Runner {
    /** Unique among the runners: what keeps one from running twice. */
    readonly name: string;
    readonly lifetime: RunnerLifetime;
    /**
     * Runs in the runner's own effect scope: its watches end with the lifetime, and so does whatever it hands
     * `onScopeDispose` (the stop of a loop it started, a registration it made).
     */
    readonly start: (context: RunnerContext) => void;
}

/** Where this window stands, as the registry reads it to place each lifetime. */
export interface RunnerPlace {
    /** Only a main window runs `session` and `sandbox` runners: a popped-out panel's window runs its panel. */
    readonly role: WindowRole;
    /** Whether a session is open here. Read reactively. */
    readonly session: () => boolean;
    /** The sandbox open here. Read reactively. */
    readonly sandboxId: () => string | undefined;
}

interface Running {
    readonly sandboxId: string | undefined;
    readonly stop: () => void;
}

// allow(module-state): what runs in this window now, by name, across every start of the registry: a runner is started once
const running = new Map<string, Running>();

/** Whether the runner under `name` runs in this window now. */
export const runnerRunning = (name: string): boolean => running.has(name);

const launch = (app: App, runner: Runner, sandboxId: string | undefined): boolean => {
    if (running.has(runner.name)) {
        return false;
    }
    const scope = effectScope(true);
    try {
        app.runWithContext(() => scope.run(() => runner.start({ app, sandboxId })));
    } catch (error) {
        // One runner that cannot start keeps none of the others from starting.
        scope.stop();
        console.error(`runners: ${runner.name} did not start`, error);
        return false;
    }
    running.set(runner.name, { sandboxId, stop: () => scope.stop() });
    return true;
};

const halt = (name: string): void => {
    const run = running.get(name);
    running.delete(name);
    run?.stop();
};

/**
 * Starts `runners` in `app`, each for its lifetime as `place` reads, and answers the stop of every one this call started.
 * The `window` runners start at once; a `session` one whenever the session opens, a `sandbox` one for each sandbox.
 */
export const startRunners = (app: App, runners: readonly Runner[], place: RunnerPlace): (() => void) => {
    const mine = new Set<string>();
    const startAll = (lifetime: RunnerLifetime, sandboxId?: string): void => {
        for (const runner of runners.filter((each) => each.lifetime === lifetime)) {
            if (launch(app, runner, sandboxId)) {
                mine.add(runner.name);
            }
        }
    };
    const stopAll = (stale: (runner: Runner, run: Running) => boolean): void => {
        // Newest first: a sandbox's runners end before the session's they may lean on.
        for (const runner of runners.toReversed()) {
            const run = running.get(runner.name);
            if (run !== undefined && mine.has(runner.name) && stale(runner, run)) {
                mine.delete(runner.name);
                halt(runner.name);
            }
        }
    };

    startAll(`window`);
    const registry = effectScope(true);
    if (place.role === `main`) {
        registry.run(() => {
            const session = computed(() => place.session());
            const sandboxId = computed(() => (session.value ? place.sandboxId() : undefined));
            // Stopped the moment the session closes or the sandbox changes, before any watch of theirs hears of it.
            watch(
                [session, sandboxId],
                ([open, sandbox]) =>
                    stopAll((runner, run) => (runner.lifetime === `sandbox` && run.sandboxId !== sandbox) || (runner.lifetime === `session` && !open)),
                { flush: `sync` },
            );
            // Started once what changed has settled: a switch through several sandboxes in one tick starts the last.
            watch(
                [session, sandboxId],
                ([open, sandbox]) => {
                    if (open) {
                        startAll(`session`);
                    }
                    if (sandbox !== undefined) {
                        startAll(`sandbox`, sandbox);
                    }
                },
                { immediate: true },
            );
        });
    }
    return () => {
        registry.stop();
        stopAll(() => true);
    };
};
