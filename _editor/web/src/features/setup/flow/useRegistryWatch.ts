import { t } from "@intentic/ui/i18n";
import type { SandboxSummary } from "@intentic/api-contract";
import { usePoll } from "@intentic/ui/async";
import { ref, type Ref } from "vue";
import { track } from "../../../app/analytics";
import { onScreen } from "../../../workbench/window/onScreen";
import type { useSandbox } from "../../../client/sandbox/useSandbox";
import type { HostedWaitView } from "../hostedWait";
import { setupFailedEvent, setupReportView } from "../setupReport";
import type { HostedLane } from "./hostedLane";
import type { Machine } from "./machineLadder";
import type { SetupRow } from "./useSetupRow";

// Watches the registry while the reader sits on /setup, every few seconds and on every return to the tab: records what
// it says about the row (a redeemed code, the machine's report, the daemon's check-ins, the hosted machine's power) and
// opens the workspace the moment the daemon reports in past the baseline.

type SandboxStore = ReturnType<typeof useSandbox>;

// Between two registry reads (ms).
const POLL_MS = 3_000;
// How long a machine of ours is watched with the window out of sight: well past a cold build, and never a tab left for good.
const HIDDEN_WATCH_MS = 15 * 60_000;

// Whether this reading opens the workspace. A hosted lane is held on its card until the workspace can be used: the
// daemon proved its address answers and its boot chain converged. A check-in only proves a start, and handing over on
// one opened an editor reading "Offline" and "Finish setup" (UX review 2026-10-18, F02). Past HAND_OVER_CEILING_MS
// (`overdue`) it lets go anyway, so a sandbox whose image never reports reachability is not held for good; the
// workspace's connecting state takes over from there. A hosted row that reads ready opens even without a check-in past
// the baseline: `lastSeenAt` marks a boot, not a heartbeat, so a machine that booted before this page opened (a return
// to it) never moves past the baseline, and the card sat on a spinning "Ready".
export const opensWorkspace = (reading: {
    readonly seen: string | null;
    readonly baseline: string | null;
    readonly hosted: boolean;
    readonly wait: Pick<HostedWaitView, `ready` | `overdue`>;
}): boolean => {
    const { seen, baseline, hosted, wait } = reading;
    if (seen === null) {
        return false;
    }
    if (hosted) {
        return wait.ready || (seen !== baseline && wait.overdue);
    }
    return seen !== baseline;
};

export interface RegistryWatchHost {
    readonly sandbox: Pick<SandboxStore, `refresh`>;
    readonly row: SetupRow;
    readonly hosted: {
        readonly machine: Readonly<Ref<Machine>>;
        readonly lane: Readonly<Ref<HostedLane>>;
        readonly hostedRow: Readonly<Ref<SandboxSummary[`hosted`]>>;
        readonly hostedSince: Readonly<Ref<number | undefined>>;
        readonly hostedWait: Readonly<Ref<HostedWaitView>>;
        readonly readMachine: (sandboxId: string, action: number) => Promise<void>;
    };
    // The key of the code the command on screen carries.
    readonly mintedFor: Readonly<Ref<string | undefined>>;
}

