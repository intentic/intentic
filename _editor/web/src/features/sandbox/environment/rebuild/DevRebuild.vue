<script setup lang="ts">
import { devRebuildLogPath } from "@intentic/sandbox-contract/schemas/devices";
import type { CheckoutFreshness } from "@intentic/sandbox-contract/schemas/environment";
import { shellQuote } from "@intentic/sandbox-run/quote";
import { ConfirmDialog, formatElapsed, Notice, Picker, Row } from "@intentic/ui";
import { computed, ref, watch } from "vue";
import CheckoutChanges from "./CheckoutChanges.vue";
import DevRebuildProgress, { type SwapPolicy } from "./DevRebuildProgress.vue";
import { pastRebuild, timedSteps } from "./rebuildHistory";
import RebuildPress from "./RebuildPress.vue";
import type { RebuildStep } from "./rebuildSteps";
import { useWaitLines } from "../../../../models/sandbox/quiet/useWaitLines";
import { useDevSwapWhenIdle } from "./useDevSwapWhenIdle";
import { turnInFlight } from "../../../../models/agent-status/agentStatus-standing";
import { useAgents } from "../../../../models/fleet/useAgents";
import { useSandboxSettings } from "../../../../models/sandbox/useSandboxSettings";
import { useDevices, useHostHolding, useHostLabel } from "../../../../models/sandbox/devices/useDevices";
import { rebuildRunning, useDevRebuild } from "./useDevRebuild";
import { leverTrouble, useRebuildLevers } from "./devRebuildLevers";
import { useT } from "@intentic/ui/i18n";

// Build a checkout-derived sandbox from its recorded source path: offer a button when reachable, otherwise the computer it
// would run on and the command to copy (HostDoor.vue).
// Use the daemon's named dev-rebuild command over existing run_command, keeping compatibility with older machine agents.
// Poll the machine log through useDevRebuild: a detached build replaces its own daemon, so it cannot sustain a return stream.
// Keep run state outside this component and show either the offer or its progress card, never both.

const t = useT();

const props = defineProps<{
    slug: string;
    // The locally-built base, named on screen so "built from your checkout" is a fact the reader can check.
    base: string;
    // Host path of that checkout; absent on a sandbox handed a local image without one, which leaves only the command.
    root?: string | undefined;
    // What moved in the checkout that only a new image carries: the rebuild is then the step being asked for, and stands on a
    // row that says why. Absent, it is a tool.
    need?: CheckoutFreshness | undefined;
}>();

// The door that can reach `root`, not merely one that reports the container: a PC answers through its Windows side
// and the distro on it alike, and the build is a `sh` line in a folder only one of them has. The distro's own door
// runs it directly, the Windows door crosses into the distro (the daemon sends the crossing with the command), and
// only a machine with no way to that folder at all falls through to the command below.
const hostId = useHostHolding(
    () => props.slug,
    () => props.root,
);
const { run, elapsed, start, adopt, dismiss, setPolicy: pickPolicy, release, cancel } = useDevRebuild(props.slug);
// The levers' runs (devRebuildLevers.ts): the timing being set and Cancel are the rebuild's, not this card's, so a pick
// that lands after the card is gone is still said, and another window holds the same picker while one is out.
const levers = useRebuildLevers(() => props.slug);
// No door yet because the device list has not answered yet, which is not the machine being unreachable: a page opened
// on a loaded sandbox waits seconds for its first read, and drawing the copyable command for that wait is what made the
// offer flicker between a button and a command. The button waits instead, drawn but busy.
const { loaded: devicesRead } = useDevices({ poll: false });
const readingDevices = computed(() => props.root !== undefined && devicesRead.value.state === `waiting`);

// The card is drawn from the machine's log, not from having clicked the button: a rebuild started in a terminal, in
// another tab, or by this tab before the restart wiped it all land here the same way.
watch(
    hostId,
    (id) => {
        if (id !== undefined) {
            adopt(id);
        }
    },
    { immediate: true },
);

const confirming = ref(false);

const live = computed(() => rebuildRunning(run.phase));
// Told to the parent, whose badge says "Rebuilding" while it is, rather than "up to date" over a card rebuilding.
const rebuilding = defineModel<boolean>("rebuilding", { default: false });
watch(live, (now) => (rebuilding.value = now), { immediate: true });

// THE LAST RUN'S LENGTHS, which size the steps and say how long is left. Re-read when a run settles, since that is
// when the record changes; storage is not reactive by itself.
const past = ref(pastRebuild(props.slug));
watch(
    () => run.phase,
    () => (past.value = pastRebuild(props.slug)),
);
const steps = computed(() => timedSteps(past.value));

const command = computed(() =>
    props.root === undefined ? `pnpm rebuild:sandbox ${props.slug}` : `cd ${shellQuote(props.root)} && pnpm rebuild:sandbox ${props.slug}`,
);

// Where the detached build writes, named by the contract that also builds both command lines from it, so the path a
// reader is sent to is the path something actually writes.
const logPath = computed(() => devRebuildLogPath(props.slug));

