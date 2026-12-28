<script setup lang="ts">
import {
    agentLines,
    Button,
    DeviceAgentNotes,
    DeviceEnvironmentRow,
    DeviceRunLog,
    Notice,
    Page,
    Section,
    type Tip,
    ui,
    vAction,
} from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { usePoll } from "@intentic/ui/async";
import { computed, onMounted } from "vue";
import { useRouter } from "vue-router";
import EngineCard from "../components/EngineCard.vue";
import FixProgress from "../components/FixProgress.vue";
import Requirements from "../components/Requirements.vue";
import SetupProgress from "../components/SetupProgress.vue";
import { localPath } from "@intentic/sandbox-contract/app-routes";
import { intoWorkspace } from "../account";
import { openUrl, signIn } from "../desktop";
import { folderSetups } from "./folderSetups";
import { followOnScreen, onScreen } from "../onScreen";
import PcSetupCard from "./pcSetup/PcSetupCard.vue";
import AppBuild from "./AppBuild.vue";
import EngineTrouble from "./EngineTrouble.vue";
import SandboxRows from "./SandboxRows.vue";
import PasswordsOffer from "../passwords/PasswordsOffer.vue";
import { pcCardShown, pcCarriesMove } from "./pcSetup/livePcCard";
import { followRoster, signedIn as rosterSignedIn } from "./roster";
import { DEVICES_PATH, REFRESH_EVERY_MS, useDevice } from "./useDevice";
import { engineEventful, engineQuiet, showMoveLog } from "./engine/engine";
import BackgroundSection from "./engine/BackgroundSection.vue";
import { agentSettled, useMastheadMenu } from "./face";

// DEVICES, IN A LOCAL WINDOW: the page the app adds to a local window's rail (host.ts), where the launcher window's card used to be. It is the
// workspace's Devices view opened on one machine, the one this window runs on: the same masthead (the kit's DeviceEnvironmentRow: the computer's
// name, its OS, its engine's size, its agent and the agent's verb), the same Sandboxes list with every verb the workspace has for them, and no Danger
// zone: Intentic comes off a computer through the system's own uninstaller (2026-10-21). There is no board to go back to here: "All devices" opens
// the workspace's. Between the masthead and the list sits what only the app on this computer can do: the recovery panel's fix and a setup handed over
// from the workspace, which lead for as long as they are here, this PC's own setup (pcSetup/PcSetupCard.vue), the Docker engine the sandboxes run in,
// and, on Intentic's engine, when it runs in the background (engine/BackgroundSection.vue), which comes first. A folder's own sandbox being made is
// said in that folder's window, not here. A computer that runs no sandbox is told what one is for and offered one, made here (2026-10-26), and
// nothing about Docker. Until 2026-10-20 this page was "This computer", drifted from the workspace's.

const t = useT();
const device = useDevice();
const {
    info,
    facts,
    refresh,
    read,
    dockerReady,
    engineListening,
    dockerCardShown,
    engineState,
    engineMoving,
    engineMoveEnd,
    engineMoveError,
    engineCleaning,
    engineCleanupNote,
    engineOfferError,
    loadEngine,
    followEngine,
    moveEngine,
    declineEngineMove,
    removeEngineCopies,
    dismissEngineMove,
    engineOfferShown,
    sandboxes,
    listError,
    reportError,
    agentPanel,
    machineName,
    machineOs,
    machineMark,
    hardware,
    agentRestarting,
    agentRestartError,
    agentRestartOutcome,
    restartAgent,
    groups,
    agentsElsewhere,
    busy,
    update,
    updateError,
    applyUpdate,
    pending,
    setupMode,
    setupError,
    activeRun,
    running,
    eventsOf,
    requirements,
    requirementState,
    requirementsShown,
    awaitingConsent,
    progressShown,
    setupLog,
    setupLogOpen,
    stopping,
    wasStopped,
    resuming,
    expired,
    resumedHow,
    runSetup,
    stopSetup,
    copyLog,
    logCopied,
    openLogFolder,
    backToWorkspace,
    closeSetup,
    toggleSetupLog,
    sessionEndAwaited,
    waitingFor,
    setUpElsewhere,
    installRequirements,
    endSession,
    freshCode,
    pcParked,
    syncSetup,
    syncLines,
    retrySync,
    dismissSync,
    fix,
    fixQueued,
    fixLimitMinutes,
    fixName,
    runFix,
    dismissFix,
} = device;

