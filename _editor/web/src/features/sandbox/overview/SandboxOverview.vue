<script setup lang="ts">
import { platformHealth } from "../../../lib/platform/platformHealth";
import { directMode } from "../../../client/directory/directState";
import {
    AnchoredOverlay,
    Await,
    Button,
    Card,
    CopyButton,
    resourcesSummary,
    SandboxLogo,
    SandboxResourcesDialog,
    toneHover,
    ui,
    vAction,
} from "@intentic/ui";
import type { ResourcesForm } from "@intentic/ui";
import { messageOr } from "@intentic/ui/async";
import type { SandboxSummary } from "@intentic/api-contract";
import { computed, onBeforeUnmount, ref } from "vue";
import { fileToSvgDataUrl } from "../../../lib/imageDataUrl";
import { UPDATE_ACTION_ANCHOR } from "../../../models/sandbox/updateAnchor";
import { useSandboxVersion } from "../../../models/sandbox/useSandboxVersion";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { sandboxAvailabilityVisual } from "./availability";
import { useSandboxAvailability } from "./useSandboxAvailability";
import { useSandboxPlacement } from "./useSandboxPlacement";
import { useWorkspaceTree } from "../../../models/workspace/tree/useWorkspaceTree";
import { useSelfResources } from "../../../models/sandbox/devices/useSelfResources";
import { useTier } from "../../../client/sandbox/useTier";
import SandboxBackupCard from "./backup/SandboxBackupCard.vue";
import SandboxPlanCard from "../../settings/hosted-plan/SandboxPlanCard.vue";
import SandboxManifestCard from "./manifest/SandboxManifestCard.vue";
import OverviewSettingRow from "./OverviewSettingRow.vue";
import OverviewSettingsOutline from "./outline/OverviewSettingsOutline.vue";
import { useSandboxSettings } from "../../../models/sandbox/useSandboxSettings";
import { EDITABLE_VALUE, FIXED_VALUE, LIST, LIST_SECTION, LIST_SECTION_AFTER, LISTS, LISTS_ONE, NAMEPLATE } from "./overviewLook";
import SandboxDomainRow from "./domain/SandboxDomainRow.vue";
import SandboxFenceRow from "./SandboxFenceRow.vue";
import SandboxSleepRow from "./SandboxSleepRow.vue";
import SandboxGpuRow from "./SandboxGpuRow.vue";
import SandboxRunsOnRow from "./SandboxRunsOnRow.vue";
import MoveToRow from "../placement/MoveToRow.vue";
import { useMachineRows, useMoveTo } from "../placement/useMoveTo";
import NameplateHeading from "./nameplate/NameplateHeading.vue";
import SandboxModeRow from "./mode/SandboxModeRow.vue";
import SandboxPostureRow from "./answers/SandboxPostureRow.vue";
import SandboxReachRow from "./answers/SandboxReachRow.vue";
import { usePageDetail } from "../../../parts/sandbox/pageDetail";
import DetailSwitch from "../../../parts/sandbox/DetailSwitch.vue";
import { diskPressing } from "@intentic/sandbox-contract/models/needs-you/needs-rule";
import SandboxStorageCard from "./storage/SandboxStorageCard.vue";
import { useDiskPressure } from "./storage/useDiskPressure";
import SandboxUpdateCard from "./version/SandboxUpdateCard.vue";
import SandboxLogoCropDialog from "./logo/SandboxLogoCropDialog.vue";
import SandboxLogoStyleDialog from "./logo/SandboxLogoStyleDialog.vue";
import { loadPicture, type Picture } from "./logo/logoCrop";
import { daemonBehind, daemonDrifted } from "../../../client/sandbox/useDaemonRoutes";
import { useT } from "@intentic/ui/i18n";
import { askRemoveSandbox } from "../../../models/sandbox/removal/removeSandbox";
import { connectedByAddress } from "../../../models/sandbox/removal/connectedByAddress";

// Overview tab: sandbox identity (name, logo), self-reported image/version/URL relayed live via /info, and the
// non-blocking update prompt. Excludes per-tab status links or a running list: those duplicate badges and panels
// that already live elsewhere (rail, tab badges, Preview/Ports).

