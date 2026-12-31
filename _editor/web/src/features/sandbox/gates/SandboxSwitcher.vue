<script setup lang="ts">
import type { ViewBadge } from "@intentic/extension-api";
import { SandboxLogo, type TipTone, type TooltipValue } from "@intentic/ui";
import { localPath } from "@intentic/sandbox-contract/app-routes";
import { computed, unref } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import ViewBadgeChip from "../../../workbench/views/ViewBadgeChip.vue";
import { RUNNING_MARK_CLASS } from "../../../workbench/views/viewBadge";
import TileMark from "../../../components/TileMark.vue";
import { showsHomeChat } from "../../../lib/routes/home";
import { assistantWord } from "../../../models/home/assistantSandbox";
import { assistantDoor } from "../../../models/sandbox/sandboxScreen";
import { sandboxAvailabilityVisual } from "../overview/availability";
import { useSandboxAvailability } from "../overview/useSandboxAvailability";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { useTier } from "../../../client/sandbox/useTier";
import { useWorkspaceTree } from "../../../models/workspace/tree/useWorkspaceTree";
import { localFace } from "../../../app/environments/local";
import { localHost } from "../../../app/environments/localHost";
import { commandShortcut } from "../../../workbench/commands/useCommands";
import { useSwitcherDuties } from "./switching/switcherDuties";
import { useT } from "@intentic/ui/i18n";

// The rail's top tile, shared by the workspace and the desktop app's local windows, and a plain door in both: no panel
// opens from it. Switching is what stands under it (OtherSandboxes.vue): a tile per other place while there are at most
// three, then the add tile; past three the cluster, which unrolls the rail onto every sandbox; and Alt+1…9.
// IN THE WORKSPACE IT IS THE SANDBOX'S ASSISTANT (2026-12-31): a press opens its home conversation beside this same rail, so
// the logo stays under the pointer, lit, and pressed again goes back to the screen the reader came from
// (models/sandbox/sandboxScreen.ts `assistantDoor`). Until then it opened the sandbox's settings, and with one sandbox
// nothing on the rail led to the assistant; the settings are the gear at the rail's foot (shell/rail/tools/SettingsTile.vue),
// which wears what the sandbox is doing to itself (a rebuild, a restart, too busy to answer). Here stay the place it runs
// and whether it answers.
// In a local window it is This computer, the place that window shows, and a press opens This computer's own page (the
// view the app marks for it, Devices: the machine, its engine and the sandboxes it runs), lit there and wearing that
// page's marks. Until 2026-11-10 the local logo raised the list of the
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
// WHERE THIS SANDBOX RUNS: Intentic's cloud, a machine of the owner's, or somebody else's. Drawn as one mark with the
// connection's state — the glyph says which machine, its ink says whether that machine answers — because both are
// facts about the same link and two corners saying it was twice the tile for one sentence. That sentence rides the
// control's own label, because a glyph alone cannot be the only place a reader can learn this. None in a local window.
const { placement } = useSwitcherDuties();
// A window on a folder of this computer (app/environments/local.ts), whose logo is This computer's.
const local = localFace() !== undefined;

// A short retry keeps the healthy ink; changing colour is itself the alarm being avoided.
const connectionInkClass = computed(() => availabilityVisual.value.inkClass);

// THE LOGO, IN THE WORKSPACE. A guest let into the sandbox has its chat there, and says so.
const { isGuest, homeOnly } = useTier();
const onAssistant = computed(() => showsHomeChat(route));
const sandboxName = computed(() => sandbox.active.value?.name ?? t(`sandbox.sandboxSwitcher.sandboxes`));
const doorWord = computed(() => (isGuest.value && !homeOnly.value ? t(`shared.chat`) : assistantWord(sandbox.activeSandboxId.value)));
const doorTip = computed<TooltipValue>(() => ({ title: doorWord.value, note: sandboxName.value, keys: commandShortcut(`view.home`) }));
// One label for the whole control, its marks included, since a tooltip on a mark would nest inside this one.
const doorLabel = computed(() => {
    const status =
        availability.value === `live` || availability.value === `stale`
            ? undefined
            : t(`sandbox.sandboxSwitcher.sandboxState`, { state: availabilityVisual.value.label.toLowerCase() });
    return [doorWord.value, sandboxName.value, placement.value?.detail, status].filter((part) => part !== undefined).join(` · `);
});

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
    <!-- The rail's top control, a door in both windows: the sandbox's assistant in the workspace, This computer's own page
         in a local window. -->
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
                 tile's ground, as a sandbox's assistant lights its logo's. -->
            <Icon name="desktop" class="icon-rail-glyph" aria-hidden="true" />
        </button>
        <RouterLink
            v-else
            :to="assistantDoor(route)"
            :data-rail-key="sandbox.activeSandboxId.value === undefined ? undefined : `sandbox:${sandbox.activeSandboxId.value}`"
            class="sandbox-switcher icon-rail-tile ui-row-select ui-row-select-horizontal flex items-center justify-center overflow-hidden rounded-lg"
            :class="onAssistant ? 'ui-row-select-on ui-row-select-plate text-link' : 'text-muted hover:text-content'"
            :aria-label="doorLabel"
            :aria-current="onAssistant ? 'page' : undefined"
            v-tooltip.right="doorTip"
        >
            <span class="icon-rail-picture flex items-center justify-center overflow-hidden rounded-md [&_span]:text-inherit">
                <SandboxLogo :image="sandbox.active.value?.image ?? null" :name="sandbox.active.value?.name" />
            </span>
        </RouterLink>
        <!-- WHERE IT RUNS AND WHETHER IT ANSWERS, on the bottom-left corner: bottom-right is where every icon on the
             rail shows its running mark. The glyph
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
        <!-- This computer's page's news, in the corner every rail tile carries it (the page has no tile of its own). -->
        <ViewBadgeChip v-if="local" :badge="logoBadge" class="sandbox-switcher-mark pointer-events-none absolute right-0.5 top-0.5" />
        <!-- And what that page has under way, in the corner every rail tile turns its mark in. -->
        <TileMark
            v-if="logoBadge?.running !== undefined"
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
