<script setup lang="ts">
import {
    Button,
    ui,
    ConfirmDialog,
    DeviceRunLog,
    type IconName,
    Notice,
    type CommandOs,
} from "@intentic/ui";
import { computed, ref, type VNode, watch } from "vue";
import { useSandboxScope } from "../../../../client/sandbox/scope/useSandboxScope";
import { useHostRunning } from "../../../../models/sandbox/devices/useDevices";
import { useOperation } from "../../../../workbench/operations/operations";
import { turnInFlight } from "../../../../models/agent-status/agentStatus-standing";
import { useAgents } from "../../../../models/fleet/useAgents";
import { useSandboxSettings } from "../../../../models/sandbox/useSandboxSettings";
import { isAction, SWAP, swapRequest } from "./sandboxSwap";
import { useRebuildWhenIdle } from "./useRebuildWhenIdle";
import ConnectDeviceHint from "../../../../parts/sandbox/ConnectDeviceHint.vue";
import ComposeUpdateHint from "../../../../parts/sandbox/ComposeUpdateHint.vue";
import { desktopVersion } from "../../../../app/environments/desktop";
import AppRecreateButton from "./AppRecreateButton.vue";
import RecreateConfirmBody from "./RecreateConfirmBody.vue";
import { quietOf, type RecreateAction, verbOf } from "./recreateWords";
import { DESKTOP_DOWNLOADS } from "../../../../app/environments/desktopDownloads";
import { bashCommand, oneLiner, psCommand } from "../../../../app/environments/scriptCommand";
import RunCommand from "../../../../components/RunCommand.vue";
import { oneLinerFits } from "@intentic/constants";
import { useT } from "@intentic/ui/i18n";

// Recreating needs the host machine (the daemon has no host Docker socket for its own container), so this renders
// across four surfaces: a button on a connected device or the desktop app, else a copyable per-OS command. Mode
// rides the argument shape (a hash rebuilds that pinned overlay, no hash pulls :stable), not a flag. Downloading an
// update ahead of its restart is not a button here: the machine does it by itself (asked by the session as soon as an
// update is on offer, overview/version/download/backgroundDownload.ts, and by the machine agent's timer).
//
// Every caller hands it the slug of the sandbox serving this page (read off its own /environment), so every swap run
// from here is relayed by the very daemon it replaces: the stream dies at the cutover. That is the swap happening, not
// contact lost, so the button waits for the sandbox to come back and then gets out of the way; what the swap did is
// read off the sandbox that answered (the update card's `lastUpdate`).

const t = useT();

type Action = RecreateAction;

const props = defineProps<{
    slug: string;
    // The approved overlay's sha256; present for a rebuild, absent otherwise.
    hash?: string;
    // What the button says; the command block's label and, for the three modes sharing the update script, which one
    // runs.
    action: Action;
    // Whether the needed image is already on that machine, so the wait is just the restart; supplied by the update
    // tile.
    ready?: boolean;
    // A text button, a tier below the step it sits beside; the update tile lays out download beside update.
    text?: boolean;
    // No cost line beneath the button and no column of its own: the caller says the cost once (the update tile) or
    // leaves it to the confirmation (the Environment card), and lays the pieces out itself.
    bare?: boolean;
    // The button's own words when the caller has better ones than "{action} now": "Try again" for an update the
    // machine already gave up on once.
    label?: string;
    // The caller says what the swap keeps (the update card's reassurance under its button), so the cost here says only
    // what it costs rather than saying the files are kept a second time.
    keepsSaid?: boolean;
    // The update card's own button: cast in the house gold at full size, since it is the one thing that page asks of
    // anyone. The caller states the cost beside it, so no line here repeats it, and on a machine this page cannot reach
    // the command waits behind the button (`open`) instead of being printed at whoever opens the page.
    gilded?: boolean;
    // Only the command on a machine this page cannot reach: no explanation, label, cost or app pitch around it. For a
    // caller that already names the step (the rollback panel's title) and keeps its cost in a hover card.
    terse?: boolean;
    // A selector for a seat the caller laid out elsewhere: what runs under the button (the log, how it ended, the folded
    // command) is drawn there instead, so a caller can keep the button in a narrow column and give the output the width.
    outputTo?: string;
}>();
// The sandbox answered again after a swap this ran: the caller's moment to say how it went.
const emit = defineEmits<{ back: [] }>();
// Whether a gilded button's folded command is showing; a caller binds it to keep one panel open at a time.
const open = defineModel<boolean>("open", { default: false });
defineSlots<{
    // Laid out in the button's own row, whichever of the three renderings draws it: the caller's secondary step.
    beside?: () => VNode[];
}>();

