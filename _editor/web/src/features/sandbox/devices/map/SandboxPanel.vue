<!-- ONE SANDBOX, OPEN BESIDE THE PICTURE OF ITS COMPUTER (panel.ts has the anatomy). Its head says who it is and where it
     stands, with Start or Stop and the ⋯ every other verb lives in; what wants a hand is a strip of one sentence with the
     press that settles it (a stuck sync, an interrupted update); then its facts, one label and one value a line; then what
     a press on it is doing. Every press acts on this one computer through the page's ops (runners/deviceOps.ts). -->
<script setup lang="ts">
import { deviceEnvironment } from "@intentic/sandbox-contract/schemas/devices";
import { DEVICE_FEATURE_SLEEP, deviceSupports, HOST_NATIVE_ENVIRONMENT } from "@intentic/sandbox-contract/schemas/hosts";
import { FIX_JOB } from "@intentic/sandbox-contract/state/fixes/job-on-ladder";
import {
    type AgentRunChoice,
    BrandMark,
    Button,
    type CardPart,
    cardStatus,
    CopyButton,
    type DevicePortRow,
    type DeviceSandboxGroup,
    filesLine,
    folderConflicts,
    Icon,
    isUntitled,
    keeperLine,
    mirroringOff,
    portHolder,
    portNote,
    portsLine,
    resourcesSummary,
    runnerLine,
    SandboxLogo,
    type SandboxMenuVerb,
    SandboxVerbs,
    StandsAs,
    stateCopyNews,
    type Tip,
    toneInk,
    ui,
    useDevice,
    versionLine,
} from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { startAgent } from "../../../../models/fleet/agentActions";
import { rowTrouble, troubleWords } from "../../../../models/sandbox/devices/backups/backupGenerations";
import { backupDoorOf, backupRows, standingWords } from "../../../../models/sandbox/devices/backups/deviceBackups";
import { osMark } from "../../../../models/sandbox/devices/deviceFacts";
import { clearable, commandable, type DeviceRow, fixable, folderOwner, type MachineRow, manageable, notOnAccount, removableHere } from "../../../../models/sandbox/devices/deviceRows";
import StartAgentButton from "../../../../parts/fleet/StartAgentButton.vue";
import FenceFact from "../../fence/FenceFact.vue";
import MoveToRow from "../../placement/MoveToRow.vue";
import type { useMoveTo } from "../../placement/useMoveTo";
import { environmentTitle } from "../machineEnvironments";
import { rollbackChoices } from "../rollbackChoices";
import DeviceOpFailure from "../runners/DeviceOpFailure.vue";
import DeviceOpOutcome from "../runners/DeviceOpOutcome.vue";
import DeviceUpdateProgress from "../../../../parts/sandbox/DeviceUpdateProgress.vue";
import DeviceVerbLog from "../runners/DeviceVerbLog.vue";
import type { DeviceOps } from "../runners/deviceOps";
import { verbStartedAt } from "../runners/deviceOpKeys";
import { type ConflictAsk, conflictAsk } from "../sync/conflictAsk";
import { pairingVerbs } from "../sync/pairingVerbs";
import SandboxSyncToggles from "../sync/SandboxSyncToggles.vue";
import type { MapPart } from "./machineMap";
import { BAND, FACT_LABEL, FACT_ROW, FACT_VALUE, homeShort, PANEL, strip } from "./panel";

const t = useT();

const { machine, group, manager, ops, readAt, canShip, moveTo, logo } = defineProps<{
    machine: MachineRow;
    group: DeviceSandboxGroup;
    /** The door container verbs go through. */
    manager: DeviceRow | undefined;
    ops: DeviceOps;
    readAt: number;
    canShip: boolean;
    moveTo: ReturnType<typeof useMoveTo>;
    /** The picture this account gave the sandbox, when it has one. */
    logo: string | null | undefined;
}>();

const emit = defineEmits<{ open: [part: MapPart]; refetch: [] }>();

