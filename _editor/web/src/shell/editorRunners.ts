import { type App, effectScope, onScopeDispose, watch } from "vue";
import type { Router } from "vue-router";
import { localFace } from "../app/environments/local";
import { activeSandboxId } from "../app/storage/activeSandbox";
import { useAuth } from "../client/auth/useAuth";
import { useTier } from "../client/sandbox/useTier";
import { sandboxScopeOf } from "../client/sandbox/scope/sandboxScopeOf";
import { sandboxWithHello } from "../client/sandbox/useDaemonRoutes";
import { startPresentationSync } from "../client/presentation/presentationSync";
import { HANDOFF_ROUTE } from "../features/auth/handoffSpent";
import { startFleetNotices } from "../features/agents/board/view/boardNotices";
import { startQueuedFixes } from "../features/agents/review/queuedFix";
import { startQueuedAttachments } from "../features/chat/session/chatAttachments";
import { startQuestionDrafts } from "../features/chat/session/questionDrafts";
import { startWindowSteps } from "../features/browsers/windowSteps";
import { startChatQueues } from "../features/chat/session/chatQueues";
import { startIdleRebuildWatch } from "../features/capabilities/connect/hosts/idleRebuildWatch";
import { followPhoneWake } from "../features/capabilities/connect/phoneWake";
import { startLocalModelWatch } from "../features/sandbox/models/local/localModelWatch";
import { startVerificationWatch } from "../features/sandbox/models/useAccountVerification";
import { PEER_DOORS, usePeerConnect } from "../models/sandbox/devices/usePeerConnect";
import { startChatTabCommands } from "../features/chat/tabs/chatTabCommands";
import { startSandboxWaits } from "../features/sandbox/gates/wait/sandboxWait";
import { startRestartWatch } from "../features/sandbox/live/restartWatch";
import { startDeviceAdds } from "../features/sandbox/devices/add/deviceAdds";
import { declareDeviceBatches } from "../features/sandbox/devices/batch/deviceBatchRun";
import { startAutoUpdateWatch } from "../features/sandbox/overview/version/autoUpdateWatch";
import { startBackgroundDownload } from "../features/sandbox/overview/version/download/backgroundDownload";
import { resumeMove } from "../features/sandbox/placement/useSandboxMove";
import { startRememberingSandboxes } from "../features/sandbox/recovery/rememberSandboxes";
import { startDraftingReceipts } from "../features/workspace/changes/commit/draftingReceipts";
import { startQueuedCommits } from "../features/workspace/changes/commit/queuedCommit";
import { windowRole } from "../lib/windows/windowRole";
import { startAssistantJoining } from "../models/home/assistantJoining";
import { startDownloadPasses } from "../models/home/downloadPasses";
import { startOwnSandboxListing } from "../models/home/ownSandboxListed";
import { startMessageReads } from "../models/contacts/messageReads";
import { startRecordedFailures } from "../models/changes/actionRuns";
import { startPushVerdicts } from "../models/changes/pushVerdicts";
import { pushSandboxOf } from "../models/workspace/push/pushOperation";
import { startOwnLogo } from "../models/sandbox/live/ownLogo";
import { startSettingUpRelease } from "../models/sandbox/live/settingUp";
import { startOperationReattach } from "../workbench/operations/operations";
import { type Runner, startRunners } from "../workbench/runtime/runners";
import { startAlertWatch } from "./alerts/alertWatch";
import { startBrowserTab } from "./browser-tab/browserTab";
import { startBrowserAgents } from "./browserAgents";
import { startNotificationSources } from "./notifications/notificationSources";
import { startProcessHousekeeping } from "./rail/processHousekeeping";
import { startThisComputerRail } from "./rail/thisComputerRail";
import { startBackgroundLoader, stopBackgroundLoader } from "./prefetch/useBackgroundLoader";
import { startQuietUpdates } from "./quietUpdate";

