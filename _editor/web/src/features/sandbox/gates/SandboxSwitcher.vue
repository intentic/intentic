<script setup lang="ts">
import TourMark from "../../tour/TourMark.vue";
import type { ViewBadge } from "@intentic/extension-api";
import { SandboxLogo, type TipTone, type TooltipValue } from "@intentic/ui";
import { localPath } from "@intentic/sandbox-contract/app-routes";
import { computed, unref } from "vue";
import { useRoute, useRouter } from "vue-router";
import ViewBadgeChip from "../../../workbench/views/ViewBadgeChip.vue";
import { RUNNING_MARK_CLASS } from "../../../workbench/views/viewBadge";
import TileMark from "../../../components/TileMark.vue";
import { restartRunning, restartWaiting } from "../../../models/sandbox/live/sandboxRestart";
import { isPage } from "../../../lib/routes/links";
import { sandboxAvailabilityVisual } from "../overview/availability";
import { useSandboxAvailability } from "../overview/useSandboxAvailability";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { useWorkspaceTree } from "../../../models/workspace/tree/useWorkspaceTree";
import { isOwnSandbox } from "../../../app/environments/presence/ownSandbox";
import { localFace } from "../../../app/environments/local";
import { localHost } from "../../../app/environments/localHost";
import { openSandboxSettings, useSwitcherDuties } from "./switching/switcherDuties";
import { useDiagnosisNotice, useVisibleOutage } from "./useVisibleOutage";
import { useT } from "@intentic/ui/i18n";

// The rail's top tile, shared by the workspace and the desktop app's local windows, and a plain door in both: no panel
// opens from it. Switching is what stands under it (OtherSandboxes.vue): a tile per other place while there are at most
// three, then the add tile; past three the cluster, which unrolls the rail onto every sandbox; and Alt+1…9.
// In the workspace its tooltip says which sandbox this is and where it runs, and a press opens that sandbox's settings.
// In a local window it is This computer, the place that window shows, and a press opens This computer's own page (the
// view the app marks for it, Devices: the machine, its engine and the sandboxes it runs), lit there and wearing that
// page's marks, as the sandbox's logo opens its settings. Until 2026-11-10 the local logo raised the list of the
// account's sandboxes on hover, a second way of switching only one of the two windows had (the owner: "no menu on hover
// of This computer's logo").
// Setup/news/action badges belong to gettingStarted/SandboxErrands.vue, leaving this tile focused on the place.
// What it does besides drawing (Alt+1…9, the account's sandboxes asked for) is switcherDuties.ts's.

const t = useT();

const sandbox = useSandbox();
const { hasSnapshot } = useWorkspaceTree();
const availability = useSandboxAvailability(hasSnapshot);
const availabilityVisual = computed(() => sandboxAvailabilityVisual(availability.value));
const router = useRouter();
const route = useRoute();
// WORK THAT ENDS BY REPLACING THIS SANDBOX, while it is still running. Not on the attention badge (now on the
// getting-started ring), which counts what the sandbox needs from its owner: this needs nothing, interrupts nothing yet, and is over in minutes — a standing
// badge for it would teach the reader to stop reading the badge. A mark of its own, on its own corner, saying only
// that something is moving. What it will do is said when it does it, by the lane.
const restarting = computed(() => restartRunning(sandbox.activeSandboxId.value));
// THE SAME WORK, ONCE IT WAITS ON THE OWNER: a rebuild built and held at the gate until they say restart. The spinner
// would keep saying "working, nothing for you to do", the opposite of the truth, so its corner turns into a still,
// plated mark (the rail's own "needs you" chip) and a press on the logo goes to the button that ends the wait.
const waiting = computed(() => restartWaiting(sandbox.activeSandboxId.value));
const WAITING_BADGE: ViewBadge = { mark: `refresh`, tone: `info` };
// THE SANDBOX TOO BUSY TO ANSWER, the one sign of it for its first minute and a half (shell/notifications/sandboxOutage.ts
// BUSY_CARD_AFTER_MS): the running mark turns, and the tooltip says it is busy and on what. Until 2026-12-27 a card came
// up over the workspace instead, and called it a wake.
const busyNotice = useDiagnosisNotice(useVisibleOutage());
const busy = computed(() => (availability.value === `busy` ? busyNotice.value : undefined));

// WHERE THIS SANDBOX RUNS: Intentic's cloud, a machine of the owner's, or somebody else's. Drawn as one mark with the
// connection's state — the glyph says which machine, its ink says whether that machine answers — because both are
// facts about the same link and two corners saying it was twice the tile for one sentence. That sentence rides the
// control's own label, because a glyph alone cannot be the only place a reader can learn this. None in a local window.
const { placement } = useSwitcherDuties();
// A window on a folder of this computer (app/environments/local.ts), whose logo is This computer's.
const local = localFace() !== undefined;

