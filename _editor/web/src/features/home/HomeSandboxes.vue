<script setup lang="ts">
import type { SandboxSummary } from "@intentic/api-contract";
import { computed, ref, TransitionGroup } from "vue";
import type { MenuItem } from "primevue/menuitem";
import { RouterLink, useRoute, useRouter } from "vue-router";
import { Beacon, ContextMenu, foldRows, menuGroups, SandboxLogo, ui } from "@intentic/ui";
import Icon from "@intentic/ui/icon";
import { useT } from "@intentic/ui/i18n";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { sleepingOn } from "../../client/sandbox/wake/sandboxAnswer";
import { fadedPresence } from "../../client/sandbox/wake/sandboxPresence";
import SandboxPresenceDot from "../../components/rail/SandboxPresenceDot.vue";
import SandboxTileFace from "../../components/rail/SandboxTileFace.vue";
import { presenceWords } from "../sandbox/gates/switcherRows";
import { useTier } from "../../client/sandbox/useTier";
import { assistantSandbox } from "../../models/home/assistantSandbox";
import { tileAction } from "../../models/home/homeFacts";
import { arrangedSandboxes, sandboxOrder } from "../../models/home/sandboxOrder";
import { movedOrder, useSortableDrag } from "../../components/sortable/sortableDrag";
import SortableLift from "../../components/sortable/SortableLift.vue";
import { useRequestAddSandbox, warmAddSandbox } from "../../models/sandbox/addSandbox";
import { connectedByAddress } from "../../client/sandbox/connectedByAddress";
import { askRemoveSandbox } from "../../models/sandbox/removal/removeSandbox";
import { useSandboxPresence } from "../../models/home/useSandboxPresence";
import { processAskedBy } from "../../models/processes/processAddress";
import { foldedPath, sameViewPath } from "../../models/sandbox/sandboxScreen";
import { GUEST_SECTION } from "../../models/sandbox/sandboxNav";
import { useAuth } from "../../client/auth/useAuth";
import { HOME_PATH } from "../../lib/routes/firstScreens";
import { signInAt } from "../../lib/routes/signIn";
import { page, routeSandbox, toHome } from "../../lib/routes/links";
import { masterRail } from "../../models/home/masterRail";
import HomeTileBadge from "./HomeTileBadge.vue";
import { RUNNING_MARK_CLASS } from "../../workbench/views/viewBadge";
import TileMark from "../../components/TileMark.vue";
import { useFaceProcesses } from "../../models/processes/faceProcesses";
import { sandboxRunOf } from "../../models/processes/processTiles";
import { processNote } from "../../models/processes/processWords";
import HomeNoSandbox from "./HomeNoSandbox.vue";
import AssistantOffer from "./room/offer/AssistantOffer.vue";
import { desktopApp } from "../../app/environments/desktop";
import { goToThisComputer, onThisComputer } from "../../models/home/thisComputerAway";
import { commandShortcut } from "../../workbench/commands/useCommands";
import NewSandboxTile from "./newSandbox/NewSandboxTile.vue";
import { newSandbox, newSandboxPageShown, readySandboxes, seenReady } from "./newSandbox/newSandbox";

