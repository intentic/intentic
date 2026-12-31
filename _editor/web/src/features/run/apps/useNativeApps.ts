import { STATE_DIR } from "@intentic/constants";
import {
    type AppFit,
    type AppJob,
    type AppLifted,
    type AppOpens,
    type AppPlace,
    type AppPlaceInfo,
    type AppsState,
    type AppStopped,
    deviceOfPlace,
    type InstalledApp,
} from "@intentic/sandbox-contract/schemas/native-apps";
import type { AgentRunChoice } from "@intentic/ui";
import type { NoticeModel } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { useQueryClient } from "@tanstack/vue-query";
import { computed, type ComputedRef, type InjectionKey, type Ref } from "vue";
import type { Router } from "vue-router";
import { sandboxRawUpload } from "../../../client/sandbox/sandboxRawUpload";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { supportsRoute } from "../../../client/sandbox/useDaemonRoutes";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";
import { rpcPrefix } from "../../../lib/queryKeys";
import { uuid } from "../../../lib/uuid";
import { startAgent, startFix } from "../../../models/fleet/agentActions";
import { askInstall, canInstall } from "../../../models/install/installAsk";
import type { RunPress } from "../../../models/fleet/presses/runPress";
import { showById } from "../../../models/fleet/useAgents-actions";
import { screenRoute } from "../../../models/sandbox/devices/deviceLinks";
import { openScreenBeside } from "../../../models/sandbox/devices/remote/screenPlaces";
import { openAppOnStrip } from "../../../workbench/browsers/appTab";
import { openBrowsersBeside } from "../../../workbench/browsers/browsersSurface";
import { useOperations } from "../../../workbench/operations/operations";
import { atItsComputer } from "./atItsComputer";
import { opensFor } from "./nativeApps";
import { nativeAppsQuery } from "./nativeAppsQuery";

/* THE APPS VIEW'S PROGRAMS WITH A WINDOW: the one read (GET /apps, kept fresh by the daemon's `apps` push, which
   PUSHED_READS files under `native-apps`) and every press the docks and Get apps make. The presses live in the
   operations ledger, not the view, so leaving mid-press leaves it pressed; each is quiet, since its end shows itself
   where it was pressed (the dock, the place's row), and a refusal is said once at the top of the view. */

export function useNativeApps(active: Ref<boolean>) {
    // compat(daemon<1.467.0): GET /apps (nativeApps.state). A daemon from before native apps has none: the view then
    // simply has no docks and no Get apps.
    const available = computed(() => supportsRoute(`nativeApps.state`));
    const { query, error, loaded } = useSandboxQuery({ ...nativeAppsQuery(), enabled: computed(() => active.value && available.value) });
    return {
        state: computed(() => query.data.value),
        error,
        available,
        // Answered, given up, or never to be asked.
        settled: computed(() => !available.value || loaded.value.state !== `waiting`),
    };
}

// The read as the view made it, for its lanes' docks; undefined while unread or where the daemon has none.
export const APPS_STATE: InjectionKey<ComputedRef<AppsState | undefined>> = Symbol(`run.apps.state`);

// Where the ledger keeps the presses: the workspace's, under one scope, so the view's one failure line reads them all.
const PRESSES = `workspace/native-apps`;

// The press under a subject, for a row or an icon to know it is the one going.
export const pressKey = {
    open: (app: InstalledApp): string => `open/${app.key}`,
    install: (fit: AppFit): string => `install/${fit.listing}@${fit.place}`,
    remove: (app: InstalledApp): string => `remove/${app.key}`,
    cancel: (job: AppJob): string => `cancel/${job.source}/${job.id}`,
    lift: (fit: AppFit): string => `${LIFTS}/${liftSub(fit)}`,
    fix: (subject: string): string => `fix/${subject}`,
    file: (place: AppPlace): string => `file@${place}`,
};

// Lifts keep their answer (the need it waits on), so they are a family of their own under the same scope; quits keep
// theirs too (whether the app went).
const LIFTS = `lift`;
const QUITS = `quit`;
const liftSub = (fit: AppFit): string => `${fit.source}@${fit.place}`;

// A file handed to "Install from a file…" lands in the workspace first, in a folder of its own, as a chat attachment does.
const uploadPath = (file: File): string => `${STATE_DIR}/records/artifacts/installers/${uuid()}/${file.name}`;

// An agent asked to do what a press could not: started with what the view knows, in the conversation it opens.
const ask = (prompt: string, run: AgentRunChoice | undefined): void => void startAgent(prompt, undefined, run);

// One press: the key its button waits under, its words while it goes and if it fails, and the calls it makes.
type Press = (key: string, what: string, failed: string, task: () => Promise<void>) => void;