// EVERY RUNNER THE EDITOR STARTS, with how long it runs (workbench/runtime/runners.ts says what each lifetime is). Work
// that belongs to no screen is declared here, never started from a component's setup: a component's lifetime is the
// screen's, and the work would end, or start twice, with it.
const EDITOR_RUNNERS: readonly Runner[] = [
    // Every standing fact and open question the app can float, declared once (shell/notifications/notificationSources.ts).
    { name: `notification-sources`, lifetime: `window`, start: () => startNotificationSources() },
    // A newer deploy taken while nobody is at the window: each window is a page of its own, and reloads by itself.
    { name: `quiet-update`, lifetime: `window`, start: () => startQuietUpdates() },
    // What is worth a hand only for the next few minutes: in every window, since it is wherever the reader is that it must reach.
    { name: `alerts`, lifetime: `window`, start: () => startAlertWatch() },
    // A card in a docked or popped-out chat can be pressed without ever opening the board.
    { name: `fleet-notices`, lifetime: `window`, start: startFleetNotices },
    { name: `message-reads`, lifetime: `window`, start: startMessageReads },
    // What this device remembers of the account's sandboxes, for when the platform cannot list them (features/sandbox/recovery).
    { name: `remembered-sandboxes`, lifetime: `window`, start: () => startRememberingSandboxes() },
    { name: `presentation-sync`, lifetime: `window`, start: () => startPresentationSync() },
    // A sandbox connected by its address wears the logo it was given on the platform it is home to.
    { name: `own-logo`, lifetime: `window`, start: () => startOwnLogo() },
    // The browser view tells an agent at work in its window from one that is done by the agent's own turn, which the board
    // knows and the view can't import; handed across here. Wherever the browser view can be drawn, a popped-out one too.
    { name: `browser-agents`, lifetime: `window`, start: () => startBrowserAgents() },
    // A browser window taken over, or pointed at, stays so in whichever editor window draws it next (a Browsers popped
    // out or docked back), and a take-over ends with the agent's turn whether or not anything draws it.
    { name: `browser-steps`, lifetime: `window`, start: () => onScopeDispose(startWindowSteps()) },
    // The chat's commands (next needing you, reopen, close…), whether or not its tab strip is drawn: on a phone, or with
    // the chat folded away, a chord or the palette still reaches them.
    { name: `chat-tab-commands`, lifetime: `window`, start: () => startChatTabCommands() },
    // A popped-out chat has its own open conversations, including the ones with no pane on screen.
    { name: `chat-queues`, lifetime: `window`, start: () => startChatQueues() },
    { name: `chat-attachments`, lifetime: `window`, start: () => startQueuedAttachments() },
    { name: `question-drafts`, lifetime: `window`, start: () => startQuestionDrafts() },
    // What a finished process of the desktop app leaves to do (the new sandbox's tile, a setup put away), in the main
    // window whether or not a rail is drawn: below the phone breakpoint, for a guest, signed out, with no sandbox yet.
    { name: `process-housekeeping`, lifetime: `window`, start: () => startProcessHousekeeping() },
    // What the desktop app's windows on this computer draw of the account's sandboxes, told by the workspace's page whether its
    // own rail is folded or unrolled.
    { name: `this-computer-rail`, lifetime: `window`, start: () => startThisComputerRail() },
    // The sandbox an Intentic OS PC came with, on the account's list from the moment the app says it is made.
    { name: `own-sandbox-listing`, lifetime: `window`, start: () => startOwnSandboxListing() },
    // A download in Intentic Browser going to any of the account's sandboxes, on a pass this page asks that sandbox for.
    { name: `download-passes`, lifetime: `window`, start: () => startDownloadPasses() },
    // A sandbox set up from a page that closed before its check-in was counted, let go of once the sandbox answers.
    { name: `setting-up-release`, lifetime: `window`, start: () => startSettingUpRelease((sandboxId) => sandboxScopeOf(sandboxId).reachable.value) },

    // Reads ahead for screens not yet open, so it can't be tied to any one of them. Only where those screens can open: a
    // popped-out window's links all go to the main window.
    {
        name: `background-loader`,
        lifetime: `session`,
        start: () => {
            startBackgroundLoader();
            onScopeDispose(stopBackgroundLoader);
        },
    },
    // Load the device batch family for reattach, whichever screen the editor opens on.
    { name: `device-batches`, lifetime: `session`, start: () => void declareDeviceBatches() },
    // A move of this sandbox to another computer goes quiet at its handover and comes back on the other one (or on the old
    // one, if it failed): its run follows it, and a page reloaded meanwhile goes on from where that one was.
    { name: `move-return`, lifetime: `sandbox`, start: () => resumeMove() },
    // Follows the runs that end in this sandbox being replaced: the restart reaches the reader wherever they are, so what
    // explains it cannot live on the card that started it.
    { name: `restart-watch`, lifetime: `session`, start: () => startRestartWatch() },
    // The sandboxes the person's assistant may work in, connected to it as each is awake, whichever sandbox is open.
    { name: `assistant-joining`, lifetime: `session`, start: () => startAssistantJoining() },
    // How long the reader has waited for the open sandbox, and whether it is waking: one clock for the gate's scene and the
    // lane's card, begun by the switch itself.
    { name: `sandbox-waits`, lifetime: `session`, start: () => startSandboxWaits() },
    // The browser tab tells what needs the reader, what finished while they were away and whether work is under way, in
    // its title, its icon and (when they asked for it) a sound. A popped-out window names itself (FloatingSection.vue).
    { name: `browser-tab`, lifetime: `session`, start: () => startBrowserTab() },
    // The same news from the agents of a window on this computer, which has no session: for as long as it shows a folder,
    // since the app builds some windows before it says what they are.
    {
        name: `computer-tab`,
        lifetime: `window`,
        start: ({ app }) => {
            watch(
                () => localFace() !== undefined,
                (worn, _before, onCleanup) => {
                    if (!worn) {
                        return;
                    }
                    const scope = effectScope(true);
                    app.runWithContext(() => scope.run(() => startBrowserTab()));
                    onCleanup(() => scope.stop());
                },
                { immediate: true },
            );
        },
    },

    { name: `phone-wake`, lifetime: `sandbox`, start: () => followPhoneWake({ ...usePeerConnect(PEER_DOORS.phone), canShip: useTier().canShip }) },
    // A device being added is run its command, scanned its code and connected after the dialog, and often the page, is gone.
    { name: `device-adds`, lifetime: `sandbox`, start: startDeviceAdds },
    { name: `idle-rebuild`, lifetime: `sandbox`, start: () => startIdleRebuildWatch() },
    { name: `local-model`, lifetime: `sandbox`, start: () => startLocalModelWatch() },
    { name: `account-verification`, lifetime: `sandbox`, start: () => startVerificationWatch() },
    // Reports a landing's commit message being drafted; the walk-away happens off the Changes panel itself.
    { name: `drafting-receipts`, lifetime: `sandbox`, start: () => startDraftingReceipts() },
    // A Commit queued on its message goes when the message lands, wherever the reader has gone since the press.
    { name: `queued-commits`, lifetime: `sandbox`, start: ({ app }) => startQueuedCommits(app) },
    // So does a conflict fix pressed mid-turn, once that turn ends; and the review's "Fixing…" comes down with the turn the
    // fix started, wherever the reader has gone since the press.
    { name: `queued-fixes`, lifetime: `sandbox`, start: () => startQueuedFixes() },
    // A sandbox updating itself at a quiet moment counts down where the reader is, so they can stop it, and the silence of
    // its restart is named as one. The version it left from is that sandbox's, never the next one's.
    { name: `auto-update-watch`, lifetime: `sandbox`, start: () => startAutoUpdateWatch() },
    // An update on offer is downloaded now rather than within the machine's next few hours, whether or not anybody opens
    // the update card, and asked for once across every window of the browser.
    { name: `update-download`, lifetime: `sandbox`, start: () => startBackgroundDownload() },
];

