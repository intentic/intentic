<script setup lang="ts">
import {
    BrandMark,
    Button,
    ConfirmDialog,
    ContextMenu,
    DeviceAgentNotes,
    type DeviceSandboxGroup,
    foldRows,
    groupSummary,
    Icon,
    isUntitled,
    loadChunk,
    PageHeader,
    type ResourcesForm,
    Row,
    SandboxResourcesDialog,
    StatusBadge,
    toneDot,
    toneInk,
    ui,
    useDevice,
} from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { computed, defineAsyncComponent, nextTick, onMounted, provide, ref, watch } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import DeviceConcern from "./health/DeviceConcern.vue";
import DeviceEnvironment from "./DeviceEnvironment.vue";
import DeviceOpFailure from "./runners/DeviceOpFailure.vue";
import DeviceOpOutcome from "./runners/DeviceOpOutcome.vue";
import DeviceRunners from "./runners/DeviceRunners.vue";
import DeviceRemote from "./remote/DeviceRemote.vue";
import DeviceBackups from "./backups/DeviceBackups.vue";
import SyncSwitchMenu from "./sync/SyncSwitchMenu.vue";
import MachineMap from "./map/MachineMap.vue";
import SandboxInspector from "./map/SandboxInspector.vue";
import AboutComputer from "./mobile/AboutComputer.vue";
import MobileComputer from "./mobile/MobileComputer.vue";
import { defaultPart, errandShown, errandsOf, MAP_JUMP, mapLayout, type MapPart, partExists, partOf, partValue } from "./map/machineMap";
import { mapDoors } from "./map/mapDoors";
import { useMachinePorts } from "./map/useMachinePorts";
import { BACKUPS_ANCHOR, boardRoute, cardRoute, deviceRoute, FILES_QUERIES, PART_QUERY } from "../../../models/sandbox/devices/deviceLinks";
import { canSetShape } from "../../../models/sandbox/devices/shapeFlow";
import { deviceAgentPanel, machineAgent } from "./deviceAgent";
import { blockAttention, deviceAttention } from "../../../models/sandbox/devices/deviceAttention";
import { REACH_SECTION } from "../../../models/sandbox/devices/hostReach";
import { backupDoorOf } from "../../../models/sandbox/devices/backups/deviceBackups";
import { machineRoom } from "../../../models/sandbox/devices/placement/devicePlacement";
import {
    type DeviceRow,
    machineCapacity,
    machineHardware,
    type MachineRow,
    machineLists,
    machineMark,
    machineState,
    machineVerdict,
    managerOf,
    manySided,
    selfGroup,
    slugOfDaemonUrl,
    switchMenus,
} from "../../../models/sandbox/devices/deviceRows";
import { useDeviceOps } from "./runners/deviceOps";
import { useSandboxSelection } from "./batch/sandboxSelection";
import { environmentTitle, wslDistroRows } from "./machineEnvironments";
import { type DeviceScopes, lastSeenNote, manageBlock } from "../../../models/sandbox/devices/deviceFacts";
import HostConnectDialog from "../../capabilities/connect/hosts/HostConnectDialog.vue";
import { useCapabilities } from "../../../models/capabilities/useCapabilities";
import { isDefaultName } from "../../../models/capabilities/tiles";
import { machineGrantChips } from "../../../models/sandbox/devices/deviceSwitches";
import { useTier } from "../../../client/sandbox/useTier";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import MoveToPicker from "../placement/MoveToPicker.vue";
import { useMoveTo } from "../placement/useMoveTo";

// ONE COMPUTER, AS A PICTURE AND AN INSPECTOR (2026-12-15). Until today this page stacked nine sections down three and a
// half screens (its sides, remote access, its readiness, sound, cameras, sandboxes, backups, runners, the danger zone),
// so the sandboxes were on the third screen and the same fact was told three times. Now: one line for the computer, one
// strip for what wants a hand, the computer drawn once (map/MachineMap.vue: its systems, what else it has, what it runs and
// the memory each takes, its room), and beside it the inspector on whichever part is pressed, which holds
// the same sections as before, one at a time. The part is in the URL (map/machineMap.ts). Every button acts on this one
// machine, so one op at a time is still the whole page's rule (runners/deviceOps.ts); the dialogs those ops open are
// mounted here, once, whichever part is open.
//
// ON A PHONE THERE IS NO PICTURE (2026-12-27). The page opens on what somebody away from the computer asks of it
// (mobile/MobileComputer.vue: what it wants, its screen and terminals, its sandboxes), each part is a screen of its own
// under its own name, and what the picture showed of the computer itself is one of those, About. Files alone is one on a
// desktop too (`whole`).

