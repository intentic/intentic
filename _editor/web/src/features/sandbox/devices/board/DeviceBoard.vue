<script setup lang="ts">
import type { CapabilityCatalogEntry } from "@intentic/capability-catalog";
import type { Loaded } from "@intentic/extension-api";
import { Await, FilterBar, Icon, ListFill, Notice, type NoticeModel, PageAction, PageHeader, RowGroup, SegmentedControl, SkeletonRows, ui, useDevice, useRemembered } from "@intentic/ui";
import { computed } from "vue";
import DeviceKindTiles from "../add/DeviceKindTiles.vue";
import DeviceBoardCard from "./DeviceBoardCard.vue";
import MobileBoard from "../mobile/MobileBoard.vue";
import PhoneRows from "../phones/PhoneRows.vue";
import PlacementBoard from "../../placement/PlacementBoard.vue";
import PlacementOutline from "../../placement/PlacementOutline.vue";
import type { BoardView } from "../../../../models/sandbox/devices/deviceLinks";
import { fleetCounts, type MachineRow, type MachineStatus, machineVerdict, ownMachineFirst, rowMatches, showFilter } from "../../../../models/sandbox/devices/deviceRows";
import { desktopApp } from "../../../../app/environments/desktop";
import { onOsScreen } from "../../../../app/environments/osScreen";
import { useT } from "@intentic/ui/i18n";

// The paired machines, one tile per PC however many environments it has, in a grid that fills the width it is given: a
// fleet of eight read as eight full-width stacks of rows was a scroll, not a board. The owner's phones are tiles of the same
// shape under them (DeviceTile.vue). Above it, the fleet in three counts
// that double as the filter, so "is anything wrong" is answered before a tile is read. The header is the Devices view's
// own, a rail view's title like every other; controls live on each machine's page.

const t = useT();

const { rows, loaded, ownSlug, readAt, view, kinds } = defineProps<{
    rows: readonly MachineRow[];
    /** The list's read, which the board waits on: until it has answered, an empty board is a guess. */
    loaded: Loaded<unknown>;
    ownSlug: string | undefined;
    /** When this reading landed; every card is judged as of then, not as of now. */
    readAt: number;
    /** Which face the board shows: the computers as tiles, or which computer runs which sandbox. */
    view: BoardView;
    /** What the reader can add; undefined for one who may not, whose own computer can still take this sandbox's ports. */
    kinds: readonly CapabilityCatalogEntry[] | undefined;
}>();

const emit = defineEmits<{ add: [kind?: CapabilityCatalogEntry]; sync: []; "update:view": [view: BoardView] }>();

// The board's two faces, as a pill in its header: how the same machines are shown, not a setting.
const views = computed(() => [
    { value: `computers` as const, label: t(`sandbox.deviceBoard.computers`) },
    { value: `placement` as const, label: t(`sandbox.deviceBoard.placement`) },
]);
const shownView = computed({ get: () => view, set: (next: BoardView) => emit(`update:view`, next) });
const placing = computed(() => view === `placement`);

// The list's failure, in the words of the screen that asked for it.
const unread = (detail: string): NoticeModel => ({ tone: `danger`, title: t(`sandbox.sandboxDevices.couldntListDevices`), detail });
const notice = computed(() => (loaded.state === `ready` && loaded.refreshError !== undefined ? unread(loaded.refreshError) : undefined));

// Lower-cased once here rather than per comparison; blank until typed, so an empty filter never narrows.
const query = useRemembered(`devices.query`, ``, `filter`);
const needle = computed(() => query.value.trim().toLowerCase());