// On a phone the screen is headed by the sandbox's name, and its facts are the ones worth knowing away from the desk: are its
// files in step, may it reach the network, when was it last backed up. A folder's path, an address on that computer's own
// localhost, a build and an id are read at the computer.
const { mobile } = useDevice();
const { sandboxes: account } = useSandbox();
const many = computed(() => machine.environments.length > 1);
const untitled = computed(() => isUntitled(group));
const busy = computed(() => ops.workingIds.value.includes(group.sandboxId));
const status = computed(() => cardStatus(group, busy.value));
const self = computed(() => ops.selfGroup(group));
const runner = computed(() => runnerLine(group.sandbox));

// THE HEAD. The name's hover keeps the least-read facts: the image, and which side of the computer looks after it.
const nameTip = computed((): Tip | undefined => {
    const sandbox = group.sandbox;
    if (sandbox === undefined) {
        return undefined;
    }
    const rows = [{ label: t(`ui.deviceDetail.image`), value: sandbox.image }];
    const keeper = keeperLine(sandbox);
    return keeper === undefined ? { title: t(`ui.deviceDetail.container`), rows } : { title: t(`ui.deviceDetail.container`), rows, note: keeper };
});
// Start or Stop on the head, the rest behind its ⋯; a sandbox this computer only keeps the files of has no power to
// change, so its ⋯ holds its file and port verbs, and Remove.
const managed = computed(() => manager !== undefined && manageable(manager.device, group));
const menuVerbs = computed((): SandboxMenuVerb[] => [...moveTo.menuVerb(group.sandbox?.slug), ...pairingVerbs(machine, ops, group)]);
const filesOnlyVerbs = computed(() => pairingVerbs(machine, ops, group));
const filesOnlyMenu = computed(() => !managed.value && (removableHere(machine, group) || filesOnlyVerbs.value.length > 0));

// WHAT WANTS A HAND. A stuck sync is one sentence over its paths, with the press that settles it at its foot; why the
// press is safe is that press's hover, not a paragraph over the list.
const owner = computed(() => folderOwner(machine, group));
const conflicts = computed(() => folderConflicts(group.folder));
// When every path says the same thing (a sandbox's deleted folders all kept by build files), the sentence already says
// it, so the rows are paths alone.
const sameNote = computed(() => new Set(conflicts.value?.rows.map((row) => row.note)).size <= 1);
const showPaths = ref(false);
const clearing = computed(() => owner.value !== undefined && clearable(owner.value.device, group));
const fixing = computed(() => owner.value !== undefined && fixable(owner.value.device, group));
const conflictTurn = (row: DeviceRow): ConflictAsk =>
    conflictAsk({
        machine: row.device.label,
        // Guarded by `fixable`, which already requires this device to have a host id, and so a card.
        card: row.device.card ?? ``,
        environment: deviceEnvironment(row.device) ?? HOST_NATIVE_ENVIRONMENT,
        localDir: group.folder?.localDir,
        conflicts: group.folder?.conflicts ?? 0,
        conflictedPaths: group.folder?.conflictedPaths ?? [],
    });
const clearBuild = (): void => {
    if (owner.value !== undefined) {
        void ops.runSync(owner.value, ops.rowKey(group), group.sandboxId, `sync-clean`);
    }
};
const fixWithAgent = (run: AgentRunChoice | undefined): void => {
    if (owner.value !== undefined) {
        startAgent(conflictTurn(owner.value).prompt, undefined, run);
    }
};

