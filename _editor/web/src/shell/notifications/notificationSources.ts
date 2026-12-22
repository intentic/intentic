import { computed, ref, type Ref } from "vue";
import { useNow } from "@intentic/ui/async";
import PushQuestionBody from "./PushQuestionBody.vue";
import SandboxRecovery from "../../features/sandbox/gates/SandboxRecovery.vue";
import OutageWait from "../../features/sandbox/gates/OutageWait.vue";
import { useDiagnosisNotice, useRecoveryDue, useVisibleOutage } from "../../features/sandbox/gates/useVisibleOutage";
import type { DiagnosisNotice } from "../../features/sandbox/diagnosis/presentation";
import type { Evidence } from "../../features/sandbox/diagnosis/diagnose";
import UploadProgressBody from "../../features/workspace/files/upload/UploadProgressBody.vue";
import { holdReadAloudNotice } from "../../features/chat/voice/readAloud";
import { holdFileOperationNotice } from "../../models/workspace/tree/fileOperations";
import { holdCloneNotice } from "../../features/workspace/explorer/useAddRepo";
import { useAppUpdate, type AppUpdate } from "../../app/appUpdate";
import { analyticsAvailable, analyticsChoice, chooseAnalytics } from "../../app/analyticsConsent";
import { hold, type NotificationInput, type NotificationTone } from "../../workbench/notifications/notifications";
import { onScreen } from "../../workbench/window/onScreen";
import { type SandboxAvailability, sandboxRequiresGate } from "../../features/sandbox/overview/availability";
import { RESTART_PATIENCE_MS, RESTART_STORY, restartExpected } from "../../models/sandbox/live/sandboxRestart";
import type { RestartWork } from "../../workbench/operations/operationRestarts";
import { useLocalShortcut } from "../../client/endpoint/localShortcut";
import { useEndpoint } from "../../client/endpoint/useEndpoint";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { useSandboxAvailability } from "../../features/sandbox/overview/useSandboxAvailability";
import { useAuth } from "../../client/auth/useAuth";
import { useGoogleIdentity } from "../../client/auth/useGoogleIdentity";
import { useSandboxSession } from "../../client/session/sandboxSession";
import { usePushFlow } from "../../models/changes/usePushFlow";
import { useUploadQueue } from "../../features/workspace/files/upload/useUploadQueue";
import { useSandboxEstablished } from "../../features/sandbox/gates/established";
import { formatBytes, useDevice } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { useRouter } from "vue-router";
import { toTop } from "../../lib/routes/links";
import { useDeviceDirectory } from "../../client/directory/deviceDirectory";
import { directMode } from "../../client/directory/directState";
import { platformHealth } from "../../lib/platform/platformHealth";
import { diagnosisEvidence } from "../../features/sandbox/diagnosis/useDiagnosis";
import { openThisComputersSandboxes, thisComputerOffered } from "../../app/environments/thisComputer";
import { useHandover } from "../../features/sandbox/placement/useSandboxMove";

// Every standing fact and open question this app floats, declared in one place as pure conditions fed to `hold`;
// the lane draws them, in this file's registration order. Registered once from the root, above the router and
// outside any session, since some of these must work with no workspace at all.

// Snapshot backing `uploadPhase`/`uploadHeadline`, kept separate from the notification shape so the phase table
// can be read on its own. `undefined` upload state means no import is happening.
export interface UploadState {
    readonly count: number;
    readonly done: number;
    readonly failed: number;
    readonly finished: boolean;
    readonly scanning: boolean;
    readonly scanned: number;
    readonly scannedBytes: number;
    // Files between the scan and the queue, while the sandbox is asked what it already has.
    readonly preparing: number;
    readonly startError: string | undefined;
    // Found by the scan but unreadable, so never part of `count`.
    readonly unreadable: number;
    readonly skipped: number | undefined;
    readonly unchanged: number;
}

