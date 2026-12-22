import type { NoticeModel } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { computed, type ComputedRef, effectScope, watch } from "vue";
import { desktopRecreateLink, desktopTakesProcesses, openDesktopLink } from "../../../../app/environments/desktop";
import { processLive, type ProcessReport, type RecreateMode, recreateMode } from "../../../../app/environments/processes/processReport";
import { useFaceProcesses } from "../../../../models/processes/faceProcesses";
import { operationAt, operationKey, type OperationReport, type RestartQuiet, runOperation } from "../../../../workbench/operations/operations";

// A SWAP HANDED TO THE DESKTOP APP. In the app, Update now / Rebuild / Roll back is a link the app runs on this machine
// (desktopRecreateLink), and the card used to forget it the moment it was pressed: the button went on offering
// "Update now" while the only sign of the run was a tile on the rail. The app reports the run as `recreate:<slug>`
// (processReport.ts), so the card follows that report instead: from the press until the app is heard taking it, then for
// as long as the app's run works, and it says how it ended when it failed.
//
// The press outlives the card that made it, as every swap here does: it is a run of the operations ledger, ended by the
// app's run ending (or by the app never answering), never by the card being closed.

/** How long a press waits to hear the app take it before saying it did not (it was busy with another run, or closed). */
const APP_TAKES_MS = 15_000;

/** The app's run for a sandbox's swaps, one id for all three (desktop-app's device/sandboxes.ts). */
const appRecreateId = (slug: string): string => `recreate:${slug}`;

/** Where a press is: handed to the app, or taken by it and working. */
type AppSwapStep = `handing` | `taken`;
const APP_SWAP = operationKey<void, NoticeModel, AppSwapStep>()((slug: string) => `sandbox/${slug}/app-swap`);

export interface AppRecreatePress {
    readonly slug: string;
    readonly hash?: string | undefined;
    readonly rollback: boolean;
    /** What every surface says while the app's run holds it, and what its restart's silence means. */
    readonly what: string;
    readonly quiet: RestartQuiet;
}

// Until the app's run for this sandbox ends, or the app is never heard taking the press.
const followApp = async (slug: string, report: OperationReport<AppSwapStep>): Promise<void> => {
    const over = Promise.withResolvers<void>();
    const scope = effectScope(true);
    let taken = false;
    const timer = setTimeout(() => {
        if (!taken) {
            over.reject(new Error(t(`capabilities.hostRecreate.appSilent`)));
        }
    }, APP_TAKES_MS);
    scope.run(() => {
        const { list } = useFaceProcesses();
        watch(
            () => list.value.find((process) => process.id === appRecreateId(slug)),
            (run) => {
                if (run !== undefined && processLive(run)) {
                    taken = true;
                    report.progress(`taken`);
                } else if (taken) {
                    // A report from an earlier run (done, failed) is not this press's end; only the one it started is.
                    over.resolve();
                }
            },
            { immediate: true },
        );
    });
    try {
        await over.promise;
    } finally {
        clearTimeout(timer);
        scope.stop();
    }
};

/** Hands a swap to the app and follows it until the app's run ends. */
export const pressAppRecreate = ({ slug, hash, rollback, what, quiet }: AppRecreatePress): void => {
    openDesktopLink(desktopRecreateLink(slug, hash, rollback));
    // An app from before the process list tells nothing back: there is nothing to follow.
    if (!desktopTakesProcesses()) {
        return;
    }
    void runOperation<void, NoticeModel, AppSwapStep>(APP_SWAP(slug), {
        what,
        progress: `handing`,
        failed: t(`capabilities.hostRecreate.appSilent`),
        // The app's own tile says how its run went.
        quiet: true,
        endsInRestart: { quiet, fromPress: true },
        task: (report) => followApp(slug, report),
    });
};

export interface AppRecreate {
    /** The app's run for this sandbox, as it last reported it. */
    readonly run: ComputedRef<ProcessReport | undefined>;
    /** Pressed and not yet taken, or taken and working: the button holds and says so. */
    readonly busy: ComputedRef<boolean>;
    /** Pressed, and the app not yet heard taking it. */
    readonly handing: ComputedRef<boolean>;
    /** The app's run works now. */
    readonly live: ComputedRef<boolean>;
    /** Which swap the running one is, by the app's word; undefined from an app that does not say. */
    readonly mode: ComputedRef<RecreateMode | undefined>;
    /** The app's run failed: its reason, `` where it gave none. */
    readonly failure: ComputedRef<string | undefined>;
    /** The last press was never taken by the app. */
    readonly silent: ComputedRef<boolean>;
}

/** Where this sandbox's swap in the app stands, for a card to draw. */
export const useAppRecreate = (slug: () => string): AppRecreate => {
    const { list } = useFaceProcesses();
    const run = computed(() => list.value.find((report) => report.id === appRecreateId(slug())));
    const live = computed(() => run.value !== undefined && processLive(run.value));
    const press = computed(() => operationAt<void, NoticeModel, AppSwapStep>(APP_SWAP(slug())));
    const handing = computed(() => press.value?.state === `running` && press.value.progress === `handing`);
    const busy = computed(() => handing.value || live.value);
    return {
        run,
        busy,
        handing,
        live,
        mode: computed(() => (run.value === undefined || !live.value ? undefined : recreateMode(run.value))),
        failure: computed(() => (busy.value || run.value?.state !== `failed` ? undefined : (run.value.failure ?? ``))),
        silent: computed(() => !busy.value && press.value?.state === `failed`),
    };
};
