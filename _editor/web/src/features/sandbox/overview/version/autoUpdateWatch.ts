import { errorMessage } from "@intentic/base/errors";
import { useNow } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { computed, onScopeDispose, watch } from "vue";
import { hold, useNotifications } from "../../../../workbench/notifications/notifications";
import { type HeldOperation, holdOperation, RestartUnsettled } from "../../../../workbench/operations/operations";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { autoUpdateNotice } from "./autoUpdate";
import { useAutoUpdate } from "./useAutoUpdate";
import { useSandboxVersion } from "../../../../models/sandbox/useSandboxVersion";

// AN UPDATE THAT TAKES ITSELF, FOLLOWED FROM THE ROOT. The daemon only restarts when nobody it can see is at the editor,
// but "nobody it can see" is a judgement, and a person reading without touching anything looks the same as an empty
// room. So the countdown is said wherever the reader is, with the two answers that matter (not now, or now), and the
// silence that follows is named as the restart it is rather than read as an outage. One of the session's runners
// (shell/editorRunners.ts), beside the restart watch, for the same reason: the update card is the one screen nobody is on.
// Started again for each sandbox brought on screen, so the version an update left from is never compared with another
// sandbox's, and its countdown goes with the runner.

export const startAutoUpdateWatch = (): void => {
    const { activeSandboxId, reachable } = useSandbox();
    const { auto, canSteer, notNow, applyNow } = useAutoUpdate();
    const { installed } = useSandboxVersion();
    const { report } = useNotifications();

    // The countdown's clock ticks only while there is one to draw.
    const counting = computed(() => auto.value?.phase === `countdown`);
    const clock = useNow(counting);

    // A press that the daemon refused (the update was taken back, the machine left) says why, and nothing else moves.
    const steer = async (action: () => Promise<void>, failed: string): Promise<void> => {
        try {
            await action();
        } catch (error) {
            report({ tone: `problem`, title: failed, detail: errorMessage(error) });
        }
    };

    // Only while the sandbox answers: once it goes quiet, the restart's own card says what the silence is.
    const release = hold(`auto-update`, () => {
        const notice = reachable.value ? autoUpdateNotice(auto.value, clock.value) : undefined;
        if (notice === undefined) {
            return undefined;
        }
        return {
            kind: `condition`,
            tone: `info`,
            icon: notice.counting ? `clock` : `refresh`,
            spin: notice.spin,
            title: notice.title,
            detail: notice.detail,
            ...(notice.counting && canSteer.value
                ? {
                      actions: [
                          { label: t(`sandbox.autoUpdate.notNow`), tier: `boring` as const, run: () => steer(notNow, t(`sandbox.autoUpdate.couldntChange`)) },
                          { label: t(`sandbox.autoUpdate.updateNow`), run: () => steer(applyNow, t(`sandbox.autoUpdate.couldntUpdate`)) },
                      ],
                  }
                : {}),
        };
    });
    onScopeDispose(release);

    // The restart, a run from the moment the daemon hands itself to the machine: the lane and the gate then say
    // "updating" through the half minute it is down, instead of an outage. It goes until the sandbox answers again, or
    // until the daemon says it is not restarting after all (the machine answered in words).
    let updating: HeldOperation | undefined;
    const follow = (): HeldOperation => {
        const notice = autoUpdateNotice(auto.value, clock.value);
        const what = t(`sandbox.autoUpdate.updatingTitleUnnamed`);
        return holdOperation(`sandbox/auto-update`, { what, endsInRestart: { quiet: { title: what, detail: notice?.detail ?? t(`sandbox.autoUpdate.updatingDetail`) } } });
    };
    // Another sandbox on screen: this one's restart is still to come, and its answering says so.
    onScopeDispose(() => updating?.end(new RestartUnsettled()));
    // The version this page saw it leave for, so the one that comes back can be told apart from any other reload.
    let leaving: { readonly from: string | undefined } | undefined;
    watch(
        () => [auto.value?.phase, activeSandboxId.value, reachable.value] as const,
        ([phase, sandbox, up], before) => {
            // Back, whatever the last reading still says: kept as it is, so a stale "updating" begins no second run.
            if (up && before?.[2] === false) {
                updating?.end();
            }
            if (phase === `updating` && sandbox !== undefined) {
                leaving ??= { from: installed.value };
                updating ??= follow();
                return;
            }
            if (phase !== undefined && up) {
                updating?.end();
                updating = undefined;
                // Still on the version it left: the machine answered in words, so no update of its own came back.
                if (leaving !== undefined && installed.value === leaving.from) {
                    leaving = undefined;
                }
            }
        },
        { immediate: true },
    );

    // Back on a newer version than the one it left: a receipt, for whoever is here to see it. The card keeps the record.
    watch(installed, (version) => {
        if (leaving === undefined || version === undefined || version === leaving.from) {
            return;
        }
        leaving = undefined;
        report({
            tone: `done`,
            title: t(`sandbox.autoUpdate.receiptTitle`, { version }),
            detail: t(`sandbox.autoUpdate.receiptDetail`),
        });
    });
};
