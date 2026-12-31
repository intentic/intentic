<script setup lang="ts">
import { useSandbox } from "../../client/sandbox/useSandbox";
import {
    Await,
    Button,
    ConfirmDialog,
    Notice,
    type NoticeModel,
    Row,
    RowGroup,
    SplitView,
    StatusBadge,
    ui,
    useDevice,
    useScrollPlaces,
} from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { isPeerKind } from "@intentic/sandbox-contract/policy/capabilities/capability-kinds";
import type { CapabilityKind, CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { type ComponentPublicInstance, computed, onBeforeUnmount, onMounted, ref, type VNode, watch } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import LiveLinkRows from "./LiveLinkRows.vue";
import { useExtensions } from "../../models/extensions/useExtensions";
import { useRegistry } from "../extensions/useRegistry";
import { useDevices } from "../../models/sandbox/devices/useDevices";
import { PEER_DOORS, usePeerConnect } from "../../models/sandbox/devices/usePeerConnect";
import { useLiveLinks } from "../../models/sandbox/devices/useLiveLinks";
import { useTier } from "../../client/sandbox/useTier";
import { useBackgroundProcesses } from "../../models/terminal/useBackgroundProcesses";
import { useCapabilityCatalog } from "./capabilityCatalog";
import { swallowFileDrag, useCapabilityForm } from "./capabilityForm";
import { type PairingPeers, useCapabilityPairing } from "./capabilityPairing";
import { slotsOf } from "./kinds/kindSlots";
import { useCapabilityProbe } from "./capabilityProbe";
import { useCapabilityRoute } from "./capabilityRoute";
import { here, page as pages } from "../../lib/routes/links";
import { useCapabilitySubmit } from "./capabilitySubmit";
import BrowserProfileDialog from "./connect/BrowserProfileDialog.vue";
import { useProfileWindow } from "./connect/browser/profileWindow";
import CapabilityCatalogPane from "./connect/CapabilityCatalogPane.vue";
import CapabilityContext from "./connect/CapabilityContext.vue";
import BackgroundProcessRows from "./connect/rows/BackgroundProcessRows.vue";
import CapabilityDraftRow from "./connect/rows/CapabilityDraftRow.vue";
import CapabilitySetupForm from "./connect/CapabilitySetupForm.vue";
import CatalogDetail from "../../components/catalog/CatalogDetail.vue";
import CapabilityInstanceRow from "./connect/rows/CapabilityInstanceRow.vue";
import CapabilityRail from "./connect/CapabilityRail.vue";
import ConnectionsOutline from "./connect/connected/ConnectionsOutline.vue";
import RailOutline from "../../components/RailOutline.vue";
import CapabilityRemovedNote from "./connect/rows/CapabilityRemovedNote.vue";
import CapabilityRenameDialog from "./connect/CapabilityRenameDialog.vue";
import { useFieldStandIns } from "./model/fieldStandIns";
import SyncOnlyDeviceRow from "./connect/rows/SyncOnlyDeviceRow.vue";
import { useCapabilities } from "../../models/capabilities/useCapabilities";
import { useCapabilityIcons } from "../../models/capabilities/useCapabilityIcons";
import { type RowWork, useConnectionActions } from "./connectionActions";
import { entryDescription, entryName } from "../../models/capabilities/catalogCopy";
import { type ConnectionMark, connectionMark } from "./model/connectionMarks";
import type { ConnectionSources } from "./model/connectionRows";
import { deviceConnections } from "./model/deviceConnections";
import { catalogEntries, entryMark } from "../../models/capabilities/tiles";
import { addsUnderWay, settledOnes, withOnesUnderWay } from "../../models/capabilities/connect/savesUnderWay";
import { useSetupWalk } from "./setupWalk";
import { useTileHub, useTilePane } from "./tilePane";
import { useRowNews } from "./tile/rowNews";
import { useTileDraft } from "./tile/tileDraft";
import { useGuardrails } from "../../models/sandbox/guardrails/useGuardrails";
import { machinesOf } from "@intentic/sandbox-contract/schemas/devices";
import { usePageDetail } from "../../parts/sandbox/pageDetail";
import DetailSwitch from "../../parts/sandbox/DetailSwitch.vue";
import { listedRegion } from "./model/listedRegion";
import { ADVANCED_CATEGORIES, ALL, CONNECTED, MACHINES } from "./model/slices";
import { paneScroll, usePhoneScreens } from "./phoneScreens";
import { isExtensionKind } from "../../models/capabilities/connections";

// THE CONNECTIONS PAGE (Capabilities until 2026-12-19): every account, service, machine and sandbox this one is
// connected to, and the catalog of what it can connect to (GitHub, MCP servers, SSH hosts, Stripe). Core tiles are static
// catalog data; cli tiles derive from enabled extensions' contributes.capabilities. The Devices board is one of its
// filters, at an address of its own (`/devices`, sandbox/devices/DevicesView.vue), which hands its body in as the
// `devices` slot. What the page decides lives in the headless modules beside this file; here they are wired to the
// page's sources and to the template.

const t = useT();
const route = useRoute();
const router = useRouter();
const slots = defineSlots<{ devices?: () => VNode[] }>();
// The Devices filter is open: the route is the Devices board's, whose body is the slot.
const onDevices = computed(() => slots.devices !== undefined);
// One Simple | Advanced switch for the whole page (parts/sandbox/pageDetail.ts): Simple lists fewer kinds to add and
// leaves out a connector's background process; a computer's every access switch, on its tile and its page, follows it.
const detail = usePageDetail(`connections`, () => t(`shared.capabilities`));
const { canShip } = useTier();

const { recommendationFor, capabilities, loaded: listRead, error: listError, add, remove, rename, refetch, dismissRecommendation } = useCapabilities();
// The adds running now, wherever they were pressed: each stands as its tile's draft row until it lands (savesUnderWay.ts).
const making = computed(addsUnderWay);
const existing = computed(() => settledOnes(capabilities.value, making.value));
const { contributionOf, manifestOf, enabled: enabledExtensions, loaded: extensionsRead } = useExtensions();
// A tunnel's live address for the Connected slice; the VPN tile reads the same query, so the two can't disagree.
const { links: vpnLinks } = useLiveLinks(`vpn`);
// Same for a disk's mount point and whether it takes writes; the disk tile reads the same query.
const { links: netdiskLinks } = useLiveLinks(`netdisk`);
// Background gateway liveness for relay connectors (Discord, IMAP), scoped to this tile.
const { rows: processRows, busy: processBusy, start: startProcess, stop: stopProcess } = useBackgroundProcesses();
// Desktop sync, the other door a machine arrives through, holds no tile; read off the Devices tab's list, never polled here.
const { devices: fleet, readAt: fleetReadAt, loaded: fleetRead, refetch: refetchFleet } = useDevices({ poll: false });
const { mobile } = useDevice();
// Devices (host-kind), browsers (webext-kind) and phones (phone-kind) of the user's own, each paired through its own
// door, read from the one table every peer kind must have a door in.
const hosts = usePeerConnect(PEER_DOORS.device);
const browsers = usePeerConnect(PEER_DOORS.webext);
const phones = usePeerConnect(PEER_DOORS.phone);
const { peerFor: hostFor } = hosts;
const { peerFor: browserFor } = browsers;
const { peerFor: phoneFor } = phones;
const peers: PairingPeers = { device: hosts, webext: browsers, phone: phones };
// The roster's answer for a peer's connection: whether it has ever paired, and whether it is up now.
const peerOf = (kind: CapabilityKind, id: string): { readonly lastSeen?: number | undefined } | undefined =>
    isPeerKind(kind) ? peers[kind].peerFor(id) : undefined;
// Counts from whatever the registry cache already holds (`read: false`); absent until something has actually browsed.
const { entries: publishedExtensions } = useRegistry({ read: false });

const entries = computed(() => catalogEntries(enabledExtensions.value, capabilities.value));
const underWay = computed(() => withOnesUnderWay(capabilities.value, making.value, entries.value));
const sources = computed<ConnectionSources>(() => ({
    host: hostFor,
    browser: browserFor,
    phone: phoneFor,
    vpn: vpnLinks.value,
    netdisk: netdiskLinks.value,
    devices: fleet.value,
}));
const syncOnly = computed(() => deviceConnections(fleet.value, fleetReadAt.value));
// What this page's own actions were refused, shown before the list's failure; a freshly opened form clears it.
const error = ref<NoticeModel | null>(null);
// What just became of a connection of the open tile, while the reader watched.
const tile = computed(() => String(route.params[`entry`] ?? ``));
const news = useRowNews({ tile, capabilities });
const { landedOn } = news;

const page = useCapabilityRoute({
    route,
    router,
    entries,
    capabilities: existing,
    // Only an answered list can say a tile slug is unknown: a failed read leaves the address where it is.
    settled: computed(() => extensionsRead.value.state === `ready`),
    read: computed(() => listRead.value.state === `ready`),
    emptied: computed(() => news.gone.value !== undefined),
});
const {
    selected,
    selectedInstances,
    soleInstance,
    editing,
    adding,
    search,
    walking,
    pick,
    back,
    openEdit,
    stopEditing,
    startAdding,
    openConnection,
} = page;

const { listed, imprint: listedImprint, outline: listedOutline } = listedRegion([listRead, extensionsRead], route, page.scope);
// Its connections could not be read: said above, and a tile offers no form, which might be one for a connection it has.
const unreadable = computed(() => listRead.value.state === `failed`);

// The Devices row counts computers as the board draws them: a PC and the WSL distros on it are one.
const machines = computed(() =>
    canShip.value ? { count: fleetRead.value.state === `waiting` ? undefined : machinesOf(fleet.value).length } : undefined,
);
const catalog = useCapabilityCatalog({
    entries,
    capabilities: underWay,
    recommendationFor,
    scope: page.scope,
    search,
    sources,
    syncOnly,
    contributionOf,
    advanced: detail.advanced,
    machines,
});
const { tiles, pinnedScopes, allScope, categoryScopes, showingConnections, description: sliceDescription } = catalog;
const activeScope = computed(() =>
    onDevices.value ? (pinnedScopes.value.find((scope) => scope.key === MACHINES) ?? catalog.activeScope.value) : catalog.activeScope.value,
);
// An extension's git install (an intentic extension, a Claude plugin) is added from Sandbox ▸ Extensions, which lists
// it, so its page goes back there rather than to a slice of the catalog that does not list it.
const installsExtension = computed(() => selected.value !== undefined && isExtensionKind(selected.value.kind));
// What the slice is for, over its tiles alone: an open tile says what it is itself.
const sliceWords = computed(() => (onDevices.value || tile.value !== `` ? `` : sliceDescription.value));
const railActive = computed(() => (installsExtension.value ? `` : activeScope.value.key));
// The rail's pick as the address spells it (`` for none, which the page resolves to All): the Devices row
// goes to the board's own address, and any other row from there comes back to this page's, with that slice in its query.
const railScope = computed<string>({
    get: () => (onDevices.value ? MACHINES : page.scope.value),
    set: (value) => {
        if (value === MACHINES) {
            void router.push(here(pages.devices(), route));
        } else if (onDevices.value) {
            void router.push(here(pages.capabilities(undefined, { query: { category: value === `` ? undefined : value } }), route));
        } else {
            page.scope.value = value;
        }
    },
});
// What a later visit's bare address reopens: not the Devices board, which has an address of its own, and nothing while
// a tile is open, whose link names no slice and must not be sent back to the grid of one.
const rememberedScope = (key: string): boolean => key !== MACHINES && selected.value === undefined;
// A link to a category only Advanced lists (an agent's, an older bookmark's) opens Advanced for this visit.
watch(
    () => page.scope.value,
    (key) => {
        if (ADVANCED_CATEGORIES.has(key)) {
            detail.land();
        }
    },
    { immediate: true },
);

// On a phone the page is one screen at a time (phoneScreens.ts): the list, the catalog, or an entry.
const { screen, title: screenTitle } = usePhoneScreens({ mobile, tile, selected, scope: page.scope, reading: computed(() => listed.value.state === `waiting`), showingConnections });
// There the catalog's sentence is said only while nothing is connected yet, which is when it is news.
const description = computed(() =>
    screen.value === undefined || (screen.value === `catalog` && !pinnedScopes.value.some((scope) => scope.key === CONNECTED)) ? sliceWords.value : ``,
);
// The Devices board is a screen of its own; Connected stays reachable on a phone now that bare /connections opens All.
const railPinned = computed(() => (screen.value === undefined ? pinnedScopes.value : pinnedScopes.value.filter((scope) => scope.key !== MACHINES)));
const railShown = computed(() => screen.value === undefined || screen.value === `catalog`);
const catalogHref = computed(() => here(pages.capabilities(undefined, { query: { category: ALL } }), route));
const view = ref<ComponentPublicInstance>();
useScrollPlaces(
    computed(() => (view.value?.$el instanceof HTMLElement ? view.value.$el : undefined)),
    () => (screen.value === undefined ? `` : `${screen.value}:${tile.value}`),
    (left) => !left.startsWith(`entry:`),
);
const { walkQueue, leaveTile, onwardFrom, startSetup, skip, dismiss } = useSetupWalk({
    tiles,
    selected,
    walking,
    move: page.move,
    dismissRecommendation,
    error,
});

const pane = useTilePane({
    selected,
    instances: selectedInstances,
    sources,
    syncOnly,
    processRows,
    enabled: enabledExtensions,
    published: publishedExtensions,
    recommendationFor,
});
const { selectedDevices, cardProcesses, rowState, cardRowFacts, soleRebuildStep, publishedCount, verifiedCount, selectedRecommendation } = pane;
const { want: hubWant, rowOf: hubRow, save: saveToHub, failure: hubFailure } = useTileHub({ selected, instances: selectedInstances, contributionOf });

const hosted = computed(() => useSandbox().active.value?.hosted != null);
// A new computer's form opens with Comfort's switches ticked while the guardrails' `capabilities.deviceDefaults` allows it.
const guardrails = useGuardrails();
const newDeviceGrants = computed(() => guardrails.decide(`capabilities.deviceDefaults`)?.rule === `allow`);
const form = useCapabilityForm({
    hosted,
    selected,
    editing,
    adding,
    instances: selectedInstances,
    capabilities,
    device: page.device,
    recommendationFor,
    contributionOf,
    manifestOf,
    error,
    newDeviceGrants,
    advanced: detail.advanced,
});
const { savedName, values, liveEffects } = form;
// Where the switch changes something a phone's entry shows: a computer's every access switch, a connector's background
// process. A form's own fields have their fold. The catalog has it beside its menu, and the list is the same at either level.
const detailShown = computed(
    () => screen.value === undefined || (screen.value === `entry` && (selected.value?.kind === `device` || cardProcesses.value.length > 0)),
);
const probe = useCapabilityProbe({ selected, form, editing, contributionOf });
const standIns = useFieldStandIns({ selected, editing, values, kept: form.keptSecrets, alarm: form.fieldAlarm });

const pairing = useCapabilityPairing({ peers, contributionOf, refetch, error });
const { profileVisible, openBrowser, startAgentLogin, openPairing, removePairedAccess } = pairing;
const { dialog: pairingDialog, handOff } = pairing;
const siteIcons = useCapabilityIcons(
    capabilities,
    computed(() => showingConnections.value || profileVisible.value || selectedInstances.value.length > 0),
);
const profileWindow = useProfileWindow(pairing, selected, siteIcons);
const saving = useCapabilitySubmit({
    hosted,
    selected,
    editing,
    capabilities,
    form,
    contributionOf,
    add,
    connected: news.landed,
    walk: { onwardFrom, leaveTile, walking },
    handOff,
    stopEditing,
    error,
    ownsSandbox: useTier().isOwner,
});

const actions = useConnectionActions({
    remove,
    rename,
    refetchFleet,
    rows: selectedInstances,
    leaving: (id) => {
        if (editing.value?.id === id && !soleInstance.value) {
            stopEditing();
        }
        if (selected.value?.singleton !== true && selectedInstances.value.length === 1) {
            news.took(id);
        }
    },
    stayed: news.kept,
    renamed: openEdit,
});
const { confirmRemoveId, confirmRemove, renameId, renameError, askRename, confirmRename, disconnecting, disconnectingAt } = actions;
const { confirmDisconnectDevice, renaming, removalOf, troubleOf } = actions;
const addNew = (): void => {
    startAdding();
    news.kept();
};

// What is being done to a row now, which it says over the state it was in.
const workOf = (id: string): RowWork | undefined => {
    const run = saving.submitting.value ? saving.run.value : undefined;
    return removalOf(id) ?? (run !== undefined && !run.adding && run.id === id ? { kind: `save`, words: t(`capabilities.connectSteps.saving`) } : undefined);
};

// What no row and no form on screen says for itself: what this page refused, then a save, a test or a removal that went
// wrong on something not drawn here, each kept in the operations ledger, so a reader who left while one ran comes back to
// how it went.
const topError = computed<NoticeModel | undefined>(() => {
    const save = formOpen.value && saving.failedHere.value !== undefined ? undefined : saving.failure.value;
    const test = formOpen.value ? undefined : probe.failure.value;
    const refused = error.value ?? save ?? test ?? actions.failure.value ?? hubFailure.value;
    if (refused !== null && refused !== undefined) {
        return refused;
    }
    if (listError.value === undefined) {
        return undefined;
    }
    return {
        tone: `danger`,
        title: t(`capabilities.capabilities.couldntListCapabilities`),
        detail: listError.value,
        action: { label: t(`ui.action.tryAgain`), run: () => void refetch() },
    };
});

// THE FORM IS OPEN IN ONE PLACE AT A TIME: under the new connection's row, inside the open connection's row, or as a
// one-per-sandbox tile's whole page. Each place draws it with the same props and answers its events the same way.
const formProps = computed(() => ({
    sole: soleInstance.value,
    entries: entries.value,
    form,
    probe,
    standIns,
    saving,
    save: add,
    hosted: hosted.value,
    recommendation: selectedRecommendation.value,
    dismissing: dismissRecommendation.isPending.value,
    hubWant: hubWant.value,
}));
const formEvents = {
    notice: (notice: NoticeModel | null): void => {
        error.value = notice;
    },
    dismiss: (): void => {
        if (selected.value !== undefined) {
            void dismiss(selected.value);
        }
    },
    cancel: stopEditing,
};
// A row's chevron opens its settings in place, closing whichever row was open; closing it opens nothing.
const toggleRow = (id: string, open: boolean): void => (open ? openEdit(id) : stopEditing());
// VPN tunnels and network disks list their live links too: their rows dial and mount from the list.
const liveKind = computed(() => slotsOf(selected.value?.kind).liveLinks);
// What the tile's own kind adds above its list (where extensions are found, on the tile people arrive at wanting one).
const headerExtra = computed(() =>
    slotsOf(selected.value?.kind).headerExtra?.({ publishedCount: publishedCount.value, verifiedCount: verifiedCount.value }),
);
const { draftOpen, draftRun, draftName, connecting, removedHere, offersAdd, formOpen, addingHere, unseenRun, contextOpen, contextWhole, contextEffects, hasContext } =
    useTileDraft({ selected, editing, adding, instances: selectedInstances, making, saving, savedName, effects: liveEffects, gone: news.gone });
// What a row of the open tile is recognised by.
const markOf = (instance: CapabilitySummary): ConnectionMark => (selected.value === undefined ? { icon: `plug` } : connectionMark(selected.value, instance, sources.value));
// The form under the new connection's row, and the one inside the open connection's own.
const draftForm = computed(() => ({
    ...formProps.value,
    editing: undefined,
    running: draftRun.value,
    cancellable: selectedInstances.value.length > 0,
}));
const rowForm = computed(() => ({ ...formProps.value, editing: editing.value, running: unseenRun.value, cancellable: true }));
const backFromTile = (): void => (installsExtension.value ? void router.push(here(pages.sandboxSettings(`extensions`), route)) : back());

onMounted(() => {
    window.addEventListener(`dragover`, swallowFileDrag);
    window.addEventListener(`drop`, swallowFileDrag);
});
onBeforeUnmount(() => {
    window.removeEventListener(`dragover`, swallowFileDrag);
    window.removeEventListener(`drop`, swallowFileDrag);
});
</script>

<template>
    <!-- A phone scrolls the page, not the catalog inside it: clamped, the title, the scope and the filter held a third of the
         screen still while the tiles scrolled in what was left, under a second scrollbar. -->
    <SplitView ref="view" :title="screenTitle" :description="description" width="wide" :scroll="mobile ? `page` : `panes`">
        <!-- The page's one Simple | Advanced switch, in the corner every view keeps its controls in; on a phone's list, the way to the catalog. -->
        <template v-if="detailShown || screen === `list`" #actions>
            <Button
                v-if="screen === `list`"
                :as="RouterLink"
                :to="catalogHref"
                :label="t(`capabilities.capabilityRail.add`)"
                size="small"
                tier="boring"
            >
                <template #icon><Icon name="plus" /></template>
            </Button>
            <DetailSwitch v-else v-model="detail.level.value" page :label="t(`shared.capabilities`)" />
        </template>

        <template #strips>
            <Notice v-if="topError" :of="topError" />
        </template>

        <!-- The rail narrows the grid rather than replacing it, so on mobile <SplitView> folds it above the grid (`mobile="collapse"`, the default). -->
        <template v-if="railShown" #rail>
            <Await :of="listed" imprint="connections.rail">
                <template #fallback><RailOutline :pinned="2" :groups="[10]" :labels="[t(`capabilities.capabilityRail.add`)]" /></template>
                <div :class="screen === `catalog` ? `flex items-center gap-3` : `contents`">
                    <CapabilityRail
                        v-model="railScope"
                        :active="railActive"
                        :pinned="railPinned"
                        :all="allScope"
                        :categories="categoryScopes"
                        :remembered="rememberedScope"
                    />
                    <!-- Beside the kinds it lists more of, rather than on a line of its own over them. -->
                    <DetailSwitch v-if="screen === `catalog`" v-model="detail.level.value" class="shrink-0" page :label="t(`shared.capabilities`)" />
                </div>
            </Await>
        </template>

        <template #detail>
            <!-- The Devices filter: the board, or one computer's page, as the Devices address hands it in. -->
            <div v-if="onDevices" class="scrollbar-stable min-h-0 flex-1 overflow-y-auto pr-2" data-connections-devices>
                <slot name="devices" />
            </div>

            <!-- What the address opens, once both reads it is made of are in; until then, as it last looked. -->
            <Await v-else :of="listed" :imprint="listedImprint">
                <template #fallback><ConnectionsOutline v-bind="listedOutline" /></template>
                <!-- Capability configuration and apply share the tile layout. -->
                <div v-if="selected" :class="paneScroll(mobile)">
                    <!-- Back to the slice the tile was picked from, named rather than a generic "All"; an extension's git install
                         goes back to the Extensions it is added from. A phone's screen is headed by the entry, way back included. -->
                    <CatalogDetail
                        :headed="screen === `entry`"
                        :back="installsExtension ? t(`sandbox.sandboxNav.extensions`) : activeScope.label"
                        :name="entryName(selected)"
                        :turns-as="`connection:${selected.id}`"
                        :description="entryDescription(selected)"
                        v-bind="entryMark(selected)"
                        @back="backFromTile"
                    >
                        <!-- The walk's own strip: position in it, and a way past a tile. -->
                        <template v-if="walking" #lead>
                            <div class="ui-card mb-4 flex items-center gap-2 px-3 py-2">
                                <Icon name="sparkles" class="text-info" />
                                <span class="text-xs text-content">{{ t(`capabilities.capabilities.recommendedSetup`) }}</span>
                                <span class="text-2xs text-muted">{{ t(`capabilities.capabilities.left`, { count: walkQueue.length }) }}</span>
                                <Button class="ml-auto" :label="t(`ui.action.skip`)" size="small" tier="quiet" @click="skip" />
                            </div>
                        </template>

                        <!-- For a singleton tile, its state (which describes the whole screen, not one row) and its removal control. -->
                        <template v-if="soleInstance" #badge>
                            <span v-if="workOf(soleInstance.id)" class="flex items-center gap-1.5 text-2xs text-muted" role="status">
                                <Icon name="spinner" spin class="text-info" />{{ workOf(soleInstance.id)?.words }}
                            </span>
                            <StatusBadge v-else-if="landedOn(soleInstance.id)" size="xs" variant="success" icon="check" :label="landedOn(soleInstance.id)" role="status" />
                            <StatusBadge v-else size="xs" :variant="rowState(selected, soleInstance).tone" :label="rowState(selected, soleInstance).label" />
                        </template>
                        <template v-if="soleInstance" #actions>
                            <Button
                                :label="t(`ui.action.remove`)"
                                size="small"
                                tier="quiet"
                                tone="danger"
                                :disabled="workOf(soleInstance.id) !== undefined"
                                @click="confirmRemoveId = soleInstance.id"
                            >
                                <template #icon><Icon name="trash" /></template>
                            </Button>
                        </template>

                        <div class="flex flex-col gap-6">
                            <!-- A singleton tile with no finished setup has no row to carry its pending step, so it goes here instead. -->
                            <RouterLink
                                v-if="soleInstance && soleRebuildStep(soleInstance)"
                                :to="here(pages.sandboxSettings(`environment`))"
                                :class="ui.textButton({ tone: `warning`, flush: true }, `inline-flex`)"
                            >
                                <Icon name="exclamation-triangle" />
                                {{ soleInstance.status.detail ?? t(`capabilities.words.needsSandboxRebuild`)
                                }}{{ t(`capabilities.capabilities.finishSetup`) }}
                            </RouterLink>

                            <!-- What the tile's kind adds above its list: where extensions are found, on the tile people arrive at wanting one. -->
                            <component v-if="headerExtra" :is="headerExtra.is" v-bind="headerExtra.props" />

                            <!-- A singleton tile has no list: its one connection is the tile, and its settings are the page. -->
                            <template v-if="!unreadable && selected.singleton">
                                <Notice v-if="soleInstance && troubleOf(soleInstance.id)" :of="troubleOf(soleInstance.id)" />
                                <CapabilitySetupForm
                                    v-bind="formProps"
                                    :entry="selected"
                                    :editing="editing"
                                    :running="unseenRun"
                                    :held="soleInstance !== undefined && removalOf(soleInstance.id) !== undefined"
                                    v-on="formEvents"
                                />
                            </template>

                            <!-- Tunnels and disks: the same rows, each also dialling or mounting its live link from the list. -->
                            <LiveLinkRows
                                v-else-if="!unreadable && liveKind"
                                :kind="liveKind"
                                :instances="selectedInstances"
                                :mark-of="markOf"
                                :open-id="editing?.id"
                                :work-of="workOf"
                                :landed-on="landedOn"
                                :trouble-of="troubleOf"
                                @toggle="toggleRow"
                                @rename="askRename"
                                @remove="confirmRemoveId = $event"
                            >
                                <!-- Unseen while the new row is open, but holding its line: the list under it must not move as it comes and goes. -->
                                <template #actions>
                                    <Button :label="t(`ui.action.add`)" size="small" tier="boring" :class="offersAdd ? `` : `invisible`" @click="addNew">
                                        <template #icon><Icon name="plus" /></template>
                                    </Button>
                                </template>
                                <template v-if="draftOpen || removedHere" #draft>
                                    <CapabilityRemovedNote v-if="removedHere" :name="removedHere" :tile="entryName(selected)" @connect="addNew" />
                                    <CapabilityDraftRow v-else :name="draftName" :mark="entryMark(selected)" :connecting="connecting">
                                        <CapabilitySetupForm v-bind="draftForm" :entry="selected" v-on="formEvents" />
                                    </CapabilityDraftRow>
                                </template>
                                <template #settings="{ id }">
                                    <CapabilitySetupForm v-if="editing?.id === id" v-bind="rowForm" :entry="selected" v-on="formEvents" />
                                </template>
                            </LiveLinkRows>

                            <!-- Every other tile: its connections (a git install's installs), the new one opening at the top where Add put it. -->
                            <RowGroup v-else-if="!unreadable" :label="installsExtension ? t(`sandbox.words.installed`) : t(`shared.connections`)">
                                <!-- Unseen while the new row is open, but holding its line: the list under it must not move as it comes and goes. -->
                                <template #actions>
                                    <Button :label="t(`ui.action.add`)" size="small" tier="boring" :class="offersAdd ? `` : `invisible`" @click="addNew">
                                        <template #icon><Icon name="plus" /></template>
                                    </Button>
                                </template>
                                <CapabilityDraftRow v-if="draftOpen" :name="draftName" :mark="entryMark(selected)" :connecting="connecting">
                                    <CapabilitySetupForm v-bind="draftForm" :entry="selected" v-on="formEvents" />
                                </CapabilityDraftRow>
                                <CapabilityInstanceRow
                                    v-for="instance in selectedInstances"
                                    :key="instance.id"
                                    :entry="selected"
                                    :instance="instance"
                                    :peer="peerOf(selected.kind, instance.id)"
                                    :state="rowState(selected, instance)"
                                    :mark="markOf(instance)"
                                    :favicon="siteIcons.get(instance.id)"
                                    :facts="cardRowFacts(instance)"
                                    :open="editing?.id === instance.id"
                                    :hub="hubRow(instance.id)"
                                    :work="workOf(instance.id)"
                                    :landed="landedOn(instance.id)"
                                    :trouble="troubleOf(instance.id)"
                                    @update:open="toggleRow(instance.id, $event)"
                                    @connect="openPairing(selected, instance)"
                                    @revoke="removePairedAccess(selected, instance.id)"
                                    @browse="openBrowser(instance.id, instance.id, `browse`)"
                                    @login="openBrowser(instance.id, instance.id)"
                                    @agent-login="startAgentLogin(instance.id)"
                                    @rename="askRename(instance.id)"
                                    @remove="confirmRemoveId = instance.id"
                                    @save="saveToHub(instance.id, $event)"
                                >
                                    <CapabilitySetupForm v-if="editing?.id === instance.id" v-bind="rowForm" :entry="selected" v-on="formEvents" />
                                    <!-- The pairing a Connect or a fresh add started, under the row it pairs rather than over the page. -->
                                    <template v-if="pairingDialog?.id === instance.id" #pairing>
                                        <component :is="pairingDialog.is" v-bind="pairingDialog.props" />
                                    </template>
                                </CapabilityInstanceRow>
                                <!-- Last, after what is actually connected: machines already reachable through desktop sync, which this tile would give commands, files and screen. -->
                                <SyncOnlyDeviceRow
                                    v-for="device in selectedDevices"
                                    :key="device.id"
                                    :device="device"
                                    :leaving="disconnectingAt(device.machine)"
                                    @connect="openConnection(device.entryId, device.id)"
                                    @disconnect="disconnecting = device"
                                />
                                <!-- The last one just went: said where it stood, with the way back one press away. -->
                                <CapabilityRemovedNote v-if="removedHere" :name="removedHere" :tile="entryName(selected)" @connect="addNew" />
                            </RowGroup>

                            <BackgroundProcessRows
                                v-if="detail.advanced.value && cardProcesses.length > 0"
                                :rows="cardProcesses"
                                :busy="processBusy"
                                @start="startProcess"
                                @stop="stopProcess"
                            />

                            <!-- What the tile does and how to get its credential, after what is there to do about it: whole under a first
                                 connection's form, folded into one line once something is listed, and beside a new
                                 connection's form on a wide pane, where the side column carries it instead. -->
                            <div v-if="hasContext" :class="addingHere ? `@3xl:hidden` : ``">
                                <button
                                    v-if="!contextWhole"
                                    type="button"
                                    :class="ui.textButton({ tone: `quiet` })"
                                    :aria-expanded="contextOpen"
                                    @click="contextOpen = !contextOpen"
                                >
                                    <Icon :name="contextOpen ? 'chevron-down' : 'chevron-right'" class="text-2xs" />
                                    {{ t(`capabilities.capabilities.howItWorks`) }}
                                </button>
                                <CapabilityContext
                                    v-if="contextOpen || contextWhole"
                                    :class="contextWhole ? `` : `mt-3`"
                                    :entry="selected"
                                    :values="values"
                                    :effects="contextEffects"
                                />
                            </div>
                        </div>

                        <!-- Docked reference column while a connection is being added, shown only above @3xl (below it, the form or the
                             fold carries it). One that exists has been through all of it: it opens on its settings alone. -->
                        <template v-if="addingHere" #aside>
                            <CapabilityContext :entry="selected" :values="values" :effects="liveEffects" />
                        </template>
                    </CatalogDetail>
                </div>

                <!-- Step 1: the catalog. -->
                <CapabilityCatalogPane
                    v-else
                    v-model="search"
                    :catalog="catalog"
                    :making="making"
                    :icons="siteIcons"
                    :walk-count="walkQueue.length"
                    @pick="pick"
                    @open="openConnection"
                    @setup="startSetup"
                />
            </Await>

            <!-- Removal tears down real sandbox state (MCP config, SSH host, service provisioning); confirm first. -->
            <ConfirmDialog
                :open="confirmRemoveId !== undefined"
                :header="t(`capabilities.capabilities.removeCapability`)"
                :confirm-label="t(`ui.action.remove`)"
                confirm-icon="trash"
                @cancel="confirmRemoveId = undefined"
                @confirm="confirmRemove"
            >
                <template #description>
                    {{ t(`ui.action.remove`) }} <b>{{ confirmRemoveId }}</b> {{ t(`capabilities.capabilities.sandboxTearsDownConfiguration`) }}
                </template>
            </ConfirmDialog>

            <!-- Names what stops as precisely as the Devices board does: this is the same revoke, pressed from the tile. -->
            <ConfirmDialog
                :open="disconnecting !== undefined"
                :header="t(`capabilities.capabilities.disconnectHeader`, { machine: disconnecting?.title ?? t(`shared.thisMachine`) })"
                :confirm-label="t(`ui.action.disconnect`)"
                confirm-icon="times"
                @cancel="disconnecting = undefined"
                @confirm="void confirmDisconnectDevice()"
            >
                <template #description>
                    <span class="font-mono">{{ disconnecting?.title }}</span> {{ t(`capabilities.capabilities.losesAccessToSandbox`) }}
                </template>
                <p class="text-muted">{{ t(`capabilities.capabilities.connectingAgainMeansRunning`) }}</p>
            </ConfirmDialog>

            <!-- The one edit that's a migration rather than a form field; see askRename. -->
            <CapabilityRenameDialog
                :visible="renameId !== undefined"
                :id="renameId ?? ''"
                :busy="renaming"
                :error="renameError"
                @update:visible="renameId = undefined"
                @rename="confirmRename"
            />

            <!-- Guided login for one account: a live Chromium shown as video and driven back, signed into by hand. -->
            <BrowserProfileDialog v-model:visible="profileVisible" v-bind="profileWindow" @done="refetch()" />
        </template>
    </SplitView>
</template>