defineOptions({ inheritAttrs: false });
const { phone = false } = defineProps<{ phone?: boolean }>();
const t = useT();
const router = useRouter();
const route = useRoute();
const sandbox = useSandbox();
const { homeOnly } = useTier();
const { user } = useAuth();
// The switcher's own list in the switcher's own order (sandboxOrder.ts `arrangedSandboxes`), never the account's raw
// rows: a setup never finished has no daemon to open a home conversation on, and a desktop folder window's own row is no
// sandbox at all. The sandbox Home is making (newSandbox.ts) is its own tile until its run ends, not a second one beside it.
const making = computed(() => newSandbox.value?.here.add.created.value?.id);
const boxes = computed(() => {
    const listed = arrangedSandboxes(sandbox.sandboxes.value).filter((box) => box.id !== making.value);
    // A phone opens on this list where a desktop opens on the assistant, so there the assistant's sandbox leads it.
    const first = phone ? listed.find((box) => box.id === assistantSandbox.value?.id) : undefined;
    return first === undefined ? listed : [first, ...listed.filter((box) => box !== first)];
});
// A tile carried along the rail lifts off it and follows the pointer, its place an empty dashed slot the others make way
// for (sortableDrag.ts); where it is let go is kept, for the switcher's rows as well.
const list = ref<HTMLElement | null>(null);
const drag = useSortableDrag({
    list: () => list.value,
    ids: () => boxes.value.map((box) => box.id),
    commit: (ids) => (sandboxOrder.value = ids),
});
const lifted = computed(() => boxes.value.find((box) => box.id === drag.carried.value));
const drawn = computed(() => {
    const preview = drag.preview.value;
    return preview === undefined ? boxes.value : preview.flatMap((id) => boxes.value.filter((box) => box.id === id));
});
// The same arrangement from a tile's own menu, for a keyboard (the menu key) and for going back to the order by name.
const tileMenu = ref<{ show: (event: Event) => void }>();
const menuIndex = ref(-1);
const moveBy = (step: number): void => {
    const ids = boxes.value.map((box) => box.id);
    sandboxOrder.value = movedOrder(ids, menuIndex.value, menuIndex.value + step);
};
// A sandbox's settings, straight from its tile, without entering it and finding the switcher's cog. Shown in Home's frame
// (`/home/<sandbox>/settings`): the rail stays, the tile stays lit, and Back or a press on any tile returns to a chat.
// A guest's door names the one section it may open (sandboxNav.ts GUEST_SECTION). The address names the sandbox, which
// selects it (router/shellGates.ts).
const openSettings = (id: string): void => {
    const box = boxes.value.find((candidate) => candidate.id === id);
    if (box === undefined) {
        return;
    }
    seenReady(id);
    void router.push(toHome(id, page.sandboxSettings(box.tier === `guest` ? GUEST_SECTION : undefined)));
};
// THE RAIL FOLDED ONTO A SANDBOX: its sections come back out of the bookmark and the other sandboxes fold away under its
// switcher (shell/rail/railMorph.ts), the page on screen staying as it is (sandboxScreen.ts `foldedPath`). A press on the
// selected sandbox's tile, a double-click or Enter on any, and the menu's Open for a keyboard. From Home's own page,
// which is no page of a sandbox, it opens where it was last left.
const enter = (id: string): void => {
    seenReady(id);
    const folded = foldedPath(route, id);
    if (folded !== undefined) {
        void router.push(folded);
    }
};
const withMenuId = (act: (id: string) => void): void => {
    const id = boxes.value[menuIndex.value]?.id;
    if (id !== undefined) {
        act(id);
    }
};
// A sandbox connected by its address (Add sandbox ▸ Connect) goes back off the rail from its own tile, as it came on: the
// shell's removal dialog, which for such a row only disconnects it (client/sandbox/connectedByAddress.ts).
const menuBox = computed(() => boxes.value[menuIndex.value]);
const disconnect = (id: string): void => {
    const box = boxes.value.find((candidate) => candidate.id === id);
    if (box !== undefined) {
        askRemoveSandbox(box);
    }
};
// Where it stands on the page is one row that opens onto the ways to move it, each only where it would move.
const arrangeRows = (): MenuItem[] => [
    ...(menuIndex.value > 0 ? [{ label: t(`home.moveTileUp`), icon: `arrow-up`, command: () => moveBy(-1) }] : []),
    ...(menuIndex.value < boxes.value.length - 1 ? [{ label: t(`home.moveTileDown`), icon: `arrow-down`, command: () => moveBy(1) }] : []),
    ...(sandboxOrder.value.length === 0 ? [] : [{ label: t(`home.sortByName`), icon: `sort-desc`, command: () => (sandboxOrder.value = []) }]),
];
const tileMenuItems = computed<MenuItem[]>(() =>
    menuGroups(
        [
            // A home-only guest has no sandbox to enter, so neither a way in nor settings to open in one.
            ...(homeOnly.value
                ? []
                : [
                      { label: t(`ui.action.open`), icon: `sign-in`, command: () => withMenuId(enter) },
                      { label: t(`shared.settings`), icon: `sliders-h`, command: () => withMenuId(openSettings) },
                  ]),
            ...foldRows({ label: t(`home.arrange`), icon: `sort-desc` }, arrangeRows()),
        ],
        menuBox.value !== undefined && connectedByAddress(menuBox.value)
            ? [{ label: t(`home.disconnectTile`), icon: `sign-out`, command: () => withMenuId(disconnect) }]
            : [],
    ),
);
// Beside the rail at the tile's height, as the shell's own tile menu opens (ShellDesktop.vue `showBesideRail`).
const openTileMenu = (event: MouseEvent, id: string): void => {
    event.preventDefault();
    menuIndex.value = boxes.value.findIndex((box) => box.id === id);
    const tile = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    const rail = (tile?.closest(`nav`) ?? tile)?.getBoundingClientRect();
    const top = tile?.getBoundingClientRect().top;
    tileMenu.value?.show(rail === undefined || top === undefined ? event : new MouseEvent(`click`, { clientX: rail.right, clientY: top }));
};
// Before the first sandbox the + wears getting started's beacon, a quiet second way to the press the page itself leads
// with (HomeNoSandbox.vue). No coach mark beside it any more: the page says what it would have said, and a popover over
// a page that already asks for the same press is two voices for one thing.
// Each tile's badge reads its own sandbox's count (HomeTileBadge.vue), from the same cache entry these readings fill.
const presence = useSandboxPresence();
// WHETHER EACH IS AWAKE, as a dot in its tile's lower right corner (client/sandbox/wake/sandboxPresence.ts), the same dot
// Intentic OS's bar wears, so a sandbox reads the same on both. A tile is faded only when it cannot be reached now: one
// asleep opens at a press and is not dimmed as if it were broken, as it was while dimming meant "its last read failed".
const presenceAt = (box: SandboxSummary) => presence.value.get(box.id)?.presence;
const standing = (box: SandboxSummary) => presenceWords(presenceAt(box), { working: presence.value.get(box.id)?.working, machine: sleepingOn(box) });
// A run about a sandbox that has its tile (its setup still finishing, a sync, a recreate) turns on that tile, with its line
// in the hover, rather than standing as a second tile with the same letters (processTiles.ts `foldedOnSandbox`).
const { list: processes } = useFaceProcesses();
const runOf = (id: string) => sandboxRunOf(processes.value, id);
// The one the reader's assistant lives in says so first: it is the tile to ask in.
const livesIn = (id: string): string | undefined => (assistantSandbox.value?.id === id ? t(`home.section.homeConversation`) : undefined);
const noteOf = (box: SandboxSummary): string => [livesIn(box.id), standing(box), actionNoteOf(box.id)].filter((part) => part !== undefined).join(` · `);
const actionNoteOf = (id: string): string => {
    const run = runOf(id);
    if (run !== undefined) {
        return processNote(run);
    }
    if (readySandboxes.value.has(id)) {
        return t(`home.newSandbox.ready`);
    }
    // The selected sandbox is one press from its own views; any other shows first, and opens on the second.
    return selected(id) && !homeOnly.value ? t(`home.clickToFold`) : t(`home.doubleClickToEnter`);
};
// The tile of the sandbox whose chat the page shows; on a page of the person's own (settings), none is.
// While the new sandbox's page, or a process's, stands in the chat's place, its tile is the selected one; the new
// sandbox's dialog over the chat leaves the chat's own tile selected.
// Around any page of a sandbox in Home's frame, the sandbox its address names is the selected one; on Home's own page
// with none named yet, the one open. None while the reader is on This computer, whose tile is lit then (below).
const selected = (id: string): boolean =>
    masterRail.value &&
    !onThisComputer.value &&
    (routeSandbox(route) ?? (route.name === `home` ? sandbox.activeSandboxId.value : undefined)) === id &&
    !newSandboxPageShown(route, newSandbox.value) &&
    processAskedBy(route) === undefined;