const t = useT();

// THREE ANSWERS, THEN ADVANCED (2026-12-19). Simple, the page is who the sandbox is and the three answers nearly every
// other setting follows from: how it runs (who ships the code), its guardrails (how careful), and what it can reach.
// Each is changed where it is read. A problem still stands under the card in both, since it is not a setting: a disk
// running short, a version this page does not expect, settings the sandbox ignores, files with no second copy.
// Everything else (its share of the machine, sleep, the GPU, the fence, where it runs, its address, its plan, its disk,
// its version, removing it) is Advanced, the page's one switch beside its title (parts/sandbox/pageDetail.ts). A
// search answer naming one of those opens Advanced for that visit, and so does every "update ready" link, which names
// the update's own step.
const SIMPLE_ANCHORS: ReadonlySet<string> = new Set([`overview-name`, `overview-mode`, `overview-posture`, `overview-reach`]);
const { advanced, hosted: detailHosted, level: detailLevel } = usePageDetail(
    `overview`,
    () => t(`sandbox.sandboxNav.overview`),
    (id) => id === UPDATE_ACTION_ANCHOR || (id.startsWith(`overview-`) && !SIMPLE_ANCHORS.has(id)),
);

// THE PAGE READS BY TOPIC, AND A SECTION CLIMBS ONLY WHILE IT REPORTS A PROBLEM (2026-12-09). Under the card: what the
// sandbox uses (its plan, its disk, whether those files have a second copy), then what it runs (the version card), then
// removing it. Disk used to sit at the foot, under the update and the drift and settings warnings, so the page went
// resources, builds and problems, then resources again. Now the disk follows the card's Resources row, and a problem
// stands just under the card instead of between two halves of one topic: a disk running short, the sandbox not running
// what this page expects, settings the sandbox ignores (that card exists only then, and is about the settings above).
const { pressure: diskPressure } = useDiskPressure();
const diskUrgent = computed(() => diskPressing(diskPressure.value));
const versionUrgent = computed(() => daemonBehind.value || daemonDrifted.value);

const sandbox = useSandbox();
const { hasSnapshot } = useWorkspaceTree();
const availability = useSandboxAvailability(hasSnapshot);
const availabilityBadge = computed(() => sandboxAvailabilityVisual(availability.value));
// The happy path needs no badge: reaching this tab already means the sandbox is up.
const showAvailabilityBadge = computed(() => availability.value !== `live` && availability.value !== `stale`);
const { info, installed } = useSandboxVersion();

const isOwner = computed(() => sandbox.active.value?.tier === `owner`);
// The name, the logo and the colour are the owner's and Full access's to change (the platform's `requireFullAccess`).
// (2026-11-09) Both live on the platform, so neither is offered while it isn't answering or the window is open without
// it: the name and logo show as they are, and the rail's offline tile says why (RailSignals.vue).
const platformAnswering = computed(() => !platformHealth.down.value && !directMode.value);
const canEditIdentity = computed(() => platformAnswering.value && (isOwner.value || sandbox.active.value?.tier === `maintainer`));
const agentUrl = computed(() => sandbox.daemonUrl.value ?? undefined);
// A sandbox on a machine of ours: its Plan card below keys on this.
const hosted = computed(() => (sandbox.active.value?.hosted ?? null) !== null);
// Which machine this sandbox stands on, said in words beside its name, and the board's "Move to…" for it: the value is
// the press, the strip stands under the card (SandboxRunsOnRow.vue).
const placement = useSandboxPlacement();
const machines = useMachineRows();
const moveTo = useMoveTo(
    () => machines.rows.value,
    () => machines.ownSlug.value,
    () => machines.readAt.value,
);

