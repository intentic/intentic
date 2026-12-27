<!-- ONE COMPUTER ON A PHONE (2026-12-27), in the order somebody away from it asks: what it wants, let me in, and what runs on
     it. The desktop's picture of the computer (map/MachineMap.vue) was drawn here at a third of its width: its systems, its
     shells, every sandbox's share of its memory, its switches and its meters, some thirty facts before the one that
     mattered. All of that is one press further, under About. A sandbox is a name and a dot; what is wrong with one is said
     once, in the list above. -->
<script setup lang="ts">
import {
    BottomSheet,
    cardStatus,
    countBadgePlate,
    countBadgeText,
    type DeviceSandboxGroup,
    groupNeedsAttention,
    Icon,
    isUntitled,
    Row,
    RowGroup,
    RowNote,
    SandboxLogo,
} from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { type RouteLocationRaw, RouterLink } from "vue-router";
import { screenRoute } from "../../../../models/sandbox/devices/deviceLinks";
import { type MachineRow, machineVerdict } from "../../../../models/sandbox/devices/deviceRows";
import type { Errand, MapLayout, MapPart } from "../map/machineMap";
import type { MapPort } from "../map/useMachinePorts";
import { firstFew, phoneErrands, phoneSandboxes } from "./phoneLines";
import StateMark from "../StateMark.vue";
import TerminalSide from "./TerminalSide.vue";
import { type ComputerDoor, screenSide, useComputerDoors } from "./useComputerDoors";

const t = useT();

const { machine, errands, layout, ports, busy, logoOf, partRoute, updatable, readAt } = defineProps<{
    machine: MachineRow;
    errands: readonly Errand[];
    layout: MapLayout;
    ports: readonly MapPort[];
    /** The sandboxes something is being done to now. */
    busy: readonly string[];
    logoOf: (group: DeviceSandboxGroup) => string | null | undefined;
    partRoute: (part: MapPart) => RouteLocationRaw;
    /** A newer agent waits for this computer, which About offers. */
    updatable: boolean;
    /** When this reading landed; the computer is judged as of then, as the board judges it. */
    readAt: number;
}>();

const away = computed(() => machineVerdict(machine, readAt).status === `offline`);

// WHAT IT WANTS. Three, then the rest on asking, as the desktop's strip has it.
const ERRANDS_SHOWN = 3;
const wanted = computed(() => phoneErrands(errands, machine, readAt, away.value));
const allErrands = ref(false);
const folded = computed(() => firstFew(wanted.value, ERRANDS_SHOWN));
const listedErrands = computed(() => (allErrands.value ? wanted.value : folded.value));

// LET ME IN. The screen and the ears and eyes are places; a terminal asks which one, in a sheet.
const doors = useComputerDoors(
    () => machine,
    () => ports,
);
const terminals = ref(false);
const shells = computed(() => machine.environments.filter((side) => side.device.hostId !== undefined));
const placeOf = (door: ComputerDoor): RouteLocationRaw | undefined => {
    switch (door.kind) {
        case `screen`: {
            const connection = screenSide(machine)?.device.hostId;
            return connection === undefined ? undefined : screenRoute(machine.key, connection);
        }
        case `terminal`:
            return undefined;
        default:
            return partRoute({ kind: door.kind });
    }
};
const DOOR = `ui-card ui-card-press relative flex min-w-0 flex-col items-center gap-2 rounded-xl px-1 py-3.5`;

// WHAT RUNS ON IT.
const sandboxes = computed(() => phoneSandboxes(layout));
const allSandboxes = ref(false);
const own = computed(() => new Set(layout.here.filter((tile) => tile.self).map((tile) => tile.group.sandboxId)));
const rows = computed(() =>
    (allSandboxes.value ? [...sandboxes.value.shown, ...sandboxes.value.more] : sandboxes.value.shown).map((group) => {
        const working = busy.includes(group.sandboxId);
        const status = cardStatus(group, working);
        return {
            group,
            working,
            name: isUntitled(group) ? t(`ui.deviceDetail.unnamed`) : group.title,
            self: own.value.has(group.sandboxId),
            tone: groupNeedsAttention(group) ? (`warning` as const) : status.variant,
            // Running is what a sandbox is for: only another state is worth a word.
            word: status.variant === `success` ? undefined : status.label,
            dim: group.sandbox?.running !== true,
        };
    }),
);
</script>