const labelOf = (box: SandboxSummary): string =>
    [t(`home.sandboxAttention`, { name: box.name, count: presence.value.get(box.id)?.needsYou ?? `—` }), livesIn(box.id), standing(box)]
        .filter((part) => part !== undefined)
        .join(` · `);
// THIS COMPUTER, in the desktop app: a place of the same rank as the sandboxes, first on this rail as it is first in the
// switcher (SandboxSwitcher.vue), so the way there is where the way to every sandbox is. One press, since there is
// nothing to select first: the app shows it in this window's place. Never dragged, its place and its Alt+0 being fixed.
// It arrives with its own rail unrolled, This computer lit among the sandboxes as a sandbox picked here is, so the rail
// keeps its shape across the swap and a press on the lit tile there folds it (desktop.ts `openThisComputer`). Lit here
// too until the reader is back (models/home/thisComputerAway.ts): the app shows this rail again before telling it which
// sandbox was pressed there, and in the frames between it is the rail they pressed on rather than the one they left.
const inDesktopApp = desktopApp() !== undefined;
const thisComputerTip = computed(() => ({
    title: t(`sandbox.sandboxSwitcher.thisComputer`),
    note: t(`sandbox.sandboxSwitcher.thisComputerNote`),
    keys: commandShortcut(`sandbox.thisComputer`),
}));
// The same add action everywhere: signed in opens the dialog here; signed out returns to it after sign-in.
const add = useRequestAddSandbox();
let last: { id: string; at: number } | undefined;
const choose = (id: string, input: `click` | `enter`): void => {
    const now = Date.now();
    // A home-only guest has no sandbox to enter: its home is the whole of what it reaches there. On a desktop the
    // sandbox already selected folds the rail onto itself at one press: there is nothing left to select.
    const again = !phone && input === `click` && selected(id);
    const action = homeOnly.value ? `select` : again ? `enter` : tileAction(input, last?.id === id, last === undefined ? Infinity : now - last.at);
    last = { id, at: now };
    seenReady(id);
    if (action === `enter`) {
        enter(id);
    } else if (phone) {
        void router.push(toHome(id));
    } else {
        // The view on screen, of this sandbox (sandboxScreen.ts `sameViewPath`): the same section, or where Home opens it
        // around no page of one. Replaced, as a look along the rail; the address names the sandbox, which selects it
        // (router/shellGates.ts).
        void router.replace(sameViewPath(id, route));
    }
};
</script>