// One label for the whole control, its marks included, since a tooltip on a mark would nest inside this one.
const switcherLabel = computed(() => {
    const name = sandbox.active.value?.name ?? t(`sandbox.sandboxSwitcher.sandboxes`);
    const status =
        availability.value === `live` || availability.value === `stale`
            ? undefined
            : t(`sandbox.sandboxSwitcher.sandboxState`, { state: availabilityVisual.value.label.toLowerCase() });
    return [name, placement.value?.detail, status, waiting.value, restarting.value].filter((part) => part !== undefined).join(` · `);
});

// A short retry keeps the healthy ink; changing colour is itself the alarm being avoided.
const connectionInkClass = computed(() => availabilityVisual.value.inkClass);

// THE LOGO, IN THE WORKSPACE: a door to this sandbox's settings (the tile already lights up on that page). Its tooltip is
// just the cog's own word.
const settingsHere = (): void => openSandboxSettings(router, sandbox.active.value);
// While it waits, the tooltip says what for, in the receipt's own words, rather than the cog's; while it is busy, what the
// diagnosis found.
const doorTip = computed<TooltipValue>(() => {
    if (waiting.value !== undefined) {
        return { title: t(`sandbox.restartWatch.builtWaiting`), note: t(`sandbox.restartWatch.builtWaitingDetail`), tone: `info` };
    }
    return busy.value === undefined ? t(`shared.settings`) : { title: busy.value.title, note: busy.value.body, tone: `info` };
});
const doorLabel = computed(
    () =>
        t(`sandbox.sandboxSwitcher.settingsOf`, { name: sandbox.active.value?.name ?? t(`sandbox.sandboxSwitcher.sandboxes`) }) +
        switcherLabel.value.slice((sandbox.active.value?.name ?? t(`sandbox.sandboxSwitcher.sandboxes`)).length),
);

// THE LOGO, IN A LOCAL WINDOW: This computer, a door to its own page (the view the app marks `logo`, Devices), which has
// no tile of its own on the rail, so the logo wears what that tile would: its corner for news, its running mark. A
// window with no such view (a page with no app behind it) opens the folder instead.
const logoView = local ? localHost().views.find((view) => view.logo === true) : undefined;
const logoPath = logoView === undefined ? localPath(`files`) : `/${logoView.path}`;
const logoLit = computed(() => local && (route.path === logoPath || route.path.startsWith(`${logoPath}/`)));
const logoBadge = computed<ViewBadge | undefined>(() => unref(logoView?.badge));
const badgeTone = (tone: ViewBadge[`tone`]): TipTone | undefined => (tone === `warning` ? `warning` : tone === `danger` ? `danger` : undefined);
const logoNote = computed(() =>
    [logoView?.title(), logoBadge.value?.tooltip, logoBadge.value?.running].filter((part) => part !== undefined && part !== ``).join(` · `),
);
const logoLabel = computed(() => [t(`sandbox.sandboxSwitcher.thisComputer`), logoNote.value].filter((part) => part !== ``).join(` · `));
const logoTip = computed<TooltipValue>(() => ({
    title: t(`sandbox.sandboxSwitcher.thisComputer`),
    tone: badgeTone(logoBadge.value?.tone),
    note: logoNote.value,
}));
const openLogo = (): void => {
    if (!logoLit.value) {
        void router.push(logoPath);
    }
};
</script>

