<!-- THE COMPUTER, DRAWN ONCE (machineMap.ts says why). One frame is the computer: its sides as regions, a distro inside the
     Windows side that hosts it; under them the engine every side shares, holding each container as a plate as wide as
     what it may take, runners in a row of their own, and the folders it keeps for sandboxes running elsewhere; at its foot
     its room, the memory bar cut per sandbox so a plate and its slice light together. On its right edge, its ports: what
     it lends this sandbox (screen and terminals, sound, cameras), lit or dim as its card allows. Everything on it is a
     press that opens that part in the inspector beside it.
     A phone has no hover to name a glyph and no width for an edge: the ports lie over the frame there, each with its word. -->
<script setup lang="ts">
import { isWslDevice } from "@intentic/sandbox-contract/schemas/devices";
import {
    BrandMark,
    Button,
    countBadgePlate,
    countBadgeText,
    distroMark,
    type DeviceSandboxGroup,
    Icon,
    isUntitled,
    type Tip,
    toneInk,
    ui,
    useDevice,
} from "@intentic/ui";
import { formatBinaryBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { RouterLink } from "vue-router";
import type { DeviceRow, MachineRow } from "../../../../models/sandbox/devices/deviceRows";
import type { Capacity, Room } from "../../../../models/sandbox/devices/placement/devicePlacement";
import type { WslDistroRow } from "../machineEnvironments";
import { type Errand, type MapLayout, type MapPart, memorySlices, samePart } from "./machineMap";
import MapSide from "./MapSide.vue";
import MapTile from "./MapTile.vue";
import type { MapPort } from "./useMachinePorts";

const t = useT();
const { mobile } = useDevice();

const {
    machine,
    readAt,
    layout,
    room,
    part,
    ports,
    errands,
    versionOf,
    sideWorking,
    distros,
    logoOf,
    busy,
    picking,
    picked,
    unpickable,
    backups,
} = defineProps<{
    machine: MachineRow;
    readAt: number;
    layout: MapLayout;
    room: Room;
    part: MapPart | undefined;
    ports: readonly MapPort[];
    errands: readonly Errand[];
    versionOf: (side: DeviceRow) => string | undefined;
    /** Whether a side's agent is mid-update or mid-restart. */
    sideWorking: (side: DeviceRow) => boolean;
    distros: readonly WslDistroRow[];
    logoOf: (group: DeviceSandboxGroup) => string | null | undefined;
    busy: readonly string[];
    /** Sandboxes are being picked for a batch. */
    picking: boolean;
    picked: ReadonlySet<string>;
    /** Why a batch cannot take a sandbox; undefined where it can. */
    unpickable: (group: DeviceSandboxGroup) => Tip | undefined;
    /** Whether this computer backs its sandboxes up, so Backups is a part to open. */
    backups: boolean;
}>();

const emit = defineEmits<{ open: [part: MapPart]; pick: [group: DeviceSandboxGroup] }>();

// THE SIDES AS THEY NEST. A distro lives inside Windows, so it is drawn inside the Windows side; a computer whose Windows
// side this sandbox holds no door into draws its distros side by side.
const host = computed(() => machine.environments.find((side) => !isWslDevice(side.device)));
const inner = computed(() => (host.value === undefined ? [] : machine.environments.filter((side) => isWslDevice(side.device))));
const outer = computed(() => machine.environments.filter((side) => side === host.value || !inner.value.includes(side)));

// The worst of what a side asks for in its own part, as the mark on its name (remote access has its port's count).
const errandOf = (side: DeviceRow): Errand[`tone`] | undefined => {
    const mine = new Set(errands.filter((errand) => samePart(errand.part, { kind: `side`, key: side.device.key })).map((errand) => errand.tone));
    return ([`danger`, `warning`, `info`] as const).find((tone) => mine.has(tone));
};
const sideOpen = (side: DeviceRow): boolean => samePart(part, { kind: `side`, key: side.device.key });

// A plate and its slice of the memory bar answer the pointer together.
const lit = ref<string>();
const slices = computed(() => memorySlices(layout, room.memory?.totalBytes));
const press = (group: DeviceSandboxGroup, event: MouseEvent): void => {
    if (picking || event.shiftKey || event.metaKey || event.ctrlKey) {
        if (unpickable(group) === undefined) {
            emit(`pick`, group);
        }
        return;
    }
    emit(`open`, { kind: `sandbox`, id: group.sandboxId });
};
const tileOpen = (group: DeviceSandboxGroup): boolean => !picking && samePart(part, { kind: `sandbox`, id: group.sandboxId });

// Arrow keys walk the plates, as a row of buttons in a picture should.
const walk = (event: KeyboardEvent): void => {
    if (event.key !== `ArrowRight` && event.key !== `ArrowLeft`) {
        return;
    }
    const plates = [...(event.currentTarget instanceof HTMLElement ? event.currentTarget.querySelectorAll<HTMLElement>(`[data-map-tile]`) : [])];
    const at = document.activeElement instanceof HTMLElement ? plates.indexOf(document.activeElement) : -1;
    const next = plates[at + (event.key === `ArrowRight` ? 1 : -1)];
    if (at >= 0 && next !== undefined) {
        event.preventDefault();
        next.focus();
    }
};

const showIdle = ref(false);
const kept = computed(() => (showIdle.value ? [...layout.elsewhere, ...layout.idle] : layout.elsewhere));
const keptName = (group: DeviceSandboxGroup): string => (isUntitled(group) ? t(`ui.deviceDetail.unnamed`) : group.title);

const counted = computed(() => {
    const people = layout.here.length;
    const runners = layout.runners.length;
    return [
        t(`sandbox.machineMap.sandboxes`, { count: people }, people),
        ...(runners === 0 ? [] : [t(`sandbox.machineMap.runners`, { count: runners }, runners)]),
    ].join(` · `);
});

const used = (capacity: Capacity): string => t(`sandbox.placement.usedOf`, { used: formatBinaryBytes(capacity.usedBytes), total: formatBinaryBytes(capacity.totalBytes) });
const share = (capacity: Capacity): number => (capacity.totalBytes <= 0 ? 0 : Math.min(1, capacity.usedBytes / capacity.totalBytes));
const width = (value: number) => ({ width: `${(value * 100).toFixed(2)}%` });
// Nearly full is the one state of a bar worth its own ink, as the placement board's meter has it.
const full = (capacity: Capacity): boolean => share(capacity) >= 0.9;

const wholeOpen = (kind: `remote` | `sound` | `camera` | `backups` | `runners`): boolean => part?.kind === kind;
</script>

<template>
    <!-- The ports stand out of the frame's right edge, so the frame leaves them their width. -->
    <div class="relative min-w-0" :class="mobile ? `flex flex-col gap-3` : `pr-9`">
        <!-- ITS PORTS, on a phone: what somebody away from the computer opens it for, so before what it is made of. -->
        <div v-if="mobile && ports.length > 0" class="grid auto-cols-fr grid-flow-col gap-2" data-map-ports>
            <button
                v-for="port in ports"
                :key="port.kind"
                type="button"
                class="ui-card ui-card-press flex min-w-0 flex-col items-center gap-1.5 rounded-xl px-1.5 py-3"
                :aria-label="port.count ? `${port.label} · ${port.count.label}` : port.label"
                @click="emit(`open`, { kind: port.kind })"
            >
                <span class="relative">
                    <Icon :name="port.icon" class="text-lg" :class="port.lit ? `text-content` : `text-subtle opacity-50`" aria-hidden="true" />
                    <span
                        v-if="port.count"
                        class="absolute -right-4 -top-1.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-3xs font-semibold tabular-nums"
                        :class="countBadgePlate(port.count.tone)"
                        aria-hidden="true"
                        >{{ countBadgeText(port.count.value) }}</span
                    >
                </span>
                <span class="max-w-full truncate text-2xs" :class="port.lit ? `text-content` : `text-subtle`">{{ port.label }}</span>
            </button>
        </div>

        <div class="ui-card @container flex min-w-0 flex-col gap-3">
            <!-- THE SIDES. -->
            <div class="flex min-w-0 flex-wrap gap-2">
                <MapSide
                    v-for="side in outer"
                    :key="side.device.key"
                    class="min-w-56 flex-1"
                    :side="side"
                    :read-at="readAt"
                    :version="versionOf(side)"
                    :errand="errandOf(side)"
                    :open="sideOpen(side)"
                    :working="sideWorking(side)"
                    @press="emit(`open`, { kind: `side`, key: side.device.key })"
                >
                    <div v-if="side === host && (inner.length > 0 || distros.length > 0)" class="flex min-w-0 flex-wrap gap-2">
                        <MapSide
                            v-for="distro in inner"
                            :key="distro.device.key"
                            class="min-w-48 flex-1"
                            :side="distro"
                            :read-at="readAt"
                            :version="versionOf(distro)"
                            :errand="errandOf(distro)"
                            :open="sideOpen(distro)"
                            :working="sideWorking(distro)"
                            @press="emit(`open`, { kind: `side`, key: distro.device.key })"
                        />
                        <!-- A distro this sandbox holds no door into: there, dim, with its way in. -->
                        <div
                            v-for="distro in distros"
                            :key="distro.name"
                            class="flex min-w-40 flex-1 items-center gap-2 rounded-xl border border-dashed border-line-subtle px-3 py-2"
                        >
                            <BrandMark :size="16" :name="distro.name" :icon="distroMark(distro.name).icon" :plain="true" :idle="true" />
                            <span class="min-w-0 flex-1 truncate font-mono text-2xs text-muted">{{ distro.name }}</span>
                            <RouterLink :to="distro.connect" :class="ui.textButton({ size: `xs` })">{{ t(`sandbox.devicePage.connect`) }}</RouterLink>
                        </div>
                    </div>
                </MapSide>
            </div>

            <!-- THE ENGINE every side shares, and the containers in it. -->
            <div class="flex min-w-0 flex-col gap-2">
                <div class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                    <span class="text-xs font-medium text-content">{{ mobile ? counted : t(`ui.devicePage.sandboxes`) }}</span>
                    <span v-if="!mobile" class="text-2xs text-subtle">{{ counted }}</span>
                    <span class="flex-1" />
                    <div class="flex flex-wrap items-center justify-end gap-1">
                        <slot name="engine" />
                        <!-- Rows under the picture on a phone (DevicePage.vue). -->
                        <Button
                            v-if="backups && !mobile"
                            size="small"
                            tier="quiet"
                            :label="t(`sandbox.deviceBackups.heading`)"
                            :aria-pressed="wholeOpen(`backups`)"
                            :class="wholeOpen(`backups`) ? `text-content` : undefined"
                            @click="emit(`open`, { kind: `backups` })"
                        >
                            <template #icon><Icon name="history" /></template>
                        </Button>
                        <Button
                            v-if="!mobile"
                            size="small"
                            tier="quiet"
                            :label="t(`sandbox.machineMap.runnersPart`)"
                            :aria-pressed="wholeOpen(`runners`)"
                            :class="wholeOpen(`runners`) ? `text-content` : undefined"
                            @click="emit(`open`, { kind: `runners` })"
                        >
                            <template #icon><Icon name="robot" /></template>
                        </Button>
                    </div>
                </div>
                <p v-if="layout.here.length === 0" class="px-1 text-xs text-subtle">{{ t(`sandbox.machineMap.noSandboxes`) }}</p>
                <!-- People's sandboxes, then the runners under them. -->
                <div
                    v-for="row in [layout.here, layout.runners].filter((tiles) => tiles.length > 0)"
                    :key="row === layout.runners ? `runners` : `here`"
                    class="flex min-w-0 flex-wrap"
                    :class="row === layout.runners ? `gap-1.5` : `gap-2`"
                    @keydown="walk"
                >
                    <MapTile
                        v-for="tile in row"
                        :key="tile.group.sandboxId"
                        :tile="tile"
                        :image="logoOf(tile.group)"
                        :open="tileOpen(tile.group)"
                        :picking="picking"
                        :picked="picked.has(tile.group.sandboxId)"
                        :refusal="unpickable(tile.group)"
                        :busy="busy.includes(tile.group.sandboxId)"
                        :lit="lit === tile.group.sandboxId"
                        @press="(event) => press(tile.group, event)"
                        @hover="(on) => (lit = on ? tile.group.sandboxId : undefined)"
                    />
                </div>
            </div>

            <!-- WHAT IT KEEPS for sandboxes that run elsewhere: their folders and ports, each a press away. -->
            <div v-if="layout.elsewhere.length > 0 || layout.idle.length > 0" class="flex min-w-0 flex-wrap items-center gap-1.5">
                <span class="mr-1 text-2xs text-subtle">{{ t(`sandbox.machineMap.keptHere`) }}</span>
                <button
                    v-for="group in kept"
                    :key="group.sandboxId"
                    type="button"
                    data-map-kept
                    class="ui-chip ui-chip-sm min-w-0 max-w-56 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
                    :class="[
                        (picking ? picked.has(group.sandboxId) : samePart(part, { kind: `sandbox`, id: group.sandboxId })) ? `ui-row-select-on` : `hover:text-content`,
                        picking && unpickable(group) !== undefined ? `cursor-not-allowed opacity-50` : ``,
                    ]"
                    :aria-pressed="picking ? picked.has(group.sandboxId) : samePart(part, { kind: `sandbox`, id: group.sandboxId })"
                    v-tooltip.top="picking ? unpickable(group) : undefined"
                    @click="(event) => press(group, event)"
                >
                    <Icon v-if="picking" :name="picked.has(group.sandboxId) ? `check-circle` : `circle`" class="shrink-0 text-2xs" :class="picked.has(group.sandboxId) ? `text-primary-500` : `text-subtle`" aria-hidden="true" />
                    <Icon v-else :name="group.folder?.mode === `sync` ? `folder` : `ports`" class="shrink-0 text-2xs" aria-hidden="true" data-select-glyph />
                    <span class="truncate" data-select-title>{{ keptName(group) }}</span>
                </button>
                <button
                    v-if="layout.idle.length > 0"
                    type="button"
                    :class="ui.textButton({ size: `xs`, tone: `quiet` })"
                    :aria-expanded="showIdle"
                    @click="showIdle = !showIdle"
                >
                    {{ showIdle ? t(`sandbox.machineMap.hideIdle`) : t(`sandbox.machineMap.idle`, { count: layout.idle.length }, layout.idle.length) }}
                </button>
            </div>

            <!-- ITS ROOM. -->
            <div v-if="room.memory || room.disk" class="grid min-w-0 grid-cols-1 gap-x-5 gap-y-2 @lg:grid-cols-2">
                <div v-if="room.memory" class="flex min-w-0 flex-col gap-1">
                    <div class="flex min-w-0 items-baseline justify-between gap-2 text-2xs">
                        <span class="text-muted">{{ t(`sandbox.placement.memoryLabel`) }}</span>
                        <span class="truncate tabular-nums text-content">{{ used(room.memory) }}</span>
                    </div>
                    <div
                        class="flex h-1.5 gap-px overflow-hidden rounded-full bg-content/10"
                        role="meter"
                        :aria-label="t(`sandbox.placement.memoryLabel`)"
                        aria-valuemin="0"
                        aria-valuemax="100"
                        :aria-valuenow="Math.round(share(room.memory) * 100)"
                        :aria-valuetext="used(room.memory)"
                    >
                        <span
                            v-for="slice in slices"
                            :key="slice.id"
                            class="h-full shrink-0 transition-colors"
                            :class="lit === slice.id ? `bg-primary-500` : full(room.memory) ? `bg-warning` : `bg-content/35`"
                            :style="width(slice.share)"
                            @mouseenter="lit = slice.id"
                            @mouseleave="lit = undefined"
                        />
                    </div>
                </div>
                <div v-if="room.disk" class="flex min-w-0 flex-col gap-1">
                    <div class="flex min-w-0 items-baseline justify-between gap-2 text-2xs">
                        <span class="text-muted">{{ t(`sandbox.placement.diskLabel`) }}</span>
                        <span class="truncate tabular-nums text-content">{{ used(room.disk) }}</span>
                    </div>
                    <div
                        class="flex h-1.5 overflow-hidden rounded-full bg-content/10"
                        role="meter"
                        :aria-label="t(`sandbox.placement.diskLabel`)"
                        aria-valuemin="0"
                        aria-valuemax="100"
                        :aria-valuenow="Math.round(share(room.disk) * 100)"
                        :aria-valuetext="used(room.disk)"
                    >
                        <span class="h-full" :class="full(room.disk) ? `bg-warning` : `bg-content/35`" :style="width(share(room.disk))" />
                    </div>
                </div>
            </div>
        </div>

        <!-- ITS PORTS, out of its right edge. -->
        <div v-if="!mobile && ports.length > 0" class="absolute right-0 top-6 flex w-9 flex-col gap-1.5">
            <button
                v-for="port in ports"
                :key="port.kind"
                type="button"
                class="relative flex size-9 items-center justify-center rounded-r-lg bg-card shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
                :class="[
                    wholeOpen(port.kind) ? `ui-row-select-on` : `hover:text-content`,
                    port.lit ? (wholeOpen(port.kind) ? `` : `text-muted`) : `text-subtle`,
                ]"
                :aria-label="port.count ? `${port.label} · ${port.count.label}` : port.label"
                :aria-pressed="wholeOpen(port.kind)"
                v-tooltip.left="port.count ? { title: port.label, note: port.count.label } : port.label"
                @click="emit(`open`, { kind: port.kind })"
            >
                <Icon :name="port.icon" class="text-sm" :class="port.lit ? `` : `opacity-50`" aria-hidden="true" data-select-glyph />
                <span
                    v-if="port.count"
                    class="pointer-events-none absolute -right-1 -top-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-3xs font-semibold tabular-nums ring-2 ring-canvas"
                    :class="countBadgePlate(port.count.tone)"
                    aria-hidden="true"
                    >{{ countBadgeText(port.count.value) }}</span
                >
            </button>
        </div>
    </div>
</template>