<template>
    <div class="flex min-w-0 flex-col gap-6">
        <RowGroup v-if="wanted.length > 0">
            <RouterLink v-for="errand in listedErrands" :key="errand.key" :to="partRoute(errand.part)" class="block" data-errand>
                <!-- The sandbox it is about; the computer's own errand is about the computer, which heads the screen. -->
                <Row
                    interactive
                    chevron
                    :icon="errand.tone === `info` ? `info-circle` : `exclamation-triangle`"
                    :tone="errand.tone"
                    :title="errand.text"
                    :description="errand.side === undefined ? errand.who : undefined"
                />
            </RouterLink>
            <RowNote
                v-if="folded.length < wanted.length"
                variant="action"
                :icon="allErrands ? `chevron-up` : `chevron-down`"
                :label="allErrands ? t(`sandbox.machineMap.fewerErrands`) : t(`sandbox.machineMap.moreErrands`, { count: wanted.length - ERRANDS_SHOWN }, wanted.length - ERRANDS_SHOWN)"
                @click="allErrands = !allErrands"
            />
        </RowGroup>

        <div v-if="doors.length > 0" class="grid auto-cols-fr grid-flow-col gap-2" data-computer-doors>
            <component
                :is="placeOf(door) === undefined ? `button` : RouterLink"
                v-for="door in doors"
                :key="door.kind"
                :type="placeOf(door) === undefined ? `button` : undefined"
                :to="placeOf(door)"
                :class="DOOR"
                :aria-label="door.count ? `${door.label} · ${door.count.label}` : door.label"
                v-on="placeOf(door) === undefined ? { click: () => (terminals = true) } : {}"
            >
                <span class="relative">
                    <Icon :name="door.icon" class="text-xl text-content" aria-hidden="true" />
                    <span
                        v-if="door.count"
                        class="absolute -right-4 -top-1.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-3xs font-semibold tabular-nums"
                        :class="countBadgePlate(door.count.tone)"
                        aria-hidden="true"
                        >{{ countBadgeText(door.count.value) }}</span
                    >
                </span>
                <span class="max-w-full truncate text-xs text-content">{{ door.label }}</span>
            </component>
        </div>

        <RowGroup v-if="rows.length > 0" :label="t(`ui.devicePage.sandboxes`)">
            <RouterLink
                v-for="row in rows"
                :key="row.group.sandboxId"
                :to="partRoute({ kind: `sandbox`, id: row.group.sandboxId })"
                class="block"
                data-map-tile
            >
                <Row interactive chevron lead="face">
                    <template #lead="{ mark }">
                        <StateMark :tone="row.tone">
                            <span class="flex items-center justify-center overflow-hidden rounded-lg bg-content/5" :style="{ width: `${mark}px`, height: `${mark}px` }">
                                <SandboxLogo :image="logoOf(row.group)" :name="row.name" :size="logoOf(row.group) ? mark : 18" />
                            </span>
                        </StateMark>
                    </template>
                    <template #title><span class="block truncate" :class="row.dim ? `text-muted` : ``">{{ row.name }}</span></template>
                    <template v-if="row.working || row.word || row.self" #meta>
                        <Icon v-if="row.working" name="spinner" spin class="text-info" aria-hidden="true" />
                        <span v-if="row.word" class="first-letter:uppercase">{{ row.word }}</span>
                        <span v-else-if="row.self" class="text-info">{{ t(`sandbox.placement.here`) }}</span>
                    </template>
                </Row>
            </RouterLink>
            <RowNote
                v-if="sandboxes.more.length > 0"
                variant="action"
                :icon="allSandboxes ? `chevron-up` : `chevron-down`"
                :label="allSandboxes ? t(`sandbox.machineMap.fewerErrands`) : t(`sandbox.machineMap.moreErrands`, { count: sandboxes.more.length }, sandboxes.more.length)"
                @click="allSandboxes = !allSandboxes"
            />
        </RowGroup>

        <RowGroup>
            <RouterLink :to="partRoute({ kind: `about` })" class="block" data-about>
                <Row interactive chevron icon="info-circle" :title="t(`sandbox.mobileComputer.about`)">
                    <template v-if="updatable" #meta>{{ t(`sandbox.mobileComputer.updateReady`) }}</template>
                </Row>
            </RouterLink>
        </RowGroup>

        <BottomSheet v-model="terminals" :header="t(`sandbox.deviceRemote.terminal`)">
            <!-- The sheet holds its rows half as far in as its header's own words. -->
            <RowGroup class="px-2">
                <TerminalSide v-for="side in shells" :key="side.device.key" :row="side" :machine-key="machine.key" :machine-name="machine.label" />
            </RowGroup>
        </BottomSheet>
    </div>
</template>
