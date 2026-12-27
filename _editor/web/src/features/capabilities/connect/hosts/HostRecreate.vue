<script setup lang="ts">
import {
    Button,
    ui,
    ConfirmDialog,
    type IconName,
    Notice,
    type CommandOs,
} from "@intentic/ui";
import { computed, ref, type VNode, watch } from "vue";
import { useHostLabel, useHostRunning } from "../../../../models/sandbox/devices/useDevices";
import { awayForSwap } from "../../../../models/sandbox/devices/work/deviceUpdateStages";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { useOperation } from "../../../../workbench/operations/operations";
import { turnInFlight } from "../../../../models/agent-status/agentStatus-standing";
import { useAgents } from "../../../../models/fleet/useAgents";
import { useSandboxSettings } from "../../../../models/sandbox/useSandboxSettings";
import { isAction, SWAP, swapRequest } from "./sandboxSwap";
import { useRebuildWhenIdle } from "./useRebuildWhenIdle";
import ConnectDeviceHint from "../../../../parts/sandbox/ConnectDeviceHint.vue";
import ComposeUpdateHint from "../../../../parts/sandbox/ComposeUpdateHint.vue";
import DeviceUpdateProgress from "../../../../parts/sandbox/DeviceUpdateProgress.vue";
import { desktopVersion } from "../../../../app/environments/desktop";
import AppRecreateButton from "./AppRecreateButton.vue";
import RebuildWait from "./RebuildWait.vue";
import RecreateConfirmBody from "./RecreateConfirmBody.vue";
import { quietOf, type RecreateAction, verbOf, workingWords } from "./recreateWords";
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
// contact lost, so the run waits for the sandbox to come back and then gets out of the way; what the swap did is
// read off the sandbox that answered (the update card's `lastUpdate`).
//
// WHILE IT RUNS, THE RUN IS THE CONTROL (2026-12-27). There used to be four things saying it at once: the button, spinning
// and dead ("Update running…"), docker's raw lines in a box, a second spinner under them ("Running on that device…") and
// the caller's own sentence still offering the update. Now the button gives way to one picture of the run, its steps at
// the caller's full width with the lines a press away (DeviceUpdateProgress.vue), and comes back if the run stops short.

const t = useT();

type Action = RecreateAction;