// Files, sound and cameras are opened far less than they are passed: each loads, with what it reads, when pressed.
const DeviceSound = defineAsyncComponent(() => loadChunk(() => import(`./sound/DeviceSound.vue`)));
const DeviceCamera = defineAsyncComponent(() => loadChunk(() => import(`./camera/DeviceCamera.vue`)));
const DeviceFiles = defineAsyncComponent(() => loadChunk(() => import(`./files/DeviceFiles.vue`)));

const t = useT();
const route = useRoute();
const router = useRouter();
const { mobile } = useDevice();

const { machine, rows, latest, ownSlug, readAt, refetch } = defineProps<{
    machine: MachineRow;
    /** Every machine, as the board draws them: where "Move to…" can carry a sandbox of this one. */
    rows: readonly MachineRow[];
    /** The release this sandbox knows about; undefined on a dev build or a sandbox that never reached the registry. */
    latest: string | undefined;
    ownSlug: string | undefined;
    /** When this reading landed; the machine is judged as of then, not as of now (see deviceFacts.ts). */
    readAt: number;
    refetch: () => void;
}>();

const emit = defineEmits<{
    /** This sandbox's files, or its ports, onto one of this computer's connections. */
    sync: [connection: string];
}>();

const environments = computed(() => machine.environments);
const many = computed(() => manySided(machine));
const ops = useDeviceOps(() => machine, refetch);

// Why a row has no buttons, read from the capability rather than discovered by a click. Looked up by CARD: an
// environment of a machine is a connection of that machine's card (`<card>::wsl:<distro>`).
const { capabilities } = useCapabilities();
const capabilityOf = (row: DeviceRow) => {
    const { card } = row.device;
    return card === undefined ? undefined : capabilities.value.find((entry) => entry.id === card);
};
const scopesOf = (row: DeviceRow): DeviceScopes | undefined => capabilityOf(row)?.config;

// Revoking, and minting this machine a fresh pairing, are maintainer and up (the daemon's `ownerDenied` gate).
const { canShip } = useTier();

// The door the sandbox verbs go through, and what stands between it and them. It is about every sandbox drawn below,
// whichever part is open, so it is said once under the computer's line rather than among one side's concerns.
const manager = computed(() => managerOf(machine) ?? environments.value[0]);
const block = computed(() => (manager.value === undefined ? undefined : manageBlock(manager.value.device, scopesOf(manager.value))));
const listBlock = computed(() => (manager.value === undefined ? undefined : blockAttention(manager.value, { block: block.value, canPair: canShip.value })));
const concernsOf = (row: DeviceRow) => deviceAttention(row, { block: undefined, readAt, canPair: canShip.value });

// The agent as its own object: what it serves, what it wants, and the verbs that change either.
const agentOf = (row: DeviceRow) => deviceAgentPanel(row, latest, readAt, { update: !many.value });
// One agent version across every side is said once, on the computer's line; sides that disagree each say their own.
const versions = computed(() => environments.value.map((side) => agentOf(side)?.version));
const sharedVersion = computed(() => {
    const [first] = versions.value;
    return first !== undefined && versions.value.every((version) => version === first) ? first : undefined;
});
const versionOf = (row: DeviceRow): string | undefined => (sharedVersion.value === undefined ? agentOf(row)?.version : undefined);

// The machine's one Update, and what only the whole machine can say: its sides disagreeing, or a newer release.
const shared = computed(() => machineAgent(machine, latest));
const updating = computed(() => environments.value.some((environment) => ops.agentOp(environment) === `upgrade`));
// A lone device's agent is its one side's, which says its own notes in that side's inspector.
const machineNotes = computed(() => (updating.value || !many.value ? [] : shared.value.notes));
// Its answer lands under the side it went through, so that side opens beside the picture to say it.
const updateMachine = (): void => {
    const door = shared.value.door;
    if (door !== undefined) {
        void open({ kind: `side`, key: door.device.key });
        void ops.runAgent(door, `upgrade`);
    }
};