// A folder's own sandbox waits on Docker (folder_setup.rs): the engine's card here is its way forward too.
const folderNeedsDocker = computed(() => (folderSetups.value ?? []).some((record) => record.state === `needsDocker`));
// Whether this machine's Docker is this page's business: a sandbox runs or has run here, or one is being set up. On a
// machine that only opens files, an engine that is off is nobody's problem, and saying so was the launcher's old nag.
const dockerMatters = computed(
    () => facts.value?.hostsSandboxes === true || groups.value.length > 0 || pending.value !== undefined || folderNeedsDocker.value,
);

// Which engine the sandboxes run on, and the move to the other (engine.ts). Back while Docker's own card is up, unless a
// move of its own runs or just ended; and while this PC's setup carries the move, which that setup's card tells.
const engineShown = computed(() => engineState.value !== undefined && !engineQuiet.value && !pcCarriesMove.value && (!dockerCardShown.value || engineEventful.value));
// The engine is down on a computer that has hosted a sandbox: an empty list says nothing about what is here.
const engineDownWithSandboxes = computed(() => engineListening.value === false && facts.value?.hostsSandboxes === true);
// A sandbox by the name this app knows it by, else its slug: what a move says it is moving.
const sandboxName = (slug: string): string => sandboxes.value.find((sandbox) => sandbox.slug === slug)?.name ?? slug;

// Someone signed in now, as the roster says (roster.ts). Not `accountSeen`: the workspace merely shown sets that.
const signedIn = computed(() => rosterSignedIn.value === true);
const router = useRouter();
// Where this computer makes a sandbox: a page of its own shell.
const NEW_SANDBOX = localPath(`newSandbox`);

// The masthead's errands as the workspace hangs them: the agent's wants, Restart's answer, other sides' sandboxes.
const agentNotes = computed(() => (agentPanel.value === undefined ? [] : agentLines(agentPanel.value)));
const mastheadErrands = computed(
    () =>
        agentNotes.value.length > 0 ||
        agentRestartError.value !== undefined ||
        agentRestartOutcome.value !== undefined ||
        reportError.value !== undefined ||
        agentsElsewhere.value.length > 0,
);

const mastheadMenu = useMastheadMenu(restartAgent);

/* The way back says where it goes, and that leaving this page does not stop a live setup. */
const backTip = computed((): Tip => ({ title: t(`desktop.app.openWorkspace`), note: running.value ? t(`desktop.app.installKeepsRunning`) : `` }));

// Read on arrival and then again while the page is on screen, so a sandbox started from the workspace or an agent that
// came back shows up without a press. A hidden window reads nothing, and reads at once when it is shown again: hidden as
// the app says it (onScreen.ts), since a Windows webview in the tray still calls itself visible. One read at a time: a
// docker that is not there can hold a read past the next tick, which then waits for it instead of piling on.
followOnScreen();
// allow(product-polling): Docker and the machine agent push nothing to this page when a sandbox starts elsewhere or an agent comes back; read only while the page is on screen, and at once when it is shown again
const reading = usePoll({
    everyMs: REFRESH_EVERY_MS,
    visible: onScreen,
    check: async () => {
        await refresh();
        followEngine();
    },
});
onMounted(() => {
    void followRoster();
    // The engine on opening, not on the timer: `ic engine status` asks WSL and docker, and changes only by a move.
    void loadEngine();
    reading.start();
});
</script>