const uploadState = (upload: ReturnType<typeof useUploadQueue>): UploadState => ({
    count: upload.fileCount.value,
    done: upload.doneCount.value,
    failed: upload.failedCount.value,
    finished: upload.finished.value,
    scanning: upload.scanning.value,
    scanned: upload.scannedCount.value,
    scannedBytes: upload.scannedBytes.value,
    preparing: upload.preparing.value,
    startError: upload.startError.value,
    unreadable: upload.unreadableCount.value,
    skipped: upload.skippedNotice.value,
    unchanged: upload.skippedUnchanged.value,
});

type UploadPhase = "notStarted" | "scanning" | "preparing" | "nothing" | "unchanged" | "uploading" | "uploaded" | "partial";

// Until a file is queued the card narrates what comes before (the walk, then the sandbox being asked what it has), and
// says why when nothing ever was. Every gap between those phases is a card that vanished mid-import, which is how a
// 66,000-file drop that failed to queue read as nothing happening at all.
export const uploadPhase = (state: UploadState): UploadPhase | undefined => {
    if (state.count === 0) {
        if (state.startError !== undefined) {
            return `notStarted`;
        }
        if (state.scanning) {
            return `scanning`;
        }
        if (state.preparing > 0) {
            return `preparing`;
        }
        // Only symlinks and special items (which Chrome will not expose), or an empty folder.
        if (state.skipped !== undefined) {
            return `nothing`;
        }
        // Every file already matched the sandbox copy; says so, or a silent no-op reads as broken.
        return state.unchanged > 0 ? `unchanged` : undefined;
    }
    if (!state.finished) {
        return `uploading`;
    }
    return state.failed + state.unreadable === 0 ? `uploaded` : `partial`;
};

interface UploadHeadline {
    readonly title: string;
    readonly detail?: string;
    readonly tone: NotificationTone;
    readonly spin: boolean;
}

export const uploadHeadline = (phase: UploadPhase, state: UploadState): UploadHeadline => {
    switch (phase) {
        case `nothing`:
            return {
                title: t(`shell.notificationSources.nothingToUpload`),
                detail:
                    (state.skipped ?? 0) > 0
                        ? t(`shell.notificationSources.skippedUnreadable`, { count: state.skipped ?? 0 }, state.skipped ?? 0)
                        : undefined,
                tone: `info`,
                spin: false,
            };
        case `unchanged`:
            return {
                title: t(`shell.notificationSources.alreadyUpToDate`),
                detail: t(`shell.notificationSources.skippedUnchanged`, { count: state.unchanged }, state.unchanged),
                tone: `done`,
                spin: false,
            };
        case `notStarted`:
            return { title: t(`shell.notificationSources.uploadNotStarted`), detail: state.startError, tone: `problem`, spin: false };
        case `scanning`:
            return {
                title: t(`shell.notificationSources.scanningDroppedFolder`),
                detail: t(`shell.notificationSources.scannedSoFarSize`, { count: state.scanned, size: formatBytes(state.scannedBytes) }, state.scanned),
                tone: `info`,
                spin: true,
            };
        case `preparing`:
            return { title: t(`shell.notificationSources.preparingUpload`, { count: state.preparing }, state.preparing), tone: `info`, spin: true };
        case `uploading`:
            return { title: t(`shell.notificationSources.uploading`, { done: state.done, count: state.count }), tone: `info`, spin: true };
        case `uploaded`:
            return { title: t(`shell.notificationSources.uploadedFiles`, { count: state.count }, state.count), tone: `done`, spin: false };
        case `partial`:
            // Files the scan could not read never reached the queue, but they were dropped, so they count as failed here.
            return {
                title: t(`shell.notificationSources.uploadedFailed`, {
                    done: state.done,
                    count: state.count + state.unreadable,
                    failed: state.failed + state.unreadable,
                }),
                tone: `problem`,
                spin: false,
            };
    }
};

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

