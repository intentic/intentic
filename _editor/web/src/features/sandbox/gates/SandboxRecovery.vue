<script setup lang="ts">
import { Button, type CommandOs, ConfirmDialog, DeviceRunLog, Notice, osOptions, SegmentedControl, ui, useOsPreference } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onScopeDispose, ref } from "vue";
import { useRouter } from "vue-router";
import { apiClient } from "../../../lib/useApi";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { seenOnThisComputer } from "../../../client/endpoint/onThisComputer";
import { desktopAgentHereLink, desktopFixLink, desktopRepairLink, desktopVersion, openDesktopLink } from "../../../app/environments/desktop";
import { deviceRoute } from "../../../models/sandbox/devices/deviceLinks";
import { useServingSlug } from "../../../models/sandbox/environment/servingSlug";
import { manageDeviceSandbox } from "../../../models/sandbox/devices/useDevices";
import { rowThroughDoor, sandboxDoor } from "../live/sandboxDoors";
import { useDeviceRelays } from "../live/useDeviceRelays";
import { useOperation } from "../../../workbench/operations/operations";
import HostedRollbackDialog from "../overview/version/HostedRollbackDialog.vue";
import DiagnosisChain from "../diagnosis/DiagnosisChain.vue";
import FixCommand from "../diagnosis/FixCommand.vue";
import MachineChecks from "../diagnosis/MachineChecks.vue";
import { type CheckLists, doorChecks } from "../diagnosis/checkWords";
import { useFixCode } from "../diagnosis/fixCommand";
import type { DiagnosisAction } from "../diagnosis/presentation";
import { recoveryCommands } from "./recovery";
import TakeOver from "./TakeOver.vue";
import { takeOverOffered } from "../../../models/sandbox/second/secondComputer";
import RunCommand from "../../../components/RunCommand.vue";
import { useDiagnosisNotice, useVisibleOutage } from "./useVisibleOutage";

// THE WAY BACK WHEN A SANDBOX DOESN'T COME BACK, drawn by the connecting gate and by the notification lane beneath the
// diagnosis's own sentence. Three things, in this order: which link of the chain broke, what the machine checked (what
// is wrong, who closes it, and what is fine), and ONE thing to press. Everything else waits behind "Other options".
// Nothing here asks this sandbox's daemon, which is the one thing not answering.

/* ONE WAY BACK, NOT FOUR (2026-12-15). The panel offered "Fix it on this computer", "Ask an agent on this computer",
the command, and "Repair", three of them bright, with a sentence under each and a shell toggle twice; readers could not
tell which to take. The one press is now picked by where the reader is: the app's own fix where this window runs on the
sandbox's computer, a restart pressed through another of the owner's sandboxes where one reaches that computer, and the
command for that computer only where neither can. The rest (the command typed instead, a restart or a rollback alone,
an agent on this computer, Repair) is one fold away, under one shell choice. */

const t = useT();
const router = useRouter();

const { active, sandboxes, select } = useSandbox();
const slug = useServingSlug();
const outage = useVisibleOutage();
const notice = useDiagnosisNotice(outage);
const hosted = computed(() => (active.value?.hosted ?? null) !== null);
const owner = computed(() => active.value?.tier === `owner`);
// The machine by the name it reported itself under, if it ever did.
const machine = computed(() => (hosted.value ? undefined : active.value?.hostReport?.machine));

// THE OWNER'S OTHER SANDBOXES AS WAYS TO THIS ONE'S MACHINE, read fresh as this opens and kept read while it is on
// screen. This one is left out: it is the sandbox not answering, so it can carry nothing.
const { relays, looking, look } = useDeviceRelays({ withoutActive: true, follow: !hosted.value });
if (!hosted.value && owner.value) {
    void look();
}
const door = computed(() => (hosted.value ? undefined : sandboxDoor(relays.value, slug.value, active.value?.id)));
const relayName = computed(() => sandboxes.value.find((sandbox) => sandbox.id === door.value?.relay)?.name ?? ``);
const manageFrom = (): void => {
    const through = door.value;
    if (through !== undefined) {
        select(through.relay);
        void router.push(deviceRoute(through.machineKey));
    }
};