// One verdict for the whole PC, and what it is: the hardware, its GPUs, then the engine every sandbox here shares.
const state = computed(() => machineState(machine, readAt));
const room = computed(() => machineRoom(machine));
const hardware = computed(() =>
    [
        machineHardware(machine),
        room.value.gpus?.join(`, `),
        machineCapacity(machine),
        sharedVersion.value === undefined ? undefined : t(`sandbox.machineMap.agent`, { version: sharedVersion.value }),
    ]
        .filter((part) => part !== undefined && part !== ``)
        .join(` · `),
);
const pcMark = computed(() => machineMark(machine));
const distros = computed(() => wslDistroRows(machine));

// Enrollments this reader may cut off: the header's ⋯, since it ends everything on the page at once.
const revocable = computed(() => (canShip.value ? environments.value.filter((environment) => environment.device.sync !== undefined) : []));
const menu = ref<InstanceType<typeof ContextMenu>>();
// The sandbox's own row offers this where it runs (SandboxSyncToggles.vue); a computer that runs others has no such row.
const syncable = computed(() =>
    canShip.value && selfGroup(machine, ownSlug) === undefined
        ? environments.value.filter(({ device }) => device.hostId !== undefined && device.online === true && device.sync === undefined)
        : [],
);
const menuItems = computed<MenuItem[]>(() => [
    ...syncable.value.slice(0, 1).map(({ device }) => ({
        label: t(`sandbox.devicePage.syncFiles`),
        icon: `folder`,
        command: () => emit(`sync`, device.hostId!),
    })),
    // A computer's environments (Windows, each WSL distribution) are cut off one by one, behind the one row.
    ...foldRows(
        { label: t(`sandbox.devicePage.revokeAccessOf`), icon: `times` },
        revocable.value.map((environment) => ({
            label:
                revocable.value.length > 1
                    ? environmentTitle(environment)
                    : many.value
                      ? t(`sandbox.devicePage.revokeSAccess`, { environment: environmentTitle(environment) })
                      : t(`sandbox.devicePage.revokeDevicesAccess`),
            icon: `times`,
            danger: true,
            hint: t(`sandbox.devicePage.revokingStopsDeviceReaching`),
            command: () => {
                ops.confirmingRevoke.value = environment;
            },
        })),
    ),
]);

// The machine's lists, merged across environments, and the machine-wide switches over them.
const lists = computed(() => machineLists(environments.value));
const menus = computed(() => switchMenus(environments.value));

// Reconnecting is a dialog rather than an op: it mints a fresh single-use command here for the reader to run out
// there. Held by environment key, since each environment pairs on its own.
const reconnecting = ref<string | undefined>();
const connectPlatform = (row: DeviceRow): string => String(row.device.platform ?? scopesOf(row)?.[`platform`] ?? `linux`);

// The sandbox serving this page, drawn first.
const leadingIds = computed(() => {
    const mine = selfGroup(machine, ownSlug);
    return mine === undefined ? [] : [mine.sandboxId];
});

const moveTo = useMoveTo(
    () => rows,
    () => ownSlug,
    () => readAt,
);

const applyReshape = (shape: ResourcesForm): void => ops.applyReshape(shape);
const saveReshape = (shape: ResourcesForm | undefined): void => ops.saveReshape(shape);

// Several sandboxes at once: picked on the picture (a shift-press, or after Select), acted on from the inspector's bar.
const selection = useSandboxSelection(() => machine, () => ownSlug, ops);
const selecting = ref(false);
const stopSelecting = (): void => {
    selection.pickAll(false);
    selecting.value = false;
};
const pick = (group: DeviceSandboxGroup): void => {
    selecting.value = true;
    selection.pick(group, !selection.picked.value.has(group.sandboxId));
};

// Each sandbox's picture: the logo this account gave the sandbox, matched by slug as its name is (withSandboxNames).
const { sandboxes: account } = useSandbox();
const logoOf = (group: DeviceSandboxGroup): string | null | undefined =>
    group.sandbox === undefined ? undefined : account.value.find((sandbox) => slugOfDaemonUrl(sandbox.daemonUrl) === group.sandbox?.slug)?.image;