// THE FACTS. Files: the folder's path from home, and only what is news about it (the conflicts are the strip's).
const TONE = { content: `text-content`, muted: `text-muted`, subtle: `text-subtle`, warning: toneInk(`warning`) } as const;
const fileParts = computed(() => filesLine(group).filter((part) => part.key !== `conflicts`));
const folderPath = computed(() => fileParts.value.find((part) => part.key === `path` && part.mono === true));
const fileNews = computed(() => fileParts.value.filter((part) => part !== folderPath.value));
const copyNews = computed(() => stateCopyNews(group.folder));
const side = computed(() => (many.value ? owner.value : undefined));
const offersSync = computed(() => group.folder === undefined && self.value);
// On a phone a folder in step is one word, which files that are stuck make untrue: the strip over the facts says those.
const inStep = computed(() => folderPath.value !== undefined && fileNews.value.length === 0 && copyNews.value === undefined && conflicts.value === undefined);
const saysFiles = computed(() => !mobile.value || offersSync.value || inStep.value || (group.folder?.mode === `sync` && (fileNews.value.length > 0 || copyNews.value !== undefined)));

// Ports: what reached localhost on one line, and each that did not on a line of its own, saying why, with its fix.
const reached = computed((): CardPart[] => (mobile.value ? [] : (portsLine(group) ?? []).filter((part) => part.key !== `taken` && part.key !== `busy` && part.key !== `alone`)));
const missed = computed((): DevicePortRow[] =>
    mirroringOff(group.folder) ? [] : [...new Map(group.ports.filter((port) => port.state !== `mirrored` && !(mobile.value && port.state === `ignored`)).map((port) => [port.port, port])).values()],
);
const holderOf = (port: DevicePortRow): DeviceSandboxGroup | undefined => portHolder(machine.groups, port);
const portSwitch = computed(() => owner.value !== undefined && commandable(owner.value.device, group));
const flipPort = (port: DevicePortRow): void => {
    if (owner.value !== undefined) {
        void ops.runSync(owner.value, ops.rowKey(group), group.sandboxId, port.state === `ignored` ? `mirror-unignore` : `mirror-ignore`, { port: port.port });
    }
};

// Its newest backup on this computer.
const door = computed(() => backupDoorOf(machine));
const backup = computed(() => {
    const row = door.value === undefined ? undefined : backupRows(door.value, readAt).find((entry) => entry.slug === group.sandbox?.slug);
    if (row === undefined) {
        return undefined;
    }
    const said = standingWords(row.standing, readAt, door.value?.device.facts?.sandboxBackups);
    const trouble = rowTrouble(row);
    return trouble === undefined ? said : { ...said, where: troubleWords(trouble, machine.label, readAt), warn: true };
});
const resources = computed(() => (group.sandbox === undefined ? undefined : resourcesSummary(group.sandbox)));
const version = computed(() => (group.sandbox === undefined ? undefined : versionLine(group.sandbox, readAt)));
// Who it is to a terminal, where the name above is not already that.
const exactId = computed(() => group.subtitle ?? (untitled.value ? group.title : undefined));
</script>