// These runners use the advertised routes to find work and restore verdicts. Start them once the active sandbox has
// sent its hello so that discovery uses the fallbacks for routes absent from an older daemon.
const DAEMON_RUNNERS: readonly Runner[] = [
    {
        name: `operation-reattach`,
        lifetime: `sandbox`,
        start: ({ sandboxId }) => {
            if (sandboxId !== undefined) {
                onScopeDispose(startOperationReattach(sandboxId));
            }
        },
    },
    {
        name: `push-verdicts`,
        lifetime: `sandbox`,
        start: ({ sandboxId }) => {
            if (sandboxId !== undefined) {
                startPushVerdicts(pushSandboxOf(sandboxId));
            }
        },
    },
    {
        name: `git-failures`,
        lifetime: `sandbox`,
        start: ({ sandboxId }) => {
            if (sandboxId !== undefined) {
                startRecordedFailures(sandboxId);
            }
        },
    },
];

// A session, for the runners: someone signed in with a sandbox open, in a window on the workspace (not one on a folder of
// this computer, which keeps only its file stream: local/LocalRuntime.vue), and not the desktop app's sign-in tab in the
// reader's own browser, a hand-off that exists to be closed.
const sessionOpen = (router: Pick<Router, `currentRoute`>): boolean =>
    useAuth().user.value !== null &&
    activeSandboxId.value !== undefined &&
    localFace() === undefined &&
    router.currentRoute.value.name !== HANDOFF_ROUTE;

/**
 * Starts every runner of the editor in `app`, each for its lifetime in this window; answers their stop. `router` is the
 * app's, handed in: the router's own module imports the shell.
 */
export const startEditorRunners = (app: App, router: Pick<Router, `currentRoute`>): (() => void) => {
    const session = () => sessionOpen(router);
    const stopEditor = startRunners(app, EDITOR_RUNNERS, { role: windowRole, session, sandboxId: () => activeSandboxId.value });
    const stopDaemon = startRunners(app, DAEMON_RUNNERS, { role: windowRole, session, sandboxId: () => sandboxWithHello.value });
    return () => {
        stopDaemon();
        stopEditor();
    };
};