// Which verdict the board is narrowed to; `all` until a count is pressed.
const picked = useRemembered<MachineStatus | `all`>(`devices.status`, `all`, `filter`, [`all`, `live`, `attention`, `offline`]);
const counts = computed(() => fleetCounts(rows, readAt));
// Each count is a pill, hidden at nought by the control itself; `all` carries the fleet's size.
const statusOptions = computed(() => [
    { value: `all` as const, label: t(`sandbox.deviceBoard.all`), badge: rows.length },
    { value: `live` as const, label: t(`sandbox.deviceBoard.live`), badge: counts.value.live },
    { value: `attention` as const, label: t(`sandbox.deviceBoard.attention`), badge: counts.value.attention, tone: `warning` as const },
    { value: `offline` as const, label: t(`sandbox.deviceBoard.offline`), badge: counts.value.offline },
]);
// A phone's board is the computers and the way to one: which sandbox belongs on which is a desk's work over the whole
// fleet, and moving one is on its own computer's screen. An address that asks for the placement still opens it, with the
// pill to leave it by.
const { mobile } = useDevice();
// Nor the verdict pills: a phone's list is shelved by verdict already (MobileBoard.vue), so one picked at a desk is not kept.
const status = computed({ get: () => (mobile.value ? `all` : picked.value), set: (next: MachineStatus | `all`) => (picked.value = next) });
const answering = computed(() => counts.value.live + counts.value.attention);
const facing = computed(() => !mobile.value || placing.value);
// A handful of tiles is read faster than it is narrowed, and each says for itself what it wants.
const PHONE_FILTER_FLOOR = 8;
const narrowed = computed(() => needle.value !== `` || status.value !== `all`);
// Wherever something is narrowed the bar stands, or a filter come back to would hide computers with nothing to clear it by.
const filterable = computed(
    () => narrowed.value || (mobile.value ? rows.length > PHONE_FILTER_FLOOR : showFilter(rows) || mixed.value || loaded.state === `waiting`),
);
// The pills only say something once the fleet holds two states; a board all of one verdict has nothing to narrow.
const mixed = computed(() => Object.values(counts.value).filter((count) => count > 0).length > 1);

// The machine this sandbox runs on leads: its tile is marked only by a small logo, so its place says it too.
const shown = computed<readonly MachineRow[]>(() =>
    ownMachineFirst(
        rows.filter(
            (row) => (needle.value === `` || rowMatches(row, needle.value)) && (status.value === `all` || machineVerdict(row, readAt).status === status.value),
        ),
        ownSlug,
    ),
);
const statusWord = computed(() => statusOptions.value.find((option) => option.value === status.value)?.label.toLowerCase() ?? ``);

// Desktop app reads its own device without a capability. Intentic OS has no tray to find it in, and lists them in System settings.
const inDesktopApp = desktopApp() !== undefined && !onOsScreen();
</script>