const desktop = computed(() => desktopVersion() !== undefined);

// The machine, when it is one this sandbox can ask directly.
const hostId = useHostRunning(() => props.slug);

// The action as a reader sees it (recreateWords.ts).
const verb = computed(() => verbOf(props.action));

// The loud tier in the house gold (primeng.css); gold stands for moving up a version, so it goes on nothing else.
// The glyph says where the press goes: up a version, or the older swap's bolt.
const icon = computed<IconName>(() => (props.gilded ? `arrow-circle-up` : `bolt`));
// The button's row, shared with the caller's `beside` step; the gilded one sits a little further from its neighbour.
const row = computed(() => (props.gilded ? `flex flex-wrap items-center gap-x-4 gap-y-2` : `flex flex-wrap items-center gap-2`));

// What this action costs, read by all four renderings: the sandbox stays up through the download and rebuild, and
// only the final restart interrupts anything.
const cost = computed(() => {
    // A rebuild downloads nothing — it builds the approved recipe on the image already there.
    if (props.action === `Rebuild`) {
        return t(`capabilities.hostRecreate.costRebuild`);
    }
    // Neither does a rollback: the image it goes back to is already on that machine.
    if (props.action === `Roll back`) {
        return t(`capabilities.hostRecreate.costRollBack`);
    }
    if (props.ready === true) {
        return props.keepsSaid === true ? t(`capabilities.hostRecreate.costRestartOnlyShort`) : t(`capabilities.hostRecreate.costRestartOnly`);
    }
    return props.keepsSaid === true ? t(`capabilities.hostRecreate.costBuildThenRestartShort`) : t(`capabilities.hostRecreate.costBuildThenRestart`);
});


// THE SWAP IS THE SANDBOX'S, NOT THIS BUTTON'S. Environment's Rebuild, the update card's Update and the version panel's
// Roll back all replace the one container serving this page, so they share one run: pressed on any of them, it is read
// on all three and holds all three buttons. Its log, where it stands (still building, or waiting out the cutover) and
// how it ended live in the operations ledger, so a reader who leaves mid-build comes back to it still running, and one
// who comes back after it ended finds how it went.
const swap = useOperation(() => SWAP(props.slug));
const busy = swap.busy;
// Which of the three is running, by the run's own word: an update pressed on Overview reads as an update here too.
const runningAction = computed<Action>(() => {
    const tag = swap.operation.value?.tag;
    return busy.value && isAction(tag) ? tag : props.action;
});
// The device's stream is still being read: the download and build before the cutover, which the button names.
const streaming = computed(() => busy.value && swap.progress.value?.streaming === true);
// The device answered in words: nothing was swapped out from under this page, or it says why not.
const done = computed(() => {
    const end = swap.value.value;
    return end !== undefined && `said` in end ? end.said : undefined;
});
// Landed: the log described a container that is gone, and how the swap went is the answering sandbox's to say.
const landed = computed(() => {
    const end = swap.value.value;
    return end !== undefined && `landed` in end;
});
const lines = computed(() => (landed.value ? [] : swap.lines.value));
// The sandbox answered on what a swap aimed at while this card is open: the caller's moment to say how it went.
watch(landed, (now) => {
    if (now) {
        emit(`back`);
    }
});