<template>
    <!-- On a phone, the master view IS this list: a page of its own. -->
    <nav v-if="phone" v-bind="$attrs" :aria-label="t(`home.sandboxes`)" class="flex h-full flex-col gap-3 overflow-y-auto bg-card p-3">
        <div class="flex items-center justify-between gap-2 px-2 py-1">
            <h1 class="py-2 text-lg font-semibold">{{ t(`home.title`) }}</h1>
            <!-- The phone's first screen has no rail, so the account's settings (sign-out included) are reached from here: the
                 account's own figure, as the desktop rail's foot wears it, since a cog on each row below is that sandbox's. -->
            <RouterLink
                v-if="user !== null"
                :to="toHome(undefined, page.account())"
                :class="ui.iconButton({ size: `xl` })"
                :aria-label="t(`shared.settings`)"
            >
                <Icon name="user" aria-hidden="true" />
            </RouterLink>
            <RouterLink v-else :to="signInAt(HOME_PATH)" :class="ui.textButton({ size: `md` }, `px-3`)">{{
                t(`home.firstRun.signIn`)
            }}</RouterLink>
        </div>
        <!-- A phone has no right-click, so a sandbox's settings are the cog at the end of its row, as in the switcher. -->
        <div v-for="box in boxes" :key="box.id" class="flex w-full shrink-0 items-center gap-1 rounded-xl">
            <button
                type="button"
                :class="ui.menuRow({ size: `lg`, on: selected(box.id) }, `relative flex-1 rounded-xl p-2`)"
                :aria-label="labelOf(box)"
                :aria-current="selected(box.id) ? 'true' : undefined"
                @click="choose(box.id, 'click')"
                @keydown.enter.prevent="choose(box.id, 'enter')"
            >
                <span class="relative flex shrink-0">
                    <SandboxLogo :size="36" :image="box.image ?? null" :name="box.name" :class="{ 'opacity-40 grayscale': fadedPresence(presenceAt(box)) }" />
                    <SandboxPresenceDot :presence="presenceAt(box)" />
                </span>
                <span class="flex min-w-0 flex-1 flex-col">
                    <span class="truncate" data-select-title>{{ box.name }}</span>
                    <span v-if="livesIn(box.id) !== undefined" class="truncate text-xs text-muted">{{ livesIn(box.id) }}</span>
                </span>
                <HomeTileBadge :sandbox-id="box.id" :name="box.name" class="text-[0.625rem]" />
            </button>
            <button
                v-if="!homeOnly"
                type="button"
                :class="ui.iconButton({ size: `xl` })"
                :aria-label="t(`sandbox.sandboxSwitcher.settingsOf`, { name: box.name })"
                @click="openSettings(box.id)"
            >
                <Icon name="cog" aria-hidden="true" />
            </button>
        </div>
        <span class="relative flex shrink-0">
            <button
                type="button"
                :class="ui.menuRow({ size: `lg`, tone: `muted` }, `flex-1`)"
                @click="add"
                @pointerenter="warmAddSandbox"
                @focus="warmAddSandbox"
            >
                <span class="flex size-9 shrink-0 items-center justify-center rounded-lg border border-dashed border-line-strong">
                    <Icon name="box-plus" aria-hidden="true" />
                </span>
                <span>{{ t(`sandbox.words.addSandbox`) }}</span>
            </button>
            <Beacon v-if="!boxes.length" size="sm" class="absolute left-9 top-1" />
        </span>
        <HomeNoSandbox v-if="!boxes.length" nested />
        <AssistantOffer class="border border-line" />
    </nav>
    <!-- On a desktop, the tiles of the shell's own rail (ShellDesktop.vue draws the rail around them, account included),
         worn like every other tile: the same size, selection and corner chip. Only what needs you is counted, in the upper
         right; whether it is awake is the dot in the lower right, and only one that cannot be reached now is faded. -->
    <div
        v-else
        ref="list"
        v-bind="$attrs"
        :aria-label="t(`home.sandboxes`)"
        role="group"
        class="icon-rail-nav scrollbar-none flex flex-col items-center overflow-y-auto overscroll-contain"
        :class="{ 'cursor-grabbing select-none': drag.carried.value !== undefined }"
    >
        <button
            v-if="inDesktopApp"
            type="button"
            class="icon-rail-tile ui-row-select ui-row-select-horizontal flex shrink-0 items-center justify-center rounded-lg"
            :class="onThisComputer ? 'ui-row-select-on text-link' : 'text-muted hover:text-content'"
            :aria-label="t(`sandbox.sandboxSwitcher.thisComputer`)"
            :aria-current="onThisComputer ? 'true' : undefined"
            v-tooltip.right="thisComputerTip"
            @click="goToThisComputer(`unrolled`)"
        >
            <Icon name="desktop" class="icon-rail-glyph" aria-hidden="true" />
        </button>
        <!-- Drag a tile to arrange them; the others slide aside rather than jump. -->
        <TransitionGroup move-class="motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out">
            <!-- The carried tile's own place is the slot it will land in: empty and dashed, inside the tile's box so the
                 rail's scrolling frame never clips it. -->
            <button
                v-for="box in drawn"
                :key="box.id"
                type="button"
                data-sortable-item
                :data-rail-key="`sandbox:${box.id}`"
                data-rail-into="sandboxes"
                class="icon-rail-tile ui-row-select ui-row-select-horizontal relative flex items-center justify-center rounded-lg"
                :class="
                    drag.carried.value === box.id
                        ? 'pointer-events-none'
                        : { 'ui-row-select-on ui-row-select-plate': selected(box.id) }
                "
                :aria-label="labelOf(box)"
                :aria-current="selected(box.id) ? 'true' : undefined"
                v-tooltip.right="drag.carried.value === undefined && { title: box.name, note: noteOf(box) }"
                @pointerdown="drag.press($event, box.id)"
                @click="choose(box.id, 'click')"
                @keydown.enter.prevent="choose(box.id, 'enter')"
                @contextmenu="openTileMenu($event, box.id)"
            >
                <span
                    v-if="drag.carried.value === box.id"
                    class="ui-drop-zone absolute inset-1"
                    aria-hidden="true"
                ></span>
                <SandboxTileFace v-else :image="box.image ?? null" :name="box.name" :presence="presenceAt(box)">
                    <template #count>
                        <HomeTileBadge :sandbox-id="box.id" :name="box.name" class="icon-rail-mark absolute right-0.5 top-0.5" />
                    </template>
                    <!-- A run about the sandbox (its setup, a sync) outranks whether it is awake. -->
                    <template v-if="runOf(box.id)" #mark>
                        <TileMark name="spinner" spin :class="[RUNNING_MARK_CLASS, `icon-rail-mark absolute bottom-0.5 right-0.5`]" />
                    </template>
                </SandboxTileFace>
            </button>
        </TransitionGroup>
        <!-- The tile itself, held above the rail: raised and shadowed, the rail's own ground behind a logo drawn on nothing. -->
        <SortableLift :box="drag.lift.value">
            <span v-if="lifted" class="ui-panel flex size-full items-center justify-center overflow-hidden text-lg">
                <SandboxLogo :image="lifted.image ?? null" :name="lifted.name" class="rounded-lg" />
            </span>
        </SortableLift>
        <NewSandboxTile />
        <span class="relative flex shrink-0" data-rail-key="rail:add-sandbox">
            <button
                type="button"
                :class="ui.addTile(`icon-rail-tile rounded-lg hover:bg-overlay`)"
                :aria-label="t(`sandbox.words.addSandbox`)"
                v-tooltip.right="t(`sandbox.words.addSandbox`)"
                @click="add"
                @pointerenter="warmAddSandbox"
                @focus="warmAddSandbox"
            >
                <Icon name="box-plus" class="icon-rail-glyph" aria-hidden="true" />
            </button>
            <Beacon v-if="!boxes.length && !making && !newSandbox" size="sm" class="absolute right-1 top-1" />
        </span>
        <ContextMenu ref="tileMenu" :model="tileMenuItems" :header="menuBox?.name" :min-width="11" />
    </div>
</template>