// THE OUTAGE, over a workspace that stays on screen, in the diagnosis's own words (diagnosis/presentation.ts): a wait
// with a spinner while something is still expected to happen by itself, a warning with the recovery panel once the
// diagnosis found a cause with a way back (`due`). Put away for this outage alone; a way back found after that raises it
// again.
export const diagnosisCard = (notice: DiagnosisNotice, due: boolean, dismiss: () => void): NotificationInput => {
    const calm = notice.waiting && !due;
    const card: NotificationInput = { kind: `condition`, tone: calm ? `info` : `warning`, title: notice.title, detail: notice.body, dismiss };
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
    (input.availability === `busy` ? input.elapsedMs >= BUSY_CARD_AFTER_MS : input.availability === `unreachable` || input.availability === `detached`);

// Shown only once every faster address failed AND HTTP/1.1's 6-connection cap made a stream wait: a new sandbox
// answers on plain HTTP alone for its first minute, and a card about a limit nobody has hit only covers the chat box.
// Put away for the sandbox it was shown on, for the page's life.
const holdTransportNotice = (activeSandboxId: Readonly<Ref<string | undefined>>): void => {
    const { transportStarved } = useEndpoint();
    const dismissedOn = ref<string | undefined>(undefined);
    hold(`transport`, () =>
        transportStarved.value && dismissedOn.value !== activeSandboxId.value
            ? {
                  kind: `condition`,
                  tone: `info`,
                  icon: `wifi`,
                  title: t(`shell.notificationSources.limitedConnectionToSandbox`),
                  detail: t(`shell.notificationSources.liveAgentOutputMay`),
                  // Plain HTTP on 127.0.0.1 is HTTP/1.1, which a browser caps at six connections across every window,
                  // one per streaming agent somebody watches (streamBudget.ts); the route is asked again on a ladder
                  // from 5 s to a minute (endpoint.ts plainHttpStandsMs).
                  hint: t(`shell.notificationSources.transportHint`),
                  dismiss: () => {
                      dismissedOn.value = activeSandboxId.value;
                  },
              }
            : undefined,
    );
};

// The platform stopped answering while this window is open in the desktop app on a computer that runs sandboxes of its
// own (app/environments/thisComputer.ts): those still open, with every view built in, without Intentic. Offered only
// where the app can open them, and not over a window already open in direct mode, whose own card carries the offer.
// Dismissible when the active sandbox itself is still answering (so a reader working on remote sandboxes can put it
// away for this outage), and kept standing when the open sandbox is down too.
export const thisComputerCard = (input: {
    readonly offered: boolean;
    readonly direct: boolean;
    readonly platform: Evidence[`platform`];
    readonly open: () => void;
    readonly dismiss?: () => void;
}): NotificationInput | undefined =>
    input.offered && !input.direct && input.platform === `down`
        ? {
              kind: `condition`,
              tone: `info`,
              icon: `cloud`,
              title: t(`setup.platformUnavailable.intenticIsntReachable`),
              detail: t(`setup.platformUnavailable.thisComputerNote`),
              actions: [{ label: t(`setup.platformUnavailable.useThisComputer`), tier: `boring`, run: input.open }],
              ...(input.dismiss === undefined ? {} : { dismiss: input.dismiss }),
          }
        : undefined;

// Intentic itself not answering: the window open on a sandbox directly (features/sandbox/recovery/directMode.ts), and the
// way to this computer's own sandboxes where the desktop app can open them.
const holdOutageNotices = (): void => {
    // Open on a sandbox without the platform (features/sandbox/recovery/directMode.ts): what still works and what waits,
    // until the next session check the platform answers takes the window back.
    const { refresh: checkSession } = useAuth();
    // In the desktop app on a computer that runs sandboxes, the way to those while Intentic is down: the app's own copy
    // of the editor (app/environments/thisComputer.ts). Read once: the app says it before the page loads.
    const thisComputer = thisComputerOffered()
        ? [{ label: t(`setup.platformUnavailable.useThisComputer`), tier: `boring` as const, run: openThisComputersSandboxes }]
        : [];
    // Under a pointer the rail's offline tile says this already, folded or unrolled (shell/rail/tools/RailSignals.vue), so
    // the card stays where there is no rail (the phone) and for the desktop app's offer of this computer's sandboxes.
    const { mobile } = useDevice();
    hold(`direct-mode`, () =>
        directMode.value && (mobile.value || thisComputer.length > 0)
            ? {
                  kind: `condition`,
                  tone: `info`,
                  icon: `cloud`,
                  title: t(`shell.notificationSources.connectedDirectly`),
                  detail: t(`shell.notificationSources.connectedDirectlyDetail`),
                  actions: [
                      {
                          label: t(`ui.action.tryAgain`),
                          tier: `boring` as const,
                          run: async () => {
                              // allow(silent-catch): still down is this card staying up, which says so already.
                              await checkSession().catch(() => undefined);
                          },
                      },
                      ...thisComputer,
                  ],
              }
            : undefined,
    );
    const offered = thisComputer.length > 0;
    const thisComputerDismissedAt = ref<number | undefined>(undefined);
    hold(`this-computer`, () => {
        const diagnosisDown = diagnosisEvidence.value?.platform === `down`;
        const downSince = platformHealth.downSince.value;
        const platform = diagnosisEvidence.value?.platform ?? (platformHealth.down.value ? (`down` as const) : undefined);
        if (!diagnosisDown && downSince !== undefined && thisComputerDismissedAt.value === downSince) {
            return undefined;
        }
        return thisComputerCard({
            offered,
            direct: directMode.value,
            platform,
            open: openThisComputersSandboxes,
            dismiss: diagnosisDown || downSince === undefined ? undefined : () => (thisComputerDismissedAt.value = downSince),
        });
    });
};

// Call order is stack order, growing up from the corner: most transient first (upload, seconds) to most permanent
// last (a new build), so frequent changes never shove a fixed one.
export const startNotificationSources = (): void => {
    // useSandboxAvailability binds to the caller's Vue scope: the runner's own (shell/editorRunners.ts), which lasts the window.
    const { user } = useAuth();
    const { activeSandboxId, reachable, connection } = useSandbox();
    const { presentedEmail, invalidateSession, getSessionToken } = useSandboxSession();
    const { clearCredential } = useGoogleIdentity();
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

    // Drops the Google credential and mints a fresh session token; two cards share this for two different reasons
    // (wrong identity, expired session). Awaited so the button stays busy until the token arrives.
    const signInAgain = async (): Promise<void> => {
        clearCredential();
        invalidateSession();
        await getSessionToken();
    };

    // Import progress, narrated scanning to uploading to done.
    const upload = useUploadQueue();
    hold(`upload`, () => {
        const state = uploadState(upload);
        const phase = uploadPhase(state);
        if (phase === undefined) {
            return undefined;
        }
        // The card's line is just the phase headline; the bar, breakdown and failures live in the body instead.
        const headline = uploadHeadline(phase, state);
        return {
            kind: `condition`,
            tone: headline.tone,
            spin: headline.spin,
            icon: headline.spin ? `spinner` : undefined,
            title: headline.title,
            detail: headline.detail,
            body: UploadProgressBody,
            // Same press cancels while running or dismisses once stopped; the queue already knows which.
            dismiss: upload.dismiss,
        };
    });

    // A reply being read aloud: what the voice is doing before its first word, and Stop once the reply has scrolled away.
    holdReadAloudNotice();

    // A move, copy, delete or restore of many entries: how far it has got, and a Stop.
    holdFileOperationNotice();

    // A repository cloning into the workspace: what, from where and for how long, and the way back to a failed address.
    holdCloneNotice();

    holdTransportNotice(activeSandboxId);

    holdOutageNotices();

    // Sandboxes of this account's own the platform answered it has no record of while they are missing from its list:
    // a registry that forgot them, not a deletion (that answer drops them, rememberSandboxes.ts). Put away for the page's
    // life once dismissed.
    const router = useRouter();
    const { directory } = useDeviceDirectory();
    const lostDismissed = ref(false);
    const lost = computed(() => {
        const email = user.value?.email.toLowerCase();
        const account = email === undefined ? undefined : directory.value.accounts[email];
        return (account?.sandboxes ?? []).filter((entry) => entry.missingSince !== undefined && entry.standing === `unknown` && entry.tier === `owner`).length;
    });
    hold(`lost-sandboxes`, () => {
        if (lost.value === 0 || lostDismissed.value || directMode.value || router.currentRoute.value.name === `recover`) {
            return undefined;
        }
        return {
            kind: `condition`,
            tone: `warning`,
            title: t(`shell.notificationSources.lostSandboxes`, { count: lost.value }, lost.value),
            detail: t(`shell.notificationSources.lostSandboxesDetail`),
            actions: [
                {
                    label: t(`shell.notificationSources.reconnect`),
                    tier: `boring` as const,
                    run: async () => {
                        await router.push(toTop(`recover`));
                    },
                },
            ],
            dismiss: () => {
                lostDismissed.value = true;
            },
        };
    });

    // Catches a Google identity mismatch before the daemon binds; suppressed once denied or already allowed.
    hold(`account-mismatch`, () => {
        const account = user.value?.email;
        const presented = presentedEmail.value;
        const mismatched = account !== undefined && presented !== undefined && account.toLowerCase() !== presented.toLowerCase();
        if (!mismatched || reachable.value || connection.value.failure?.kind === `forbidden`) {
            return undefined;
        }
        return {
            kind: `condition`,
            tone: `warning`,
            title: t(`shell.notificationSources.signedIntoGoogle`, { presented }),
            detail: t(`shell.notificationSources.intenticAccountSwitchBefore`, { account }),
            actions: [{ label: t(`shell.words.switchAccount`), tier: `boring` as const, run: signInAgain }],
        };
    });

    // Floats over the live DOM rather than replacing it; a never-painted workspace gets a gate instead. One visible-outage
    // clock for the diagnosis, the recovery panel's due-ness and the busy card's patience.
    const outageClock = useVisibleOutage();
    const diagnosis = useDiagnosisNotice(outageClock);
    const recovering = useRecoveryDue(outageClock, diagnosis);
    // The outage the card was put away for, by when it began and whether it had a way back then.
    const dismissed = ref<string | undefined>(undefined);
    // A move of this sandbox draws its own calm state over the window (SandboxMoving.vue): its silence is no outage.
    const moving = useHandover();
    hold(`sandbox-busy`, () => {
        if (gated.value || moving.value !== undefined) {
            return undefined;
        }
        // An expired session outranks a restart: it is the one cause here that waiting cannot repair, and it stays on
        // the threshold it has always had rather than borrowing the restart's earlier one.
        const needsSignin = connection.value.failure?.kind === `unauthenticated`;
        if (needsSignin) {
            return availability.value === `busy` || availability.value === `unreachable`
                ? {
                      kind: `condition`,
                      tone: `info`,
                      title: t(`shell.notificationSources.sessionNeedsAttention`),
                      detail: t(`shell.notificationSources.workspaceStillHere`),
                      actions: [{ label: t(`shell.notificationSources.signInAgain`), tier: `boring` as const, run: signInAgain }],
                  }
                : undefined;
        }
        const restart = restartCard(restartExpected(activeSandboxId.value), availability.value, outageMs.value);
        if (restart !== undefined) {
            return restart;
        }
        const notice = diagnosis.value;
        if (notice === undefined) {
            return undefined;
        }
        const due = recovering.value;
        const key = `${connection.value.unavailableSince ?? ``}:${due}`;
        if (dismissed.value === key) {
            return undefined;
        }
        const shown = outageCardShown({ notice, due, availability: availability.value, elapsedMs: outageClock.elapsed.value });
        return shown ? diagnosisCard(notice, due, () => (dismissed.value = key)) : undefined;
    });

    // Never acts on its own, no auto-reload or restart, except the desktop build's update-on-quit.
    const { offer, take, dismiss: dismissUpdate } = useAppUpdate(onScreen);
    // One card, three causes, and each says which it is: an unfetchable chunk is a repair, and calling it a new
    // version would send the reader looking for a changelog. Each states the click's cost up front, since a restart
    // closes the window and a reload drops anything unsent.
    const updateWords = (update: AppUpdate): { title: string; detail: string; action: string } => {
        if (update.kind === `app`) {
            return {
                title: t(`shell.notificationSources.intenticReady`, { version: update.version }),
                detail: t(`shell.notificationSources.downloadedRestartingTakesFew`),
                action: t(`ui.action.restart`),
            };
        }
        if (update.kind === `web`) {
            return {
                title: t(`shell.notificationSources.newVersionIntenticOut`),
                detail: t(`shell.notificationSources.reloadToPickUp`),
                action: t(`ui.action.reload`),
            };
        }
        return {
            title: t(`shell.notificationSources.partIntenticDidNot`),
            detail: t(`shell.notificationSources.somethingFetchesGoesNever`),
            action: t(`ui.action.reload`),
        };
    };
    hold(`app-update`, () => {
        const update = offer.value;
        if (update === undefined) {
            return undefined;
        }
        const said = updateWords(update);
        return {
            kind: `condition`,
            tone: `info`,
            icon: `refresh`,
            title: said.title,
            detail: said.detail,
            actions: [{ label: said.action, run: take, tier: `boring` as const }],
            dismiss: dismissUpdate,
        };
    });

    // Asked of a browser in the EEA, the UK or Switzerland before anything is recorded (analyticsConsent.ts). No close
    // button: closing is not an answer, and an unanswered question records nothing, so it stays until it gets one.
    hold(`analytics-consent`, () => {
        if (!analyticsAvailable() || analyticsChoice.value !== `unasked`) {
            return undefined;
        }
        return {
            kind: `question`,
            tone: `info`,
            icon: `shield`,
            title: t(`shell.notificationSources.analyticsConsentTitle`),
            detail: t(`shell.notificationSources.analyticsConsentDetail`),
            hint: t(`shell.notificationSources.analyticsConsentHint`),
            actions: [
                { label: t(`shell.notificationSources.analyticsConsentDecline`), tier: `boring` as const, run: () => chooseAnalytics(`deny`) },
                { label: t(`shell.notificationSources.analyticsConsentAllow`), tier: `quiet` as const, run: () => chooseAnalytics(`allow`) },
            ],
        };
    });

    // Names the benefit, then the cost, so the browser's own device dialog reads as this card's consequence.
    const { question: shortcutQuestion, allow, decline } = useLocalShortcut();
    const { resolve } = useEndpoint();
    hold(`local-shortcut`, () => {
        const sandboxId = shortcutQuestion.value;
        if (sandboxId === undefined) {
            return undefined;
        }
        return {
            kind: `question`,
            tone: `info`,
            icon: `bolt`,
            title: t(`shell.notificationSources.fasterSandboxRunsOn`),
            detail: t(`shell.notificationSources.browserAskToAllow`),
            actions: [
                { label: t(`ui.action.no`), tier: `quiet` as const, run: (): void => decline(sandboxId) },
                {
                    label: t(`shell.notificationSources.allow`),
                    tier: `accent` as const,
                    // Probes immediately, inside the click: the friendliest moment to ask a browser for a device
                    // permission.
                    run: async (): Promise<void> => {
                        allow();
                        await resolve().catch(() => undefined);
                    },
                },
            ],
        };
    });

    // Never blocks the page: a modal would dim the very terminal output the user needs to read.
    const pushFlow = usePushFlow();
    hold(`push`, () => {
        const question = pushFlow.question.value;
        if (question === undefined) {
            return undefined;
        }
        return {
            kind: `question`,
            tone: `danger`,
            title: question.title,
            body: PushQuestionBody,
            // Empty on purpose: "Try again" lives in the body next to "Show terminal", not as a separate lane action.
            actions: [],
            // Only the user retires it; a timed-out question would be a decision nobody made.
            dismiss: pushFlow.dismiss,
        };
    });
};