// THIS SANDBOX'S SHARE OF ITS MACHINE, beside the image and the URL it already reports. The Devices tab can change
// it too, but only for a reader who knows which machine to open first; this is the same form reached from the facts
// about the sandbox itself. Self-hides when its machine is not a connected device — there is no door to send a
// reshape through, and a row saying so would be a row about somebody else's problem.
const selfResources = useSelfResources();
// Changing that share is a device op, maintainer and up at the daemon (`manageDeviceSandbox`), so it reads `canShip`;
// the name and the logo read `canEditIdentity` (owner or Full access at the platform), and the hosted card `isOwner`,
// since it goes to the platform's owner-only routes.
const { canShip } = useTier();
// The Settings rows each hide until their own read answers; the list waits on the settings read as one region instead,
// so a first visit draws the rows' outline rather than an empty heading (OverviewSettingsOutline.vue).
const { loaded: settingsLoaded } = useSandboxSettings();
const shareLine = computed(() => (selfResources.row.value === undefined ? undefined : resourcesSummary(selfResources.row.value)));
const resizing = ref(false);
// The sandbox recreates under this page, so success is the reconnect, not a sentence here. Only a refusal the machine
// actually sent has anything to say, and it is the composable's, so the chat's memory notice shows the same one.
const resizeFailed = computed(() => {
    const failure = selfResources.failure.value;
    return failure === undefined ? undefined : (failure.detail ?? failure.title);
});
// What the row says in place of its button while a reshape runs, from whichever surface started it.
const resizePending = computed(() => {
    const pending = selfResources.pending.value;
    if (pending === undefined) {
        return undefined;
    }
    return pending === `apply` ? t(`sandbox.sandboxOverview.resizeRestarting`) : t(`sandbox.sandboxOverview.resizeSaving`);
});
const applyResize = async (shape: ResourcesForm): Promise<void> => {
    resizing.value = false;
    await selfResources.apply(shape);
};
// Saving leaves the sandbox running, so unlike Apply this one answers: the share line picks up "changes on restart".
const saveResize = async (shape: ResourcesForm | undefined): Promise<void> => {
    resizing.value = false;
    await selfResources.save(shape);
};

// The name renames itself in place (<InlineRename>, owner and Full access). The logo is separate and live at all times:
// an SVG saves as soon as it is picked, and any other picture opens the cropper first (`pickFile`), whose Save writes it.
const fileInput = ref<HTMLInputElement | null>(null);
const logoError = ref<string | undefined>(undefined);

// The menu offers an upload or presets even before an image has been set.
const logoTrigger = ref<HTMLButtonElement | null>(null);
const logoMenuOpen = ref(false);
const logoBusy = ref(false);
const logo = computed(() => sandbox.active.value?.image ?? undefined);
const stylingSandbox = ref<SandboxSummary>();
const croppingPicture = ref<Picture>();
const closeCropper = (): void => {
    if (croppingPicture.value !== undefined) {
        URL.revokeObjectURL(croppingPicture.value.url);
    }
    croppingPicture.value = undefined;
};
onBeforeUnmount(closeCropper);
// The cropper's Save: an error is thrown back for the dialog to show, since it stays open to try again.
const saveCroppedLogo = async (image: string): Promise<void> => {
    const id = sandbox.active.value?.id;
    if (id !== undefined) {
        await sandbox.update(id, { image });
    }
};

// One line under the title, for the logo's own report and the sandbox's standing. The rename says nothing here:
// it carries its own state inside its own box, so entering and leaving edit mode cannot move this card.
const subline = computed<{ text: string; tone: string }>(() => {
    if (logoError.value !== undefined) {
        return { text: logoError.value, tone: `text-danger` };
    }
    if (availability.value === `busy`) {
        return { text: t(`sandbox.sandboxOverview.busyLiveActionsResume`), tone: `text-muted` };
    }
    if (availability.value === `unreachable`) {
        return { text: t(`sandbox.sandboxOverview.notRespondingLiveActions`), tone: `text-muted` };
    }
    if (availability.value === `starting` || availability.value === `warming`) {
        return { text: t(`sandbox.sandboxOverview.gettingWorkspaceReady`), tone: `text-muted` };
    }
    return { text: ``, tone: `text-muted` };
});

// The name goes straight to the platform; the row's cache write is what redraws this card and the rail chip.
const writeName = async (name: string): Promise<void> => {
    const id = sandbox.active.value?.id;
    if (id === undefined) {
        return;
    }
    await sandbox.update(id, { name });
};