// THE PICTURE'S PARTS, and the one open.
const layout = computed(() => mapLayout(machine.groups, lists.value.sandboxes, leadingIds.value));
const ports = useMachinePorts(() => machine);
const backupDoor = computed(() => backupDoorOf(machine));
const backups = computed(() => backupDoor.value !== undefined);
const doors = computed(() => mapDoors(ports.value, backupDoor.value, readAt));
const wholes = computed(
    () =>
        new Set<MapPart[`kind`]>([
            ...ports.value.map((port) => port.kind),
            `runners`,
            ...(backups.value ? [`backups` as const] : []),
            ...(mobile.value ? [`about` as const] : []),
        ]),
);
const errands = computed(() =>
    errandsOf(
        environments.value.map((side) => ({ side, title: many.value ? environmentTitle(side) : undefined, concerns: concernsOf(side) })),
        machine.groups,
        (group) => groupSummary(group).warnings[0],
    ),
);
const asked = computed(() => partOf(route.query[PART_QUERY]));
const part = computed<MapPart | undefined>(() => {
    const wanted = asked.value;
    if (wanted !== undefined && partExists(wanted, machine.groups, environments.value, wholes.value)) {
        return wanted;
    }
    return mobile.value ? undefined : defaultPart(errands.value, layout.value, environments.value);
});
// A computer's files are looked through a screenful at a time, so they take the page on a desktop as every part does on a
// phone, and the way back is the computer's picture.
const whole = computed(() => part.value?.kind === `files`);
const pictured = computed(() => !mobile.value && !whole.value);
// Stacked on a narrow screen, the inspector is under the picture: a press brings it up when it is out of sight.
const inspector = ref<HTMLElement>();
// Where the Files part stood is its own to say, so no other part's address carries it.
const partRoute = (next: MapPart) => ({
    ...route,
    name: route.name ?? undefined,
    query: { ...route.query, ...Object.fromEntries(FILES_QUERIES.map((key) => [key, undefined])), [PART_QUERY]: partValue(next) },
});
const open = async (next: MapPart): Promise<void> => {
    if (selecting.value && next.kind !== `sandbox`) {
        stopSelecting();
    }
    const to = partRoute(next);
    if (mobile.value || next.kind === `files`) {
        // From the picture or from another part (a port's holder, a side's remote access), and back the same way.
        await router.push(to);
        return;
    }
    await router.replace(to);
    await nextTick();
    const top = inspector.value?.getBoundingClientRect().top;
    if (top !== undefined && top > window.innerHeight - 96) {
        inspector.value?.scrollIntoView({ block: `start`, behavior: `smooth` });
    }
};
// Come back to a computer whose agent is still updating and the page opens on that run rather than on a fresh offer,
// written into the address so the run's answer is still beside the picture when it ends.
const updatingSide = computed(() => environments.value.find((side) => ops.agentOp(side) !== undefined));
watch(
    updatingSide,
    (side) => {
        if (side !== undefined && asked.value === undefined && !mobile.value) {
            void router.replace(partRoute({ kind: `side`, key: side.device.key }));
        }
    },
    { immediate: true },
);
// Arrived at a machine's Backups (`backupsRoute`, a sandbox's Overview), the hash names the part.
onMounted(() => {
    if (route.hash === `#${BACKUPS_ANCHOR}` && asked.value === undefined) {
        // Replaced, never a step of its own: the way back is where the link was pressed.
        void router.replace(partRoute({ kind: `backups` }));
    }
});
// A concern's "Review" names a section by its id; the page opens the part that holds it, then brings it into view.
provide(MAP_JUMP, (id: string): boolean => {
    if (id !== REACH_SECTION) {
        return false;
    }
    void open({ kind: `remote` }).then(() => {
        const section = document.getElementById(id);
        section?.focus({ preventScroll: true });
        section?.scrollIntoView({ block: `start` });
    });
    return true;
});
// Nothing left picked and no batch still running hands the inspector back to the open part: a batch clears its ticks as
// it starts, and its bar is where it says how far it has got.
watch(
    () => selection.chosen.value.length === 0 && ops.batchProgress.value === undefined,
    (done, before) => {
        if (done && before === false) {
            selecting.value = false;
        }
    },
);

const openGroups = computed(() => {
    if (selecting.value) {
        return selection.chosen.value;
    }
    const now = part.value;
    return now?.kind === `sandbox` ? machine.groups.filter((group) => group.sandboxId === now.id) : [];
});
const openSide = computed(() => {
    const now = part.value;
    return now?.kind === `side` ? environments.value.find((side) => side.device.key === now.key) : undefined;
});

