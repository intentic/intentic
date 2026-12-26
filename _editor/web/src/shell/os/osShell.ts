import {
    IntenticOsBarStatusSchema,
    IntenticOsFocusSchema,
    IntenticOsPanelShownSchema,
    type IntenticOsBarStatus,
    type IntenticOsFocus,
    type IntenticOsPanel,
    type IntenticOsSettingsSection,
} from "@intentic/sandbox-contract/schemas/intentic-os";
import type { IconName } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { type ComputedRef, onScopeDispose, shallowRef, type ShallowRef } from "vue";
import type { z } from "zod";
import { desktopApp, openDesktopLink } from "../../app/environments/desktop";

// INTENTIC OS'S OWN SCREEN, DRAWN BY THE EDITOR. On a machine running Intentic OS
// the desktop app is the whole screen, and the page draws what an operating system shows around its windows. Since
// 2026-12-25 the app starts with Intentic Browser there, whose strip is that bar (local/browser/strip/BrowserStrip.vue), and
// only its strip's pages are told `osShell`: of what is here they draw the signs, the clock and the panels.
// AN APP FROM BEFORE says `osShell` to a sandbox's page too, and there this page draws the bar, in one thin strip across the
// top of the screen (OsBar.vue, with OsDock.vue, osLinks.ts and features/home/osDesktop.ts; what those say of the app's
// shell/spaces.rs and shell/docked_browser.rs is of that app): the desktop's corner, This computer and the sandboxes on the
// left, the day in the middle, this computer's state and the account on the right; the rail under it, one frame with the
// bar, holds the own apps of the place gone into, and the desktop has none.
// The app pushes the machine's state as the `intentic-os-status` event (its shell/status.rs), and takes the presses back as
// `intentic://shell` links: to a sandbox, and to This computer. A sign's small panel the strip's page draws itself
// (OsSigns.vue); the bar's page can run no setting, and that app draws one in a window of its own at a link.

/** Whether this page is Intentic OS's screen. False in a browser, in the app on Windows, and in an app from before. */
export const osShell = (): boolean => desktopApp()?.osShell === true;

// The event the app evaluates into the page (its shell/status.rs `PAGE_EVENT`).
const OS_STATUS_EVENT = `intentic-os-status`;

export type OsStatus = IntenticOsBarStatus;

/** What one of the app's events carries, read by its schema; nothing for an event of any other shape. Pure. */
export const detailOf = <Detail>(schema: z.ZodType<Detail>, event: Event): Detail | undefined =>
    event instanceof CustomEvent ? schema.safeParse(event.detail).data : undefined;

// What the app last said in `name`, for as long as the calling scope lives; `initial` until it says anything.
const useAppSaid = <Said>(name: string, initial: Said, read: (event: Event) => Said | undefined): Readonly<ShallowRef<Said>> => {
    const said = shallowRef(initial) as ShallowRef<Said>;
    if (osShell()) {
        const heard = (event: Event): void => {
            const next = read(event);
            if (next !== undefined) {
                said.value = next;
            }
        };
        window.addEventListener(name, heard);
        onScopeDispose(() => window.removeEventListener(name, heard));
    }
    return said;
};

/** The state an `intentic-os-status` event carries. Pure. */
export const osStatusOf = (event: Event): OsStatus | undefined => detailOf(IntenticOsBarStatusSchema, event);

/** One thing the bar's corner says about this computer: a glyph, and the words a reader hears and sees on hover. */
export interface OsSign {
    /** Also the word for the panel it opens (`intentic://shell?panel=sound`). */
    readonly id: IntenticOsPanel;
    readonly icon: IconName;
    /** Drawn beside the glyph: only the battery's level, the one number worth reading at a glance. */
    readonly text?: string;
    readonly label: string;
    /** Wants the reader: offline, a battery nearly empty. */
    readonly warn?: boolean;
}

export interface OsSignWords {
    readonly update: string;
    readonly offline: string;
    readonly wired: string;
    readonly wifi: (name: string | null) => string;
    readonly muted: string;
    readonly volume: (percent: number) => string;
    readonly battery: (percent: number) => string;
    readonly charging: (percent: number) => string;
}