<template>
    <section :class="PANEL" :aria-label="group.title">
        <!-- THE HEAD: its picture, its name, where it stands, and its verbs. -->
        <div class="flex min-w-0 gap-3 px-4 pt-4 pb-3" :class="mobile ? `items-center` : `items-start`">
            <span class="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-content/5">
                <SandboxLogo :image="logo" :name="untitled ? undefined : group.title" :size="logo ? 40 : 20" />
            </span>
            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                <h3 v-if="!mobile" class="truncate text-base font-medium" :class="group.sandbox === undefined || untitled ? `text-muted` : `text-content`" v-tooltip.top="nameTip">
                    {{ untitled ? t(`ui.deviceDetail.unnamed`) : group.title }}
                </h3>
                <p class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-xs">
                    <StandsAs :tone="status.variant" :word="status.label" :busy="busy" :capital="mobile" v-tooltip.top="status.hint" />
                    <span v-if="group.sandbox?.tunnelRunning === false" class="text-warning">{{ t(`ui.deviceDetail.tunnelOff`) }}</span>
                    <span v-if="runner" class="text-muted" v-tooltip.top="runner.hint">{{ runner.text }}</span>
                    <span v-if="self" class="text-info" v-tooltip.top="t(`sandbox.words.youreHere`)">{{ t(`sandbox.devicePage.thisSandbox`) }}</span>
                    <!-- Why it is titled by a folder rather than a name: its sandbox is gone, or another account's. -->
                    <span
                        v-else-if="notOnAccount(group, account)"
                        class="text-subtle"
                        v-tooltip.top="{ title: t(`sandbox.devicePage.notOnAccountTitle`), note: t(`sandbox.devicePage.notOnAccountTip`) }"
                        >{{ t(`sandbox.devicePage.notOnAccount`) }}</span
                    >
                </p>
            </div>
            <SandboxVerbs
                v-if="managed && manager"
                :name="group.title"
                :running="group.sandbox?.running === true"
                :disabled="ops.working.value"
                :logs-open="ops.logShown(group)"
                :rollback-choices="rollbackChoices(manager.device.facts, group.sandbox)"
                :sleeps="deviceSupports(manager.device.facts, DEVICE_FEATURE_SLEEP) && !self"
                :extra="menuVerbs"
                @act="(verb) => ops.act(group, verb)"
                @rollback-to="(choice) => ops.act(group, `rollback`, choice)"
            />
            <SandboxVerbs
                v-else-if="filesOnlyMenu"
                :name="group.title"
                :compact="true"
                :container="false"
                :running="false"
                :disabled="ops.working.value"
                :extra="filesOnlyVerbs"
                :removable="removableHere(machine, group)"
                @act="(verb) => ops.act(group, verb)"
            />
        </div>

        <!-- WHAT WANTS A HAND, each a strip of one sentence and its press. -->
        <div v-if="group.sandbox?.parked || conflicts" class="flex min-w-0 flex-col gap-2 px-4 pb-3">
            <p v-if="group.sandbox?.parked" :class="strip(`warning`, `flex items-center gap-2 text-xs text-content`)" role="alert">
                <Icon name="exclamation-triangle" class="shrink-0 text-warning" aria-hidden="true" />{{ t(`ui.deviceDetail.interruptedUpdateHint`) }}
            </p>
            <div v-if="conflicts" :class="strip(`warning`, `flex min-w-0 flex-col gap-1.5`)" role="alert">
                <p class="flex min-w-0 items-center gap-2 text-xs text-content">
                    <Icon name="exclamation-triangle" class="shrink-0 text-warning" aria-hidden="true" />{{ conflicts.lead }}
                </p>
                <!-- Every path the machine listed (the kit caps them), each on one line; the ones it could not list, counted. -->
                <ul v-if="conflicts.rows.length > 0 && (!mobile || showPaths)" class="flex min-w-0 flex-col gap-0.5 pl-5">
                    <li v-for="row in conflicts.rows" :key="row.path" class="flex min-w-0 flex-wrap items-baseline gap-x-2">
                        <span class="max-w-full min-w-0 truncate font-mono text-2xs text-content" :title="row.path">{{ row.path }}</span>
                        <span v-if="!sameNote && row.note !== ``" class="text-2xs text-subtle">{{ row.note }}</span>
                    </li>
                    <li v-if="conflicts.more > 0" class="text-2xs text-subtle">{{ t(`ui.deviceDetail.more`, { more: conflicts.more }) }}</li>
                </ul>
                <p v-if="conflicts.note && (!mobile || showPaths)" class="pl-5 text-2xs text-subtle">{{ conflicts.note }}</p>
                <div v-if="clearing || fixing || (mobile && conflicts.rows.length > 0)" class="flex flex-wrap items-center gap-1.5 pt-0.5 pl-5">
                    <Button
                        v-if="clearing"
                        size="small"
                        tier="boring"
                        :label="t(`sandbox.devicePage.clearBuildOutput`)"
                        :loading="ops.syncRunning(ops.rowKey(group), `sync-clean`)"
                        :disabled="ops.working.value"
                        v-tooltip.top="{ title: t(`sandbox.devicePage.unblockDeletions`), note: t(`sandbox.devicePage.syncedFilesUntouched`) }"
                        @click="clearBuild"
                    >
                        <template #icon><Icon name="eraser" /></template>
                    </Button>
                    <StartAgentButton
                        v-if="fixing && owner"
                        :job="FIX_JOB"
                        :label="t(`sandbox.devicePage.fixAgent`)"
                        :disabled="ops.working.value"
                        :hint="conflictTurn(owner).hint"
                        @run="fixWithAgent"
                    />
                    <Button
                        v-if="mobile && conflicts.rows.length > 0"
                        size="small"
                        tier="quiet"
                        :label="t(`sandbox.mobileComputer.files`, { count: conflicts.rows.length + conflicts.more }, conflicts.rows.length + conflicts.more)"
                        :aria-expanded="showPaths"
                        @click="showPaths = !showPaths"
                    >
                        <template #icon><Icon :name="showPaths ? `chevron-up` : `chevron-down`" /></template>
                    </Button>
                </div>
            </div>
        </div>

        <!-- THE FACTS, one label and one value a line. -->
        <div :class="BAND">
            <div v-if="saysFiles" :class="FACT_ROW">
                <span :class="FACT_LABEL">{{ t(`ui.deviceDetail.files`) }}</span>
                <span v-if="offersSync" class="min-w-0 flex-1"><SandboxSyncToggles :machine="machine" :group="group" :ops="ops" /></span>
                <span v-else :class="FACT_VALUE">
                    <!-- Which side of a many-sided computer holds the folder, as its mark ahead of the path. -->
                    <span v-if="side && !mobile" class="inline-flex shrink-0 items-center" v-tooltip.top="environmentTitle(side)">
                        <BrandMark :size="12" :name="environmentTitle(side)" :icon="osMark(side.device).icon" :tint="osMark(side.device).tint" :plain="true" />
                    </span>
                    <span v-if="mobile && inStep" class="text-content">{{ t(`sandbox.mobileComputer.synced`) }}</span>
                    <span v-else-if="folderPath && !mobile" class="inline-flex max-w-full min-w-0 items-center gap-1">
                        <span class="min-w-0 truncate font-mono text-2xs text-content" :title="folderPath.text">{{ homeShort(folderPath.text) }}</span>
                        <CopyButton :text="folderPath.text" v-tooltip.top="t(`ui.deviceDetail.copyPath`)" />
                    </span>
                    <span v-for="part in fileNews" :key="part.key" class="inline-block" :class="[TONE[part.tone], mobile ? `first-letter:uppercase` : ``]" v-tooltip.top="part.hint">{{ part.text }}</span>
                    <span v-if="copyNews" class="text-warning" v-tooltip.top="copyNews.why">{{ copyNews.text }}</span>
                </span>
            </div>

            <div v-if="reached.length > 0 || missed.length > 0" :class="FACT_ROW">
                <span :class="FACT_LABEL">{{ t(`ui.deviceDetail.ports`) }}</span>
                <div class="flex min-w-0 flex-1 flex-col gap-1">
                    <span v-if="reached.length > 0" class="flex min-w-0 flex-wrap items-baseline gap-x-3 text-xs">
                        <span v-for="part in reached" :key="part.key" :class="[TONE[part.tone], part.mono ? `font-mono text-2xs` : ``]" v-tooltip.top="part.hint">{{
                            part.text
                        }}</span>
                    </span>
                    <span v-for="port in missed" :key="port.port" class="flex min-w-0 flex-wrap items-center gap-x-2 text-xs">
                        <span class="font-mono text-2xs" :class="port.state === `ignored` ? `text-subtle` : `text-warning`" v-tooltip.top="port.command">{{ port.port }}</span>
                        <span class="min-w-0 text-muted">{{ portNote(port, holderOf(port)) }}</span>
                        <!-- Opens the holder, where its Stop is. -->
                        <Button
                            v-if="holderOf(port)"
                            size="small"
                            tier="quiet"
                            :label="t(`ui.deviceDetail.show`)"
                            @click="emit(`open`, { kind: `sandbox`, id: holderOf(port)!.sandboxId })"
                        />
                        <Button
                            v-if="portSwitch"
                            class="ml-auto"
                            size="small"
                            tier="quiet"
                            :label="port.state === `ignored` ? t(`sandbox.devicePage.mirrorPortAgain`) : t(`sandbox.devicePage.dontMirrorPort`)"
                            :loading="ops.syncRunning(ops.rowKey(group), `mirror-ignore`, port.port)"
                            :disabled="ops.working.value"
                            v-tooltip.top="
                                port.state === `ignored`
                                    ? { title: t(`sandbox.devicePage.backOnLocalhost`), note: t(`sandbox.devicePage.ifPortFree`) }
                                    : { title: t(`sandbox.words.offLocalhost`), note: t(`sandbox.devicePage.otherPortsStayMirrored`) }
                            "
                            @click="flipPort(port)"
                        />
                    </span>
                </div>
            </div>

            <FenceFact :machine="machine" :group="group" :editable="canShip" :row-class="FACT_ROW" :label-class="FACT_LABEL" />

            <div v-if="backup" :class="FACT_ROW">
                <span :class="FACT_LABEL">{{ t(`sandbox.machineMap.backup`) }}</span>
                <!-- What is wrong with it, or where it went, is the hover's: a backup folder's path is a second line nobody reads to know it is safe. -->
                <span :class="FACT_VALUE">
                    <span :class="backup.warn ? toneInk(`warning`) : `text-content`" v-tooltip.top="backup.where">{{ backup.when }}</span>
                </span>
            </div>
            <div v-if="resources && !mobile" :class="FACT_ROW">
                <span :class="FACT_LABEL">{{ t(`sandbox.machineMap.resources`) }}</span>
                <span :class="FACT_VALUE" class="text-content">{{ resources }}</span>
            </div>
            <div v-if="version && !mobile" :class="FACT_ROW">
                <span :class="FACT_LABEL">{{ t(`sandbox.machineMap.version`) }}</span>
                <span :class="FACT_VALUE" class="font-mono text-2xs text-content">{{ version }}</span>
            </div>
            <div v-if="exactId && !mobile" :class="FACT_ROW">
                <span :class="FACT_LABEL">{{ t(`sandbox.machineMap.id`) }}</span>
                <span :class="FACT_VALUE">
                    <span class="min-w-0 truncate font-mono text-2xs text-content">{{ exactId }}</span>
                    <CopyButton :text="exactId" v-tooltip.top="t(`ui.deviceDetail.copyId`)" />
                </span>
            </div>
        </div>

        <!-- WHAT A PRESS ON IT IS DOING: its run, its log, its answer. Gone while there is none. -->
        <div :class="BAND">
            <MoveToRow :move-to="moveTo" :slug="group.sandbox?.slug" />
            <DeviceUpdateProgress
                v-if="ops.stagedRun(group)"
                :run="ops.stagedRun(group)!"
                :name="group.title"
                :machine="machine.label"
                :self="self"
                :outcome="ops.outcome.value?.key === ops.rowKey(group) ? ops.outcome.value.message : undefined"
                @dismiss="ops.dismissStaged(group)"
            />
            <DeviceVerbLog
                v-else-if="(ops.verbRunning(group) && ops.batchProgress.value === undefined) || ops.logShown(group)"
                :lines="ops.lines(group)"
                :running="ops.verbRunning(group)"
                :started-at="verbStartedAt(machine.key, group)"
            />
            <DeviceOpFailure
                v-if="ops.failure.value?.key === ops.rowKey(group)"
                :of="ops.failure.value.notice"
                :command="ops.failure.value.command"
                :machine="machine.label"
            />
            <DeviceOpOutcome v-else-if="ops.outcome.value?.key === ops.rowKey(group) && !ops.stagedRun(group)" v-bind="ops.outcome.value" />
        </div>
    </section>
</template>