<template>
    <!-- One box, so the header alone keeps its distance from the board: a gap of the page's stood on top of it. -->
    <div>
        <PageHeader :title="t(`sandbox.words.devicesSection`)">
            <!-- "Is anything up" is what a phone opens this for, so it is answered beside the name. -->
            <template v-if="mobile && answering > 0" #info>
                <span class="whitespace-nowrap text-xs text-subtle">{{ t(`sandbox.deviceBoard.liveCount`, { count: answering }, answering) }}</span>
            </template>
            <template #actions>
                <!-- Standing while the board is read, as the filter below: the reader may already want the other face. -->
                <SegmentedControl
                    v-if="facing && (rows.length > 0 || loaded.state === `waiting`)"
                    v-model="shownView"
                    :options="views"
                    size="xs"
                    turns
                    :aria-label="t(`sandbox.deviceBoard.showAs`)"
                />
                <PageAction v-if="kinds" icon="plus" :quiet="mobile" :label="t(`sandbox.words.addDevice`)" @click="emit(`add`)" />
                <PageAction v-else icon="ports" :quiet="mobile" :label="t(`sandbox.syncFolder.portsTitle`)" @click="emit(`sync`)" />
            </template>
        </PageHeader>

        <!-- Same `gap-6` rhythm as other sandbox views (Extensions, Roles, …): one band per RowGroup, not nested in the fleet grid's `gap-3`. -->
        <div class="flex flex-col gap-6">
            <!-- The cards bring their own surfaces: nothing is drawn around them. -->
            <div class="flex flex-col gap-3">
                <p v-if="inDesktopApp && !placing" class="flex items-center gap-2 px-1 text-xs text-muted">
                    <Icon name="desktop" class="shrink-0" aria-hidden="true" />
                    <span>
                        {{ t(`sandbox.deviceBoard.devicesOwnSandboxesAlso`) }} <b>{{ t(`sandbox.deviceBoard.device`) }}</b
                        >{{ t(`sandbox.deviceBoard.intenticIconInTray`) }}
                    </span>
                </p>

                <!-- Shown only once there's something to search; ports are matched too. The fleet's counts sit beside it as the
                     other half of the same narrowing, once there is more than one verdict to tell apart. Standing while the
                     board is read, as it does for the fleets that need one, so the tiles do not land under a field that drops in. -->
                <FilterBar
                    v-if="!placing && filterable"
                    v-model="query"
                    :placeholder="t(`sandbox.deviceBoard.filterByDeviceSandbox`)"
                    :aria-label="t(`sandbox.deviceBoard.filterDevices`)"
                    :clearable="true"
                >
                    <template v-if="!mobile && (mixed || status !== `all`)" #controls>
                        <SegmentedControl v-model="status" :options="statusOptions" size="xs" :aria-label="t(`sandbox.deviceBoard.byState`)" />
                    </template>
                </FilterBar>

                <Notice v-if="notice" :of="notice" />
                <!-- Drawn as the board last looked in this sandbox; until it has been seen once, two tiles in the board's own grid,
                     each the tile's own plate with a mark and a name, so the board does not jump when they land. -->
                <!-- Each face is remembered apart: they share nothing below the header. -->
                <Await
                    :of="loaded"
                    :imprint="placing ? `sandbox.devices.placement` : `sandbox.devices.board`"
                    :label="t(`sandbox.deviceBoard.readingDevices`)"
                >
                    <template #fallback>
                        <div v-if="placing" role="status" aria-busy="true" :aria-label="t(`sandbox.deviceBoard.readingDevices`)">
                            <PlacementOutline />
                        </div>
                        <RowGroup v-else-if="mobile" role="status" aria-busy="true" :aria-label="t(`sandbox.deviceBoard.readingDevices`)">
                            <SkeletonRows :rows="3" lead="face" />
                        </RowGroup>
                        <div v-else class="@container" role="status" aria-busy="true" :aria-label="t(`sandbox.deviceBoard.readingDevices`)">
                            <div class="grid grid-cols-1 gap-3 @2xl:grid-cols-2 @4xl:grid-cols-3" aria-hidden="true">
                                <div v-for="width in [`w-24`, `w-32`]" :key="width" class="ui-card flex min-h-17 items-center gap-3.5 rounded-xl px-4 py-3">
                                    <span class="skeleton block size-10 shrink-0 rounded-lg" />
                                    <span class="flex h-6 items-center"><span class="skeleton block h-3.5" :class="width" /></span>
                                </div>
                            </div>
                        </div>
                    </template>
                    <template #failed="{ error, retry }"><Notice :of="unread(error)" :retry /></template>

                    <!-- Nothing to show yet, so the board is the choice of what to add: the dialog's first step, already open. -->
                    <div v-if="rows.length === 0 && kinds !== undefined && kinds.length > 0" class="flex flex-col gap-3">
                        <p class="text-sm text-muted">{{ t(`sandbox.deviceBoard.noComputerYet`) }}</p>
                        <DeviceKindTiles :kinds="kinds" @pick="(kind) => emit(`add`, kind)" />
                    </div>
                    <p v-else-if="rows.length === 0" :class="ui.emptyState()">{{ t(`sandbox.deviceBoard.noComputerYet`) }}</p>

                    <!-- Which computer runs which sandbox, and a sandbox dragged to the one that suits it. -->
                    <PlacementBoard v-else-if="placing" :rows="rows" :own-slug="ownSlug" :read-at="readAt" />

                    <!-- One box for the tiles. A grid on the board's width: one column on a phone or a narrow pane, two at the
                         page's width, three where the window gives the room. Rows of a grid share a height, so the plates of
                         a row end on one line. -->
                    <div v-else class="@container">
                        <MobileBoard v-if="mobile" :machines="shown" :needle="needle" :own-slug="ownSlug" :read-at="readAt" />
                        <div v-else class="grid grid-cols-1 gap-3 @2xl:grid-cols-2 @4xl:grid-cols-3">
                            <ListFill :pitch="80">
                                <DeviceBoardCard
                                    v-for="row in shown"
                                    :key="row.key"
                                    :machine="row"
                                    :needle="needle"
                                    :own-slug="ownSlug"
                                    :read-at="readAt"
                                />
                            </ListFill>
                        </div>

                        <!-- A filter that matched nothing says so, rather than leaving a board that looks empty by accident. -->
                        <p v-if="shown.length === 0" :class="ui.emptyState()" role="status">
                            {{
                                needle === ``
                                    ? t(`sandbox.deviceBoard.noneAtState`, { state: statusWord })
                                    : t(`sandbox.deviceBoard.noDeviceSandboxHere`, { query })
                            }}
                        </p>
                    </div>
                </Await>
            </div>

            <!-- The owner's phones, after every computer: what an agent does on one is another kind of work. -->
            <PhoneRows v-if="!placing" />
        </div>
    </div>
</template>