// THE HEAD OF A PHONE'S SCREEN: the computer and whether it answers, or the part open and the computer it is on. The parts
// that are lists head themselves, with what they say about themselves beside the name (PartGroup.vue).
const phoneHead = computed((): { readonly title: string; readonly of?: string } | undefined => {
    const now = part.value;
    switch (now?.kind) {
        case undefined:
            return { title: machine.label };
        case `about`:
            return { title: t(`sandbox.mobileComputer.about`), of: machine.label };
        case `side`:
            return { title: openSide.value === undefined ? machine.label : environmentTitle(openSide.value), of: machine.label };
        case `sandbox`: {
            const group = openGroups.value[0];
            return { title: group === undefined ? machine.label : isUntitled(group) ? t(`ui.deviceDetail.unnamed`) : group.title, of: machine.label };
        }
        default:
            return undefined;
    }
});
const presence = computed(() => machineVerdict(machine, readAt).presence);
const gone = computed(() =>
    presence.value.tone === `success` ? undefined : environments.value.map((side) => lastSeenNote(side.device)).find((note) => note !== undefined),
);
const updatable = computed(() => many.value && shared.value.door !== undefined && shared.value.updateNeeded && !updating.value);

// The errands the inspector is not already showing: the open one is said there in full, with its fix.
const shownErrands = computed(() => errands.value.filter((errand) => !errandShown(errand, part.value)));
const allErrands = ref(false);
const listedErrands = computed(() => (allErrands.value ? shownErrands.value : shownErrands.value.slice(0, 3)));
// The strip warns while anything in it does; upkeep alone is said in the quieter info tint.
const stripTone = computed(() => (shownErrands.value.some((errand) => errand.tone !== `info`) ? `warning` : `info`));
</script>