// A battery this low is worth the reader's eye.
const BATTERY_LOW = 15;

/**
 * What the corner draws, left to right: a staged update, the network, the sound, the battery. A part the machine did not
 * say (an older ic, no battery) is left out rather than guessed. Pure.
 */
export const osSignsOf = (status: OsStatus | undefined, words: OsSignWords): OsSign[] => {
    if (status === undefined) {
        return [];
    }
    const signs: OsSign[] = [];
    if (status.updateStaged) {
        signs.push({ id: `update`, icon: `arrow-circle-up`, label: words.update });
    }
    const { network, sound, power } = status;
    if (network !== null) {
        if (!network.connected) {
            signs.push({ id: `network`, icon: `wifi`, label: words.offline, warn: true });
        } else if (network.kind === `ethernet`) {
            signs.push({ id: `network`, icon: `plug`, label: words.wired });
        } else {
            signs.push({ id: `network`, icon: `wifi`, label: words.wifi(network.name) });
        }
    }
    if (sound !== null) {
        const silent = sound.muted || sound.volume === 0;
        signs.push({ id: `sound`, icon: silent ? `volume-off` : `volume-up`, label: sound.muted ? words.muted : words.volume(sound.volume) });
    }
    if (power !== null && power.battery && power.percent !== null) {
        const percent = Math.round(power.percent);
        const charging = power.charging === true;
        signs.push({
            id: `power`,
            icon: charging ? `bolt` : `battery`,
            text: `${percent}%`,
            label: charging ? words.charging(percent) : words.battery(percent),
            warn: !charging && percent <= BATTERY_LOW,
        });
    }
    return signs;
};

/**
 * The machine's state as the app last pushed it, for as long as the calling scope lives. Asks the app for it once on
 * mount (`status=hello`), since the page may load after the app's last push.
 */
export function useOsStatus(): Readonly<ShallowRef<OsStatus | undefined>> {
    const status = useAppSaid<OsStatus | undefined>(OS_STATUS_EVENT, undefined, osStatusOf);
    if (osShell()) {
        openDesktopLink(`intentic://shell?status=hello`);
    }
    return status;
}

/** The clock in the corner: the minute, moved on as each one turns (useNow's minute clock ticks on the turn), while the
 *  calling scope lives and the window is seen; the right minute again the moment it is. */
export const useMinuteClock = (): ComputedRef<number> => useNow(true, 60_000);

/* THE PRESSES, as the app takes them (its setup_link.rs `shell_target`): each only moves the screen. */

/** Whether the app shows the desktop on a press (`osDesktop`): one from before refuses the link, so the bar draws none. */
export const opensDesktop = (): boolean => desktopApp()?.osDesktop === true;

/** The desktop's Space: the bar over the wallpaper and nothing else, as Super+D shows it. */
export const openDesktopSpace = (): void => openDesktopLink(`intentic://shell?open=desktop`);

/** Whether the app opens any of a sandbox's pages on a press (`osPages`): one from before takes only its agents and its
 *  apps, so the pinned sandbox's other rail tiles are not drawn for it. */
export const opensPages = (): boolean => desktopApp()?.osPages === true;

/** Where in a sandbox a press goes: its agents, or one of its pages by its path below the sandbox (`board`,
 *  `ext/komodo/main`), as its rail's tile there addresses it. */
export type SandboxSpot = `agents` | { readonly page: string };

// An app's page, as the app takes it from a build from before (its setup_link.rs `is_app_id`, `is_view_key`).
const APP_PAGE = /^ext\/([a-z0-9][a-z0-9-]{0,63})(?:\/([A-Za-z0-9][A-Za-z0-9._-]{0,99}))?$/u;

/**
 * The query that takes the app to `spot` in a sandbox, or undefined when the app cannot be asked for it: an app that
 * opens pages (`pages`) any page, one from before only the agents and an app's page. Pure.
 */