// WHO THE RESTART STOPS, counted when the owner is asked, as DevRebuild and the update card's rollback do: the download
// and the build interrupt nothing, the cutover every turn in flight. A turn a restart killed is recorded rather than
// held, so nothing afterwards can run it again with one press (agent.resume answers NOT_FOUND); instead the owner says so
// here, before the restart, and the sandbox resumes what it cut on its next boot (resumeTurns). A rebuild can also wait
// for them instead: the sandbox holds it until nobody is mid-turn (useRebuildWhenIdle).
const scope = useSandboxScope();
const agents = useAgents();
const { fleet } = agents;
const { settings } = useSandboxSettings();
const autoResume = computed(() => settings.value?.autoResumeOnRestart === true);
const activeAgents = computed(() => fleet.value.filter(turnInFlight));
const idle = useRebuildWhenIdle();
// Checked by default: the owner is restarting under agents they set working, and the box is right beside the names.
const resumeAfter = ref(true);
// Offered while someone is mid-turn, the owner's own setting does not already resume them, and the sandbox can.
const offerResume = computed(() => activeAgents.value.length > 0 && !autoResume.value && idle.supported.value);
const resumes = computed(() => autoResume.value || (offerResume.value && resumeAfter.value));

// Only a rebuild of an approved overlay waits: an update or a rollback is timed by the owner, on its own card.
const offerWait = computed(() => props.action === `Rebuild` && props.hash !== undefined && activeAgents.value.length > 0 && idle.supported.value);
// A live apply (`live`) is the Environment card's own step (DeviceApplyStep.vue): it restarts nothing, so nothing here follows it.
const idleWait = computed(() => (props.action === `Rebuild` && idle.wait.value?.live !== true ? idle.wait.value : undefined));
// Asking the sandbox to hold a rebuild, or withdrawing it. The wait itself is the sandbox's and reads back off
// /environment; a refusal is kept beside the swap's own, so the card that comes back still says it.
const whenIdle = useOperation(() => `sandbox/${props.slug}/swap-when-idle`);
const changeWhen = (task: () => Promise<void>): Promise<unknown> =>
    whenIdle.run({
        what: t(`capabilities.hostRecreate.changingWhen`),
        failed: t(`capabilities.hostRecreate.waitDidntGoThrough`),
        // The wait line under the button says how it went.
        quiet: true,
        task,
    });
const waitForIdle = async (): Promise<void> => {
    confirming.value = false;
    const id = hostId.value;
    const hash = props.hash;
    if (id === undefined || hash === undefined) {
        return;
    }
    swap.dismiss();
    await changeWhen(() => idle.ask(id, hash));
};
const stopWaiting = async (): Promise<void> => {
    swap.dismiss();
    await changeWhen(() => idle.cancel());
};

// Recreating always drops this page's connection, confirmed in-app (not the browser's confirm()) before it starts.
const confirming = ref(false);

const runOnMachine = (): void => {
    if (hostId.value === undefined || busy.value) {
        return;
    }
    confirming.value = true;
};

// The question alone heads the dialog; what saying yes does is drawn beneath it (RecreateConfirmBody), not told.
const confirmHeader = computed(() =>
    props.action === `Roll back`
        ? t(`capabilities.hostRecreate.rollBackHeader`)
        : t(`capabilities.hostRecreate.actionHeader`, { action: verb.value }),
);

// The spinner line is the cutover's, not the build's before it: once the stream has ended or the sandbox gone quiet.
const awaiting = computed(() => {
    const now = busy.value ? swap.progress.value : undefined;
    return now !== undefined && (now.severed || now.wentDown);
});
const failure = computed(() => (idleWait.value?.phase === `failed` ? undefined : swap.failure.value) ?? whenIdle.failure.value);

// What the lines under a waiting button say: the restart this is, and that the page picks it up by itself.
const comingBack = computed(() => t(`capabilities.hostRecreate.comingBack`, { what: quietOf(runningAction.value).title }));

const execute = async (): Promise<void> => {
    confirming.value = false;
    const id = hostId.value;
    if (id === undefined || busy.value) {
        return;
    }
    // Read at the press: the run outlives this card, and its props with it.
    const { action, hash, slug } = props;
    const resumeTurns = offerResume.value && resumeAfter.value;
    const withdraw = idleWait.value !== undefined && idleWait.value.phase !== `rebuilding` ? idle.cancel : undefined;
    whenIdle.dismiss();
    await swap.run(swapRequest({ scope, id, slug, action, hash, resumeTurns, withdraw, refresh: agents.refresh }));
};