// The presses that hand a person's step to an agent or take them to it: a failed install, an app that will not open, an
// installer's question, something the catalog does not have.
const agentPresses = (router: Router, press: Press) => ({
    // An agent on a failed install: the source's own (with its log) where it offers one, else one told the error.
    fixJob: (job: AppJob, place: AppPlaceInfo, run: AgentRunChoice | undefined, asked: RunPress): void => {
        if (!job.fixable) {
            startFix(
                {
                    title: `Installing ${job.name} on ${place.label} failed`,
                    reason: job.error,
                    goal: `Fixed means the install is finished and ${job.name} opens from the Apps view.`,
                    tree: `own`,
                },
                run,
            );
            return;
        }
        press(pressKey.fix(`${job.source}/${job.id}`), t(`run.apps.askingFix`, { name: job.name }), t(`run.apps.couldntAskFix`, { name: job.name }), async () => {
            const { conversation } = await sandboxRpc.nativeApps.fix({ job: { id: job.id, source: job.source }, ...asked });
            showById(conversation);
        });
    },
    // An agent on an installed app whose last open failed.
    fixApp: (app: InstalledApp, asked: RunPress): void =>
        press(pressKey.fix(app.key), t(`run.apps.askingFix`, { name: app.name }), t(`run.apps.couldntAskFix`, { name: app.name }), async () => {
            const { conversation } = await sandboxRpc.nativeApps.fix({ key: app.key, ...asked });
            showById(conversation);
        }),
    // The window an installer asks its question in: on the sandbox's desktop a Browsers tab of that window, on a
    // computer that computer's screen.
    answer: (job: AppJob): void => {
        const device = deviceOfPlace(job.place);
        if (device === undefined) {
            openBrowsersBeside(router, job.window === undefined ? { kind: `desktop` } : { kind: `app`, id: job.window });
            return;
        }
        if (!openScreenBeside({ machine: device, device, name: device })) {
            void router.push(screenRoute(device, device));
        }
    },
    // Told where the question is: a computer's own words for it, or the sandbox desktop's window by its id.
    answerByAgent: (job: AppJob, place: AppPlaceInfo, run: AgentRunChoice | undefined): void => {
        const window =
            job.window === undefined
                ? t(`run.apps.itsWindow`)
                : deviceOfPlace(job.place) === undefined
                  ? t(`run.apps.desktopWindow`, { id: job.window })
                  : job.window;
        ask(t(`run.apps.answerPrompt`, { name: job.name, place: place.label, window, step: job.detail ?? `` }), run);
    },
    // Nothing in the catalog by that name: an agent finds and installs it.
    askInstall: (name: string, place: AppPlaceInfo, run: AgentRunChoice | undefined): void => ask(t(`run.apps.installPrompt`, { name, place: place.label }), run),
});

// The two ways an app is ended, and what came of the last one.
const quitPresses = (router: Router, quits: ReturnType<typeof useOperations<AppStopped>>, reread: () => Promise<void>) => ({
    // Asks an app to close, or ends it outright. One that stays to ask something on the sandbox's desktop has that
    // window shown, since the question is the reader's to answer.
    quit: (app: InstalledApp, force: boolean): void => {
        void quits.run(app.key, {
            what: t(`run.apps.quitting`, { name: app.name }),
            failed: t(`run.apps.couldntQuit`, { name: app.name }),
            quiet: true,
            task: async () => {
                const stopped = await sandboxRpc.nativeApps.stop({ key: app.key, ...(force ? { force } : {}) });
                await reread();
                if (stopped.running && stopped.window !== undefined) {
                    openBrowsersBeside(router, { kind: `app`, id: stopped.window });
                }
                return stopped;
            },
        });
    },
    quitting: (app: InstalledApp): boolean => quits.at(app.key)?.state === `running`,
    // It was asked to quit and is still there.
    stillOpen: (app: InstalledApp): boolean => {
        const run = quits.at(app.key);
        return app.running && run?.state === `done` && run.value?.running === true;
    },
    // The answer above was read: what the app does next is asked of it again.
    quitSeen: (app: InstalledApp): void => {
        if (quits.at(app.key)?.state === `done`) {
            quits.dismiss(app.key);
        }
    },
});