export const sandboxSpotQuery = (spot: SandboxSpot, pages: boolean): Readonly<Record<string, string>> | undefined => {
    const page = spot === `agents` ? `agents` : spot.page;
    if (page === `agents`) {
        return { at: `agents` };
    }
    if (pages) {
        return { page };
    }
    const app = APP_PAGE.exec(page);
    if (app === null || app[1] === undefined) {
        return undefined;
    }
    return app[2] === undefined ? { app: app[1] } : { app: app[1], view: app[2] };
};

/** A sandbox's Space, the sandbox open in it, as Super+1–9 does; at `at` when it says so (the pinned sandbox's tiles
 *  in the bar, OsDock.vue), and nowhere when the app cannot be asked for that. */
export const openSandboxSpace = (id: string, at?: SandboxSpot): void => {
    const spot = at === undefined ? {} : sandboxSpotQuery(at, opensPages());
    if (spot === undefined) {
        return;
    }
    openDesktopLink(`intentic://shell?${new URLSearchParams({ open: `sandbox`, id, ...spot }).toString()}`);
};

/* A SIGN'S PANEL (2026-12-06, the owner: the network or the sound "should not open a full-screen view", a neat overlay
   instead): what the sign says, changed under it in a small panel, put away by Escape, a press elsewhere or the same sign
   again. AN APP FROM BEFORE 2026-12-25 draws it, in a window of its own over the page, and is told where the sign is, in
   this page's pixels, which on this screen are the screen's: its centre, the bar's foot, and how wide the page is. A later
   one is asked for none: it hands the strip what a panel holds (OsSigns.vue `panel`). */

/** Whether the app opens a sign's panel (`osPanels`): one from before refuses the link, and the sign opens This computer. */
export const opensPanels = (): boolean => desktopApp()?.osPanels === true;

/** Where a sign stands: its centre across, the bar's foot, and the width of the page, in CSS pixels. */
export interface PanelAnchor {
    readonly x: number;
    readonly y: number;
    readonly width: number;
}

/** The link that opens `panel` under its sign, the anchor rounded to whole pixels. Pure. */
export const osPanelLink = (panel: IntenticOsPanel, anchor: PanelAnchor): string =>
    `intentic://shell?${new URLSearchParams({
        panel,
        x: String(Math.round(anchor.x)),
        y: String(Math.round(anchor.y)),
        w: String(Math.round(anchor.width)),
    }).toString()}`;

/** Open a sign's panel under it, or put it away when it is the one up. */
export const openOsPanel = (panel: IntenticOsPanel, anchor: PanelAnchor): void => openDesktopLink(osPanelLink(panel, anchor));

// The DOM event the app tells the page by which panel is up, so the bar lights its sign.
const OS_PANEL_EVENT = `intentic-os-panel`;

/** The sign whose panel is up, as the app last said, null for none, for as long as the calling scope lives. */
export const useShownPanel = (): Readonly<ShallowRef<IntenticOsPanel | null>> =>
    useAppSaid<IntenticOsPanel | null>(OS_PANEL_EVENT, null, (event) => detailOf(IntenticOsPanelShownSchema, event)?.panel);

/* SYSTEM SETTINGS (the app's windows/system_settings.rs, 2026-12-22): this computer's own settings, in a window of the
   app's over whatever is on screen, since this page can run none of them. */

/** Whether the app has them (`osSettings`): one from before refuses the link, so nothing here offers it. */
export const hasSystemSettings = (): boolean => desktopApp()?.osSettings === true;

/** Opens them at `section` when given, else wherever they are open or at their first. */
export const openSystemSettings = (section?: IntenticOsSettingsSection): void =>
    openDesktopLink(
        `intentic://shell?${new URLSearchParams(section === undefined ? { open: `settings` } : { open: `settings`, at: section }).toString()}`,
    );

/** One of the system's settings a sign or the dock opens, by the word the app's link names it with (setup_link.rs
 *  `DeviceCard`): `screen` is Sandbox windows, where the dock's sandbox is let draw and trusted. A card on This device
 *  until 2026-12-22; the app opens System settings at the same one since. */
export type OsCard = `system` | `network` | `sound` | `screen`;

/** The card each sign opens in an app that opens no panel: the update This system, where it is restarted into; the battery
 *  has no card of its own. */
