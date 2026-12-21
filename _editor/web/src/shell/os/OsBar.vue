<!-- INTENTIC OS'S BAR (osShell.ts): one thin strip across the whole top of the screen, the rail standing under its left end.
     It is the screen's, not a sandbox's: the sandboxes, the day, this computer. What belongs to the sandbox open is the
     rail's under it. The bar and the rail are ONE FRAME, an L round the page, cut from the same material with no step
     between them, over a wallpaper too (shell/rail/iconRail.css, the skins; 2026-12-08, the owner: the bar "should share
     the same background as the icons rail"). The page lies in front of both and casts its shade up onto the bar as it
     does onto the rail. Until then the bar was frosted glass on the wallpaper, or a shade deeper than the rail with none.
     THE DESKTOP IS THE SCREEN'S TOP-LEFT CORNER (Super+D), the square where the bar meets the rail: a press there shows
     the bar over the wallpaper and nothing else, not even the rail (features/home/osDesktop.ts). It is the frame's own
     corner, drawn as nothing until the pointer is on it, and the whole of it a press, as the sliver at the end of Windows'
     taskbar is: a pointer thrown into the corner cannot overshoot it. (2026-12-04, the owner: the lotus as the desktop's
     press made no sense, an app's mark that showed no app. 2026-12-08, the owner: the corner empty looks better than This
     computer there, which stays first among the places.)
     On the left, the places the screen can go into: This computer (Super+0), then the reader's sandboxes, one logo each,
     in their own order, which is the order Super+1–9 counts (the roster the app keeps is this order: desktopRoster.ts),
     then the way to add one. As many as fit, and the rest behind one press after them (OsMorePlaces.vue), chosen by what
     the reader needs rather than by place: the one open, any that waits on the reader, the first nine, any working
     (osPlaces.ts; 2026-12-16, the strip had scrolled with no sign it did, so a laptop hid sandboxes with questions in
     them). Going into one from the desktop or a Space opens nothing in it yet: its rail stands under
     the bar, over the wallpaper, and the reader picks what to open from it (2026-12-04, the owner: "should not
     immediately show us any view"). Going into one from a view of another keeps that view, the board on its board
     (2026-12-07, router/shellGates.ts `openNamedSandbox`). Marks
     only, never a name, and NO GROUND behind any of them: the place the screen is in now is its mark at full strength,
     the others' are dimmed and brighten under the pointer, and on the desktop none is lit. (2026-11-29, the owner: a line
     under it ran into the bar's foot, a lifted plate with its name and then the rail's picked-tile wash were all a
     background too many.) A press on the sandbox open opens its settings, as its logo at the rail's top does where there
     is one, and a press on This computer while there opens its own page, Devices; a press on another moves the screen to
     its Space, as Super+N does. The way to add one is there in This computer's own window too, where it sets up a folder
     of this computer the way Home's does (2026-12-08, the owner: no + "when I'm in 'this computer' view").
     A SANDBOX TILE CARRIES TO THE BAR'S RIGHT END (2026-12-08, the owner: a sandbox "docked" from the top bar keeps its
     apps at hand): dragged, its logo lifts off and follows the pointer, and let go before this computer's signs it is the
     sandbox pinned there, its mark, its rail's tiles and its apps (osDock.ts, OsDock.vue). Its tile's menu (a right press, or Shift+F10) pins or
     unpins it from a keyboard. The tile stays on the left either way: the left is where the screen goes, the right what
     is kept at hand and this computer. This computer's own window pins nothing, so its tiles carry nothing.
     Each carries what waits for its reader there as a small count in its tile's upper right corner, and whether it is
     awake as a dot in its lower right (components/rail/SandboxPresenceDot.vue: green awake, pulsing while its agents work,
     nothing asleep), both never dimmed and inside the tile: the strip clips whatever stands out of a tile,
     above or below. The logo's strength says where the screen is, so being awake had to be said another way, and it is
     said as the app's rail says it, in the same corners (2026-12-07; the count was in the lower right until then). One
     that cannot be reached now (not answering, or asleep on a computer that is off) is drawn faded further and grey, as
     everywhere sandboxes are listed (client/sandbox/wake/sandboxPresence.ts `fadedPresence`). The rail draws no logo on
     this screen, so the bar keeps what the logo does besides drawing (switcherDuties.ts).
     In the middle the day and the time, a press opening what waits across every sandbox (OsInbox.vue), and before them
     where the screen is, the sandbox open by its logo and name, since nothing else on this screen names it (2026-12-16),
     or, while a sandbox's window has the keyboard, that sandbox's, as the compositor attests it: a sandbox the owner
     trusts with their own apps draws windows with no frame and no title, so the bar says whose window is being typed into
     (2026-12-07); an ordinary sandbox's in its frame's amber. Before those, in the light's red, a microphone, speakers or
     a camera of the owner's in use by the sandbox open (ListeningTile.vue), shown on the rail before. Ctrl+Alt+Delete
     brings this bar back over any window. On the right first the pinned sandbox (OsDock.vue),
     then, quiet, what this computer is doing (an update ready, the network, the sound, the battery), each a press of its own, and nothing until the app has said any; then the account. A press
     opens that sign's small panel right under it, where what it says is changed (the networks to join, the volume and
     the speakers, the battery's level, the restart into the update), lit while it is up and put away by Escape, a press
     elsewhere or the same sign again; the app draws it, since this page can change no setting (osShell.ts
     `openOsPanel`). An app from before opens This computer at the sign's card instead. (2026-12-03, the owner: as one
     press target, the pointer on the network lit the sound beside it too. 2026-12-06: a full-screen view for the
     network or the sound was too much, "a neat overlay" instead; the account keeps its own panel.)
     The signs' panels and the account's menu are one set, as a desktop's top bar's are (osBarPanels.ts):
     one up at a time, the pointer moving a pressed one from mark to mark, and no hint anywhere on the page but on the
     panel while one is up. (2026-12-07, the owner: a sign's hint drawn under the open sound panel.) -->
<script setup lang="ts">
import { localPath } from "@intentic/sandbox-contract/app-routes";
import type { TooltipValue } from "@intentic/ui";
import { ContextMenu, SandboxLogo, ui } from "@intentic/ui";
import Icon from "@intentic/ui/icon";
import { useT } from "@intentic/ui/i18n";
import { type IntenticOsPanel, IntenticOsPanelSchema } from "@intentic/sandbox-contract/schemas/intentic-os";
import type { MenuItem } from "primevue/menuitem";
import { computed, onBeforeMount, onScopeDispose, onUnmounted, ref, shallowRef, watch } from "vue";
import { useRouter } from "vue-router";
import { localFace } from "../../app/environments/local";
import { here, page } from "../../lib/routes/links";
import { useAccount } from "../../client/auth/useAccount";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { sleepingOn } from "../../client/sandbox/wake/sandboxAnswer";
import { fadedPresence, type SandboxPresence } from "../../client/sandbox/wake/sandboxPresence";
import SandboxPresenceDot from "../../components/rail/SandboxPresenceDot.vue";
import { presenceWords } from "../../features/sandbox/gates/switcherRows";
import { recordedUntilListed, useFolderPlace } from "../../features/sandbox/gates/switcherPlace";
import { openSandboxSettings, useSwitcherDuties } from "../../features/sandbox/gates/switching/switcherDuties";
import { useSandboxAttention } from "../../features/sandbox/overview/sandboxAttention";
import { arrangedSandboxes } from "../../models/home/sandboxOrder";
import { useSandboxPresence } from "../../models/home/useSandboxPresence";
import { onDesktop, useOsHome } from "../../features/home/osDesktop";
import { ADD_SANDBOX_HOME_PATH, requestAddSandbox, useAddsOnHome, warmAddSandbox } from "../../models/sandbox/addSandbox";
import ViewBadgeChip from "../../workbench/views/ViewBadgeChip.vue";
import SortableLift from "../../components/sortable/SortableLift.vue";
import { dockedSandbox, dockSandbox, undockSandbox } from "../../models/home/dockedSandbox";
import AccountPanel from "../AccountPanel.vue";
import { provideOsBarPanels } from "./osBarPanels";
import { dockCarry, pressToDock } from "./osDock";
import OsDock from "./OsDock.vue";
import OsInbox, { type InboxPlace } from "./OsInbox.vue";
import OsMorePlaces, { type MorePlace } from "./OsMorePlaces.vue";
import { placesFit, usePlacesRoom } from "./osPlaces";
import ListeningTile from "../rail/tools/ListeningTile.vue";
import {
    OS_SIGN_CARD,
    openDesktopSpace,
    opensDesktop,
    openOsPanel,
    opensPanels,
    openSandboxSpace,
    openThisComputerSpace,
    type OsSign,
    type OsSignWords,
    type PanelAnchor,
    focusedOwnerOf,
    whereOf,
    osSignsOf,
    useFocusedSandbox,
    useMinuteClock,
    useOsStatus,
    useShownPanel,
} from "./osShell";

const t = useT();
const router = useRouter();
const sandbox = useSandbox();
const { user } = useAccount();
// This computer's own window (local/LocalShell.vue) reaches no sandbox's daemon: it lists the sandboxes, each as the
// workspace says it stands, opens them, and is itself the place lit on the right.
const local = localFace() !== undefined;

useSwitcherDuties();
// Said on the document while the bar is up, from before its first frame (styles.css `[data-os-bar]`): the window's own
// buttons put away, which do nothing on this screen (the app refuses them in kiosk mode) and would stand on the account.
onBeforeMount(() => document.documentElement.setAttribute(`data-os-bar`, ``));
onUnmounted(() => document.documentElement.removeAttribute(`data-os-bar`));

interface BarBox {
    readonly id: string;
    readonly name: string;
    readonly image: string | null;
    // Whether it is awake, and the words for it.
    readonly presence?: SandboxPresence | undefined;
    readonly note?: string | undefined;
}
// Every sandbox's reading at the across-sandboxes store's ambient pace, the open one's too, since its presence dot needs
// what works there; its count is still its own, as its rail's logo wears it. This computer's window is told them.
const presence = useSandboxPresence({ everyMs: 45_000 });
const standing = (id: string, machine?: string): Pick<BarBox, `presence` | `note`> => {
    const stands = presence.value.get(id);
    return { presence: stands?.presence, note: presenceWords(stands?.presence, { working: stands?.working, machine }) };
};
// Until This computer's window has had the account's own list, the app's record of what the workspace last listed
// (switcherPlace.ts `recordedUntilListed`).
const boxes = computed<readonly BarBox[]>(() => {
    const recording = local ? recordedUntilListed() : undefined;
    if (recording !== undefined) {
        return recording.map((entry) => ({ id: entry.id, name: entry.name, image: entry.image ?? null, ...standing(entry.id) }));
    }
    return arrangedSandboxes(sandbox.sandboxes.value).map((box) => {
        return { id: box.id, name: box.name, image: box.image ?? null, ...standing(box.id, sleepingOn(box)) };
    });
});
// THE PLACE THE SCREEN IS IN, lit: This computer in its own window, or the sandbox open, its Space with nothing opened in
// it yet included. On the desktop (features/home/osDesktop.ts) the sandbox open stays the workspace's, but nothing is
// gone into, so none is lit.
const osHome = local ? undefined : useOsHome();
const onTheDesktop = computed(() => osHome?.value === `desktop`);
// Only where the app takes the press: one from before refuses it (osShell.ts `opensDesktop`).
const desktopPress = opensDesktop();
const open = computed(() => (local ? undefined : sandbox.activeSandboxId.value));
const current = computed(() => (onTheDesktop.value ? undefined : open.value));

const own = local ? undefined : useSandboxAttention().badge;
const waitingFor = (id: string): number => (id === open.value ? (own?.value?.count ?? 0) : (presence.value.get(id)?.needsYou ?? 0));
const workingFor = (id: string): number => presence.value.get(id)?.working ?? 0;
const agentsWaiting = (id: string): number => presence.value.get(id)?.needsYou ?? waitingFor(id);
const badgeOf = (id: string) => (id === open.value ? own?.value : waitingFor(id) > 0 ? { count: waitingFor(id) } : undefined);

// AS MANY AS FIT, THE REST BEHIND ONE PRESS (osPlaces.ts, OsMorePlaces.vue): the left column measured in the bar's tiles.
const places = ref<HTMLElement | null>(null);
const thisComputerTile = ref<HTMLElement | null>(null);
const room = usePlacesRoom(places, thisComputerTile);
const fit = computed(() =>
    placesFit(
        boxes.value.map((box) => ({ id: box.id, waiting: waitingFor(box.id), working: workingFor(box.id) })),
        room.value.all,
        room.value.withMore,
        open.value,
    ),
);
// Each kept with its place in the roster, which Super+1–9 counts whatever is hidden.
const shownBoxes = computed(() => {
    const shown = new Set(fit.value.shown);
    return boxes.value.flatMap((box, index) => (shown.has(box.id) ? [{ box, index }] : []));
});
// Every sandbox as the launcher and the inbox read it, counting what waits in its agents' Attention lane.
const placeFacts = computed<(MorePlace & InboxPlace)[]>(() => {
    const hidden = new Set(fit.value.hidden);
    return boxes.value.map((box) => ({ ...box, waiting: agentsWaiting(box.id), working: workingFor(box.id), hidden: hidden.has(box.id) }));
});
// The clock's inbox (OsInbox.vue): a press goes to that sandbox's agents, in place for the one open, else in its Space.
const pressInbox = (id: string): void => {
    if (id === current.value) {
        void router.push(here(page.agents()));
        return;
    }
    openSandboxSpace(id, `agents`);
};

const desktopTip = computed<TooltipValue>(() => ({ title: t(`shell.os.desktop`), note: t(`shell.os.desktopShortcut`) }));
const thisComputerTip = computed<TooltipValue>(() => ({
    title: t(`sandbox.sandboxSwitcher.thisComputer`),
    note: t(`shell.os.shortcut`, { number: 0 }),
}));
// From anywhere else, This computer's Space, its rail over the wallpaper (the app's shell/spaces.rs); in its own window,
// its own page, as a press on the sandbox open opens that sandbox's settings.
const pressThisComputer = (): void => {
    if (local) {
        void router.push(localPath(`device`));
        return;
    }
    openThisComputerSpace();
};

// CARRIED TO THE DOCK (osDock.ts): a tile dragged off the bar lifts and follows the pointer to the screen's foot, where
// letting go keeps that sandbox at hand. Not in This computer's own window, which draws no dock. The same from the tile's
// menu, for a keyboard and for taking it off again.
const docks = !local;
const lifted = computed(() => (dockCarry.value === undefined ? undefined : boxes.value.find((box) => box.id === dockCarry.value?.id)));
const tileMenu = ref<{ show: (event: Event) => void }>();
const menuBox = ref<string>();
const tileMenuItems = computed<MenuItem[]>(() => {
    const id = menuBox.value;
    if (id === undefined) {
        return [];
    }
    return dockedSandbox.value === id
        ? [{ label: t(`shell.os.dock.remove`), command: undockSandbox }]
        : [{ label: t(`shell.os.dock.keep`), command: () => dockSandbox(id) }];
});
const openTileMenu = (event: Event, id: string): void => {
    if (!docks) {
        return;
    }
    event.preventDefault();
    menuBox.value = id;
    tileMenu.value?.show(event);
};

const tipOf = (box: BarBox, index: number): TooltipValue => {
    const count = waitingFor(box.id);
    const parts = [
        box.id === current.value ? t(`shared.settings`) : undefined,
        box.note,
        count > 0 && box.id !== current.value ? t(`home.otherSandboxes.needing`, { count }, count) : undefined,
        index < 9 ? t(`shell.os.shortcut`, { number: index + 1 }) : undefined,
    ].filter((part) => part !== undefined);
    return parts.length === 0 ? box.name : { title: box.name, note: parts.join(` · `) };
};
const labelOf = (box: BarBox): string => {
    if (box.id === current.value) {
        return [t(`sandbox.sandboxSwitcher.settingsOf`, { name: box.name }), box.note].filter((part) => part !== undefined).join(` · `);
    }
    const count = waitingFor(box.id);
    return [box.name, box.note, count > 0 ? t(`home.otherSandboxes.needing`, { count }, count) : undefined]
        .filter((part) => part !== undefined)
        .join(` · `);
};
const press = (id: string): void => {
    if (id === current.value) {
        openSandboxSettings(router, sandbox.active.value);
        return;
    }
    openSandboxSpace(id);
};

// Made from the desktop, its dialog stands over the desktop, and putting it away leaves the reader there. In This
// computer's window, its own (switcherPlace.ts): the new sandbox's page in that window, or the sign-in first while nobody
// is signed in, as the + on its rail does off this screen. (2026-12-08, the owner: This computer's bar had no + at all.)
const place = local ? useFolderPlace() : undefined;
const addsOnHome = useAddsOnHome();
const add = (): void => {
    if (place !== undefined) {
        place.addSandbox();
        return;
    }
    requestAddSandbox(
        user.value !== null,
        addsOnHome(),
        (to) => void router.push(onTheDesktop.value && to === ADD_SANDBOX_HOME_PATH ? onDesktop(to) : to),
    );
};
const addLabel = computed(() => (place?.signedOut.value === true ? t(`local.placeSwitcher.putAgentsToWork`) : t(`sandbox.words.addSandbox`)));

const now = useMinuteClock();

// The sandbox whose window has the keyboard (osShell.ts `useFocusedSandbox`), by the account's name for it.
const focused = useFocusedSandbox();
const owner = computed(() => focusedOwnerOf(focused.value, boxes.value));
const ownerTip = computed<TooltipValue | undefined>(() =>
    owner.value === undefined ? undefined : { title: owner.value.name, note: t(`shell.os.hasKeyboard`) },
);
// Where the screen is, in words beside the clock (osShell.ts `whereOf`).
const where = computed(() => whereOf(owner.value, boxes.value, current.value));

const status = useOsStatus();
const words = computed<OsSignWords>(() => ({
    update: t(`shell.os.update`),
    offline: t(`shell.os.offline`),
    wired: t(`shell.os.wired`),
    wifi: (name) => (name === null || name === `` ? t(`shell.os.wifiUnnamed`) : t(`shell.os.wifi`, { name })),
    muted: t(`shell.os.muted`),
    volume: (percent) => t(`shell.os.volume`, { percent }),
    battery: (percent) => t(`shell.os.battery`, { percent }),
    charging: (percent) => t(`shell.os.charging`, { percent }),
}));
const signs = computed(() => osSignsOf(status.value, words.value));

// A sign's own panel under it (osShell.ts `openOsPanel`), lit while it is up; in an app from before, This computer at the
// sign's card.
const panels = opensPanels();
const shownPanel = useShownPanel();
const bar = ref<HTMLElement | null>(null);

// What the page last asked the app for, until the app next says which panel is up or a beat passes: the panel on its way
// counts as up (its sign lights at the press), and the one being put away is not asked away twice, which would open it
// again (the app takes a sign's link as a toggle).
const ASK_SETTLES_MS = 1500;
const asked = shallowRef<{ readonly panel: IntenticOsPanel | null } | undefined>(undefined);
let settles: ReturnType<typeof setTimeout> | undefined;
const settled = (): void => {
    clearTimeout(settles);
    asked.value = undefined;
};
watch(shownPanel, settled);
onScopeDispose(settled);
const signUp = computed(() => (asked.value === undefined ? shownPanel.value : asked.value.panel));

// Where a sign stands, for the app to hang its panel: its middle, on the bar's foot.
const anchorOf = (sign: HTMLElement): PanelAnchor => {
    const pressed = sign.getBoundingClientRect();
    const foot = bar.value?.getBoundingClientRect().bottom ?? pressed.bottom;
    return { x: pressed.left + pressed.width / 2, y: foot, width: document.documentElement.clientWidth };
};
const askFor = (panel: IntenticOsPanel, sign: HTMLElement | null | undefined): void => {
    asked.value = { panel: signUp.value === panel ? null : panel };
    clearTimeout(settles);
    settles = setTimeout(settled, ASK_SETTLES_MS);
    openOsPanel(panel, sign === null || sign === undefined ? { x: 0, y: 0, width: 0 } : anchorOf(sign));
};
const pressSign = (sign: OsSign, event: MouseEvent): void => {
    if (!panels) {
        openThisComputerSpace(OS_SIGN_CARD[sign.id]);
        return;
    }
    // SAFETY: bound on the sign's own <button>.
    askFor(sign.id, event.currentTarget as HTMLElement);
};

// The bar's panels as one (osBarPanels.ts): each sign's, the app's to draw, beside the account's menu, which joins from
// its own component. Always pressed: nothing raises one but a press or the pointer moving a pressed one.
const barPanels = provideOsBarPanels();
if (panels) {
    for (const id of IntenticOsPanelSchema.options) {
        barPanels.add(id, {
            up: () => signUp.value === id,
            pressed: () => signUp.value === id,
            appDrawn: true,
            show: (trigger) => askFor(id, trigger),
            hide: () => {
                if (signUp.value === id) {
                    askFor(id, bar.value?.querySelector<HTMLElement>(`[data-os-sign="${id}"]`));
                }
            },
        });
    }
}
</script>

<template>
    <header ref="bar" class="os-bar @container bg-card" data-area="bar">
        <!-- The desktop: the screen's top-left corner, the square where the bar meets the rail, the whole of it a press, so a
             pointer thrown into the corner cannot overshoot it. Empty, as the frame's own corner, until the pointer is on it.
             Out of the grid, over the bar's own padding. -->
        <button
            v-if="desktopPress"
            type="button"
            class="os-bar-corner absolute inset-y-0 start-0 transition-colors hover:bg-overlay"
            :aria-label="t(`shell.os.desktop`)"
            :aria-current="onTheDesktop ? `true` : undefined"
            v-tooltip.bottom="desktopTip"
            data-os-desktop-press
            @click="openDesktopSpace()"
        ></button>
        <!-- The bar's full height, not a tile's, so the corner counts have the room under the tiles: the strip clips. Its
             whole column, measured for how many fit (osPlaces.ts). -->
        <nav
            ref="places"
            class="flex min-w-0 items-center gap-0.5 self-stretch justify-self-stretch overflow-hidden"
            :aria-label="t(`shared.sandboxes`)"
        >
            <!-- This computer, the first of the places, its glyph in the link's ink as its logo on the rail is
                 (SandboxSwitcher.vue), set a little apart from the sandboxes after it. In its own window a press opens its
                 own page, Devices, in place: the app's link would go into it again, onto its rail over the wallpaper. -->
            <button
                ref="thisComputerTile"
                type="button"
                class="os-bar-tile group relative me-1 flex shrink-0 items-center justify-center rounded-md text-link"
                :aria-label="t(`sandbox.sandboxSwitcher.thisComputer`)"
                :aria-current="local ? `true` : undefined"
                v-tooltip.bottom="thisComputerTip"
                data-os-this-computer
                @click="pressThisComputer()"
            >
                <span
                    class="icon-rail-picture flex items-center justify-center transition-opacity"
                    :class="local ? `opacity-100` : `opacity-45 group-hover:opacity-100 group-focus-visible:opacity-100`"
                >
                    <Icon name="desktop" class="icon-rail-glyph" aria-hidden="true" />
                </span>
            </button>
            <button
                v-for="{ box, index } in shownBoxes"
                :key="box.id"
                type="button"
                class="os-bar-tile group relative flex shrink-0 items-center justify-center rounded-md"
                :aria-label="labelOf(box)"
                :aria-current="box.id === current ? `true` : undefined"
                v-tooltip.bottom="dockCarry === undefined && tipOf(box, index)"
                @pointerdown="docks && pressToDock($event, box.id)"
                @click="press(box.id)"
                @contextmenu="openTileMenu($event, box.id)"
                @keydown.shift.f10="openTileMenu($event, box.id)"
            >
                <!-- The logo alone is dimmed, so the count and the dot beside it keep their full colour. -->
                <span
                    class="icon-rail-picture flex items-center justify-center overflow-hidden rounded transition-opacity"
                    :class="
                        fadedPresence(box.presence)
                            ? `opacity-30 grayscale`
                            : box.id === current
                              ? `opacity-100`
                              : `opacity-45 group-hover:opacity-100 group-focus-visible:opacity-100`
                    "
                >
                    <SandboxLogo :image="box.image" :name="box.name" />
                </span>
                <ViewBadgeChip :badge="badgeOf(box.id)" class="icon-rail-mark os-bar-mark pointer-events-none absolute" aria-hidden="true" />
                <SandboxPresenceDot :presence="box.presence" class="os-bar-presence" />
            </button>
            <!-- Those that do not fit, behind one press: how many, and what waits in them. -->
            <OsMorePlaces :places="placeFacts" :current="current" @press="press" />
            <button
                type="button"
                class="icon-rail-tile flex shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-overlay hover:text-content"
                :aria-label="addLabel"
                v-tooltip.bottom="addLabel"
                data-os-add-sandbox
                @pointerenter="warmAddSandbox"
                @focus="warmAddSandbox"
                @click="add"
            >
                <Icon name="plus" class="icon-rail-glyph" aria-hidden="true" />
            </button>
        </nav>
        <div class="flex min-w-0 items-center gap-1.5 justify-self-center">
            <!-- One of this computer's microphones, speakers or cameras in use by the sandbox open, in the light's red. -->
            <ListeningTile v-if="!local" place="bar" />
            <!-- Where the screen is, or whose window has the keyboard: said, not pressed, by name alone, since its mark is lit
                 on the left already (2026-12-16, the owner: a third copy of the logo beside the clock). Gone when narrow. -->
            <!-- allow(tailwind): the bar's chrome does not grow with the text size, so its folds are pixels, not rems. -->
            <span
                v-if="where"
                class="max-w-40 truncate text-xs @max-[1100px]:hidden"
                :class="where.trusted ? `text-muted` : `text-warning`"
                :role="where.typing ? `status` : undefined"
                :aria-label="where.typing ? t(`shell.os.windowOwner`, { name: where.name }) : t(`shell.os.openSandbox`, { name: where.name })"
                v-tooltip.bottom="where.typing ? ownerTip : undefined"
                :data-os-window-owner="where.typing ? `` : undefined"
                data-os-where
                >{{ where.name }}</span
            >
            <!-- The day and the time, and what waits across every sandbox: a press opens it. -->
            <OsInbox :places="placeFacts" :now="now" @press="pressInbox" />
        </div>
        <div class="flex min-w-0 items-center gap-1 self-stretch justify-self-end">
            <!-- The pinned sandbox, and where a carried sandbox is let go; a step apart from this computer's signs. -->
            <OsDock v-if="docks" class="me-2" />
            <!-- This computer's state, a press for each sign, which opens its small panel under it, where it is changed, and
                 is lit while that is up. Nothing until the app has said anything: This computer's own way is on the left. -->
            <div v-if="signs.length > 0" class="flex items-center" role="group" :aria-label="t(`sandbox.sandboxSwitcher.thisComputer`)">
                <button
                    v-for="sign in signs"
                    :key="sign.id"
                    type="button"
                    :class="
                        ui.textButton(
                            { tone: `quiet`, flush: true },
                            `h-(--icon-rail-tile-size) shrink-0 rounded-md px-1.5 hover:bg-overlay`,
                            signUp === sign.id && `bg-overlay`,
                            sign.warn === true && `text-warning`,
                        )
                    "
                    :aria-label="sign.label"
                    :aria-haspopup="panels ? `dialog` : undefined"
                    :aria-expanded="panels ? signUp === sign.id : undefined"
                    v-tooltip.bottom="sign.label"
                    :data-os-sign="sign.id"
                    @pointerenter="barPanels.arrive(sign.id, $event)"
                    @click="pressSign(sign, $event)"
                >
                    <Icon :name="sign.icon" class="text-sm" aria-hidden="true" />
                    <span v-if="sign.text !== undefined" class="tabular-nums" aria-hidden="true">{{ sign.text }}</span>
                </button>
            </div>
            <!-- Signed out, the shell puts its own sign-in here, at the avatar's size: This computer's window its account
                 tile (local/LocalShell.vue), a sandbox's shell the account's empty place, lit, with a beacon (OsSignIn.vue),
                 the one way on from an empty desktop. -->
            <slot v-if="user === null" name="signIn"></slot>
            <!-- The avatar's tile washes as the signs beside it do, rounded, and stays lit while its menu is up. Not
                 `.icon-rail-tile`, whose hover the skins paint square (2026-12-09, the owner). -->
            <span
                v-else
                class="os-bar-tile flex shrink-0 items-center justify-center rounded-md transition-colors hover:bg-overlay has-[[aria-expanded=true]]:bg-overlay"
            >
                <AccountPanel place="bar" />
            </span>
        </div>
        <!-- The tile carried to the right end, held above the screen: the sandbox's logo on the bar's own ground. -->
        <SortableLift :box="dockCarry?.lift">
            <span
                v-if="lifted"
                class="flex size-full items-center justify-center overflow-hidden rounded-md bg-card shadow-xl ring-1 ring-line-strong"
            >
                <span class="icon-rail-picture flex items-center justify-center overflow-hidden rounded">
                    <SandboxLogo :image="lifted.image" :name="lifted.name" />
                </span>
            </span>
        </SortableLift>
        <ContextMenu ref="tileMenu" :model="tileMenuItems" :min-width="11" />
    </header>
</template>

<style scoped>
/* The shell's top row, across all three columns (ShellDesktop.vue `.shell-os`, LocalShell.vue `.local-shell-os`). Three
   groups with the middle one centred on the screen whatever the outer two hold. The corner over the rail is the desktop's
   press, and the places, This computer first, start where the page does. Its material is the rail's, with no
   step between them (iconRail.css, the skins): one frame. */
.os-bar {
    position: relative;
    isolation: isolate;
    grid-area: bar;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
    align-items: center;
    gap: 0.75rem;
    /* The rail's measures at the bar's size, so a tile, a logo, the avatar and a glyph here are the rail's own, smaller.
       Divided out of --ui-text-scale as the rail's are (railFrame.ts): chrome does not grow with the app's text size. */
    --icon-rail-tile-size: calc(1.625rem / var(--ui-text-scale));
    --icon-rail-picture-size: calc(1.125rem / var(--ui-text-scale));
    --icon-rail-glyph-size: calc(1rem / var(--ui-text-scale));
    --icon-rail-mark-size: calc(0.4375rem / var(--ui-text-scale));
    height: calc(1.875rem / var(--ui-text-scale));
    /* The desktop's corner over the rail (`.os-bar-corner`) before the first place. */
    padding-inline: var(--icon-rail-width) 0.5rem;
}

/* The desktop's corner: the rail's width, the whole of the bar's height. */
.os-bar-corner {
    width: var(--icon-rail-width);
}

.os-bar-corner:focus-visible {
    outline: 2px solid var(--color-primary-500);
    outline-offset: -2px;
}

/* A place's tile (This computer, a sandbox): the rail's measure, but not `.icon-rail-tile`, whose hover and
   pick the skins paint a ground on (sanctum.css, silver.css, with !important). Here the mark's strength is the only
   state. */
.os-bar-tile {
    width: var(--icon-rail-tile-size);
    height: var(--icon-rail-tile-size);
}

.os-bar-tile:focus-visible {
    outline: 2px solid var(--color-primary-500);
    outline-offset: -2px;
}

/* A sandbox's count in its tile's upper right corner, inside the tile with its ring, since the strip clips what stands
   out: tighter than the chip's own measures (ViewBadgeChip.vue, 1.6em with a 2px ring), which the bar's 30px has no
   room for. Unlayered, so these win over the chip's utilities. */
.os-bar-mark {
    top: 1px;
    right: 1px;
    height: 1.4em;
    min-width: 1.4em;
    padding-inline: 0.2em;
    --tw-ring-shadow: 0 0 0 1px var(--ui-tile-ground);
}

/* Its presence dot in the lower right, as close to the corner as the count above it. */
.os-bar-presence {
    bottom: 1px;
    right: 1px;
}
</style>
