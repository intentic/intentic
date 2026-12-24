import { computed, ref } from "vue";
import { useNow } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { useSandbox } from "../../client/sandbox/useSandbox";
import type { DiagnosisNotice } from "../../features/sandbox/diagnosis/presentation";
import { useSandboxEstablished } from "../../features/sandbox/gates/established";
import OutageWait from "../../features/sandbox/gates/OutageWait.vue";
import SandboxRecovery from "../../features/sandbox/gates/SandboxRecovery.vue";
import { useDiagnosisNotice, useRecoveryDue, useVisibleOutage } from "../../features/sandbox/gates/useVisibleOutage";
import { sandboxWait, useSandboxWait } from "../../features/sandbox/gates/wait/sandboxWait";
import { type SandboxAvailability, sandboxRequiresGate } from "../../features/sandbox/overview/availability";
import { useSandboxAvailability } from "../../features/sandbox/overview/useSandboxAvailability";
import { useHandover } from "../../features/sandbox/placement/useSandboxMove";
import { RESTART_PATIENCE_MS, RESTART_STORY, restartExpected } from "../../models/sandbox/live/sandboxRestart";
import { hold, type NotificationInput } from "../../workbench/notifications/notifications";
import type { RestartWork } from "../../workbench/operations/operationRestarts";

// THE OPEN SANDBOX GONE QUIET UNDER A WORKSPACE THAT STAYS ON SCREEN: one card of the lane (notificationSources.ts), and
// which of its causes it speaks for: an expired session, a restart the reader asked for, a wake, or what the diagnosis
// found. A workspace never painted has the gate in front of it instead (gates/SandboxGate.vue).

// Every way a sandbox mid-swap looks from here, which is all three of them: the first half minute nobody bothers a
// reader about, the outage past it, and the edge's own verdict that no tunnel is dialled in — true of a container
// being replaced, and the one that used to make this card vanish twenty seconds into a restart.
const QUIET: ReadonlySet<SandboxAvailability> = new Set([`stale`, `busy`, `unreachable`, `detached`]);

// THE SILENCE THIS BROWSER ASKED FOR, said as soon as it starts rather than after the busy threshold. `stale` is
// invisible by design — a reconnect shorter than 30s isn't worth a card — but that rule is about silence nobody can
// account for. This is its opposite: the workspace is being interrupted by something the reader pressed, possibly
// minutes ago, on a screen they have since left. No action, because there is nothing to press: the swap is already
// under way and the page reconnects itself. Past the patience window it says nothing rather than keep promising half
// a minute, and the causes that were always here speak again. A restart said from the press (`fromPress`) is up before
// the silence too, without the outage clock beneath it: nothing is quiet yet, so there is no wait to time.
export const restartCard = (restart: RestartWork | undefined, availability: SandboxAvailability, outageMs: number): NotificationInput | undefined => {
    if (restart === undefined || outageMs >= RESTART_PATIENCE_MS) {
        return undefined;
    }
    const { title, detail } = restart.quiet;
    const card: NotificationInput = { kind: `condition`, tone: `info`, icon: `refresh`, spin: true, title, detail, story: RESTART_STORY };
    if (QUIET.has(availability)) {
        return { ...card, body: OutageWait };
    }
    return restart.fromPress === true ? card : undefined;
};

// How long a sandbox the diagnosis saw ALIVE stays quiet in the lane: it is catching up, the switcher's dot already says
// so, and a card over a workspace that is merely slow was the alarm readers learned to ignore.
export const BUSY_CARD_AFTER_MS = 90_000;

// A SANDBOX WAKING UNDER A WORKSPACE THE READER IS BACK IN (2026-12-23): its name and a bar, from the press until it can be
// used. It used to be the diagnosis's card, four lines about whose computer had put it to sleep and that the files were
// still there, over a page showing those files; and it left the moment the stream opened, seconds before the boot behind it
// was done and the page answered anything.
const wakeCard = (title: string, dismiss: () => void): NotificationInput => ({
    kind: `condition`,
    tone: `info`,
    icon: `spinner`,
    spin: true,
    title,
    body: OutageWait,
    dismiss,
});

// THE OUTAGE, over a workspace that stays on screen, in the diagnosis's own words (diagnosis/presentation.ts): a wait
// with a spinner while something is still expected to happen by itself, a warning with the recovery panel once the
// diagnosis found a cause with a way back (`due`). Put away for this outage alone; a way back found after that raises it
// again.
export const diagnosisCard = (notice: DiagnosisNotice, due: boolean, dismiss: () => void): NotificationInput => {
    const calm = notice.waiting && !due;
    const said: NotificationInput = { kind: `condition`, tone: calm ? `info` : `warning`, title: notice.title, dismiss };
    const card: NotificationInput = notice.body === undefined ? said : { ...said, detail: notice.body };
    const spinning: NotificationInput = calm ? { ...card, icon: `spinner`, spin: true } : card;
    if (due || notice.otherActions.length > 0) {
        return { ...spinning, body: SandboxRecovery, wide: true };
    }
    // A wait with a clock says how long it has run and how long it usually takes, not only that it is happening.
    return calm && notice.wait !== undefined ? { ...spinning, body: OutageWait } : spinning;
};