// WHEN THE RESTART LANDS. Read off the machine (the hold file) and the sandbox (an idle-wait it keeps), so every tab and
// every reload says the same thing; a choice on its way is drawn at once. No choice is offered
// until the first read says whether the restart is held.
const idleSwap = useDevSwapWhenIdle();
const policyBusy = computed(() => levers.policy.busy.value);
const policyTrouble = computed(() => leverTrouble(levers.policy.failure.value));
const policy = computed((): SwapPolicy | undefined => {
    const choosing = levers.policy.progress.value;
    if (policyBusy.value && choosing !== undefined) {
        return choosing;
    }
    if (idleSwap.wait.value?.phase === `waiting`) {
        return `idle`;
    }
    if (run.hold === undefined) {
        return undefined;
    }
    return run.hold ? `manual` : `built`;
});
const waitingOn = useWaitLines(() => idleSwap.wait.value);

// The pick and the Cancel are the levers' runs, which withdraw a wait for idle first where they must.
const setPolicy = (next: SwapPolicy): void => {
    const id = hostId.value;
    if (id !== undefined) {
        void pickPolicy(id, next);
    }
};

// Restart now lets the held gate through from the press itself (useDevRebuild.ts releaseGate): the card leaves its held
// state at once rather than when the machine's log next says so, seconds later.
const restartNow = (): void => {
    const id = hostId.value;
    if (id !== undefined) {
        void release(id);
    }
};

const cancelling = computed(() => levers.cancel.busy.value);
const cancelTrouble = computed(() => leverTrouble(levers.cancel.failure.value));
const onCancel = (): void => {
    const id = hostId.value;
    if (id !== undefined) {
        void cancel(id);
    }
};

// The restart's timing, picked at the moment of asking, beside the count of who it would cut. Waiting for the fleet to
// settle by default: a rebuild is minutes either way, and nobody's turn should be the price of not reading a picker.
const startPolicy = ref<SwapPolicy>(`idle`);
const START_POLICY_OPTIONS = computed(() => [
    { value: `built` as const, label: t(`sandbox.devRebuildProgress.policyBuilt`), icon: `bolt` as const },
    { value: `idle` as const, label: t(`sandbox.devRebuildProgress.policyIdle`), icon: `users` as const },
    { value: `manual` as const, label: t(`sandbox.devRebuildProgress.policyManual`), icon: `pause` as const },
]);

// The timing travels with the start, which lays it once the build is under way (useDevRebuild.ts): nothing is sent from
// here after the start resolves, so leaving Environment before then loses nothing.
const execute = (): void => {
    confirming.value = false;
    const id = hostId.value;
    if (id === undefined || live.value) {
        return;
    }
    void start(id, startPolicy.value);
};

// Nothing to show until a rebuild exists: one started here, one found already running, or one whose outcome hasn't
// been dismissed yet.
const following = computed(() => run.phase !== `idle`);
// Told to the parent, which moves what sits beside the button to the progress's foot once there is progress to draw.
const followingModel = defineModel<boolean>("following", { default: false });
watch(following, (now) => (followingModel.value = now), { immediate: true });

// WHAT THE RESTART WILL COST, COUNTED AT THE MOMENT OF ASKING. The build itself interrupts nothing, so the number
// that matters is read now rather than when the swap lands — by then it is a surprise instead of a decision, and
// waiting for the fleet to settle is free while nothing has started.
const { fleet } = useAgents();
const midTurn = computed(() => fleet.value.filter(turnInFlight).length);
const { settings } = useSandboxSettings();
const autoResume = computed(() => settings.value?.autoResumeOnRestart === true);
const interrupted = computed(() => {
    const count = midTurn.value;
    if (count === 0) {
        return undefined;
    }
    return autoResume.value ? t(`sandbox.devRebuild.midTurnResumed`, { count }, count) : t(`sandbox.devRebuild.midTurnLost`, { count }, count);
});

// The two costs as two steps, in the order they land: run through one sentence, the minutes that interrupt nothing
// read as the half-minute that does. Each one's length is the last run's where this browser watched one, and the usual words where it has not.
const STEPS = computed((): readonly RebuildStep[] => {
    const took = past.value?.ms;
    return [
        {
            icon: `hammer`,
            label: t(`sandbox.devRebuild.buildsImage`),
            note: t(`sandbox.devRebuild.keepWorking`),
            takes: took === undefined ? t(`sandbox.devRebuild.minutes`) : `~${formatElapsed(Math.round((took.compile + took.image) / 1000))}`,
        },
        {
            icon: `refresh`,
            label: t(`sandbox.devRebuild.restartsSandbox`),
            note: t(`sandbox.devRebuild.reconnectsOnOwn`),
            takes: took === undefined ? `~30s` : `~${formatElapsed(Math.round(took.swap / 1000))}`,
        },
    ];
});