export const useRegistryWatch = ({ sandbox, row, hosted, mintedFor }: RegistryWatchHost) => {
    // Why the wait is stuck, or undefined; a stuck wait names its cause instead of spinning silently.
    const status = ref<string | undefined>(undefined);
    // Keeps the interval from stacking requests; deliberately not drawn.
    let checking = false;

    // An answer asked before the machine was replaced or a hand-back began describes a machine nobody waits on.
    const superseded = (action: number): boolean => action !== hosted.lane.value.action || hosted.lane.value.kind === `releasing`;

    // The command's half, recorded only for the code on screen: a redeemed code and the machine's account of its run.
    const recordCommand = (found: SandboxSummary | undefined): void => {
        const claim = found?.setupCodeClaimedAt ?? null;
        if (claim !== null && row.claimedAt.value === null) {
            // The funnel's missing middle, the command pasted: a drop-off after it and before `sandbox_connected` is Docker's.
            track(`sandbox_command_claimed`, { resuming: row.resuming.value });
        }
        row.claimedAt.value = claim;
        const reported = found?.setupReport ?? null;
        if (reported !== null && reported.failed.length > 0 && setupReportView(row.report.value).failures === null) {
            // Setup failed with a named cause, rather than a silent drop-off between the claim and a check-in.
            track(`sandbox_setup_failed`, setupFailedEvent(reported));
        }
        row.report.value = reported;
    };

    // What the sandbox has said about itself since: the hosted wait card's two other sources.
    const recordBoot = (found: SandboxSummary | undefined): void => {
        row.bootReport.value = found?.bootReport ?? null;
        row.announceRefusal.value = found?.announceRefusal ?? null;
        row.announced.value = (found?.lastSeenAt ?? null) !== null;
        row.readAt.value = Date.now();
    };

    // On the own-computer rung, a row re-issued to another token, or carrying a machine, is not the one set up here.
    const foreign = (pending: SandboxSummary, found: SandboxSummary | undefined): boolean =>
        hosted.machine.value === `mine` && (found?.token !== pending.token || found?.hosted != null);

    const arrived = (found: SandboxSummary | undefined): boolean =>
        opensWorkspace({ seen: found?.lastSeenAt ?? null, baseline: row.baseline.value, hosted: hosted.hostedRow.value !== null, wait: hosted.hostedWait.value });

    // One registry reading of the row this page waits on, under the code and the action it was asked with.
    const read = async (pending: SandboxSummary, found: SandboxSummary | undefined, askedFor: string | undefined, action: number): Promise<void> => {
        if (foreign(pending, found)) {
            return;
        }
        if (askedFor === mintedFor.value) {
            recordCommand(found);
        }
        recordBoot(found);
        // Asked only during a hosted wait, and less often than the registry; a failed read keeps the last answer.
        if ((found?.hosted ?? null) !== null) {
            await hosted.readMachine(pending.id, action);
        }
        if (!superseded(action) && arrived(found)) {
            await row.connected(pending.id);
        }
    };

    // Looks the row up by id in the fresh list, never through the active sandbox, which can point elsewhere mid-wait.
    const check = async (): Promise<void> => {
        const pending = row.created.value;
        // A row already handed over is not waited on: a page that stays up after it (the Add sandbox dialog, over the
        // new sandbox's first start) would otherwise connect it again on every reading.
        if (pending === null || checking || row.finished.value || hosted.lane.value.asked === `release`) {
            return;
        }
        // An answer after a re-mint must not report the previous command as claimed.
        const askedFor = mintedFor.value;
        const { action } = hosted.lane.value;
        checking = true;
        try {
            const live = await sandbox.refresh();
            // Rows can switch while the registry answers, as well as machines.
            if (superseded(action) || pending.id !== row.created.value?.id) {
                return;
            }
            // A reachable platform clears an earlier "can't reach" warning: it must not outlive its cause.
            status.value = undefined;
            await read(
                pending,
                live.find((entry) => entry.id === pending.id),
                askedFor,
                action,
            );
        } catch {
            status.value = t(`setup.useRegistryWatch.cantReachPlatform`);
        } finally {
            checking = false;
        }
    };

    // A MACHINE OF OURS IS WATCHED OUT OF SIGHT TOO, until it is ready. (2027-01-01) A new account that turned to another tab
    // one second into its first start came back three minutes later to "stopped before it was ready", over a sandbox that had
    // been ready for all but the first thirteen seconds: nothing had looked. Watched, it opens meanwhile, and the tab says so.
    const hostedUnderWay = (): boolean => {
        const since = hosted.hostedSince.value;
        return hosted.hostedRow.value !== null && since !== undefined && !row.finished.value && Date.now() - since < HIDDEN_WATCH_MS;
    };

    // For the life of the scope. An install of the reader's own is paused while the window is out of sight (all of it, run in
    // a terminal): they are shown nothing until they come back, and the poll checks at once on a return.
    // allow(product-polling): the platform's registry, which pushes nothing to a browser; out of sight only for a machine of ours, bounded
    usePoll({ everyMs: POLL_MS, check, immediate: false, visible: () => onScreen.value || hostedUnderWay() }).start();

    return { status, check };
};
