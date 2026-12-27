<!-- WHAT A COMPUTER IS AND HOW IT IS SET UP, on a phone's screen of its own: its systems, its hardware and how full it is, what
     its card lets this sandbox use, and the upkeep that is a desk's work most days (its synced files and ports, backups,
     runners). Everything here is a name and a value; each press goes to the part that holds the rest. -->
<script setup lang="ts">
import {
    BrandMark,
    Button,
    countBadgePlate,
    countBadgeText,
    DeviceAgentNotes,
    distroMark,
    Icon,
    Row,
    RowGroup,
    toneInk,
    ui,
} from "@intentic/ui";
import { formatBinaryBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { type RouteLocationRaw, RouterLink } from "vue-router";
import { osMark } from "../../../../models/sandbox/devices/deviceFacts";
import { type DeviceRow, deviceState, deviceTone, type MachineRow, type SwitchMenu } from "../../../../models/sandbox/devices/deviceRows";
import type { Capacity, Room } from "../../../../models/sandbox/devices/placement/devicePlacement";
import type { MachineAgent } from "../deviceAgent";
import { environmentTitle, type WslDistroRow } from "../machineEnvironments";
import type { MapPart } from "../map/machineMap";
import type { MapPort } from "../map/useMachinePorts";
import type { DeviceOps } from "../runners/deviceOps";
import SyncSwitchMenu from "../sync/SyncSwitchMenu.vue";
import StateMark from "../StateMark.vue";

const t = useT();

const { machine, hardware, room, ports, distros, menus, ops, agent, updatable, backups, partRoute, readAt } = defineProps<{
    machine: MachineRow;
    /** Its processor, its graphics, its memory and the agent it runs, in one line. */
    hardware: string;
    room: Room;
    ports: readonly MapPort[];
    /** Distros on it this sandbox has no way into yet. */
    distros: readonly WslDistroRow[];
    menus: readonly SwitchMenu[];
    ops: DeviceOps;
    agent: MachineAgent;
    /** Its one Update is worth pressing. */
    updatable: boolean;
    backups: boolean;
    partRoute: (part: MapPart) => RouteLocationRaw;
    readAt: number;
}>();

const emit = defineEmits<{ update: [] }>();

const sides = computed(() =>
    machine.environments.map((side: DeviceRow) => {
        const tone = deviceTone(side.device, readAt);
        return {
            side,
            tone,
            mark: osMark(side.device),
            title: environmentTitle(side),
            working: ops.agentOp(side) !== undefined,
            word: tone === `success` ? undefined : deviceState(side.device, readAt),
        };
    }),
);
const used = (capacity: Capacity): string => t(`sandbox.placement.usedOf`, { used: formatBinaryBytes(capacity.usedBytes), total: formatBinaryBytes(capacity.totalBytes) });
// Nearly full is the one reading worth its own ink, as the desktop's meters have it.
const full = (capacity: Capacity): boolean => capacity.totalBytes > 0 && capacity.usedBytes / capacity.totalBytes >= 0.9;
const rooms = computed(() =>
    [
        { key: `memory`, label: t(`sandbox.placement.memoryLabel`), capacity: room.memory },
        { key: `disk`, label: t(`sandbox.placement.diskLabel`), capacity: room.disk },
    ].flatMap(({ capacity, ...row }) => (capacity === undefined ? [] : [{ ...row, value: used(capacity), full: full(capacity) }])),
);
// Remote access keeps its readiness and its open shells here; sound and cameras only while they are off, since the
// computer's own screen opens the ones that are on.
const lent = computed(() => ports.filter((port) => port.kind === `remote` || (!port.lit && port.count === undefined)));
</script>

<template>
    <div class="flex min-w-0 flex-col gap-6">
        <div v-if="updatable" class="flex flex-col gap-3">
            <DeviceAgentNotes :notes="agent.notes" />
            <Button
                class="w-full"
                size="small"
                tier="accent"
                :label="agent.action.label"
                :disabled="ops.working.value || (agent.door !== undefined && ops.agentOp(agent.door) !== undefined)"
                @click="emit(`update`)"
            />
        </div>

        <RowGroup>
            <RouterLink v-for="row in sides" :key="row.side.device.key" :to="partRoute({ kind: `side`, key: row.side.device.key })" class="block" data-side-row>
                <Row interactive chevron lead="face">
                    <template #lead="{ mark }">
                        <StateMark :tone="row.tone"><BrandMark :size="mark" :name="row.title" :icon="row.mark.icon" :tint="row.mark.tint" :idle="row.tone === `neutral`" /></StateMark>
                    </template>
                    <template #title><span class="block truncate">{{ row.title }}</span></template>
                    <template v-if="row.working || row.word" #meta>
                        <Icon v-if="row.working" name="spinner" spin class="text-info" aria-hidden="true" />
                        <span v-else class="first-letter:uppercase">{{ row.word }}</span>
                    </template>
                </Row>
            </RouterLink>
            <Row v-for="distro in distros" :key="distro.name" lead="face">
                <template #lead="{ mark }"><BrandMark :size="mark" :name="distro.name" :icon="distroMark(distro.name).icon" idle /></template>
                <template #title><span class="block truncate text-muted">{{ distro.name }}</span></template>
                <template #control><RouterLink :to="distro.connect" :class="ui.textButton({ size: `sm` })">{{ t(`sandbox.devicePage.connect`) }}</RouterLink></template>
            </Row>
        </RowGroup>

        <RowGroup v-if="hardware !== `` || rooms.length > 0">
            <Row v-if="hardware !== ``" :title="t(`sandbox.mobileComputer.hardware`)" :description="hardware" />
            <Row v-for="row in rooms" :key="row.key" :title="row.label">
                <template #meta><span class="text-xs" :class="row.full ? toneInk(`warning`) : `text-muted`">{{ row.value }}</span></template>
            </Row>
        </RowGroup>

        <RowGroup>
            <RouterLink v-for="port in lent" :key="port.kind" :to="partRoute({ kind: port.kind })" class="block">
                <Row interactive chevron :icon="port.icon" :title="port.label">
                    <template v-if="port.count || !port.lit" #meta>
                        <span
                            v-if="port.count"
                            class="inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-full px-1.5 text-3xs font-semibold tabular-nums"
                            :class="countBadgePlate(port.count.tone)"
                            role="img"
                            :aria-label="port.count.label"
                            >{{ countBadgeText(port.count.value) }}</span
                        >
                        <span v-else class="first-letter:uppercase">{{ t(`sandbox.deviceRows.offShort`) }}</span>
                    </template>
                </Row>
            </RouterLink>
            <Row v-for="menu in menus" :key="menu.kind" :icon="menu.icon" :title="menu.label">
                <template #control><SyncSwitchMenu :menu="menu" :ops="ops" bare /></template>
            </Row>
            <RouterLink v-if="backups" :to="partRoute({ kind: `backups` })" class="block">
                <Row interactive chevron icon="history" :title="t(`sandbox.deviceBackups.heading`)" />
            </RouterLink>
            <RouterLink :to="partRoute({ kind: `runners` })" class="block">
                <Row interactive chevron icon="robot" :title="t(`sandbox.machineMap.runnersPart`)" />
            </RouterLink>
        </RowGroup>
    </div>
</template>