<template>
    <Page>
        <div class="flex flex-col gap-6">
            <div class="flex flex-col gap-3">
                <!-- The account's board, one window away (the arrow says it leaves this one). Only for an account: with
                     none, this computer is every device there is, and the board would be a sign-in wall. -->
                <button
                    v-if="signedIn"
                    type="button"
                    :class="ui.textButton({ size: `xs` }, `inline-flex w-fit items-center`)"
                    v-tooltip.right="t(`desktop.app.openWorkspace`)"
                    @click="intoWorkspace(DEVICES_PATH)"
                >
                    {{ t(`ui.devicePage.allDevices`) }}
                    <Icon name="arrow-up-right" class="text-2xs" aria-hidden="true" />
                </button>

                <!-- THIS COMPUTER'S MASTHEAD, the workspace's own for a machine of one environment (face.ts says what it keeps
                     behind its ⋯). On a card like the sandboxes under it: only the way to the board sits on the window's picture. -->
                <section class="rounded-xl bg-card px-4 py-3.5 shadow-sm">
                <DeviceEnvironmentRow
                    :masthead="true"
                    :name="machineName"
                    :kind="machineOs"
                    :mark="machineMark"
                    :hardware="hardware"
                    :version="agentPanel?.version"
                    :state="agentPanel?.state"
                    :actions="agentSettled ? [] : agentPanel?.actions"
                    :quiet="agentSettled"
                    :menu="mastheadMenu"
                    :running="agentRestarting ? `restart` : undefined"
                    :busy="running || busy !== undefined"
                    @run="void restartAgent()"
                >
                    <template v-if="mastheadErrands" #below>
                        <DeviceAgentNotes :notes="agentNotes" />
                        <!-- The agent's own answer to Restart, refusal or otherwise; the badge above shows whether the loop came back. -->
                        <Notice v-if="agentRestartError" tone="danger" class="text-2xs">{{ agentRestartError }}</Notice>
                        <p v-else-if="agentRestartOutcome" class="text-xs text-muted">{{ agentRestartOutcome }}</p>
                        <!-- The agent didn't answer, which is a different absence from having none. -->
                        <Notice v-if="reportError" tone="danger" class="text-2xs">{{ reportError }}</Notice>
                        <!-- This computer's other environments with an agent of their own (a WSL distro's): a tag each. -->
                        <p v-if="agentsElsewhere.length > 0" class="flex flex-wrap items-center gap-1.5 text-2xs text-subtle">
                            <span>{{ t(`desktop.device.alsoOnThisComputer`) }}</span>
                            <span
                                v-for="place in agentsElsewhere"
                                :key="place"
                                class="inline-flex items-center gap-1 rounded-md bg-content/5 px-1.5 py-0.5 text-muted"
                                v-tooltip.top="{ title: t(`desktop.device.agentElsewhere`), note: t(`desktop.device.keepsSandboxesThere`) }"
                            >
                                <Icon name="server" class="shrink-0" aria-hidden="true" />{{ place }}
                            </span>
                        </p>
                    </template>
                </DeviceEnvironmentRow>
                </section>
            </div>
            <BackgroundSection />

            <!-- The app's own update: what is true now, never a promise about later. -->
            <Notice v-if="update.kind === `ready`" tone="info" class="items-center">
                <span>{{ t(`desktop.app.intenticDownloadedInstallsQuit`, { version: update.version }) }}</span>
                <Button class="ml-2" size="small" tier="boring" :label="t(`desktop.app.updateRestart`)" @click="applyUpdate" />
            </Notice>
            <!-- A deb or rpm upgrade already replaced this app on disk: the restart onto it is all that is left. -->
            <Notice v-else-if="update.kind === `installed`" tone="info" class="items-center">
                <span>{{ t(`desktop.app.newerIntenticInstalled`) }}</span>
                <Button class="ml-2" size="small" tier="boring" :label="t(`desktop.app.restartIntentic`)" @click="applyUpdate" />
            </Notice>
            <Notice v-else-if="update.kind === `downloading`" tone="info" class="items-center">{{
                t(`desktop.app.downloadingIntentic`, { version: update.version, percent: update.percent })
            }}</Notice>
            <!-- Covers installs a .deb/.rpm release has no artifact for, and copies whose signature check can no longer pass. -->
            <Notice v-else-if="update.kind === `manual`" tone="warning" class="items-center">
                <span>{{ update.reason }}</span>
                <button type="button" class="ml-2 cursor-pointer text-left text-link hover:underline" @click="openUrl(update.url)">
                    {{ t(`desktop.app.getLatestVersion`) }}
                </button>
            </Notice>
            <Notice v-if="updateError && (update.kind === `ready` || update.kind === `installed`)" tone="warning" class="items-center">{{
                updateError
            }}</Notice>

            <!-- The recovery panel's "Fix it", first: it is what the app brought this page forward for (fix.rs). -->
            <FixProgress
                v-if="fix"
                :view="fix.view"
                :name="fixName"
                :queued="fixQueued"
                :failure="fix.failure"
                :limit-minutes="fixLimitMinutes"
                :busy="running"
                @accept="(id) => void runFix([id])"
                @dismiss="dismissFix"
            />

            <!-- THIS PC'S OWN SETUP, on a Windows PC until it is ready (then only for a first task waiting on the sign-in, or
                 failed; the sign-in alone is the rail's and the folder page's): ahead of any folder's sandbox, which waits for it. A folder's sandbox being made is said in that
                 folder's window, never here: this page is the machine, its sandboxes, its agent and its engine
                 (2026-10-21; it used to lead with a card about the one sandbox the app kept for the whole computer). -->
            <PcSetupCard />

            <!-- A SETUP HANDED OVER FROM THE WORKSPACE leads the page while it is here: the one thing on it with minutes of its own. -->
            <section v-if="setupMode" class="flex flex-col gap-4 rounded-xl bg-card shadow-sm p-5">
                <header class="flex items-start gap-3 text-base">
                    <Icon name="box" class="shrink-0 text-lg text-link" />
                    <div class="min-w-0 flex-1">
                        <h2 class="text-base leading-tight font-semibold">
                            {{ t(`desktop.app.settingUp`) }} {{ pending?.name ?? t(`desktop.app.sandbox`) }}
                        </h2>
                        <!-- What the next few minutes are, in one sentence; gone once the run has stopped, when the card below is the true one. -->
                        <p v-if="pcParked" class="mt-1 max-w-read-sm text-xs leading-relaxed text-muted">{{ t(`desktop.app.pcSetupFirst`) }}</p>
                        <p v-else-if="!expired && !setupError && !wasStopped" class="mt-1 max-w-read-sm text-xs leading-relaxed text-muted">
                            <template v-if="resuming">{{ t(`desktop.app.pickingUpWhereRestart`) }}</template>
                            <template v-else-if="requirementsShown">{{ t(`desktop.app.nothingOnComputerChanges`) }}</template>
                            <template v-else>{{ t(`desktop.app.gettingComputerReadyStarting`) }}</template>
                        </p>
                    </div>
                    <!-- SAYS WHERE IT GOES: the setup came from the workspace, and leaving this page stops nothing. -->
                    <Button
                        size="small"
                        tier="quiet"
                        class="-my-1 shrink-0"
                        :label="t(`desktop.app.backToWorkspace`)"
                        v-tooltip.left="backTip"
                        @click="backToWorkspace"
                    >
                        <template #icon><Icon name="arrow-up-right" /></template>
                    </Button>
                </header>

                <!-- The code is older than the platform will accept, and the app could not mint a fresh one itself: not a dead end, one click. -->
                <Notice v-if="expired" tone="warning" class="items-center text-xs">
                    <span class="flex-1">{{ resumedHow ? t(`desktop.app.setupCodeRanOut`) : t(`desktop.app.setupCodeRanOutHere`) }}</span>
                    <Button class="ml-2 shrink-0" size="small" tier="accent" :label="t(`desktop.app.getFreshCode`)" @click="freshCode" />
                </Notice>
                <!-- THIS PC'S OWN SETUP COMES FIRST: parked, the header's one line says so, and the card for this PC above
                     does it; the setup carries on by itself after. `=== false`, not `!`: unknown is a real third state here. -->
                <p v-if="!pcParked && dockerReady === false && !expired && requirements.length === 0" class="flex items-start gap-2.5 text-xs text-subtle">
                    <Icon name="box" class="shrink-0 text-warning" />
                    <span v-if="info?.os === `windows`">{{ t(`desktop.app.sandboxRunsInDocker`) }}</span>
                    <span v-else>{{ t(`desktop.app.sandboxRunsInDocker2`) }}</span>
                </p>

                <!-- Leads above the progress bar, since it's the only thing here to act on. -->
                <Requirements
                    v-if="requirementsShown && !pcParked"
                    :requirements="requirements"
                    :busy="running"
                    :progress="requirementState"
                    :resumed-from="resumedHow"
                    @install="installRequirements"
                    @restart="endSession(`restart`)"
                    @signout="endSession(`signout`)"
                    @recheck="runSetup(`recheck`)"
                    @elsewhere="setUpElsewhere"
                />
                <!-- Only where the progress card cannot say it: with a plan on screen, the failure is told once, there. -->
                <Notice v-else-if="setupError && !expired && !progressShown && !pcParked" tone="danger" class="text-xs">{{ setupError }}</Notice>

                <!-- A user-ended run isn't a failure, but still gets said out loud rather than just stopping silently. -->
                <p v-if="wasStopped && !pcParked" class="flex items-start gap-2.5 text-xs text-subtle">
                    <Icon name="times" class="shrink-0" />
                    <span>{{ t(`desktop.app.stoppedInstallNothingElse`) }}</span>
                </p>

                <SetupProgress
                    v-if="progressShown && !expired && !pcParked"
                    :events="eventsOf(`setup`)"
                    :view="progressShown"
                    :running="activeRun === `setup`"
                    :reason="setupError"
                    :awaiting="awaitingConsent"
                    :blocked="requirementsShown"
                    v-model:open="setupLogOpen"
                />

                <!-- Only on failure: the hosted alternative rides the same row, as it does on the requirements card. -->
                <div
                    v-if="(setupError || wasStopped) && !expired && requirements.length === 0 && !pcParked"
                    class="flex flex-wrap items-center gap-x-4 gap-y-2"
                >
                    <Button tier="accent" :label="t(`ui.action.tryAgain`)" :disabled="running" @click="runSetup(`retry`)">
                        <template #icon><Icon name="bolt" /></template>
                    </Button>
                    <button type="button" :class="ui.textButton({ tone: `quiet` })" :disabled="running" @click="setUpElsewhere">
                        <Icon name="server" class="shrink-0" />
                        <span>{{ t(`desktop.requirements.runOnMachineWe`) }}</span>
                    </button>
                </div>

                <!-- THE FOOT OF THE CARD: the true sentence about leaving, then the quiet verbs. None of them is the accent. -->
                <footer v-if="!expired" class="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line pt-3 text-xs text-subtle">
                    <span v-if="running" class="min-w-0 flex-1">{{ t(`desktop.app.closingWindowDoesntStop`) }}</span>
                    <span v-else class="flex-1" />
                    <button v-if="running" type="button" :class="ui.textButton({ tone: `quiet` }, `shrink-0`)" :disabled="stopping" v-action="stopSetup">
                        {{ stopping ? t(`desktop.app.stopping`) : t(`ui.action.stop`) }}
                    </button>
                    <button v-if="progressShown && !pcParked" type="button" :class="ui.textButton({ tone: `quiet` }, `shrink-0`)" @click="toggleSetupLog">
                        {{ setupLogOpen ? t(`desktop.app.hideLog`) : t(`desktop.app.showLog`) }}
                    </button>
                    <!-- Only beside an open log: away from it, "copy" and "folder" name a thing the reader has not been shown. -->
                    <template v-if="setupLogOpen && !pcParked">
                        <button type="button" :class="ui.textButton({ tone: `quiet` }, `shrink-0`)" v-action="copyLog">
                            {{ logCopied ? t(`ui.action.copied`) : t(`desktop.app.copy`) }}
                        </button>
                        <button v-if="setupLog" type="button" :class="ui.textButton({ tone: `quiet` }, `shrink-0`)" v-tooltip.top="setupLog" v-action="openLogFolder">
                            {{ t(`desktop.app.openFolder`) }}
                        </button>
                    </template>
                    <!-- A card whose run is over goes when the reader says so; a live one stays, so a later failure has somewhere to land. -->
                    <button v-if="!running" type="button" :class="ui.textButton({ tone: `quiet` }, `shrink-0`)" @click="closeSetup">
                        {{ t(`ui.action.dismiss`) }}
                    </button>
                </footer>
            </section>

            <!-- A sync enrollment in flight: folder picked in the system dialog, same script as the card's one-liner, narrating here. -->
            <section v-if="syncSetup" class="flex flex-col gap-3 rounded-xl bg-card shadow-sm p-4">
                <div class="flex items-start gap-2.5 text-sm">
                    <Icon name="sync" class="text-link" />
                    <div class="min-w-0 flex-1">
                        <h2 class="text-sm leading-tight font-semibold">
                            {{
                                syncSetup.args.mirror
                                    ? t(`desktop.app.mirroringPortsFrom`, { sandbox: syncSetup.args.name ?? t(`desktop.app.yourSandbox`) })
                                    : t(`desktop.app.connectingFolderTo`, { sandbox: syncSetup.args.name ?? t(`desktop.app.yourSandbox`) })
                            }}
                        </h2>
                        <p v-if="syncSetup.dir" class="font-mono text-2xs break-all text-subtle">{{ syncSetup.dir }}</p>
                    </div>
                    <Button v-if="syncSetup.error" size="small" tier="quiet" class="-my-1 shrink-0" @click="dismissSync">
                        {{ t(`ui.action.dismiss`) }}
                    </Button>
                </div>
                <Notice v-if="syncSetup.error" tone="danger" class="text-2xs">{{ syncSetup.error }}</Notice>
                <DeviceRunLog
                    :lines="syncLines"
                    :running="activeRun === `sync-setup`"
                    :empty="t(`desktop.app.startingOnDevice`)"
                    :note="t(`desktop.app.installingSyncAgentStarting`)"
                />
                <!-- The same pairing again: good for this machine for ten minutes on a current sandbox; the note covers an older or late one. -->
                <div v-if="syncSetup.error" class="flex flex-wrap items-center gap-3">
                    <Button tier="accent" :label="t(`ui.action.tryAgain`)" size="small" :disabled="running" @click="retrySync">
                        <template #icon><Icon name="refresh" /></template>
                    </Button>
                    <span class="text-2xs text-subtle">{{ t(`desktop.app.saysPairingAlreadyUsed`) }}</span>
                </div>
            </section>

            <!-- A PC WAITING FOR WINDOWS TO END THE SESSION, with the setup card put away: Docker cannot run until then, and
                 a "Docker wouldn't start" card here sent a reader pressing its "Check again" instead of restarting. -->
            <Notice v-if="!setupMode && sessionEndAwaited" tone="warning" icon="refresh" class="items-center">
                <span class="min-w-0 flex-1">{{
                    waitingFor === `restart`
                        ? t(`desktop.app.dockerWaitsForRestart`)
                        : t(`desktop.app.dockerWaitsForSignOut`)
                }}</span>
                <Button
                    v-if="waitingFor === `restart`"
                    class="ml-2 shrink-0"
                    size="small" tier="accent"
                    :label="t(`desktop.requirements.restartNow`)"
                    @click="endSession(`restart`)"
                />
                <Button tier="accent" v-else class="ml-2 shrink-0" size="small" :label="t(`desktop.requirements.signOutNow`)" @click="endSession(`signout`)" />
                <button type="button" :class="ui.textButton({ tone: `quiet` }, `ml-3 shrink-0`)" @click="setUpElsewhere">
                    <Icon name="server" class="shrink-0" />
                    <span>{{ t(`desktop.requirements.runOnMachineWe`) }}</span>
                </button>
            </Notice>
            <!-- THE ENGINE, where it is down (EngineTrouble.vue). A setup on screen owns it (`ic docker prepare` starts it as one
                 of its steps), so this stands down beside one. -->
            <template v-else-if="dockerMatters && !setupMode">
                <EngineTrouble />
                <!-- WHICH ENGINE THE SANDBOXES RUN ON: Docker Desktop or Intentic's own, and the move to the other, ahead of
                     the sandboxes it would move. Quiet unless the move is worth making, runs, or has just ended. -->
                <EngineCard
                    v-if="engineShown && engineState"
                    :status="engineState"
                    :progress="engineMoving"
                    :end="engineMoveEnd"
                    :error="engineMoveError"
                    :busy="running || busy !== undefined"
                    :cleaning="engineCleaning"
                    :cleanup-note="engineCleanupNote"
                    :offer-error="engineOfferError"
                    :name-of="sandboxName"
                    @move="(to, offered) => void moveEngine(to, offered)"
                    @decline="declineEngineMove"
                    @cleanup="removeEngineCopies"
                    @dismiss="dismissEngineMove"
                    @log="showMoveLog"
                    @shown="engineOfferShown"
                />
            </template>

            <Section v-if="groups.length > 0" :label="t(`ui.devicePage.sandboxes`)">
                <SandboxRows />
            </Section>

            <!-- NO SANDBOX HERE YET: what one is for, where it can run, and the one step to it. Never while a setup or a sync is on the page, which
                 is the sandbox arriving, nor before the machine has been read, nor while the engine of a computer that hosts sandboxes is down: the
                 list is empty then because nothing can be asked, and a line above says its sandboxes are not running (seen on omen, 2026-10-10). Nor
                 beside this PC's own card, which carries the sign-in and the way to agents here: one way forward, not two. -->
            <section
                v-else-if="read && !setupMode && !syncSetup && !listError && !engineDownWithSandboxes && !pcCardShown"
                class="flex flex-col items-start gap-3 rounded-xl border border-dashed border-line p-5"
            >
                <div class="flex items-start gap-3">
                    <span class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary-600/10 text-link">
                        <Icon name="box" class="text-lg" />
                    </span>
                    <div class="min-w-0 flex-1">
                        <h2 class="text-sm font-semibold text-content">{{ t(`desktop.device.noSandboxTitle`) }}</h2>
                        <p class="mt-1 max-w-read-sm text-xs leading-relaxed text-muted">{{ t(`desktop.device.noSandboxLead`) }}</p>
                    </div>
                </div>
                <Button
                    size="small" tier="accent"
                    :label="signedIn ? t(`desktop.device.setOneUp`) : t(`desktop.device.signInToSetUp`)"
                    class="ml-12"
                    @click="void (signedIn ? router.push(NEW_SANDBOX) : signIn())"
                >
                    <template #icon><Icon :name="signedIn ? `plus` : `sign-in`" /></template>
                </Button>
            </section>

            <!-- PASSWORDS, offered while this computer has not set it up: it has no rail tile until then. -->
            <PasswordsOffer />
            <AppBuild />
        </div>
    </Page>
</template>
