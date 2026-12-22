import type { EnvironmentDevSwapWait } from "@intentic/sandbox-contract/schemas/environment";
import { computed, effectScope, type EffectScope, shallowRef, watch } from "vue";
import { navigation } from "../../../workbench/navigation/navigation";
import { here, isPage, page } from "../../../lib/routes/links";
import { type NotificationInput, useNotifications } from "../../../workbench/notifications/notifications";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { useHostHolding } from "../../../models/sandbox/devices/useDevices";
import {
    type DevRebuildPhase,
    type DevRebuildRun,
    outOfContact,
    rebuildRunning,
    rebuildSeconds,
    useDevRebuild,
} from "../environment/rebuild/useDevRebuild";
import { useSandboxVersion } from "../../../models/sandbox/useSandboxVersion";
import { useEnvironment } from "../../../models/sandbox/environment/useEnvironment";
import { SANDBOX_DEFAULT_SECTION } from "../../../models/sandbox/sandboxNav";
import { useHostedBuild } from "../secrets/useHostedBuild";
import { RESTART_STORY, restartAwaits, restartFinished } from "../../../models/sandbox/live/sandboxRestart";
import { useAgents } from "../../../models/fleet/useAgents";
import { turnInFlight } from "../../../models/agent-status/agentStatus-standing";
import { t } from "@intentic/ui/i18n";
import { formatElapsed } from "@intentic/ui/format";

// THE RUNS THAT END IN A RESTART, FOLLOWED FROM THE ROOT. Everything here was already followed — by the Environment
// card, by the hub — and that was the whole problem: a build takes minutes, and the reader spends them somewhere
// else, so the one screen watching it was the one screen nobody was on. A runner of the session (shell/editorRunners.ts),
// this keeps the following alive wherever they went: the ledger armed while the work runs, so the lane and the gate
// can name the silence at the end of it, and the outcome delivered to wherever they are when it lands.

// The two sections that draw a rebuild in full — the Environment card and the update card on the default one, which
// is the same component twice. A receipt saying what the card beside it already says, in fewer words, is noise, so
// the one reader this stays quiet for is the one who never walked away.
const READING_IT = new Set([`environment`, SANDBOX_DEFAULT_SECTION, undefined]);
const onTheCard = (): boolean => {
    const route = navigation().currentRoute.value;
    const tab = route.params[`tab`];
    return isPage(route, `sandboxSettings`) && READING_IT.has(typeof tab === `string` && tab !== `` ? tab : undefined);
};

const openEnvironment = (): void => {
    void navigation().push(here(page.sandboxSettings(`environment`)));
};

const failureTitle = (run: DevRebuildRun): string => {
    // The card's own words for a swap that never answered: the log did not go quiet, this page lost its way to it.
    if (outOfContact(run, Date.now())) {
        return t(`sandbox.devRebuildProgress.lostContact`);
    }
    if (run.phase === `lost`) {
        return t(`sandbox.restartWatch.rebuildLost`);
    }
    return run.exitCode === undefined
        ? t(`sandbox.restartWatch.deviceDidntRun`)
        : t(`sandbox.restartWatch.rebuildFailedExit`, { code: run.exitCode });
};

/**
 * The receipt a settled rebuild is worth, or nothing. Only the crossing counts: a run that was live and is not any
 * more happened while somebody was waiting on it, whereas a phase that was already settled is a fact this browser
 * read off a machine's old log, and announcing that would greet a reader with the result of somebody else's build.
 */
export const rebuildReceipt = (before: DevRebuildPhase | undefined, run: DevRebuildRun | undefined): Omit<NotificationInput, "kind"> | undefined => {
    // A cancel is the reader's own doing, said on the card they pressed it on: no receipt finds them for it.
    if (run === undefined || before === undefined || !rebuildRunning(before) || rebuildRunning(run.phase) || run.phase === `idle` || run.phase === `cancelled`) {
        return undefined;
    }
    // The card keeps the durable record — the log, its path, the dismissal. This is only the sentence that finds
    // whoever left, which by the time a rebuild lands is nearly everyone.
    const seeTheLog = [{ label: t(`sandbox.restartWatch.seeLog`), tier: `boring` as const, run: openEnvironment }];
    // The restart's last moment, drawn on the card that said it was under way (RESTART_STORY).
    if (run.phase === `done`) {
        const seconds = rebuildSeconds(run);
        const took = seconds === undefined ? undefined : formatElapsed(seconds);
        return {
            tone: `done`,
            title: took === undefined ? t(`sandbox.restartWatch.rebuiltInFewMinutes`) : t(`sandbox.restartWatch.rebuiltIn`, { took }),
            detail: t(`sandbox.restartWatch.youreRunningNewImage`),
            actions: seeTheLog,
            story: RESTART_STORY,
        };
    }
    return { tone: `problem`, title: failureTitle(run), detail: run.trouble, actions: seeTheLog, story: RESTART_STORY };
};

/**
 * BUILT AND HELD AT THE GATE, said wherever the reader is, or nothing while the gate is not holding. Its second line is
 * what the press costs, counted now. The first moment of the restart's story (RESTART_STORY): Restart now ends the hold
 * from the press itself (devRebuildPress.ts) and claims the restart, so this same card turns into "Restarting onto your
 * new build" under the reader's pointer, and into how it ended once the sandbox is back.
 */