// Whether the outage card is up. A way back found is said, and so is a cause established and still a wait (asleep, its
// machine starting it), at once; otherwise a sandbox alive is quiet for a minute and a half, and one not alive past the
// half minute every surface gives a reconnect.
export const outageCardShown = (input: {
    readonly notice: DiagnosisNotice;
    readonly due: boolean;
    readonly availability: SandboxAvailability;
    readonly elapsedMs: number;
}): boolean =>
    input.due ||
    input.notice.sayAtOnce ||
    (input.availability === `busy`
        ? input.elapsedMs >= BUSY_CARD_AFTER_MS
        : input.availability === `unreachable` || input.availability === `detached`);

// An expired session: the one cause that waiting cannot repair, and it stays on the threshold it has always had rather than
// borrowing the restart's earlier one.
const sessionCard = (availability: SandboxAvailability, signIn: () => Promise<void>): NotificationInput | undefined =>
    availability === `busy` || availability === `unreachable`
        ? {
              kind: `condition`,
              tone: `info`,
              title: t(`shell.notificationSources.sessionNeedsAttention`),
              detail: t(`shell.notificationSources.workspaceStillHere`),
              actions: [{ label: t(`shell.notificationSources.signInAgain`), tier: `boring`, run: signIn }],
          }
        : undefined;

export const holdSandboxOutage = (signInAgain: () => Promise<void>): void => {
    const { activeSandboxId, reachable, connection } = useSandbox();
    // The gate's own reading (established.ts): a screen the gate took is its to explain, and every other screen is this
    // lane's.
    const established = useSandboxEstablished();
    const availability = useSandboxAvailability(established);
    const gated = computed(() => sandboxRequiresGate(reachable.value, established.value, availability.value));
    // How long this outage has run, on a clock that only ticks while one is running and a restart is what it might
    // be: the restart card is the only thing here that stops being true with time rather than with state.
    const timing = computed(() => !reachable.value && restartExpected(activeSandboxId.value) !== undefined);
    const now = useNow(timing);
    const outageMs = computed(() => {
        const since = connection.value.unavailableSince;
        return since === undefined ? 0 : now.value - since;
    });
    // One visible-outage clock for the diagnosis, the recovery panel's due-ness and the busy card's patience.
    const outageClock = useVisibleOutage();
    const diagnosis = useDiagnosisNotice(outageClock);
    const recovering = useRecoveryDue(outageClock, diagnosis);
    // The wake under way, if this wait is one: its title, and undefined once it is late enough to be somebody's to look at.
    const waitRead = useSandboxWait(() => diagnosis.value);
    const waking = computed(() => (sandboxWait.value?.wake === true && waitRead.value?.waking === true ? waitRead.value.title : undefined));
    // What the card was put away for: this wake, or this outage by when it began and whether it had a way back then.
    const dismissed = ref<string | undefined>(undefined);
    const unlessDismissed = (key: string, card: (dismiss: () => void) => NotificationInput): NotificationInput | undefined =>
        dismissed.value === key ? undefined : card(() => (dismissed.value = key));

    const outageCard = (due: boolean): NotificationInput | undefined => {
        const notice = diagnosis.value;
        if (notice === undefined || !outageCardShown({ notice, due, availability: availability.value, elapsedMs: outageClock.elapsed.value })) {
            return undefined;
        }
        return unlessDismissed(`${connection.value.unavailableSince ?? ``}:${due}`, (dismiss) => diagnosisCard(notice, due, dismiss));
    };

    // A move of this sandbox draws its own calm state over the window (SandboxMoving.vue): its silence is no outage.
    const moving = useHandover();
    hold(`sandbox-busy`, () => {
        if (gated.value || moving.value !== undefined) {
            return undefined;
        }
        if (connection.value.failure?.kind === `unauthenticated`) {
            return sessionCard(availability.value, signInAgain);
        }
        const restart = restartCard(restartExpected(activeSandboxId.value), availability.value, outageMs.value);
        if (restart !== undefined) {
            return restart;
        }
        const title = waking.value;
        const due = recovering.value;
        return title !== undefined && !due
            ? unlessDismissed(`wake:${sandboxWait.value?.startedAt}`, (dismiss) => wakeCard(title, dismiss))
            : outageCard(due);
    });
};