// What the machine checked: its own report where it sent one, else what a sibling that reaches it sees of it.
const checks = computed<CheckLists>(() => {
    const found = notice.value;
    if (found !== undefined && (found.findings.length > 0 || found.passed.length > 0)) {
        return { findings: found.findings, passed: found.passed };
    }
    const through = door.value;
    const box = through === undefined ? undefined : rowThroughDoor(relays.value, through, slug.value);
    return box === undefined ? { findings: [], passed: [] } : doorChecks(box);
});

// A RESTART OR A ROLLBACK PRESSED ON THAT MACHINE through the sibling that reaches it: the same ops its Devices page
// runs, so the reader no longer has to go there, or type them. One at a time, kept in the ledger like the platform's.
type MachineOp = `restart` | `rollback`;
const onMachine = useOperation<string>(`gates/recovery/machine`);
const pressing = ref<MachineOp>();
const confirmingRollback = ref(false);
const pressOnMachine = async (op: MachineOp): Promise<void> => {
    confirmingRollback.value = false;
    const through = door.value;
    const name = slug.value;
    if (through === undefined || active.value === undefined || name === undefined || onMachine.busy.value) {
        return;
    }
    pressing.value = op;
    const label = through.machineLabel;
    const what = op === `restart` ? t(`sandbox.sandboxRecovery.restartingOn`, { machine: label }) : t(`sandbox.sandboxRecovery.rollingBackOn`, { machine: label });
    await onMachine.run({
        what,
        failed: t(`sandbox.sandboxRecovery.couldntOn`, { machine: label }),
        // What the coming silence and return are, for every surface; its end is this sandbox answering again.
        endsInRestart: { quiet: { title: what, detail: t(`sandbox.sandboxRecovery.picksUpByItself`) }, untilAnswered: true },
        task: (report) => manageDeviceSandbox(through.hostId, name, op, { at: through.relay, onLine: report.line }),
    });
};

// ONE SHELL FOR EVERY COMMAND ON THE PANEL: the machine's own when it reported one, until the reader picks, and a pick
// is the shared preference every other screen's commands follow.
const { cmdOs } = useOsPreference();
const reportedOs = computed<CommandOs | undefined>(() => {
    const os = active.value?.hostReport?.os;
    return os === undefined ? undefined : os === `windows` ? `windows` : `unix`;
});
const pickedOs = ref<CommandOs>();
const shell = computed<CommandOs>({
    get: () => pickedOs.value ?? reportedOs.value ?? cmdOs.value,
    set: (value) => {
        pickedOs.value = value;
        cmdOs.value = value;
    },
});
const commands = computed(() => recoveryCommands(slug.value, shell.value));

const rollingBack = ref(false);
// The ask is the sandbox's, in the operations ledger: the gate and the notification lane both draw this, and either
// one opened while the platform is still answering holds the button rather than asking twice.
const restart = useOperation(`gates/recovery/restart`);
const restartFailed = computed(() => restart.failure.value !== undefined);
// A restart the reader asked for is what the next silence is (`endsInRestart`): from the ask, since the platform can take
// the machine down before the promise settles.
const restartHosted = async (): Promise<void> => {
    const sandbox = active.value?.id;
    if (sandbox === undefined || restart.busy.value) {
        return;
    }
    await restart.run({
        what: t(`sandbox.diagnosis.restartingWhat`),
        failed: t(`sandbox.diagnosis.restartFailed`),
        // Its end is the sandbox answering again, which says so by itself.
        quiet: true,
        endsInRestart: { quiet: { title: t(`sandbox.diagnosis.restartQuietTitle`), detail: t(`sandbox.diagnosis.restartQuietDetail`) }, untilAnswered: true },
        task: async () => {
            await apiClient.sandbox.hostedRestart({ sandboxId: sandbox });
        },
    });
};

