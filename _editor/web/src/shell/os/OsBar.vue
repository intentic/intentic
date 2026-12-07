<!-- INTENTIC OS'S BAR (osShell.ts): one thin strip across the whole top of the screen, the rail standing under its left end.
     It is the screen's, not a sandbox's: the sandboxes, the day, this computer. What belongs to the sandbox open is the
     rail's under it. Over a wallpaper it is frosted glass on the picture, the system's ground it shares with the desktop
     (skins/wallpapers.css), so the rail's solid material stands apart from both. With none it is cut from the rail's own
     material (shell/rail/iconRail.css and the skins), one shade deeper, and lying BEHIND: the rail and the page are the
     layer in front, which casts its shadow up onto the bar along its edge.
     THE DESKTOP IS THE SCREEN'S TOP-LEFT CORNER (Super+D): a press there shows the bar over the wallpaper and nothing
     else, not even the rail (features/home/osDesktop.ts). The corner is the bar's own edge, left of its first mark, drawn
     as nothing until the pointer is on it, as the sliver at the end of Windows' taskbar is: a pointer thrown into the
     corner cannot overshoot it. (2026-12-04, the owner: the lotus as the desktop's press made no sense, an app's mark
     that showed no app.)
     On the left, the places the screen can go into: This computer (Super+0), then the reader's sandboxes, one logo each,
     in their own order, which is the order Super+1–9 counts (the roster the app keeps is this order: desktopRoster.ts),
     then the way to add one. Going into one from the desktop or a Space opens nothing in it yet: its rail stands under
     the bar, over the wallpaper, and the reader picks what to open from it (2026-12-04, the owner: "should not
     immediately show us any view"). Going into one from a view of another keeps that view, the board on its board
     (2026-12-07, router/shellGates.ts `openNamedSandbox`). Marks
     only, never a name, and NO GROUND behind any of them: the place the screen is in now is its mark at full strength,
     the others' are dimmed and brighten under the pointer, and on the desktop none is lit. (2026-11-29, the owner: a line
     under it ran into the bar's foot, a lifted plate with its name and then the rail's picked-tile wash were all a
     background too many.) A press on the sandbox open opens its settings, as its logo at the rail's top does where there
     is one, and a press on This computer while there opens its own page, Devices; a press on another moves the screen to
     its Space, as Super+N does.
     Each carries what waits for its reader there as a small count in its tile's upper right corner, and whether it is
     awake as a dot in its lower right (components/rail/SandboxPresenceDot.vue: green awake, pulsing while its agents work,
     nothing asleep), both never dimmed and inside the tile: the strip scrolls, so it clips whatever stands out of a tile,
     above or below. The logo's strength says where the screen is, so being awake had to be said another way, and it is
     said as the app's rail says it, in the same corners (2026-12-07; the count was in the lower right until then). One
     that cannot be reached now (not answering, or asleep on a computer that is off) is drawn faded further and grey, as
     everywhere sandboxes are listed (client/sandbox/wake/sandboxPresence.ts `fadedPresence`). The rail draws no logo on
     this screen, so the bar keeps what the logo does besides drawing (switcherDuties.ts).
     In the middle the day and the time, and before them, while a sandbox's window has the keyboard, that sandbox's logo
     and name, as the compositor attests it: a sandbox the owner trusts with their own apps draws windows with no frame
     and no title, so the bar says whose window is being typed into (2026-12-07); an ordinary sandbox's in its frame's
     amber. Ctrl+Alt+Delete brings this bar back over any window. On the right first the apps mark, which opens the
     launcher under it: the apps every sandbox on this computer may show on its screen, each marked with its sandbox
     (OsLauncher.vue, 2026-12-07). Then, quiet, what this computer is doing (an update ready, the network,
     the sound, the battery), each a press of its own, and nothing until the app has said any; then the account. A press
     opens that sign's small panel right under it, where what it says is changed (the networks to join, the volume and
     the speakers, the battery's level, the restart into the update), lit while it is up and put away by Escape, a press
     elsewhere or the same sign again; the app draws it, since this page can change no setting (osShell.ts
     `openOsPanel`). An app from before opens This computer at the sign's card instead. (2026-12-03, the owner: as one
     press target, the pointer on the network lit the sound beside it too. 2026-12-06: a full-screen view for the
     network or the sound was too much, "a neat overlay" instead; the account keeps its own panel.)
     The launcher, the signs' panels and the account's menu are one set, as a desktop's top bar's are (osBarPanels.ts):
     one up at a time, the pointer moving a pressed one from mark to mark, and no hint anywhere on the page but on the
     panel while one is up. (2026-12-07, the owner: a sign's hint drawn under the open sound panel.) -->
<script setup lang="ts">
import { localPath } from "@intentic/sandbox-contract/app-routes";
import type { TooltipValue } from "@intentic/ui";
import { SandboxLogo, ui } from "@intentic/ui";
import { formatClock, formatWeekdayDayMonth } from "@intentic/ui/format";
import Icon from "@intentic/ui/icon";
import { useT } from "@intentic/ui/i18n";
import { type IntenticOsPanel, IntenticOsPanelSchema } from "@intentic/sandbox-contract/schemas/intentic-os";
import { computed, onBeforeMount, onScopeDispose, onUnmounted, ref, shallowRef, watch } from "vue";
import { useRouter } from "vue-router";
import { localFace } from "../../app/environments/local";
import { useAccount } from "../../client/auth/useAccount";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { fadedPresence, presenceOf, type SandboxPresence } from "../../client/sandbox/wake/sandboxPresence";
import SandboxPresenceDot from "../../components/rail/SandboxPresenceDot.vue";
import { presenceNote } from "../../features/sandbox/gates/switcherRows";
import { recordedUntilListed } from "../../features/sandbox/gates/switcherPlace";
import { openSandboxSettings, useSwitcherDuties } from "../../features/sandbox/gates/switching/switcherDuties";
import { useSandboxAttention } from "../../features/sandbox/overview/sandboxAttention";
import { arrangedSandboxes } from "../../models/home/sandboxOrder";
import { useHomeAttention } from "../../models/home/useHomeAttention";
import { onDesktop, useOsHome } from "../../features/home/osDesktop";
import { ADD_SANDBOX_HOME_PATH, requestAddSandbox, useAddsOnHome, warmAddSandbox } from "../../models/sandbox/addSandbox";
import ViewBadgeChip from "../../workbench/views/ViewBadgeChip.vue";
import AccountPanel from "../AccountPanel.vue";
import OsLauncher from "./OsLauncher.vue";
import { provideOsBarPanels } from "./osBarPanels";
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
// This computer's own window (local/LocalShell.vue) reaches no sandbox's daemon: it lists the sandboxes and opens them,
// and is itself the place lit on the right.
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
    // Whether it is awake, and the words for it; none in This computer's window, which reads no sandbox.
    readonly presence?: SandboxPresence | undefined;
    readonly note?: string | undefined;
}
// Every sandbox's reading at the across-sandboxes store's ambient pace, the open one's too, since its presence dot needs
// what works there; its count is still its own, as its rail's logo wears it, on the desktop as well.
const readings = local ? undefined : useHomeAttention({ everyMs: 45_000 });
// Until This computer's window has had the account's own list, the app's record of what the workspace last listed
// (switcherPlace.ts `recordedUntilListed`).
const boxes = computed<readonly BarBox[]>(() => {
    const recording = local ? recordedUntilListed() : undefined;
    if (recording !== undefined) {
        return recording.map((entry) => ({ id: entry.id, name: entry.name, image: entry.image ?? null }));
    }
    return arrangedSandboxes(sandbox.sandboxes.value).map((box) => {
        const reading = readings?.value.get(box.id);
        return { id: box.id, name: box.name, image: box.image ?? null, presence: presenceOf(box, reading), note: presenceNote(box, reading) };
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
const waitingFor = (id: string): number => (id === open.value ? (own?.value?.count ?? 0) : (readings?.value.get(id)?.needsYou ?? 0));
const badgeOf = (id: string) => (id === open.value ? own?.value : waitingFor(id) > 0 ? { count: waitingFor(id) } : undefined);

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
    return [box.name, box.note, count > 0 ? t(`home.otherSandboxes.needing`, { count }, count) : undefined].filter((part) => part !== undefined).join(` · `);
};
const press = (box: BarBox): void => {
    if (box.id === current.value) {
        openSandboxSettings(router, sandbox.active.value);
        return;
    }
    openSandboxSpace(box.id);
};

// Made from the desktop, its dialog stands over the desktop, and putting it away leaves the reader there.
const addsOnHome = useAddsOnHome();
const add = (): void =>
    requestAddSandbox(
        user.value !== null,
        addsOnHome(),
        (to) => void router.push(onTheDesktop.value && to === ADD_SANDBOX_HOME_PATH ? onDesktop(to) : to),
    );

const now = useMinuteClock();
const day = computed(() => formatWeekdayDayMonth(now.value));
const time = computed(() => formatClock(now.value));
const dateTime = computed(() => new Date(now.value).toISOString());

// The sandbox whose window has the keyboard (osShell.ts `useFocusedSandbox`), by the account's name for it.
const focused = useFocusedSandbox();
const owner = computed(() => focusedOwnerOf(focused.value, boxes.value));
const ownerTip = computed<TooltipValue | undefined>(() => (owner.value === undefined ? undefined : { title: owner.value.name, note: t(`shell.os.hasKeyboard`) }));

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

// The bar's panels as one (osBarPanels.ts): each sign's, the app's to draw, beside the launcher and the account's menu,
// which join from their own components. Always pressed: nothing raises one but a press or the pointer moving a pressed one.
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
    <header ref="bar" class="os-bar border-b border-line bg-card">
        <!-- The desktop: the screen's top-left corner, the bar's edge before its first mark, invisible until the pointer is
             on it. Out of the grid, over the bar's own padding, so the marks stand where they did. -->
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
        <!-- The bar's full height, not a tile's, so the corner counts have the room under the tiles: the strip clips. -->
        <nav
            class="scrollbar-none flex min-w-0 items-center gap-0.5 self-stretch justify-self-start overflow-x-auto"
            :aria-label="t(`shared.sandboxes`)"
        >
            <!-- This computer, its glyph in the link's ink as its logo on the rail is (SandboxSwitcher.vue), set a little apart
                 from the sandboxes after it. In its own window a press opens its own page, Devices, in place: the app's
                 link would go into it again, onto its rail over the wallpaper. -->
            <button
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
                v-for="(box, index) in boxes"
                :key="box.id"
                type="button"
                class="os-bar-tile group relative flex shrink-0 items-center justify-center rounded-md"
                :aria-label="labelOf(box)"
                :aria-current="box.id === current ? `true` : undefined"
                v-tooltip.bottom="tipOf(box, index)"
                @click="press(box)"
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
            <button
                v-if="!local"
                type="button"
                class="icon-rail-tile flex shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-overlay hover:text-content"
                :aria-label="t(`sandbox.words.addSandbox`)"
                v-tooltip.bottom="t(`sandbox.words.addSandbox`)"
                @pointerenter="warmAddSandbox"
                @focus="warmAddSandbox"
                @click="add"
            >
                <Icon name="plus" class="icon-rail-glyph" aria-hidden="true" />
            </button>
        </nav>
        <div class="flex min-w-0 items-center gap-3 justify-self-center">
            <!-- Whose window has the keyboard, said, not pressed. -->
            <span
                v-if="owner"
                class="flex min-w-0 items-center gap-1.5 text-xs"
                :class="owner.trusted ? `text-muted` : `text-warning`"
                role="status"
                :aria-label="t(`shell.os.windowOwner`, { name: owner.name })"
                v-tooltip.bottom="ownerTip"
                data-os-window-owner
            >
                <span class="icon-rail-picture flex shrink-0 items-center justify-center overflow-hidden rounded" aria-hidden="true">
                    <SandboxLogo :image="owner.image" :name="owner.name" />
                </span>
                <span class="max-w-40 truncate" aria-hidden="true">{{ owner.name }}</span>
            </span>
            <!-- The day and the time, said, not pressed: nothing on this screen is a calendar. -->
            <time class="flex items-baseline gap-2 whitespace-nowrap text-xs" :datetime="dateTime">
                <span class="text-muted">{{ day }}</span>
                <span class="font-medium tabular-nums">{{ time }}</span>
            </time>
        </div>
        <div class="flex items-center gap-1 justify-self-end">
            <!-- The apps every sandbox on this computer may show on its screen, under one mark (OsLauncher.vue). Not in This
                 computer's own window, which reaches no sandbox's daemon. -->
            <OsLauncher v-if="!local" :current="current" />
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
            <span v-else class="icon-rail-tile flex shrink-0 items-center justify-center">
                <AccountPanel place="bar" />
            </span>
        </div>
    </header>
</template>

<style scoped>
/* The shell's top row, across all three columns (ShellDesktop.vue `.shell-os`, LocalShell.vue `.local-shell-os`). Three
   groups with the middle one centred on the screen whatever the outer two hold. The first mark, This computer, stands over
   the rail's own tiles, centred on the rail's axis. Its material is the rail's (iconRail.css, the skins), shaded below. */
.os-bar {
    position: relative;
    isolation: isolate;
    /* The rail's ground, which the skins and the sandbox's colour set here as on the rail: the front layer's. */
    --os-bar-front: var(--ui-tile-ground);
    /* How far under it the bar lies: the brand's darkest ink over a light look, black over a dark one. */
    --os-bar-shade-ink: var(--color-brand-950);
    --os-bar-shade: 9%;
    --os-bar-cast: rgb(0 0 0 / 0.1);
    grid-area: bar;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
    align-items: center;
    gap: 0.75rem;
    /* The rail's measures at the bar's size, so a tile, a logo, the avatar and a glyph here are the rail's own, smaller.
       Divided out of --ui-scale as the rail's are (railFrame.ts): chrome does not grow with the app's text size. */
    --icon-rail-tile-size: calc(1.625rem / var(--ui-scale));
    --icon-rail-picture-size: calc(1.125rem / var(--ui-scale));
    --icon-rail-glyph-size: calc(1rem / var(--ui-scale));
    --icon-rail-mark-size: calc(0.4375rem / var(--ui-scale));
    height: calc(1.875rem / var(--ui-scale));
    /* Before the first mark, as wide as centres it over the rail's axis: the desktop's corner (`.os-bar-corner`). */
    --os-bar-corner: calc((var(--icon-rail-width) - var(--icon-rail-tile-size)) / 2);
    padding-inline: var(--os-bar-corner) 0.5rem;
}

[data-mode="dark"] .os-bar {
    --os-bar-shade-ink: black;
    --os-bar-shade: 34%;
    --os-bar-cast: rgb(0 0 0 / 0.45);
}

/* THE SHADE, over the material and under what the bar holds (the bar isolates, so this sits on its own ground), with the
   front layer's shadow cast up along the foot. An overlay rather than a ground of its own, so every skin's stone, glass
   and tint shows through it unchanged, one step down. */
.os-bar::before {
    content: "";
    position: absolute;
    inset: 0;
    z-index: -1;
    pointer-events: none;
    background: color-mix(in srgb, var(--os-bar-shade-ink) var(--os-bar-shade), transparent);
    box-shadow: inset 0 -0.5rem 0.625rem -0.5rem var(--os-bar-cast);
}

/* What a badge's ring is cut from on the bar: the shaded ground, as it shows. */
.os-bar > * {
    --ui-tile-ground: color-mix(in srgb, var(--os-bar-shade-ink) var(--os-bar-shade), var(--os-bar-front));
}

/* The desktop's corner: the bar's padding before its first mark, the whole of its height. */
.os-bar-corner {
    width: var(--os-bar-corner);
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