<template>
    <!-- The rail's top control, a door in both windows: the active sandbox's settings in the workspace, This computer's
         own page in a local window. -->
    <span class="relative flex">
        <button
            v-if="local"
            type="button"
            data-rail-key="place:this-computer"
            class="sandbox-switcher icon-rail-tile ui-row-select ui-row-select-horizontal flex items-center justify-center overflow-hidden rounded-lg text-link"
            :class="{ 'ui-row-select-on': logoLit }"
            :aria-label="logoLabel"
            :aria-current="logoLit ? 'page' : undefined"
            v-tooltip.right="logoTip"
            @click="openLogo"
        >
            <!-- This computer has one mark, whichever folder the local window shows, drawn in full ink on every page as a
                 sandbox's picture is: it is this window's logo, not a tile to pick. Until 2026-11-11 it was muted away from
                 Devices, the one logo on any rail that looked switched off while the reader stood in its place, and its
                 flight out of the unrolled rail (where it is lit) changed colour as it landed. Its own page lights the
                 tile's ground, as a sandbox's settings light its logo's. -->
            <Icon name="desktop" class="icon-rail-glyph" aria-hidden="true" />
        </button>
        <button
            v-else
            type="button"
            :data-rail-key="sandbox.activeSandboxId.value === undefined ? undefined : `sandbox:${sandbox.activeSandboxId.value}`"
            class="sandbox-switcher icon-rail-tile ui-row-select ui-row-select-horizontal flex items-center justify-center overflow-hidden rounded-lg"
            :class="isPage(route, `sandboxSettings`) ? 'ui-row-select-on ui-row-select-plate text-link' : 'text-muted hover:text-content'"
            :aria-label="doorLabel"
            v-tooltip.right="doorTip"
            @click="settingsHere()"
        >
            <span class="icon-rail-picture flex items-center justify-center overflow-hidden rounded-md [&_span]:text-inherit">
                <SandboxLogo :image="sandbox.active.value?.image ?? null" :name="sandbox.active.value?.name" />
            </span>
        </button>
        <!-- WHERE IT RUNS AND WHETHER IT ANSWERS, on the bottom-left corner: bottom-right is where every icon on the
             rail shows its running mark, so that corner belongs to the spinner below. The glyph
             is the machine, its ink the connection: quiet whenever the answer is neither "online" nor "wrong", so a
             fact that is always true carries an errand's weight only when there is one. A plate, where the running
             mark is a bare glyph: this one sits over whatever picture the owner uploaded, and a glyph alone on a photo
             is unreadable. The plate is the tile's own ground, so it reads as a notch cut into the logo rather than a
             second badge. No active sandbox is no link to report, so the corner stays empty rather than guessing.
             aria-hidden: both sentences are already in the button's label above. -->
        <span
            v-if="placement"
            class="sandbox-switcher-mark pointer-events-none absolute bottom-0.5 left-0.5 inline-flex h-[1.6em] w-[1.6em] items-center justify-center rounded-full bg-[color:var(--ui-tile-ground)] leading-none"
            :class="connectionInkClass"
            aria-hidden="true"
        >
            <!-- Plate and glyph measure as every rail badge does, so the corners weigh the same; only the ink differs. -->
            <Icon :name="placement.icon" class="text-[0.9em]" />
        </span>
        <!-- Getting started's way to connecting a model: the sandbox's own settings start here. Its hint leads to them. Not in
             the one this PC came with, whose person came for apps and files: there the chat alone asks for a plan. -->
        <TourMark
            v-if="!local && !isOwnSandbox(sandbox.activeSandboxId.value)"
            step="models"
            place="rail"
            still
            side="right"
            class="absolute left-0.5 top-0.5"
        />
        <!-- This computer's page's news, in the corner every rail tile carries it (the page has no tile of its own). -->
        <ViewBadgeChip v-if="local" :badge="logoBadge" class="sandbox-switcher-mark pointer-events-none absolute right-0.5 top-0.5" />
        <!-- The rail's running mark, on the bottom-right corner as on every other rail icon: it is an errand in flight,
     where the two beside it are standing facts, and the one thing here that must never be crowded. The sentence rides the control's own label,
     since a tooltip on a mark inside a tooltipped button nests inside it. -->
        <!-- Work that has finished its side and waits on the owner to restart: the same corner, the spinner stopped and
             plated, since a turning mark there would say nothing is asked of them. -->
        <ViewBadgeChip
            v-if="!local && waiting !== undefined"
            :badge="WAITING_BADGE"
            class="sandbox-switcher-mark pointer-events-none absolute bottom-0.5 right-0.5"
        />
        <TileMark
            v-else-if="restarting !== undefined || busy !== undefined || (local && logoBadge?.running !== undefined)"
            name="spinner"
            spin
            :class="[RUNNING_MARK_CLASS, `sandbox-switcher-mark pointer-events-none absolute bottom-0.5 right-0.5`]"
        />
    </span>
</template>

<style scoped>
/* The fallback matches the rail's own sizing, so the chip holds its size across text sizes regardless. */
.sandbox-switcher {
    width: var(--icon-rail-tile-size, calc(2.75rem / var(--ui-text-scale)));
    height: var(--icon-rail-tile-size, calc(2.75rem / var(--ui-text-scale)));
}

/* Same reading for the corner badge: the rail's mark size when this sits in the rail, its own copy of the number when it doesn't. */
.sandbox-switcher-mark {
    font-size: var(--icon-rail-mark-size, calc(0.625rem / var(--ui-text-scale)));
}
</style>
