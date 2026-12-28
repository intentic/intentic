<!-- THE COMPUTER, DRAWN ONCE (machineMap.ts says why). The card is the computer; the two boxes in it are its systems, a
     distro standing under the Windows side that hosts it, and what it runs: people's sandboxes, the runners it keeps for
     other sandboxes, and the folders it keeps for sandboxes running elsewhere. A box holds lines and never another box.
     Between the two is what else the computer has (MapDoors.vue), and at its foot its room, whose bars stand under the
     sandboxes' own on the same scale. Every line and every door opens its part in the inspector beside the picture. A
     desktop's: a phone has a screen of its own (mobile/MobileComputer.vue). -->
<script setup lang="ts">
import { isWslDevice } from "@intentic/sandbox-contract/schemas/devices";
import { BrandMark, distroMark, type DeviceSandboxGroup, groupSummary, Icon, isUntitled, SandboxLogo, type Tip, toneInk, ui } from "@intentic/ui";
import { formatBinaryBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { RouterLink } from "vue-router";
import { type DeviceRow, type MachineRow, slugOfDaemonUrl } from "../../../../models/sandbox/devices/deviceRows";
import type { Capacity, Room } from "../../../../models/sandbox/devices/placement/devicePlacement";
import type { WslDistroRow } from "../machineEnvironments";
import { type Errand, type MapLayout, type MapPart, type MapSandbox, memorySlices, nearlyFull, samePart, usedBeside } from "./machineMap";
import type { MapDoor } from "./mapDoors";
import MapDoors from "./MapDoors.vue";
import MapMeter from "./MapMeter.vue";
import MapSandboxRow from "./MapSandboxRow.vue";
import MapSide from "./MapSide.vue";
import { homeShort, MAP_BAR, MAP_BOX, MAP_FIGURE, MAP_HEADING, MAP_ROW } from "./panel";

const t = useT();

const {
    machine,
    readAt,
    layout,
    room,
    part,
    doors,
    errands,
    versionOf,
    sideWorking,
    distros,
    logoOf,
    ownSlug,
    busy,
    picking,
    picked,
    unpickable,
} = defineProps<{
    machine: MachineRow;
    readAt: number;
    layout: MapLayout;
    room: Room;
    part: MapPart | undefined;
    doors: readonly MapDoor[];
    errands: readonly Errand[];
    versionOf: (side: DeviceRow) => string | undefined;
    /** Whether a side's agent is mid-update or mid-restart. */
    sideWorking: (side: DeviceRow) => boolean;
    distros: readonly WslDistroRow[];
    logoOf: (group: DeviceSandboxGroup) => string | null | undefined;
    /** The sandbox serving this page, whose own runners say so. */
    ownSlug: string | undefined;
    busy: readonly string[];
    /** Sandboxes are being picked for a batch. */
    picking: boolean;
    picked: ReadonlySet<string>;
    /** Why a batch cannot take a sandbox; undefined where it can. */
    unpickable: (group: DeviceSandboxGroup) => Tip | undefined;
}>();

const emit = defineEmits<{ open: [part: MapPart]; pick: [group: DeviceSandboxGroup] }>();

// THE SIDES AS THEY NEST. A distro lives inside Windows, so it stands under the Windows side, in from it; a computer whose
// Windows side this sandbox holds no door into lists its distros alone.
const host = computed(() => machine.environments.find((side) => !isWslDevice(side.device)));
const inner = computed(() => (host.value === undefined ? [] : machine.environments.filter((side) => isWslDevice(side.device))));
const outer = computed(() => machine.environments.filter((side) => side === host.value || !inner.value.includes(side)));

// The worst a side warns of in its own part, as the mark on its name (remote access has its door's count).
const errandOf = (side: DeviceRow): `danger` | `warning` | undefined => {
    const mine = new Set(errands.filter((errand) => samePart(errand.part, { kind: `side`, key: side.device.key })).map((errand) => errand.tone));
    return ([`danger`, `warning`] as const).find((tone) => mine.has(tone));
};
const sideProps = (side: DeviceRow) => ({
    side,
    readAt,
    version: versionOf(side),
    errand: errandOf(side),
    open: samePart(part, { kind: `side`, key: side.device.key }),
    working: sideWorking(side),
});

// A sandbox's line and its slice of the memory bar answer the pointer together.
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
const isOpen = (group: DeviceSandboxGroup): boolean => !picking && samePart(part, { kind: `sandbox`, id: group.sandboxId });
// Whose runner a line is, since a runner's own name says only where it stands.
const whoseOf = (entry: MapSandbox): string | undefined => {
    const parent = entry.group.sandbox?.runnerOf;
    if (parent === undefined || parent === null) {
        return undefined;
    }
    if (ownSlug !== undefined && slugOfDaemonUrl(parent.url) === ownSlug) {
        return t(`sandbox.machineMap.forThis`);
    }
    const name = parent.name?.trim();
    return name === undefined || name === `` ? undefined : t(`sandbox.machineMap.for`, { name });
};
const rowProps = (entry: MapSandbox) => ({
    entry,
    image: logoOf(entry.group),
    totalBytes: room.memory?.totalBytes,
    whose: entry.runner ? whoseOf(entry) : undefined,
    open: isOpen(entry.group),
    picking,
    picked: picked.has(entry.group.sandboxId),
    refusal: unpickable(entry.group),
    busy: busy.includes(entry.group.sandboxId),
    lit: lit.value === entry.group.sandboxId,
});

// Arrow keys walk the lines of a box, as they do any list of rows.
const walk = (event: KeyboardEvent): void => {
    if (event.key !== `ArrowDown` && event.key !== `ArrowUp`) {
        return;
    }
    const lines = [...(event.currentTarget instanceof HTMLElement ? event.currentTarget.querySelectorAll<HTMLElement>(`[data-map-tile], [data-map-kept]`) : [])];
    const at = document.activeElement instanceof HTMLElement ? lines.indexOf(document.activeElement) : -1;
    const next = lines[at + (event.key === `ArrowDown` ? 1 : -1)];
    if (at >= 0 && next !== undefined) {
        event.preventDefault();
        next.focus();
    }
};

// How many there are; a computer that never listed what it runs is not said to run none.
const listed = computed(() => machine.environments.some((side) => side.device.sandboxes !== undefined));
const countOf = (entries: readonly MapSandbox[]): string =>
    entries.length > 0 ? String(entries.length) : listed.value ? t(`sandbox.machineMap.none`) : t(`sandbox.placement.notReported`);

const showIdle = ref(false);
const kept = computed(() => (showIdle.value ? [...layout.elsewhere, ...layout.idle] : layout.elsewhere));
const keptName = (group: DeviceSandboxGroup): string => (isUntitled(group) ? t(`ui.deviceDetail.unnamed`) : group.title);
// What is kept of it: the folder its files are in, or just its ports.
const keptAs = (group: DeviceSandboxGroup): { readonly text: string; readonly path: boolean } => {
    const path = group.folder?.mode === `sync` ? group.folder.localDir : undefined;
    return path === undefined || path === `` ? { text: t(`ui.deviceDetail.portsOnly`), path: false } : { text: homeShort(path), path: true };
};

const used = (capacity: Capacity): string => t(`sandbox.placement.usedOf`, { used: formatBinaryBytes(capacity.usedBytes), total: formatBinaryBytes(capacity.totalBytes) });
const share = (capacity: Capacity): number => (capacity.totalBytes <= 0 ? 0 : Math.min(1, capacity.usedBytes / capacity.totalBytes));
// What is taken is the sum of what each reports, so where something runs and nothing reported there is no sum to draw.
const unread = computed(() => slices.value.length === 0 && [...layout.here, ...layout.runners].some((entry) => entry.running));
const rooms = computed(() =>
    [
        { key: `memory`, label: t(`sandbox.placement.memoryLabel`), capacity: unread.value ? undefined : room.memory, parts: slices.value },
        { key: `disk`, label: t(`sandbox.placement.diskLabel`), capacity: room.disk, parts: room.disk === undefined ? [] : [{ id: `disk`, share: share(room.disk) }] },
    ].flatMap(({ capacity, ...line }) => (capacity === undefined ? [] : [{ ...line, capacity, full: nearlyFull(capacity.usedBytes, capacity.totalBytes) }])),
);

const HEADING = `${MAP_HEADING} text-content`;
</script>

<template>
    <div class="ui-card @container flex min-w-0 flex-col gap-3">
        <!-- ITS SYSTEMS. -->
        <div :class="MAP_BOX">
            <template v-for="side in outer" :key="side.device.key">
                <MapSide v-bind="sideProps(side)" heads @press="emit(`open`, { kind: `side`, key: side.device.key })" />
                <div v-if="side === host && (inner.length > 0 || distros.length > 0)" class="ml-4.5 flex min-w-0 flex-col border-l border-line pl-1.5">
                    <MapSide
                        v-for="distro in inner"
                        :key="distro.device.key"
                        v-bind="sideProps(distro)"
                        @press="emit(`open`, { kind: `side`, key: distro.device.key })"
                    />
                    <!-- A distro this sandbox holds no door into: there, dim, with its way in. -->
                    <div v-for="distro in distros" :key="distro.name" class="flex h-8 min-w-0 items-center gap-2.5 px-2.5">
                        <BrandMark :size="18" :name="distro.name" :icon="distroMark(distro.name).icon" :plain="true" :idle="true" />
                        <span class="min-w-0 flex-1 truncate text-xs text-muted">{{ distro.name }}</span>
                        <RouterLink :to="distro.connect" :class="ui.textButton({ size: `xs` })">{{ t(`sandbox.devicePage.connect`) }}</RouterLink>
                    </div>
                </div>
            </template>
        </div>

        <!-- WHAT ELSE IT HAS. -->
        <MapDoors v-if="doors.length > 0" :doors="doors" :part="part" @open="(next) => emit(`open`, next)" />

        <!-- WHAT IT RUNS, on the one engine its systems share. -->
        <div :class="MAP_BOX" @keydown="walk">
            <div class="flex min-h-8 min-w-0 flex-wrap items-center gap-x-2 pl-2.5">
                <h3 :class="HEADING">{{ t(`ui.devicePage.sandboxes`) }}</h3>
                <span class="text-2xs text-subtle">{{ countOf(layout.here) }}</span>
                <span class="flex-1" />
                <div class="flex flex-wrap items-center justify-end gap-1"><slot name="engine" /></div>
            </div>
            <MapSandboxRow
                v-for="entry in layout.here"
                :key="entry.group.sandboxId"
                v-bind="rowProps(entry)"
                @press="(event) => press(entry.group, event)"
                @hover="(on) => (lit = on ? entry.group.sandboxId : undefined)"
            />

            <!-- The runners' heading is the way to them, so a computer with none still says where one is added. -->
            <button
                type="button"
                class="ui-row-select mt-1.5 flex min-h-8 min-w-0 items-center gap-2 rounded-lg px-2.5 text-left"
                :class="{ 'ui-row-select-on': part?.kind === `runners` }"
                :aria-label="t(`sandbox.machineMap.runnersPart`)"
                :aria-pressed="part?.kind === `runners`"
                data-map-runners
                @click="emit(`open`, { kind: `runners` })"
            >
                <span :class="HEADING" data-select-title>{{ t(`sandbox.machineMap.runnersPart`) }}</span>
                <span class="text-2xs text-subtle">{{ countOf(layout.runners) }}</span>
                <span class="flex-1" />
                <Icon name="chevron-right" class="shrink-0 text-2xs text-subtle" aria-hidden="true" />
            </button>
            <MapSandboxRow
                v-for="entry in layout.runners"
                :key="entry.group.sandboxId"
                v-bind="rowProps(entry)"
                @press="(event) => press(entry.group, event)"
                @hover="(on) => (lit = on ? entry.group.sandboxId : undefined)"
            />

            <!-- WHAT IT KEEPS for sandboxes that run elsewhere: their folders and ports. -->
            <template v-if="layout.elsewhere.length > 0 || layout.idle.length > 0">
                <div class="mt-1.5 flex min-h-8 min-w-0 items-center gap-2 px-2.5">
                    <h3 :class="HEADING" class="min-w-0 truncate">{{ t(`sandbox.machineMap.keptHere`) }}</h3>
                    <span v-if="layout.elsewhere.length > 0" class="text-2xs text-subtle">{{ layout.elsewhere.length }}</span>
                    <span class="flex-1" />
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
                <button
                    v-for="group in kept"
                    :key="group.sandboxId"
                    type="button"
                    data-map-kept
                    :class="[
                        MAP_ROW,
                        (picking ? picked.has(group.sandboxId) : isOpen(group)) ? `ui-row-select-on` : ``,
                        picking && unpickable(group) !== undefined ? `cursor-not-allowed opacity-50` : ``,
                    ]"
                    :aria-label="keptName(group)"
                    :aria-pressed="picking ? picked.has(group.sandboxId) : isOpen(group)"
                    v-tooltip.top="picking ? unpickable(group) : undefined"
                    @click="(event) => press(group, event)"
                >
                    <span class="flex size-4.5 shrink-0 items-center justify-center">
                        <Icon v-if="picking" :name="picked.has(group.sandboxId) ? `check-circle` : `circle`" class="text-sm" :class="picked.has(group.sandboxId) ? `text-primary-500` : `text-subtle`" aria-hidden="true" />
                        <SandboxLogo v-else :name="isUntitled(group) ? undefined : group.title" :size="18" />
                    </span>
                    <span class="min-w-0 truncate text-xs text-content" data-select-title>{{ keptName(group) }}</span>
                    <span v-for="warning in groupSummary(group).warnings" :key="warning" class="inline-flex shrink-0 items-center gap-1 text-2xs" :class="toneInk(`warning`)">
                        <Icon name="exclamation-triangle" class="text-2xs" aria-hidden="true" />{{ warning }}
                    </span>
                    <span class="flex-1" />
                    <span class="min-w-0 truncate text-2xs text-subtle" :class="{ 'font-mono': keptAs(group).path }">{{ keptAs(group).text }}</span>
                </button>
            </template>
        </div>

        <!-- ITS ROOM, its bars under the sandboxes' own. -->
        <div v-if="rooms.length > 0" class="flex min-w-0 flex-col px-1.5">
            <div v-for="line in rooms" :key="line.key" class="flex min-w-0 items-center gap-2.5 px-2.5 py-1" :data-map-room="line.key">
                <span class="min-w-0 flex-1 truncate text-xs text-muted">{{ line.label }}</span>
                <span
                    :class="MAP_BAR"
                    role="meter"
                    :aria-label="line.label"
                    aria-valuemin="0"
                    aria-valuemax="100"
                    :aria-valuenow="Math.round(share(line.capacity) * 100)"
                    :aria-valuetext="used(line.capacity)"
                >
                    <MapMeter :parts="line.parts" :full="line.full" :lit="lit" @hover="(id) => (lit = line.key === `memory` ? id : undefined)" />
                </span>
                <span :class="MAP_FIGURE">
                    <span :class="line.full ? toneInk(`warning`) : `text-content`">{{ usedBeside(line.capacity.usedBytes, line.capacity.totalBytes) }}</span>
                    {{ t(`sandbox.placement.ofTotal`, { total: formatBinaryBytes(line.capacity.totalBytes) }) }}
                </span>
            </div>
        </div>
    </div>
</template>