const pressLogo = (): void => {
    logoError.value = undefined;
    logoMenuOpen.value = !logoMenuOpen.value;
};

// Writes the logo directly; `null` clears it. `sandbox.update`'s cache write updates this tile and the rail chip
// together.
const writeLogo = async (image: string | null): Promise<void> => {
    const id = sandbox.active.value?.id;
    if (id === undefined) {
        return;
    }
    logoBusy.value = true;
    logoError.value = undefined;
    try {
        await sandbox.update(id, { image });
    } catch (err) {
        logoError.value = messageOr(err, t(`sandbox.sandboxOverview.couldntSaveLogo`));
    } finally {
        logoBusy.value = false;
    }
};

const pickFile = async (event: Event): Promise<void> => {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = ``;
    if (file === undefined) {
        return;
    }
    logoError.value = undefined;
    // SVGs stay as vector data URLs, already framed by their viewBox; everything else opens the cropper, framed on its
    // content (logo/logoCrop.ts). A failed read is a file error, not a save error.
    try {
        if (file.type === `image/svg+xml`) {
            await writeLogo(await fileToSvgDataUrl(file));
            return;
        }
        closeCropper();
        croppingPicture.value = await loadPicture(file);
    } catch {
        logoError.value = t(`sandbox.sandboxOverview.couldntReadImage`);
    }
};

// Each action dismisses the menu before opening its next control.
const changeLogo = (): void => {
    logoMenuOpen.value = false;
    fileInput.value?.click();
};

const removeLogo = async (): Promise<void> => {
    logoMenuOpen.value = false;
    await writeLogo(null);
};

const stylizeLogo = (): void => {
    logoMenuOpen.value = false;
    stylingSandbox.value = sandbox.active.value;
};

// REMOVING OR LEAVING THIS SANDBOX, at the foot of its own page: where a reader who means it looks for it, and away from
// the switcher's rows, which a pointer sweeps on its way to switching. The question and the work are the shell's one
// dialog (models/sandbox/removal/removeSandbox.ts), which outlives this page: removing the sandbox on screen switches to another.
// The line under the heading is the dialog's own first sentence, so the press holds no surprise.
// A sandbox connected by its address is disconnected instead (connectedByAddress.ts): nothing of it is removed anywhere.
const removeWords = computed(() => {
    const row = sandbox.active.value;
    if (!isOwner.value) {
        return { title: t(`sandbox.removeAsk.leaveThis`), lead: t(`sandbox.removeAsk.leadLeave`), press: t(`ui.action.leave`), icon: `sign-out` as const };
    }
    if (row !== undefined && connectedByAddress(row)) {
        return {
            title: t(`sandbox.removeAsk.disconnectThis`),
            lead: t(`sandbox.removeAsk.leadDisconnect`),
            press: t(`ui.action.disconnect`),
            icon: `link-broken` as const,
        };
    }
    const lead = hosted.value ? t(`sandbox.removeAsk.leadHosted`) : t(`sandbox.removeAsk.leadOwn`);
    return { title: t(`sandbox.removeAsk.removeThis`), lead, press: t(`ui.action.remove`), icon: `trash` as const };
});
const askRemove = (): void => {
    const row = sandbox.active.value;
    if (row !== undefined) {
        askRemoveSandbox(row);
    }
};

// The dialog keeps the sandbox it opened for, even if the active sandbox changes during the edit.
const saveStyledLogo = async (image: string): Promise<void> => {
    const target = stylingSandbox.value;
    if (target !== undefined) {
        await sandbox.update(target.id, { image });
    }
};
</script>