const props = defineProps<{
    slug: string;
    // The approved overlay's sha256; present for a rebuild, absent otherwise. An update given one is the recipe's rebuild
    // on the release already downloaded, which brings both (the contract's one-swap.ts); it is still said as the update.
    hash?: string;
    // What the button says; the command block's label and, for the three modes sharing the update script, which one
    // runs.
    action: Action;
    // Whether the needed image is already on that machine, so the wait is just the restart; supplied by the update
    // tile.
    ready?: boolean;
    // An approved environment goes in with this update: what it adds, named for the confirmation, or empty with nothing to
    // name (a tool taken out). Absent for an update that brings the release alone.
    brings?: string | undefined;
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
    // The release an update goes to, for the run's own heading ("Updating to 1.480.0").
    version?: string | undefined;
    // A selector for a seat the caller laid out elsewhere: what the button sets running (its steps, how it ended, the folded
    // command) is drawn there instead, so a caller can keep the button in a narrow column and give the run the width.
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
const icon = computed<IconName>(() => (props.gilded || props.action === `Update` ? `arrow-circle-up` : `bolt`));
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
    // Downloaded, an update is only the restart, unless it still has an approved environment to build in.
    if (props.ready === true && props.brings === undefined) {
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
// Which of the three it is, by the run's own word: an update pressed on Overview reads as an update here too.
const ranAs = computed<Action>(() => {
    const tag = swap.operation.value?.tag;
    return isAction(tag) ? tag : props.action;
});
// The device answered in words: nothing was swapped out from under this page, or it says why not.
const done = computed(() => {
    const end = swap.value.value;
    return end !== undefined && `said` in end ? end.said : undefined;
});
// Landed: the steps described a container that is gone, and how the swap went is the answering sandbox's to say.
const landed = computed(() => {
    const end = swap.value.value;
    return end !== undefined && `landed` in end;
});
// The cutover, not the build's before it: once the stream has ended, or while the sandbox is out of reach.
const awaySince = computed(() => {
    const at = busy.value ? swap.progress.value?.at : undefined;
    return at !== undefined && (at.work === `over` || at.phase === `away`) ? at.since : undefined;
});
// The run as its steps; none for a rebuild the sandbox started by itself, whose device narrates to the daemon alone.
const run = computed(() => {
    const told = landed.value ? undefined : swap.progress.value?.run;
    return told === undefined || awaySince.value === undefined ? told : awayForSwap(told, awaySince.value);
});
const heading = computed(() => {
    // The notice over it says what failed and why; the steps are left to say where.
    if (run.value?.phase === `failed`) {
        return t(`capabilities.hostRecreate.stoppedAt`);
    }
    return ranAs.value === `Update` && props.version !== undefined
        ? t(`capabilities.hostRecreate.updatingTo`, { version: props.version })
        : workingWords(ranAs.value);
});
// Whose run it is and where, for the line saying what it costs meanwhile.
const { active } = useSandbox();
const name = computed(() => active.value?.name ?? props.slug);
const machine = useHostLabel(() => hostId.value);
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
// for them instead: the sandbox holds it until a quiet moment (useRebuildWhenIdle).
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
// An update that brings the environment takes a held rebuild's place, so it draws that wait and its way out too.
const idleWait = computed(() =>
    (props.action === `Rebuild` || props.brings !== undefined) && idle.wait.value?.live !== true ? idle.wait.value : undefined,
);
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

const failure = computed(() => (idleWait.value?.phase === `failed` ? undefined : swap.failure.value) ?? whenIdle.failure.value);

// Going, whoever started it: the run stands where the button did.
const working = computed(() => busy.value || idleWait.value?.phase === `rebuilding`);
// A run with no steps to draw, in one line.
const said = computed(() => {
    if (awaySince.value !== undefined) {
        return t(`capabilities.hostRecreate.comingBack`, { what: quietOf(ranAs.value).title });
    }
    return idleWait.value?.phase === `rebuilding` ? t(`capabilities.hostRecreate.rebuildingNowIdle`) : heading.value;
});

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
    await swap.run(swapRequest({ id, slug, action, hash, resumeTurns, withdraw, refresh: agents.refresh }));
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
    <!-- Nothing of its own while it runs into a caller's seat, and then no box either: an empty one is a gap in the caller's column. -->
    <div class="empty:hidden" :class="gilded ? `flex flex-col gap-3` : bare ? undefined : `flex flex-col gap-2`">
        <!-- Machine is reachable from here, so this is a button wherever you're reading it, even a phone elsewhere. -->
        <template v-if="hostId">
            <div v-if="!working" :class="row">
                <Button
                    :label="label ?? t(`capabilities.hostRecreate.now`, { action: verb })"
                    :size="gilded ? undefined : `small`"
                    :tier="gilded ? `loud` : text ? `quiet` : `accent`"
                    :gilded="gilded"
                    @click="runOnMachine"
                >
                    <template v-if="!text" #icon><Icon :name="icon" /></template>
                </Button>
                <slot name="beside" />
            </div>
            <p v-if="!working && !bare && !gilded" class="text-2xs text-subtle">{{ t(`capabilities.hostRecreate.runsOnDeviceHosting`, { cost }) }}</p>
            <Teleport :to="outputTo" :disabled="!outputTo" defer>
                <!-- Why it stopped, over the steps that say where; the button above it is the way to take it again. -->
                <Notice v-if="failure" :of="failure" />
                <DeviceUpdateProgress v-if="run" :run="run" :heading="heading" :name="name" :machine="machine" self :outcome="done" @dismiss="swap.dismiss()" />
                <p v-else-if="working" class="flex items-center gap-2 text-xs text-muted" role="status">
                    <Icon name="spinner" spin class="shrink-0 text-accent" aria-hidden="true" />{{ said }}
                </p>
                <p v-else-if="done" class="text-2xs text-muted">{{ done }}</p>

                <RebuildWait :wait="idleWait" :update="action === `Update`" @stop="stopWaiting" />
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
                    :brings="brings"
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
            <AppRecreateButton :slug="slug" :hash="hash" :action="action" :label="label" :gilded="gilded" :icon="icon" :row="row" :output-to="outputTo">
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