<template>
    <div class="@container flex flex-col gap-4">
        <PageHeader v-if="mobile && phoneHead" :title="phoneHead.title" class="!mb-0">
            <template #description>
                <template v-if="phoneHead.of">{{ phoneHead.of }}</template>
                <span v-else class="flex min-w-0 items-center gap-2" data-presence>
                    <span :class="toneDot(presence.tone, `size-2 shrink-0 rounded-full`, presence.returning ? `motion-safe:animate-pulse` : ``)" aria-hidden="true" />
                    <span class="first-letter:uppercase">{{ presence.word }}</span>
                    <span v-if="gone" class="min-w-0 truncate text-subtle">{{ gone }}</span>
                </span>
            </template>
            <template v-if="part?.kind === `about` && menuItems.length > 0" #actions>
                <button
                    type="button"
                    :class="ui.iconButton({ size: `lg` })"
                    :aria-label="t(`ui.action.moreActions`)"
                    aria-haspopup="menu"
                    data-machine-menu
                    @click="(event) => menu?.show(event)"
                >
                    <Icon name="ellipsis" class="text-base" />
                </button>
            </template>
        </PageHeader>
        <div class="flex flex-col gap-3 empty:hidden">
            <!-- The way back out, above the name rather than beside it, so it is not read as part of the title. -->
            <RouterLink v-if="!mobile" :to="whole ? deviceRoute(machine.key) : boardRoute()" :class="ui.textButton({ size: `xs` }, `inline-flex w-fit items-center`)">
                <Icon name="chevron-right" class="rotate-180 text-2xs" aria-hidden="true" />
                {{ whole ? machine.label : t(`ui.devicePage.allDevices`) }}
            </RouterLink>

            <!-- THE COMPUTER IN ONE LINE: its mark, name and what it is, one verdict, and what only the whole of it can do. -->
            <Row v-if="pictured" :flush="true" :heading="2">
                <template #lead="{ mark }">
                    <BrandMark :size="mark" :data-turn-as="`device:${machine.key}:mark`" :name="machine.label" :icon="pcMark.icon" :tint="pcMark.tint" :idle="state.variant === `neutral`" />
                </template>
                <template #title><span class="block w-fit max-w-full truncate" :data-turn-as="`device:${machine.key}:name`">{{ machine.label }}</span></template>
                <template v-if="hardware !== ``" #description><span :data-turn-after="`device:${machine.key}`" class="block w-fit max-w-full truncate">{{ hardware }}</span></template>
                <template #meta>
                    <StatusBadge :variant="state.variant" size="xs" :label="state.word" class="shrink-0" />
                </template>
                <template v-if="updatable || menuItems.length > 0" #control>
                    <div class="flex shrink-0 items-center gap-1">
                        <!-- One press for the computer, which brings every side to one version itself. -->
                        <Button
                            v-if="updatable"
                            size="small"
                            tier="boring"
                            :label="shared.action.label"
                            :disabled="ops.working.value || (shared.door !== undefined && ops.agentOp(shared.door) !== undefined)"
                            v-tooltip.top="shared.action.hint"
                            @click="updateMachine"
                        />
                        <button
                            v-if="menuItems.length > 0"
                            type="button"
                            :class="ui.iconButton({ size: `md` })"
                            :aria-label="t(`ui.action.moreActions`)"
                            aria-haspopup="menu"
                            data-machine-menu
                            @click="(event) => menu?.show(event)"
                        >
                            <Icon name="ellipsis" class="text-sm" />
                        </button>
                    </div>
                </template>
            </Row>
            <ContextMenu v-if="menuItems.length > 0" ref="menu" :model="menuItems" :header="machine.label" :min-width="14" />

            <DeviceAgentNotes v-if="pictured && machineNotes.length > 0" :notes="machineNotes" />

            <!-- WHAT WANTS A HAND, each a press that opens the part holding its fix; the open one is said there instead. -->
            <div v-if="pictured && shownErrands.length > 0" :class="ui.region({ tone: stripTone }, `flex min-w-0 flex-col gap-1`)">
                <button
                    v-for="errand in listedErrands"
                    :key="errand.key"
                    type="button"
                    class="group/errand flex min-w-0 items-baseline gap-2 text-left text-xs"
                    @click="void open(errand.part)"
                >
                    <Icon
                        :name="errand.tone === `info` ? `info-circle` : `exclamation-triangle`"
                        class="shrink-0 self-center text-xs"
                        :class="toneInk(errand.tone)"
                        aria-hidden="true"
                    />
                    <span v-if="errand.who" class="shrink-0 font-medium text-content">{{ errand.who }}</span>
                    <span class="min-w-0 flex-1 truncate text-muted group-hover/errand:text-content">{{ errand.text }}</span>
                    <Icon name="chevron-right" class="shrink-0 self-center text-2xs text-subtle" aria-hidden="true" />
                </button>
                <button
                    v-if="shownErrands.length > 3"
                    type="button"
                    :class="ui.textButton({ size: `xs`, tone: `quiet`, flush: true }, `self-start pl-5`)"
                    @click="allErrands = !allErrands"
                >
                    {{ allErrands ? t(`sandbox.machineMap.fewerErrands`) : t(`sandbox.machineMap.moreErrands`, { count: shownErrands.length - 3 }, shownErrands.length - 3) }}
                </button>
            </div>

            <!-- Why the sandboxes below have no buttons, said once for all of them; on a phone, over the one that is open. -->
            <DeviceConcern
                v-if="listBlock && (pictured || part?.kind === `sandbox`)"
                :concern="listBlock"
                :route="listBlock.fix?.kind === `card` ? cardRoute(listBlock.fix) : undefined"
                @connect="reconnecting = manager === undefined ? undefined : manager.device.key"
            />

            <!-- The machine's own answer to a machine-wide press (a sync switch, a revoke), under the line it was pressed from. -->
            <template v-for="environment in environments" :key="`answers:${environment.device.key}`">
                <DeviceOpFailure
                    v-if="ops.failure.value?.key === ops.switchKey(environment) || ops.failure.value?.key === ops.accessKey(environment)"
                    :of="ops.failure.value.notice"
                    :command="ops.failure.value.command"
                    :machine="environment.device.label"
                />
                <DeviceOpOutcome v-else-if="ops.outcome.value?.key === ops.switchKey(environment)" v-bind="ops.outcome.value" />
                <p v-else-if="ops.outcome.value?.key === ops.accessKey(environment)" class="text-xs text-muted" role="status">{{ ops.outcome.value.message }}</p>
            </template>
        </div>

        <div class="flex min-w-0 flex-col gap-4 @4xl:flex-row @4xl:items-start">
            <MobileComputer
                v-if="mobile && part === undefined"
                class="flex-1"
                :machine="machine"
                :errands="errands"
                :layout="layout"
                :ports="ports"
                :busy="ops.workingIds.value"
                :logo-of="logoOf"
                :part-route="partRoute"
                :updatable="updatable"
                :read-at="readAt"
            />
            <MachineMap
                v-if="pictured"
                class="@4xl:flex-1"
                :machine="machine"
                :read-at="readAt"
                :layout="layout"
                :room="room"
                :part="selecting ? undefined : part"
                :doors="doors"
                :errands="errands"
                :version-of="versionOf"
                :side-working="(side) => ops.agentOp(side) !== undefined"
                :distros="distros"
                :logo-of="logoOf"
                :own-slug="ownSlug"
                :busy="ops.workingIds.value"
                :picking="selecting"
                :picked="selection.picked.value"
                :unpickable="selection.unpickable"
                @open="open"
                @pick="pick"
            >
                <template #engine>
                    <SyncSwitchMenu v-for="switchMenu in menus" :key="switchMenu.kind" :menu="switchMenu" :ops="ops" />
                    <!-- While picking, the batch bar beside the map holds the one Cancel. -->
                    <Button
                        v-if="selection.selectable.value && !selecting"
                        size="small"
                        tier="quiet"
                        :label="t(`sandbox.devicePage.select`)"
                        :disabled="ops.working.value"
                        @click="selecting = true"
                    >
                        <template #icon><Icon name="check-square" /></template>
                    </Button>
                </template>
            </MachineMap>

            <!-- THE INSPECTOR: the open part, drawn by the section that always drew it. -->
            <div v-if="!mobile || part !== undefined" ref="inspector" class="flex min-w-0 scroll-mt-4 flex-col gap-4" :class="whole ? `flex-1` : `@4xl:sticky @4xl:top-4 @4xl:w-96 @4xl:shrink-0 @6xl:w-104`">
                <SandboxInspector
                    v-if="selecting || part?.kind === `sandbox`"
                    :machine="machine"
                    :groups="openGroups"
                    :manager="manager"
                    :ops="ops"
                    :selection="selection"
                    :picking="selecting"
                    :read-at="readAt"
                    :can-ship="canShip"
                    :move-to="moveTo"
                    :logo-of="logoOf"
                    @stop-picking="stopSelecting"
                    @refetch="refetch()"
                    @open="open"
                />
                <DeviceEnvironment
                    v-else-if="openSide"
                    :key="openSide.device.key"
                    :environment="openSide"
                    :panel="agentOf(openSide)"
                    :concerns="concernsOf(openSide)"
                    :read-at="readAt"
                    :ops="ops"
                    :titled="machine.label"
                    :machine-key="machine.key"
                    @connect="reconnecting = openSide.device.key"
                />
                <DeviceRemote v-else-if="part?.kind === `remote`" :machine="machine" :ops="ops" :refetch="refetch" />
                <DeviceFiles v-else-if="part?.kind === `files`" :machine="machine" />
                <DeviceSound v-else-if="part?.kind === `sound`" :machine="machine" />
                <DeviceCamera v-else-if="part?.kind === `camera`" :machine="machine" />
                <DeviceBackups v-else-if="part?.kind === `backups`" :machine="machine" :read-at="readAt" />
                <DeviceRunners v-else-if="part?.kind === `runners`" :machine="machine" />
                <AboutComputer
                    v-else-if="part?.kind === `about`"
                    :machine="machine"
                    :hardware="hardware"
                    :room="room"
                    :ports="ports"
                    :distros="distros"
                    :menus="menus"
                    :ops="ops"
                    :agent="shared"
                    :updatable="updatable"
                    :backups="backups"
                    :part-route="partRoute"
                    :read-at="readAt"
                    @update="updateMachine"
                />
            </div>
        </div>

        <!-- Each environment's own pairing dialog, the one its capability card opens: a fresh single-use command to run out there. -->
        <template v-for="environment in environments" :key="`connect:${environment.device.key}`">
            <HostConnectDialog
                v-if="environment.device.hostId !== undefined"
                :id="environment.device.hostId"
                :visible="reconnecting === environment.device.key"
                :platform="connectPlatform(environment)"
                :grants="machineGrantChips(capabilityOf(environment)?.config ?? {})"
                :unnamed="isDefaultName(connectPlatform(environment), environment.device.hostId)"
                @update:visible="(shown) => (reconnecting = shown ? environment.device.key : undefined)"
                @connected="refetch()"
                @renamed="refetch()"
            />
        </template>

        <MoveToPicker :move-to="moveTo" />

        <!-- Never red: removal has its own dialog below, and everything that reaches this one keeps the files. -->
        <ConfirmDialog
            :open="ops.confirmingAct.value !== undefined"
            :header="ops.actPrompt.value?.header ?? ``"
            :description="ops.actPrompt.value?.body"
            :confirm-label="ops.actPrompt.value?.label ?? t(`ui.action.continue`)"
            :destructive="false"
            @cancel="ops.confirmingAct.value = undefined"
            @confirm="ops.confirmAct()"
        >
            <p v-if="ops.actPrompt.value?.severing === true" class="text-xs text-warning">
                {{ t(`sandbox.devicePage.sandboxUsingRightNow`) }}
            </p>
        </ConfirmDialog>

        <!-- The device form shows caps, rail size, and serving state. -->
        <SandboxResourcesDialog
            :open="ops.reshaping.value !== undefined"
            :name="ops.reshaping.value?.group.title ?? ``"
            :current="ops.reshaping.value?.group.sandbox?.resources"
            :engine="manager?.device.facts?.engine"
            :self-warning="ops.reshaping.value !== undefined && ops.selfGroup(ops.reshaping.value.group)"
            :can-save="canSetShape(manager?.device.facts)"
            @cancel="ops.reshaping.value = undefined"
            @apply="applyReshape"
            @save="saveReshape"
        />

        <!-- The consequences one per effect, then the rows they fall on. Red because half of it does not come back. -->
        <ConfirmDialog
            :open="ops.removalPrompt.value !== undefined"
            :header="ops.removalPrompt.value?.header ?? ``"
            header-icon="trash"
            :confirm-label="t(`ui.action.remove`)"
            confirm-icon="trash"
            :items="ops.removalPrompt.value?.names ?? []"
            :loading="ops.removing.value"
            @cancel="ops.confirmingRemoval.value = undefined"
            @confirm="selection.confirmRemoval()"
        >
            <template #description>
                <p v-for="effect in ops.removalPrompt.value?.effects ?? []" :key="effect">{{ effect }}</p>
            </template>
            <template #item="{ item }"
                ><span class="min-w-0 truncate font-mono text-xs text-content">{{ item }}</span></template
            >
            <p v-if="ops.removalPrompt.value?.severing === true" class="mt-3 text-xs text-warning">
                {{ t(`sandbox.devicePage.sandboxUsingRightNow`) }}
            </p>
        </ConfirmDialog>

        <!-- An update over several rows, named row by row: nobody should agree to a count, and each goes offline in turn. -->
        <ConfirmDialog
            :open="ops.batchPrompt.value !== undefined"
            :header="ops.batchPrompt.value?.header ?? ``"
            :description="ops.batchPrompt.value?.body"
            header-icon="download"
            :confirm-label="ops.batchPrompt.value?.label ?? t(`ui.action.continue`)"
            confirm-icon="download"
            :items="ops.batchPrompt.value?.names ?? []"
            :destructive="false"
            @cancel="ops.confirmingBatch.value = undefined"
            @confirm="selection.confirmBatch()"
        >
            <template #item="{ item }"
                ><span class="min-w-0 truncate font-mono text-xs text-content">{{ item }}</span></template
            >
        </ConfirmDialog>

        <!-- Names what survives as carefully as what ends: the local folder is untouched. -->
        <ConfirmDialog
            :open="ops.confirmingUnpair.value !== undefined"
            :header="t(`sandbox.devicePage.unpairHeader`, { sandbox: ops.confirmingUnpair.value?.group.title ?? t(`sandbox.devicePage.thisSandbox`) })"
            :confirm-label="t(`sandbox.words.unpair`)"
            @cancel="ops.confirmingUnpair.value = undefined"
            @confirm="ops.confirmUnpair()"
        >
            <template #description>
                <span class="font-mono text-content">{{ ops.confirmingUnpair.value?.environment.device.label ?? machine.label }}</span>
                {{ t(`sandbox.devicePage.stopsSyncingSandboxsFiles`) }}
            </template>
            <div class="flex flex-col gap-4">
                <p v-if="ops.confirmingUnpair.value?.group.folder?.localDir" class="break-all font-mono text-xs">
                    {{ ops.confirmingUnpair.value.group.folder.localDir }}
                </p>
                <p>{{ t(`sandbox.devicePage.pairingAgainMeansRunning`) }}</p>
            </div>
        </ConfirmDialog>

        <!-- Named for the machine, explicit that it's this one alone. -->
        <ConfirmDialog
            :open="ops.confirmingRevoke.value !== undefined"
            :header="t(`sandbox.devicePage.revokeSAccess2`, { label: ops.confirmingRevoke.value?.device.label ?? machine.label })"
            :description="t(`sandbox.devicePage.deviceAloneLosesAccess`)"
            :confirm-label="t(`sandbox.words.revokeAccess`)"
            confirm-icon="times"
            :loading="ops.revoking.value"
            @cancel="ops.confirmingRevoke.value = undefined"
            @confirm="void ops.runRevoke()"
        >
            <p>
                {{ t(`sandbox.devicePage.nothingOnDeviceDeleted`) }}
            </p>
        </ConfirmDialog>
    </div>
</template>