export function useAppPresses(router: Router) {
    const presses = useOperations(PRESSES);
    const lifts = useOperations<AppLifted>(`${PRESSES}/${LIFTS}`);
    const quits = useOperations<AppStopped>(`${PRESSES}/${QUITS}`);
    const { activeSandboxId } = useSandbox();
    const opens = (app: InstalledApp): AppOpens => opensFor(app, atItsComputer(activeSandboxId.value));
    const queryClient = useQueryClient();
    // The daemon pushes every move of an install; this is only so the press's own answer is drawn without waiting for it.
    const reread = (): Promise<void> => queryClient.invalidateQueries({ queryKey: rpcPrefix(`nativeApps.state`) });

    const press: Press = (key, what, failed, task) => {
        void presses.run(key, {
            what,
            failed,
            quiet: true,
            task: async () => {
                await task();
                await reread();
            },
        });
    };

    return {
        // Whether the press under this subject is going, so only its own button waits.
        pending: (key: string): boolean => presses.at(key)?.state === `running`,
        // The newest press that failed and has not been put away: the view's one line about them.
        failure: computed((): { readonly notice: NoticeModel; readonly dismiss: () => void } | undefined => {
            const newest = presses.all.value.at(-1);
            if (newest?.state !== `failed` || newest.failure === undefined) {
                return undefined;
            }
            const sub = newest.key.slice(newest.key.indexOf(`${PRESSES}/`) + PRESSES.length + 1);
            return { notice: newest.failure, dismiss: () => presses.dismiss(sub) };
        }),
        // What a lift answered, for the strip to say what waits on the owner now.
        lifted: (fit: AppFit): AppLifted | undefined => {
            const run = lifts.at(liftSub(fit));
            return run?.state === `done` ? run.value : undefined;
        },

        // Where pressing an app opens it for this reader (nativeApps.ts `opensFor`).
        opens,
        // Starts an installed app where it opens for this reader, or in the one other place they picked; one on the
        // sandbox's desktop opens as a Browsers tab, on its window once it has one, or under Intentic Browser's strip as a
        // tab of that, which opens the app itself. That tab is told only what the reader picked: whether they are at the
        // sandbox's computer is for it to find as it opens, and again as it comes back with the browser.
        open: (app: InstalledApp, where?: `desktop` | `screen`): void => {
            const at = opens(app);
            const place = where ?? (app.opens === at ? undefined : `desktop`);
            const streamed = where === undefined ? at === `browsers` : where === `desktop`;
            if (streamed && openAppOnStrip({ app: app.key, name: app.name, where })) {
                return;
            }
            press(pressKey.open(app), t(`run.apps.opening`, { name: app.name }), t(`run.apps.couldntOpen`, { name: app.name }), async () => {
                const opened = await sandboxRpc.nativeApps.open({ key: app.key, ...(place === undefined ? {} : { where: place }) });
                if (opened.opens === `browsers`) {
                    openBrowsersBeside(router, opened.window === undefined ? { kind: `desktop` } : { kind: `app`, id: opened.window });
                }
            });
        },
        ...quitPresses(router, quits, reread),
        install: (fit: AppFit, name: string): void =>
            press(pressKey.install(fit), t(`run.apps.installing`, { name }), t(`run.apps.couldntInstall`, { name }), async () => {
                await sandboxRpc.nativeApps.install({ listing: fit.listing, place: fit.place, source: fit.source, build: fit.build });
            }),
        remove: (app: InstalledApp): void =>
            press(pressKey.remove(app), t(`run.apps.removing`, { name: app.name }), t(`run.apps.couldntRemove`, { name: app.name }), async () => {
                await sandboxRpc.nativeApps.remove({ key: app.key });
            }),
        cancel: (job: AppJob): void =>
            press(pressKey.cancel(job), t(`run.apps.cancelling`, { name: job.name }), t(`run.apps.couldntCancel`, { name: job.name }), async () => {
                await sandboxRpc.nativeApps.cancel({ id: job.id, source: job.source });
            }),
        // The one step that lets a blocked build run here: answered with the need it now waits on, which the row names.
        lift: (fit: AppFit): void => {
            const lift = fit.lift;
            if (lift === undefined) {
                return;
            }
            void lifts.run(liftSub(fit), {
                what: t(`run.apps.lifting`),
                failed: t(`run.apps.couldntLift`),
                quiet: true,
                task: async () => {
                    const lifted = await sandboxRpc.nativeApps.lift({ source: fit.source, place: fit.place, lift });
                    await reread();
                    return lifted;
                },
            });
        },
        ...agentPresses(router, press),
        // An installer or package from this computer: into the workspace, then the sheet that says what it is and where it can go
        // (install/InstallSheet.vue), or straight to whichever source takes its kind.
        // A sandbox from before that sheet (2026-12-31) says nothing of a file, and installs it as it always has.
        installFile: (file: File, place: AppPlace): void =>
            press(pressKey.file(place), t(`run.apps.installingFile`, { name: file.name }), t(`run.apps.couldntInstallFile`, { name: file.name }), async () => {
                const path = uploadPath(file);
                await sandboxRawUpload(`POST /workspace/upload`, file, { query: { path } });
                if (canInstall.value) {
                    askInstall({ path, name: file.name });
                } else {
                    await sandboxRpc.nativeApps.installFile({ place, path });
                }
            }),
    };
}

export type AppPresses = ReturnType<typeof useAppPresses>;
export const APP_PRESSES: InjectionKey<AppPresses> = Symbol(`run.apps.presses`);