// THE APP'S OWN FIX, for a window on the sandbox's own computer: `ic sandbox fix` there, with nothing to paste. Where this
// window last reached the sandbox over loopback, the computer it runs on is this one.
const desktop = desktopVersion() !== undefined;
const ownMachine = computed(() => !hosted.value && owner.value);
const here = computed(() => desktop && slug.value !== undefined && active.value !== undefined && seenOnThisComputer(active.value.id));
const fixCode = useFixCode(
    computed(() => active.value?.id),
    ownMachine,
);
// The app runs it out of sight, and its first report can be minutes away, so the press itself says it was heard: one that
// changed nothing on the page was pressed three times in a row (2026-12-31). Held a while, then pressable again: a fix still running
// ignores a second link, and one that never started gets another.
const FIX_HEARD_MS = 30_000;
const fixSent = ref(false);
const fixHeld = ref(false);
let releaseFix: ReturnType<typeof setTimeout> | undefined;
onScopeDispose(() => clearTimeout(releaseFix));
const fixHere = (): void => {
    if (slug.value === undefined || fixHeld.value) {
        return;
    }
    openDesktopLink(desktopFixLink(slug.value, fixCode.value));
    fixSent.value = true;
    fixHeld.value = true;
    releaseFix = setTimeout(() => (fixHeld.value = false), FIX_HEARD_MS);
};
const askRepair = (): void => {
    const reason = checks.value.findings.map((check) => check.problem ?? check.label).join(`; `) || undefined;
    openDesktopLink(desktopRepairLink({ slug: slug.value, from: `recovery`, reason }));
};

// THE ONE PRESS, by what the diagnosis offers and where the reader is.
type Primary = `take-over` | `restart-hosted` | `rollback-hosted` | `fix-here` | `restart-through` | `fix-command`;
const pressable = computed<Primary | undefined>(() => {
    const action = notice.value?.action;
    if (action !== `fix`) {
        return action;
    }
    if (here.value) {
        return `fix-here`;
    }
    return door.value === undefined ? `fix-command` : `restart-through`;
});
// ANOTHER COMPUTER NAMED FOR THIS DAY leads where nothing here can be pressed to mend the first one: a command to type at
// a computer that may be gone is the lesser way. Once pressed for, what it is doing is the news whatever else is offered.
const over = computed(() => takeOverOffered(active.value, outage.elapsed.value));
const underWay = computed(() => over.value && (active.value?.secondHost?.askedAt ?? active.value?.secondHost?.takingSince) !== undefined);
const primary = computed<Primary | undefined>(() =>
    over.value && (underWay.value || pressable.value === undefined || pressable.value === `fix-command`) ? `take-over` : pressable.value,
);
const others = computed<readonly DiagnosisAction[]>(() => notice.value?.otherActions ?? []);
// A WAIT IS NOT A FAULT. While the diagnosis still expects the sandbox back by itself (asleep and waking, its machine
// mending it, a redial) and offers nothing to press, the panel shows only the chain and what the machine checked: a
// Repair button or a restart offered beside "it's waking up, a few seconds" read as "something broke", which it has
// not. The way back appears once the diagnosis's patience runs out and it names something to do.
const calm = computed(() => notice.value?.waiting === true && primary.value === undefined);
// Behind "other options", for the owner of a machine of their own once this is no longer a wait.
const ownWays = computed(() => ownMachine.value && !calm.value);
// The fix typed instead: in a terminal where the app's press leads, at that computer where a sibling's restart does,
// and wherever the diagnosis offers it only as another way (busy for long).
const fixTyped = computed(() => ownMachine.value && ((primary.value === `take-over` && pressable.value === `fix-command`) || primary.value === `fix-here` || primary.value === `restart-through` || (others.value.includes(`fix`) && !here.value)));
// The app's press where this window may not be on that computer: offered, never led with.
const fixHereOther = computed(() => desktop && ownMachine.value && slug.value !== undefined && primary.value !== `fix-here` && (primary.value === `fix-command` || others.value.includes(`fix`)));
// The restart and rollback alone: pressed through a sibling, or typed where none reaches the machine.
const machineCommands = computed(() => ownWays.value && door.value === undefined && !looking.value);
const hasOthers = computed(
    () => owner.value && ((over.value && primary.value !== `take-over`) || others.value.some((action) => action !== `fix`) || fixTyped.value || fixHereOther.value || (ownWays.value && (door.value !== undefined || looking.value || machineCommands.value || desktop))),
);
// The panel's shell choice rides the first command shown: the leading one, else the first behind the fold.
const toggleInFold = computed(() => primary.value !== `fix-command`);
</script>