export const heldCard = (run: DevRebuildRun, release: () => Promise<unknown>, midTurn: number): NotificationInput | undefined => {
    if (!rebuildRunning(run.phase) || !run.waiting) {
        return undefined;
    }
    return {
        kind: `condition`,
        tone: `info`,
        icon: `refresh`,
        title: t(`sandbox.restartWatch.builtWaiting`),
        detail: midTurn === 0 ? t(`sandbox.restartWatch.builtWaitingDetail`) : t(`sandbox.restartWatch.builtWaitingDetailTurns`, { count: midTurn }, midTurn),
        story: RESTART_STORY,
        actions: [
            {
                label: t(`sandbox.devRebuildProgress.restartNow`),
                tier: `accent`,
                run: async () => {
                    await release();
                },
            },
            { label: t(`sandbox.restartWatch.open`), run: openEnvironment },
        ],
    };
};

/**
 * "Once no agent is mid-turn" lets the gate through from the sandbox, which says so (`phase`) seconds before it goes: the
 * same moment as a press of Restart now, and the last word this page may hear before the silence.
 */
export const onOwnRelease = (phase: () => EnvironmentDevSwapWait["phase"] | undefined, letThrough: () => void): void => {
    watch(
        () => phase() === `released`,
        (released) => {
            if (released) {
                letThrough();
            }
        },
    );
};

export const startRestartWatch = (): void => {
    const { activeSandboxId, active, reachable } = useSandbox();
    const { report, hold } = useNotifications();
    const { slug, localImage } = useSandboxVersion();
    const { state: environment } = useEnvironment();
    const { fleet } = useAgents();

    // The sandbox answered, so whatever restart this browser was waiting on has happened. Immediate as well as on
    // every change: a tab that opens onto a healthy sandbox is one whose stored expectations are already over.
    watch([reachable, activeSandboxId], ([up, id]) => {
        if (up) {
            restartFinished(id);
        }
    });
    restartFinished(reachable.value ? activeSandboxId.value : undefined);

    // Keeps a hosted sandbox's build status arriving while the reader is anywhere but the Environment card: the
    // composable arms the ledger itself, and it cannot do that from a screen nobody has open. Polls only while a
    // build is in flight, and asks nothing at all on the lane with no hosted machine.
    useHostedBuild(() => (active.value?.hosted ? active.value.id : undefined));

    // The rebuild's own follow. Same adoption the card does — a marker from before a reload, or a log still growing
    // because someone ran the rebuild in a terminal — done from here so it happens whether or not the card is open.
    const hostId = useHostHolding(
        () => slug.value,
        () => localImage.value?.root,
    );
    const followed = shallowRef<DevRebuildRun | undefined>(undefined);
    const releaser = shallowRef<((hostId: string) => Promise<string | undefined>) | undefined>(undefined);
    let scope: EffectScope | undefined;
    watch(
        [hostId, slug],
        ([id, name]) => {
            // The run itself is module state and survives this: what the scope owns is the clock that draws it.
            scope?.stop();
            scope = undefined;
            followed.value = undefined;
            releaser.value = undefined;
            if (id === undefined || name === undefined) {
                return;
            }
            scope = effectScope();
            scope.run(() => {
                const follower = useDevRebuild(name);
                follower.adopt(id);
                followed.value = follower.run;
                releaser.value = follower.release;
                onOwnRelease(() => environment.value?.devSwapWhenIdle?.phase, follower.letThrough);
            });
        },
        { immediate: true },
    );

    // The outcome, delivered to wherever the reader is — except the one screen that already draws it in full, where a
    // second, shorter copy of the same sentence would be noise.
    const phase = computed(() => followed.value?.phase);
    watch(phase, (_now, before) => {
        const receipt = rebuildReceipt(before, followed.value);
        if (receipt !== undefined && !onTheCard()) {
            report(receipt);
        }
    });

    // BUILT AND HELD AT THE GATE, on the sandbox's own tile: the rebuild's spinner stops and the corner says it waits on
    // the owner instead. Said on every page, the card's included, since the tile is not a second copy of the card's
    // sentence but the one mark that stays in view; it ends with the run's claim, whoever drops it first.
    watch(
        [activeSandboxId, () => followed.value !== undefined && rebuildRunning(followed.value.phase) && followed.value.waiting],
        ([id, waiting], before) => {
            const previous = before?.[0];
            if (previous !== undefined && previous !== id) {
                restartAwaits({ sandbox: previous, id: `dev-rebuild` }, undefined);
            }
            if (id !== undefined) {
                restartAwaits({ sandbox: id, id: `dev-rebuild` }, waiting ? t(`sandbox.sandboxRestart.imageBuiltWaiting`) : undefined);
            }
        },
        { immediate: true },
    );

    // BUILT AND HELD AT THE GATE, said wherever the reader is: a restart held "until I say" is waiting on them, and the
    // one place it says so is a card they may be nowhere near. True for as long as the gate holds, and nowhere on the
    // card itself, which says it with its own button (heldCard).
    hold(`dev-rebuild:held`, () => {
        const run = followed.value;
        const id = hostId.value;
        const release = releaser.value;
        if (run === undefined || id === undefined || release === undefined || onTheCard()) {
            return undefined;
        }
        return heldCard(run, () => release(id), fleet.value.filter(turnInFlight).length);
    });
};