// The last segment is what tells two checkouts apart, so it never truncates; the parent stays, dimmed, to be checkable.
const checkout = computed(() => {
    const path = props.root ?? ``;
    const cut = path.lastIndexOf(`/`);
    return cut <= 0 ? { parent: ``, name: path } : { parent: path.slice(0, cut + 1), name: path.slice(cut + 1) };
});
const press = computed(() => ({
    slug: props.slug,
    hostId: hostId.value,
    reading: readingDevices.value,
    recorded: props.root !== undefined,
    lit: props.need !== undefined,
    base: props.base,
    folder: checkout.value.name,
    command: command.value,
    steps: STEPS.value,
    past: past.value,
}));
// Named in the confirmation: which computer is a deduction where it could not list its sandboxes (hostHoldingPath).
const machine = useHostLabel(() => hostId.value);
</script>

<template>
    <div class="flex flex-col gap-3">
        <!-- The whole state of a detached build, drawn as the three things it does; the log lives inside it, behind a
             toggle, because for most of a rebuild it is the one thing nobody needs. -->
        <DevRebuildProgress
            v-if="following"
            :run="run"
            :elapsed="elapsed"
            :log-path="logPath"
            :slug="slug"
            :steps="steps"
            :past-tasks="past?.tasks"
            :policy="policy"
            :policy-busy="policyBusy"
            :policy-trouble="policyTrouble"
            :waiting-on="waitingOn"
            :mid-turn="midTurn"
            :auto-resume="autoResume"
            :cancelling="cancelling"
            :cancel-trouble="cancelTrouble"
            @update:policy="setPolicy"
            @restart-now="restartNow"
            @cancel="onCancel"
            @dismiss="dismiss"
        >
            <template #trouble><slot name="trouble" /></template>
        </DevRebuildProgress>

        <!-- WHY AND THE PRESS ON ONE ROW, under an ended run and not over it: how the last one went is the news, starting
             another the tool. With nothing calling for a rebuild it is the press alone. -->
        <Row v-if="!live && need" icon="hammer" tone="warning" flush indent :title="t(`sandbox.checkoutFreshness.rebuildHeading`)" :data-checkout-freshness="need.state">
            <template #control>
                <slot v-if="!following" name="trouble" />
                <RebuildPress v-bind="press" @press="confirming = true" />
            </template>
            <template v-if="need.changes.length > 0" #below><CheckoutChanges :checkout="need" /></template>
        </Row>
        <div v-else-if="!live" class="flex flex-wrap items-center gap-2">
            <RebuildPress v-bind="press" @press="confirming = true" />
            <span v-if="!following" class="ml-auto flex"><slot name="trouble" /></span>
        </div>

        <ConfirmDialog
            :open="confirming"
            :header="t(`sandbox.devRebuild.rebuildCheckout2`)"
            header-icon="box"
            :confirm-label="t(`sandbox.words.rebuildNow`)"
            confirm-icon="bolt"
            :destructive="false"
            @cancel="confirming = false"
            @confirm="execute"
        >
            <div class="flex flex-col gap-3">
                <div class="flex items-center gap-2 rounded-md bg-canvas px-2.5 py-2 font-mono text-xs">
                    <span class="flex shrink-0 items-center gap-1.5 font-sans text-content"><Icon name="desktop" class="text-subtle" />{{ machine }}</span>
                    <Icon name="folder-open" class="shrink-0 text-subtle" />
                    <span class="flex min-w-0" v-tooltip.top="root">
                        <span class="truncate text-subtle">{{ checkout.parent }}</span>
                        <span class="shrink-0 text-content">{{ checkout.name }}</span>
                    </span>
                </div>

                <ol class="flex flex-col gap-3">
                    <li v-for="step in STEPS" :key="step.label" class="flex items-start gap-2.5">
                        <span class="mt-px grid size-6 shrink-0 place-items-center rounded-full bg-primary-600/15 text-accent">
                            <Icon :name="step.icon" />
                        </span>
                        <span class="min-w-0 flex-1">
                            <span class="block text-xs text-content">{{ step.label }}</span>
                            <span class="block text-2xs text-subtle">{{ step.note }}</span>
                        </span>
                        <span class="mt-px shrink-0 font-mono text-2xs tabular-nums text-muted">{{ step.takes }}</span>
                    </li>
                </ol>

                <!-- When the restart lands, decided here where the mid-turn count below says what it would cut. -->
                <div class="flex flex-wrap items-center gap-x-2 gap-y-1 pl-8">
                    <span class="text-2xs text-muted">{{ t(`sandbox.devRebuildProgress.restartLabel`) }}</span>
                    <Picker
                        v-model="startPolicy"
                        :options="START_POLICY_OPTIONS"
                        variant="ghost"
                        :aria-label="t(`sandbox.devRebuildProgress.restartLabel`)"
                        class="text-2xs"
                    />
                </div>

                <p class="flex items-center gap-2 text-2xs text-muted">
                    <Icon name="check" class="shrink-0 text-success" />
                    <span>{{ t(`sandbox.devRebuild.workKept`) }}</span>
                </p>

                <!-- The cost nobody can see from here: what is running now, and whether the restart hands it back. Only
                     under "as soon as it's built": the other two never cut a turn. -->
                <Notice v-if="interrupted && startPolicy === `built`" tone="warning" class="text-2xs">{{ interrupted }}</Notice>
            </div>
        </ConfirmDialog>
    </div>
</template>