<template>
    <div v-if="notice !== undefined" class="flex min-w-0 flex-col gap-3 text-left">
        <DiagnosisChain v-if="notice.chain.length > 0" :links="notice.chain" />
        <MachineChecks :findings="checks.findings" :passed="checks.passed" />

        <!-- The one press. -->
        <TakeOver v-if="primary === `take-over`" tier="accent" />
        <div v-else-if="primary === `restart-hosted`" class="flex flex-col gap-1">
            <div>
                <Button tier="accent" size="small" :label="t(`sandbox.diagnosis.restartIt`)" :loading="restart.busy.value" @click="restartHosted">
                    <template #icon><Icon name="refresh" /></template>
                </Button>
            </div>
            <p v-if="restartFailed" class="text-xs text-danger">{{ t(`sandbox.diagnosis.restartFailed`) }}</p>
        </div>
        <div v-else-if="primary === `rollback-hosted`">
            <Button tier="accent" size="small" :label="t(`capabilities.hostRecreate.rollBackVerb`)" @click="rollingBack = true">
                <template #icon><Icon name="undo" /></template>
            </Button>
        </div>
        <div v-else-if="primary === `fix-here`" class="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Button tier="accent" size="small" :label="t(`sandbox.diagnosis.fixIt`)" :loading="fixHeld" data-recovery-fix-here @click="fixHere">
                <template #icon><Icon name="wrench" /></template>
            </Button>
            <span class="text-xs text-subtle" role="status">{{ fixSent ? t(`sandbox.diagnosis.fixSent`) : t(`sandbox.diagnosis.fixAsks`) }}</span>
        </div>
        <div v-else-if="primary === `restart-through` && door" class="flex min-w-0 flex-col gap-2">
            <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
                <Button
                    tier="accent"
                    size="small"
                    :label="t(`sandbox.sandboxRecovery.restartOn`, { machine: door.machineLabel })"
                    :loading="onMachine.busy.value && pressing === `restart`"
                    :disabled="onMachine.busy.value"
                    @click="pressOnMachine(`restart`)"
                >
                    <template #icon><Icon name="refresh" /></template>
                </Button>
                <span class="text-xs text-subtle">{{ t(`sandbox.sandboxRecovery.throughSibling`, { name: relayName, machine: door.machineLabel }) }}</span>
            </div>
        </div>
        <FixCommand v-else-if="primary === `fix-command`" v-model:os="shell" :machine="machine" lead="run" toggle />

        <!-- What a press through a sibling is doing, under whichever press started it. -->
        <template v-if="door && (onMachine.busy.value || onMachine.lines.value.length > 0 || onMachine.failure.value)">
            <DeviceRunLog
                v-if="onMachine.busy.value || onMachine.lines.value.length > 0"
                :lines="onMachine.lines.value"
                :running="onMachine.busy.value"
                :empty="t(`sandbox.sandboxRecovery.startingOn`, { machine: door.machineLabel })"
            />
            <Notice v-if="onMachine.failure.value" :of="onMachine.failure.value" />
            <p v-else-if="onMachine.value.value" class="text-xs text-muted">{{ onMachine.value.value }}</p>
        </template>

        <details v-if="hasOthers" class="min-w-0 text-xs">
            <summary class="cursor-pointer text-link">{{ t(`sandbox.diagnosis.otherOptions`) }}</summary>
            <div class="mt-2 flex min-w-0 flex-col gap-3">
                <TakeOver v-if="over && primary !== `take-over`" tier="boring" />
                <!-- Every other press, in one row. -->
                <div class="flex flex-wrap gap-2 empty:hidden">
                    <Button v-if="others.includes(`restart-hosted`)" size="small" tier="boring" :label="t(`sandbox.diagnosis.restartIt`)" @click="restartHosted" />
                    <Button
                        v-if="others.includes(`rollback-hosted`)"
                        size="small"
                        tier="boring"
                        :label="t(`capabilities.hostRecreate.rollBackVerb`)"
                        @click="rollingBack = true"
                    />
                    <Button v-if="fixHereOther" size="small" tier="boring" :label="t(`sandbox.diagnosis.fixInApp`)" :loading="fixHeld" @click="fixHere">
                        <template #icon><Icon name="wrench" /></template>
                    </Button>
                    <template v-if="ownWays && door">
                        <Button
                            v-if="primary !== `restart-through`"
                            size="small"
                            tier="boring"
                            :label="t(`sandbox.sandboxRecovery.restartOn`, { machine: door.machineLabel })"
                            :loading="onMachine.busy.value && pressing === `restart`"
                            :disabled="onMachine.busy.value"
                            @click="pressOnMachine(`restart`)"
                        >
                            <template #icon><Icon name="refresh" /></template>
                        </Button>
                        <Button
                            size="small"
                            tier="boring"
                            :label="t(`sandbox.sandboxRecovery.rollBackOn`, { machine: door.machineLabel })"
                            :loading="onMachine.busy.value && pressing === `rollback`"
                            :disabled="onMachine.busy.value"
                            @click="confirmingRollback = true"
                        >
                            <template #icon><Icon name="undo" /></template>
                        </Button>
                    </template>
                    <!-- An agent on this computer, for what no check names: Repair, which holds ic's checks, or any agent. -->
                    <template v-if="ownWays && desktop">
                        <Button size="small" tier="boring" :label="t(`local.repair.title`)" @click="askRepair">
                            <template #icon><Icon name="wrench" /></template>
                        </Button>
                        <Button size="small" tier="boring" :label="t(`sandbox.diagnosis.askHere`)" @click="openDesktopLink(desktopAgentHereLink(slug))">
                            <template #icon><Icon name="robot" /></template>
                        </Button>
                    </template>
                </div>
                <p v-if="ownWays && door" class="flex flex-wrap items-center gap-x-1.5 text-muted">
                    <span v-if="primary !== `restart-through`">{{
                        t(`sandbox.sandboxRecovery.throughSibling`, { name: relayName, machine: door.machineLabel })
                    }}</span>
                    <button type="button" :class="ui.textButton()" @click="manageFrom">{{ t(`sandbox.sandboxRecovery.openItsDevices`) }}</button>
                </p>
                <!-- Not found YET: the siblings are being asked, and a command drawn now is often replaced a second later. -->
                <p v-else-if="ownWays && looking" class="flex items-center gap-2 text-muted">
                    <Icon name="spinner" spin class="shrink-0" />{{ t(`sandbox.sandboxRecovery.lookingForMachine`) }}
                </p>
                <!-- The commands, under one shell choice. -->
                <FixCommand v-if="fixTyped" v-model:os="shell" :machine="machine" :lead="primary === `fix-here` ? `terminal` : `run`" :toggle="toggleInFold" />
                <template v-if="machineCommands">
                    <SegmentedControl v-if="toggleInFold && !fixTyped" v-model="shell" size="xs" class="self-start" :options="osOptions()" />
                    <RunCommand :command="commands.restart" :os="shell" :label="t(`sandbox.sandboxRecovery.restartCommand`)" />
                    <RunCommand :command="commands.rollback" :os="shell" :label="t(`sandbox.sandboxRecovery.rollBackCommand`)" />
                </template>
            </div>
        </details>
        <HostedRollbackDialog :sandbox="rollingBack ? active : undefined" @close="rollingBack = false" />
        <ConfirmDialog
            :open="confirmingRollback && door !== undefined"
            :header="t(`sandbox.sandboxRecovery.rollBackOnHeader`, { machine: door?.machineLabel ?? `` })"
            :description="t(`sandbox.sandboxRecovery.rollBackOnBody`)"
            :confirm-label="t(`capabilities.hostRecreate.rollBackVerb`)"
            confirm-icon="undo"
            @cancel="confirmingRollback = false"
            @confirm="pressOnMachine(`rollback`)"
        />
    </div>
</template>