export const OS_SIGN_CARD: Readonly<Record<OsSign[`id`], OsCard | undefined>> = {
    update: `system`,
    network: `network`,
    sound: `sound`,
    power: undefined,
};

/** The link to This computer, or to System settings at `card` when given and the app opens one (`osCards`); bare for an app from before. Pure. */
export const thisComputerLink = (card: OsCard | undefined, opensCards: boolean): string =>
    card === undefined || !opensCards
        ? `intentic://shell?open=device`
        : `intentic://shell?${new URLSearchParams({ open: `device`, card }).toString()}`;

/** Whether the app takes the link to `card`: the signs' cards with `osCards`, Sandbox windows only from `osDock` on,
 *  since an app refuses a card it does not know, link and all. Pure. */
export const opensCard = (card: OsCard, app: { readonly osCards?: boolean; readonly osDock?: boolean } | undefined): boolean =>
    app?.osCards === true && (card !== `screen` || app.osDock === true);

/** This computer: its settings, its sandboxes, its drives; at the card for `card` (the sound sign's Sound) when given. */
export const openThisComputerSpace = (card?: OsCard): void =>
    openDesktopLink(thisComputerLink(card, card !== undefined && opensCard(card, desktopApp())));

/* WHOSE WINDOW HAS THE KEYBOARD (2026-12-07). A sandbox the owner trusts with their own apps (their everyday browser)
   draws windows with no frame and no title saying whose they are, so the bar says it: the sandbox that owns the window
   with the keyboard, as the compositor attests it (never what the window calls itself), which the app pushes as the DOM
   event `intentic-os-focus` (its shell/spaces.rs). Nothing while the system's own window, or none, has it. */

// The event the app evaluates into the page (its shell/status.rs `FOCUS_EVENT`).
const OS_FOCUS_EVENT = `intentic-os-focus`;

export type OsFocusedSandbox = NonNullable<IntenticOsFocus[`sandbox`]>;

/** The owner an `intentic-os-focus` event names, null for none; undefined for an event of any other shape. Pure. */
export const focusOf = (event: Event): OsFocusedSandbox | null | undefined => detailOf(IntenticOsFocusSchema, event)?.sandbox;

/** What the bar draws for the focused window's owner: the account's own name and logo for it where the account lists it,
 *  else its slug on this machine, and whether it is one the owner trusts. Pure. */
export const focusedOwnerOf = (
    focus: OsFocusedSandbox | null,
    boxes: readonly { readonly id: string; readonly name: string; readonly image: string | null }[],
): { readonly name: string; readonly image: string | null; readonly trusted: boolean } | undefined => {
    if (focus === null) {
        return undefined;
    }
    const box = focus.id === null ? undefined : boxes.find((entry) => entry.id === focus.id);
    return { name: box?.name.trim() || focus.slug, image: box?.image ?? null, trusted: focus.trusted };
};

/** WHERE THE SCREEN IS, said in words beside the clock (2026-12-16): the bar's tiles are marks only and the rail draws no
 *  logo on this screen, so nothing else names the sandbox gone into. The owner of the window with the keyboard instead
 *  while there is one (`typing`), untrusted in amber; nothing on the desktop. Pure. */
export const whereOf = (
    owner: ReturnType<typeof focusedOwnerOf>,
    boxes: readonly { readonly id: string; readonly name: string; readonly image: string | null }[],
    current: string | undefined,
): { readonly name: string; readonly image: string | null; readonly trusted: boolean; readonly typing: boolean } | undefined => {
    if (owner !== undefined) {
        return { ...owner, typing: true };
    }
    const open = boxes.find((box) => box.id === current);
    return open === undefined ? undefined : { name: open.name, image: open.image, trusted: true, typing: false };
};

/** The sandbox whose window has the keyboard, as the app last said, for as long as the calling scope lives. */
export const useFocusedSandbox = (): Readonly<ShallowRef<OsFocusedSandbox | null>> =>
    useAppSaid<OsFocusedSandbox | null>(OS_FOCUS_EVENT, null, focusOf);