// One verb per mode, each the same recreate script underneath: rollback, rebuild onto a hash, or update. An argument no
// one-liner can carry (an odd hash) keeps the script's older spelling.
const command = (os: CommandOs): string => {
    const rollback = props.action === `Roll back`;
    const [route, args] = rollback
        ? ([`rollback`, [props.slug]] as const)
        : props.hash === undefined
          ? ([`update`, [props.slug]] as const)
          : ([`rebuild`, [props.slug, props.hash]] as const);
    if (oneLinerFits(route, args)) {
        return oneLiner(route, args, os);
    }
    const key = props.hash === undefined ? `update` : `rebuild`;
    if (os === `windows`) {
        const flags = rollback ? `-Slug ${props.slug} -Rollback` : props.hash === undefined ? `-Slug ${props.slug}` : `-Slug ${props.slug} -Hash ${props.hash}`;
        return psCommand(props.hash === undefined ? `updatePs1` : `rebuildPs1`, ``, flags);
    }
    return bashCommand(key, ``, rollback ? `${props.slug} --rollback` : props.hash === undefined ? props.slug : `${props.slug} ${props.hash}`);
};
</script>

<template>
    <div :class="gilded ? `flex flex-col gap-3` : bare ? undefined : `flex flex-col gap-2`">
        <!-- Machine is reachable from here, so this is a button wherever you're reading it, even a phone elsewhere. -->
        <template v-if="hostId">
            <div :class="row">
                <!-- Named for what runs through the whole swap, the cutover included, never "Update now" over a run. -->
                <Button
                    :label="
                        busy
                            ? t(`capabilities.hostRecreate.running`, { action: verbOf(runningAction) })
                            : (label ?? t(`capabilities.hostRecreate.now`, { action: verb }))
                    "
                    :size="gilded ? undefined : `small`"
                    :tier="gilded ? `loud` : text ? `quiet` : `accent`"
                    :gilded="gilded"
                    :loading="busy || awaiting || idleWait?.phase === `rebuilding`"
                    @click="runOnMachine"
                >
                    <template v-if="!text" #icon><Icon :name="icon" /></template>
                </Button>
                <slot name="beside" />
            </div>
            <p v-if="!bare && !gilded" class="text-2xs text-subtle">{{ t(`capabilities.hostRecreate.runsOnDeviceHosting`, { cost }) }}</p>
            <Teleport :to="outputTo" :disabled="!outputTo" defer>
                <DeviceRunLog
                    v-if="streaming || lines.length > 0"
                    :lines="lines"
                    :running="streaming"
                    :empty="t(`capabilities.hostRecreate.startingOnDevice`)"
                    :note="t(`capabilities.hostRecreate.runningOnDeviceKeeps`)"
                />
                <!-- The cutover, said as the restart it is rather than as the connection it cost. No spinner of its own: the
                     button above is already spinning for it, and two read as two things under way. -->
                <p v-if="awaiting" class="text-2xs text-muted" role="status">{{ comingBack }}</p>
                <Notice v-else-if="failure" :of="failure" />
                <p v-else-if="done" class="text-2xs text-muted">{{ done }}</p>

                <!-- A rebuild the sandbox holds until nobody is working: who it waits on, and the way out. The button above
                     stays, as the way to rebuild now instead. -->
                <div v-if="idleWait?.phase === `waiting`" class="flex flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-muted" role="status">
                    <Icon name="clock" class="shrink-0" aria-hidden="true" />
                    <span>{{
                        idleWait.waitingOn.length > 0
                            ? t(`capabilities.hostRecreate.waitingForAgents`, { names: idleWait.waitingOn.join(`, `) }, idleWait.waitingOn.length)
                            : t(`capabilities.hostRecreate.startingOnceIdle`)
                    }}</span>
                    <Button :label="t(`capabilities.hostRecreate.stopWaiting`)" size="small" tier="quiet" @click="stopWaiting" />
                </div>
                <p v-else-if="idleWait?.phase === `rebuilding` && !awaiting" class="text-2xs text-muted" role="status">
                    {{ t(`capabilities.hostRecreate.rebuildingNowIdle`) }}
                </p>
                <div v-else-if="idleWait?.phase === `failed`" class="flex flex-col gap-1">
                    <Notice :of="{ tone: `warning`, title: t(`capabilities.hostRecreate.idleRebuildFailed`), detail: idleWait.message }" />
                    <Button :label="t(`ui.action.dismiss`)" size="small" tier="quiet" class="self-start" @click="stopWaiting" />
                </div>
            </Teleport>

            <!-- Not destructive: every action here keeps the sandbox's files and just moves it to another image. -->
            <ConfirmDialog
                :open="confirming"
                :header="confirmHeader"
                :confirm-label="t(`capabilities.hostRecreate.now`, { action: verb })"
                :confirm-icon="icon"
                :header-icon="gilded ? `sparkles` : undefined"
                :destructive="false"
                :gilded="gilded"
                @cancel="confirming = false"
                @confirm="execute"
            >
                <RecreateConfirmBody
                    v-model:resume-after="resumeAfter"
                    :action="action"
                    :ready="ready"
                    :agents="activeAgents"
                    :offer-resume="offerResume"
                    :resumes="resumes"
                />
                <template v-if="offerWait" #actions>
                    <Button :label="t(`capabilities.hostRecreate.whenIdle`, {}, activeAgents.length)" tier="boring" @click="waitForIdle">
                        <template #icon><Icon name="clock" /></template>
                    </Button>
                </template>
            </ConfirmDialog>
        </template>

        <!-- Desktop deep link covers all three swaps including rollback, followed through the app's own report of it. -->
        <template v-else-if="desktop">
            <AppRecreateButton :slug="slug" :hash="hash" :action="action" :label="label" :gilded="gilded" :icon="icon" :row="row">
                <template #beside><slot name="beside" /></template>
                <template v-if="!bare && !gilded" #cost>
                    <p class="text-2xs text-subtle">{{ t(`capabilities.hostRecreate.runsHereOnDevice`, { cost }) }}</p>
                </template>
            </AppRecreateButton>
        </template>

        <template v-else>
            <!-- Gilded, the button leads and the command is the step it opens, not shell printed at everyone who opens the page. -->
            <div v-if="gilded" :class="row">
                <Button
                    :label="label ?? t(`capabilities.hostRecreate.now`, { action: verb })"
                    tier="loud"
                    gilded
                    :aria-expanded="open"
                    @click="open = !open"
                >
                    <template #icon><Icon :name="icon" /></template>
                </Button>
                <slot name="beside" />
            </div>
            <Teleport :to="outputTo" :disabled="!outputTo" defer>
                <div
                    v-if="!gilded || open"
                    :class="gilded ? `flex flex-col gap-2.5 rounded-lg border border-line-subtle bg-canvas/50 p-3.5` : `flex flex-col gap-2`"
                >
                    <RunCommand
                        :command="command"
                        :explanation="terse ? undefined : t(`capabilities.hostRecreate.runInTerminal`)"
                        :label="terse ? `` : undefined"
                    />
                    <p v-if="!gilded && !bare" class="text-2xs text-subtle">{{ cost }}</p>
                    <ComposeUpdateHint v-if="action === `Update`" />
                    <!-- The cheaper way out where it exists: the machine is already talking to this sandbox, and one tile turns that into the button above. -->
                    <ConnectDeviceHint :slug="slug" :gains="t(`capabilities.hostRecreate.becomesButtonHere`, { action: verb })" />
                    <!-- Offered here, not just at setup, since this is the moment reaching for the app repeatedly starts to pay off. -->
                    <p v-if="!terse" class="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-2xs text-subtle">
                        <span>{{ t(`capabilities.hostRecreate.skipTerminalNextTime`) }}</span>
                        <a :href="DESKTOP_DOWNLOADS.windows" class="text-link hover:underline">{{ t(`capabilities.hostRecreate.intenticWindows`) }}</a>
                        <span>·</span>
                        <a :href="DESKTOP_DOWNLOADS.linuxAppImage" class="text-link hover:underline">Linux</a>
                        <span>{{ t(`capabilities.hostRecreate.doesButton`) }}</span>
                    </p>
                </div>
            </Teleport>
        </template>
    </div>
</template>