<template>
    <div class="@container flex flex-col gap-6">
        <!-- The page's switch, where no hub draws it beside the title. -->
        <div v-if="!detailHosted" class="flex justify-end">
            <DetailSwitch v-model="detailLevel" page :label="t(`sandbox.sandboxNav.overview`)" />
        </div>
        <!-- Identity: logo and name (owner and Full access edit them), self-reported image/version/URL. -->
        <Card data-setting="overview-name" class="flex flex-col gap-4">
            <!-- WHO IT IS, as one block: the logo, the name and its colour, each the press that changes it. What it runs
                 (the image, the version) stands at the line's far end while there is room, and under the name, on the
                 name's own edge, when there is not, so nothing is ever stranded under the logo. -->
            <div :class="NAMEPLATE">
                <div class="relative size-12">
                    <!-- The logo tile is the control itself for the owner and Full access, in every state; anyone else sees the logo alone. -->
                    <SandboxLogo v-if="!canEditIdentity" :size="48" :image="logo ?? null" :name="sandbox.active.value?.name" class="shrink-0" />
                    <!-- allow(recipes): THE OVERVIEW HEADING'S 48px SANDBOX LOGO is the button: its box is the logo's
                         (SandboxLogo :size="48"), drawn nowhere else, not a glyph at any of the recipe's sizes, and
                         its width is the logo's too. -->
                    <button
                        v-else
                        ref="logoTrigger"
                        type="button"
                        :disabled="logoBusy"
                        aria-haspopup="dialog"
                        :aria-expanded="logoMenuOpen"
                        :aria-label="logo ? t(`sandbox.sandboxOverview.changeRemoveLogo`) : t(`sandbox.sandboxOverview.addLogo`)"
                        v-tooltip.bottom="logo ? t(`sandbox.sandboxOverview.logoChange`) : t(`sandbox.sandboxOverview.logoAdd`)"
                        :class="ui.iconButton(`group h-12 w-12 overflow-hidden`)"
                        @click="pressLogo"
                    >
                        <SandboxLogo :size="48" :image="logo ?? null" :name="sandbox.active.value?.name" />
                        <span
                            class="absolute inset-0 flex items-center justify-center bg-canvas/70 text-content transition-opacity"
                            :class="logoBusy ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100'"
                        >
                            <Icon :name="logoBusy ? `spinner` : `image`" :spin="logoBusy" class="text-base" />
                        </span>
                    </button>
                    <input ref="fileInput" type="file" accept="image/*" class="hidden" @change="pickFile" />

                    <AnchoredOverlay v-model="logoMenuOpen" :anchor="logoTrigger ?? undefined" side="bottom" cross="start">
                        <div class="flex w-44 flex-col gap-0.5">
                            <button
                                type="button"
                                class="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-content transition-colors hover:bg-content/5"
                                @click="stylizeLogo"
                            >
                                <Icon name="palette" class="shrink-0 text-sm text-muted" />{{ t(`sandbox.logoStyle.menu`) }}
                            </button>
                            <button
                                type="button"
                                class="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-content transition-colors hover:bg-content/5"
                                @click="changeLogo"
                            >
                                <Icon name="image" class="shrink-0 text-sm text-muted" />{{
                                    logo ? t(`sandbox.sandboxOverview.changeLogo`) : t(`sandbox.logoStyle.upload`)
                                }}
                            </button>
                            <button
                                v-if="logo"
                                type="button"
                                class="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-danger transition-colors"
                                :class="toneHover(`danger`)"
                                v-action="removeLogo"
                            >
                                <Icon name="trash" class="shrink-0 text-sm" />{{ t(`sandbox.sandboxOverview.removeLogo`) }}
                            </button>
                        </div>
                    </AnchoredOverlay>

                    <SandboxLogoCropDialog
                        v-if="croppingPicture"
                        :picture="croppingPicture"
                        :name="sandbox.active.value?.name ?? ``"
                        :write="saveCroppedLogo"
                        @close="closeCropper"
                    />
                    <SandboxLogoStyleDialog
                        v-if="stylingSandbox"
                        :name="stylingSandbox.name"
                        :image="stylingSandbox.image"
                        :write="saveStyledLogo"
                        @close="stylingSandbox = undefined"
                    />
                </div>

                <!-- The name and what it runs, sharing the column beside the logo (nameplate/NameplateHeading.vue). -->
                <NameplateHeading
                    :name="sandbox.active.value?.name"
                    :editable="canEditIdentity"
                    :write="writeName"
                    :badge="showAvailabilityBadge ? availabilityBadge : undefined"
                    :subline="subline"
                />
            </div>

            <!-- What the sandbox reports about itself, relayed via /info and never stored by the platform. Its one wait, the
                 first read, is the hub section's own (lazySection), which holds this page's last look until /info answers.
                 Two lists, told apart by what a reader does with them: what can be changed, where each value is itself
                 the press that changes it, and what is only read. No heading over either: the rule between them and
                 the rows' own names say which is which, and "Settings" / "Details" only pushed the rows down (2026-12-16). Side by side from 48rem, where the narrower one still
                 holds an address on one line; split at 36rem it was 12rem wide and broke the sandbox's URL mid-host
                 (2026-12-05), so under 48rem the details follow the settings in the same columns.
                 Drawn from the last answer while the sandbox is away too (the pane's frame says how old it is): hidden
                 until it answered again, the whole block left the page while a sandbox woke and came back with it,
                 pushing everything under it down (2026-12-03). -->
            <div
                v-if="info?.image || installed || agentUrl"
                :class="advanced ? LISTS : LISTS_ONE"
            >
                <section :class="LIST_SECTION" :aria-label="t(`shared.settings`)">
                    <dl data-overview="settings" :class="LIST">
                        <Await :of="settingsLoaded" :imprint="advanced ? `sandbox.overview.settings` : `sandbox.overview.answers`">
                            <template #fallback><OverviewSettingsOutline :advanced="advanced" /></template>
                            <!-- A failed read leaves the rows that read it hidden, as before: the page says nothing more of it. -->
                            <template #failed />
                        <!-- The three answers, first: how it runs decides what the rest of the app asks of the reader
                             (overview/mode/SandboxModeRow.vue), the guardrails what waits for a yes, and what it reaches
                             what agents can work on. -->
                        <SandboxModeRow />
                        <SandboxPostureRow />
                        <SandboxReachRow />
                        <template v-if="advanced">
                        <!-- Its share of the machine, and the one form that changes it. Maintainer and up: acting on a device is
                             maintainer-floored at the daemon, so a member below that gets the fact without a press that would refuse. -->
                        <OverviewSettingRow v-if="shareLine" data-setting="overview-resources" :label="t(`sandbox.sandboxOverview.resources`)">
                            <!-- In flight, the press gives way to what it set going: a value that still looked
                                 pressable answered nothing for the seconds before the sandbox drops. -->
                            <button v-if="canShip && resizePending === undefined" type="button" :class="EDITABLE_VALUE" @click="resizing = true">
                                <span class="flex min-w-0 items-baseline gap-1.5">
                                    <span class="min-w-0 break-words">{{ shareLine }}</span>
                                    <Icon name="pencil" class="shrink-0 text-2xs text-subtle opacity-60 transition-opacity group-hover/value:opacity-100" aria-hidden="true" />
                                </span>
                                <span class="sr-only">{{ t(`sandbox.sandboxOverview.change`) }}</span>
                            </button>
                            <span v-else :class="FIXED_VALUE">{{ shareLine }}</span>
                            <span
                                v-if="canShip && resizePending !== undefined"
                                role="status"
                                data-testid="overview-resize-pending"
                                class="inline-flex items-center gap-1.5 text-subtle"
                            >
                                <Icon name="spinner" spin class="shrink-0" aria-hidden="true" />{{ resizePending }}
                            </span>
                            <p v-if="resizeFailed !== undefined" class="text-warning">{{ resizeFailed }}</p>
                        </OverviewSettingRow>
                        <!-- Whether the machine it stands on may put it to sleep while nobody needs it; self-hides for a hosted one. -->
                        <SandboxSleepRow />
                        <!-- Who may use the host GPU, and GPU work paused after the host reported a GPU reset; self-hides without one. -->
                        <SandboxGpuRow />
                        <!-- What it may reach on the networks around that machine; says a hosted one has none to fence. -->
                        <SandboxFenceRow />
                        </template>
                        </Await>
                    </dl>
                </section>

                <section v-if="advanced" :class="[LIST_SECTION, LIST_SECTION_AFTER]" :aria-label="t(`sandbox.sandboxOverview.details`)">
                    <dl data-overview="details" :class="LIST">
                        <!-- The rail's corner mark, in words, and on the owner's own computers the press that moves it. -->
                        <SandboxRunsOnRow v-if="placement" :placement="placement" :move-to="moveTo" :slug="machines.ownSlug.value" :movable="canShip" />
                        <OverviewSettingRow v-if="agentUrl" stacked :label="t(`sandbox.sandboxOverview.sandboxUrl`)">
                            <!-- `touch-target`: this link isn't exempt like inline prose text, since it's icon-bearing, alone on its row, and opens a new tab. -->
                            <a
                                :href="agentUrl"
                                target="_blank"
                                rel="noopener"
                                class="touch-target inline-flex min-w-0 items-start gap-1 py-1 font-mono text-link hover:underline"
                            >
                                <span class="min-w-0 [overflow-wrap:anywhere]">{{ agentUrl }}</span>
                                <Icon name="external-link" class="shrink-0 text-2xs" />
                            </a>
                            <template #action><CopyButton :text="agentUrl" /></template>
                        </OverviewSettingRow>
                        <!-- The owner's own domain beside it; self-hides for everyone else and where the platform offers none. -->
                        <SandboxDomainRow />
                    </dl>
                </section>
            </div>
        </Card>

        <!-- A move picked from "Runs on", said before it is made: under the card, where the strip has the page's width. -->
        <MoveToRow :move-to="moveTo" :slug="machines.ownSlug.value" strip-only />

        <!-- Recreates the container serving this page, so it warns before it is applied and the reconnect is the answer. -->
        <SandboxResourcesDialog
            v-if="canShip && selfResources.reshapable.value"
            :open="resizing"
            :name="sandbox.active.value?.name ?? selfResources.slug.value ?? ``"
            :current="selfResources.current.value"
            :engine="selfResources.engine.value"
            :self-warning="true"
            :can-save="selfResources.canSave.value"
            @cancel="resizing = false"
            @apply="applyResize"
            @save="saveResize"
        />

        <!-- PROBLEMS, while there are any, most severe first. A full disk stops everything. -->
        <SandboxStorageCard v-if="diskUrgent" />
        <!-- The version card while this app and the sandbox disagree (VersionDrift: a route gap instead of a silent 404;
             fires in dev too, where versions are all 0.0.0): parts of this page may misbehave until it is fixed. -->
        <SandboxUpdateCard v-if="versionUrgent" />
        <!-- Values the sandbox ignores in its own settings files: about the settings just above. Self-hides otherwise. -->
        <SandboxManifestCard />

        <!-- The files here exist nowhere else and the reader is at a computer that could change that; self-hides otherwise.
             A risk to the work, so it stands with the problems in Simple too. -->
        <SandboxBackupCard />

        <template v-if="advanced">
            <!-- WHAT IT USES. A cloud sandbox's plan, for its owner only (a member can neither pay for one nor change it): what
                 it is on, its hours, and the one way to change it. Self-hides for a sandbox on the owner's own computer. -->
            <SandboxPlanCard v-if="hosted && isOwner && sandbox.active.value" :sandbox-id="sandbox.active.value.id" />
            <!-- What fills the disk and what may be freed; maintainer-only like the routes behind it, self-hides otherwise. -->
            <SandboxStorageCard v-if="!diskUrgent" />

            <!-- WHAT IT RUNS: the version, the update on offer or the checkout rebuild, the way back. -->
            <SandboxUpdateCard v-if="!versionUrgent" />

            <!-- Last on the page, and only a press away from its question: the dialog asks, counts down and can be undone. -->
            <Card
                v-if="sandbox.active.value"
                data-setting="overview-remove"
                class="flex flex-col gap-3 @md:flex-row @md:items-center @md:justify-between"
            >
                <div class="flex min-w-0 flex-col gap-0.5">
                    <h3 class="text-sm font-medium text-content">{{ removeWords.title }}</h3>
                    <p class="text-xs text-muted">{{ removeWords.lead }}</p>
                </div>
                <div class="shrink-0">
                    <Button size="small" tier="quiet" tone="danger" :label="removeWords.press" @click="askRemove">
                        <template #icon><Icon :name="removeWords.icon" /></template>
                    </Button>
                </div>
            </Card>
        </template>
    </div>
</template>
