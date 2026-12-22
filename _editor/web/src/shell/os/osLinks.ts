import { errorMessage } from "@intentic/base/errors";
import type { ScreenApps } from "@intentic/sandbox-contract/schemas/screen-apps";
import { t } from "@intentic/ui/i18n";
import { onScopeDispose } from "vue";
import { z } from "zod";
import { openDesktopLink } from "../../app/environments/desktop";
import type { NotificationInput } from "../../workbench/notifications/notifications";
import type { DockPlace, OsDock } from "./osDock";
import { openThisComputerSpace, osShell } from "./osShell";

/* A WEB LINK OPENED ANYWHERE ON INTENTIC OS (2026-12-08): a new tab in the docked sandbox's own browser, so the screen needs
   no browser app of its own. The app hands every web link out of it to this page (its shell/docked_browser.rs, the
   `intentic-os-open-url` event), this page holding the dock and the session to that sandbox's daemon; this asks the daemon
   which app a web link opens in (`system.screenApps` `browser`, the dock's reading while it is fresh) and starts it on the
   address (`system.launchScreenApp` with `url`), which a running browser takes as a tab in its open window. The page claims
   the event by cancelling it: one the page leaves alone (an editor from before this) has the app open the link card.
   A sandbox on another computer cannot draw here, so the link opens in its browser all the same, as a live picture: a new
   tab of the person's own window of its Chromium, shown on its Browsers page in its Space (osDock.ts `openStreamed`).
   When the sandbox cannot open it the link still opens, on the app's link card, the quick peek
   (`intentic://shell?peek=…`): nothing docked, the sandbox elsewhere in an app that cannot open its Browsers page, or not
   the reader's to start apps in, not let open windows here, no browser installed, or a start that failed.
   A notice says why only where it helps: what the reader can change (let it open windows here) and a failure; the
   others only when the reader pressed Open in browser on the card, which would otherwise seem to do nothing. */

// The event the app evaluates into the page (its shell/docked_browser.rs `OPEN_EVENT`).
export const OS_OPEN_URL_EVENT = `intentic-os-open-url`;

// What the app asks: a web page (the daemon takes no other, the contract's ScreenUrlSchema), and whether the reader
// pressed the link card's Open in browser for it.
const OpenUrlAskedSchema = z.object({ url: z.url({ protocol: /^https?$/ }), fromCard: z.boolean().default(false) });
export type OpenUrlAsked = z.infer<typeof OpenUrlAskedSchema>;

/** A web page an `intentic-os-open-url` event asks for; nothing for any other event, or an address that is not a web
 *  page's. Pure. */
export const openUrlOf = (event: Event): OpenUrlAsked | undefined => {
    if (!(event instanceof CustomEvent)) {
        return undefined;
    }
    const read = OpenUrlAskedSchema.safeParse(event.detail);
    return read.success ? read.data : undefined;
};

/** The link that has the app open `url` on its link card (its setup_link.rs `peek_of`): the address as one value. Pure. */
export const peekLink = (url: string): string => `intentic://shell?${new URLSearchParams({ peek: url }).toString()}`;

/** Why a link opened on the card rather than in the docked sandbox's browser. */
export type PeekWhy =
    /** No sandbox is docked, or the account no longer lists it. */
    | `noDock`
    /** It runs on another computer, or where it runs could not be found out, and the app cannot show its live picture. */
    | `elsewhere`
    /** Shared with the reader below maintainer: its apps are its owner's to start. */
    | `notYours`
    /** Its daemon could not be asked. */
    | `unreachable`
    /** Its owner has not let it open windows on this screen. */
    | `cannotDraw`
    /** It has no browser installed. */
    | `noBrowser`
    /** Its browser was asked and did not open the page. */
    | `failed`;

export type LinkOutcome =
    | { readonly to: `browser`; readonly sandbox: string; readonly app: string }
    /** Its browser as a live picture in its Space, since it runs elsewhere. */
    | { readonly to: `stream`; readonly sandbox: string }
    | { readonly to: `card`; readonly why: PeekWhy; readonly detail?: string };

/** What a link needs of the docked sandbox, the dock's own reading (osDock.ts); a test hands in its own. */
export interface LinkSeams {
    readonly sandbox: () => { readonly id: string; readonly name: string } | undefined;
    readonly place: () => Promise<DockPlace | undefined>;
    readonly screenApps: () => Promise<ScreenApps>;
    readonly openUrl: (app: string, url: string) => Promise<void>;
    /** A new tab of its browser as a live picture in its Space; undefined when the app cannot show one. */
    readonly openStreamed: () => ((url: string) => Promise<void>) | undefined;
}

const card = (why: PeekWhy, detail?: string): LinkOutcome => (detail === undefined ? { to: `card`, why } : { to: `card`, why, detail });

/** Opens `url` in the docked sandbox's browser, or says why it goes on the card instead. */
export async function openInDockedBrowser(url: string, seams: LinkSeams): Promise<LinkOutcome> {
    const box = seams.sandbox();
    if (box === undefined) {
        return card(`noDock`);
    }
    const place = await seams.place();
    if (place === `notYours`) {
        return card(`notYours`);
    }
    if (place !== `here`) {
        const streamed = seams.openStreamed();
        if (streamed === undefined) {
            return card(`elsewhere`);
        }
        try {
            await streamed(url);
        } catch (error) {
            return card(`failed`, errorMessage(error));
        }
        return { to: `stream`, sandbox: box.id };
    }
    let apps: ScreenApps;
    try {
        apps = await seams.screenApps();
    } catch (error) {
        return card(`unreachable`, errorMessage(error));
    }
    if (!apps.drawing) {
        return card(`cannotDraw`);
    }
    // A daemon from before the field says nothing of it: no browser it would open a link in either.
    // allow(compat-untagged): `browser` ships after v1.443.0, in a release not yet tagged to name here
    const browser = apps.browser ?? null;
    if (browser === null) {
        return card(`noBrowser`);
    }
    try {
        await seams.openUrl(browser, url);
    } catch (error) {
        return card(`failed`, errorMessage(error));
    }
    return { to: `browser`, sandbox: box.id, app: browser };
}

/** Whether the reader hears why a link opened on the card: always for a failure; for a sandbox not let open windows here
 *  once per sandbox (`said`, which this adds to), since the card works and the setup is a press away; for the rest only
 *  when they pressed Open in browser on the card. */
export const tellsWhy = (outcome: LinkOutcome, sandbox: string, fromCard: boolean, said: Set<string>): boolean => {
    if (outcome.to !== `card`) {
        return false;
    }
    switch (outcome.why) {
        case `failed`:
        case `unreachable`:
            return true;
        case `cannotDraw`: {
            const first = !said.has(sandbox);
            said.add(sandbox);
            return first || fromCard;
        }
        case `noDock`:
            return false;
        case `elsewhere`:
        case `notYours`:
        case `noBrowser`:
            return fromCard;
    }
};

/** The notice for a link that opened on the card, in the reader's words; with no browser, its press to add one
 *  (`addBrowser`, osDock.ts) where given. Pure but for the words. */
export const linkNotice = (
    outcome: LinkOutcome & { readonly to: `card` },
    name: string,
    addBrowser?: () => void,
): Omit<NotificationInput, `kind`> => {
    switch (outcome.why) {
        case `cannotDraw`:
            return {
                tone: `info`,
                title: t(`shell.os.links.cannotDraw`, { name }),
                detail: t(`shell.os.links.cannotDrawDetail`, { name }),
                actions: [{ label: t(`shell.os.dock.setUp`), run: () => openThisComputerSpace(`screen`) }],
            };
        case `failed`:
            return { tone: `problem`, title: t(`shell.os.links.failed`, { name }), detail: outcome.detail };
        case `unreachable`:
            return { tone: `problem`, title: t(`shell.os.links.unreachable`, { name }), detail: outcome.detail };
        case `elsewhere`:
            return { tone: `info`, title: t(`shell.os.links.elsewhere`, { name }) };
        case `notYours`:
            return { tone: `info`, title: t(`shell.os.links.notYours`, { name }) };
        case `noBrowser`: {
            const notice: Omit<NotificationInput, `kind`> = { tone: `info`, title: t(`shell.os.links.noBrowser`, { name }) };
            return addBrowser === undefined ? notice : { ...notice, actions: [{ label: t(`shell.os.dock.addBrowser`), run: addBrowser }] };
        }
        case `noDock`:
            return { tone: `info`, title: t(`shell.os.links.noDock`) };
    }
};

/** What the links need of the dock (osDock.ts `useOsDock`). */
export interface LinkDock {
    readonly box: { readonly value: { readonly id: string; readonly name: string } | undefined };
    readonly placeKnown: OsDock[`placeKnown`];
    readonly screenApps: OsDock[`screenApps`];
    readonly openUrl: OsDock[`openUrl`];
    readonly openStreamed: { readonly value: OsDock[`openStreamed`][`value`] };
    readonly addBrowser: OsDock[`addBrowser`];
}

/** Has the app open `url` on its link card. */
const peekAt = (url: string): void => openDesktopLink(peekLink(url));

/** The dock's sandbox opens the web links the app hands this page, for as long as the calling scope lives: in its browser,
 *  else on the link card (`peek`) with a notice where it helps (`notify`). Intentic OS's screen only. */
export function useOsLinks(dock: LinkDock, notify: (notice: Omit<NotificationInput, `kind`>) => void, peek: (url: string) => void = peekAt): void {
    if (!osShell()) {
        return;
    }
    const said = new Set<string>();
    const seams: LinkSeams = {
        sandbox: () => dock.box.value,
        place: dock.placeKnown,
        screenApps: dock.screenApps,
        openUrl: dock.openUrl,
        openStreamed: () => dock.openStreamed.value,
    };
    const heard = (event: Event): void => {
        const asked = openUrlOf(event);
        if (asked === undefined) {
            return;
        }
        // Taken: the app leaves the link to this page (its shell/docked_browser.rs).
        event.preventDefault();
        const box = dock.box.value;
        void openInDockedBrowser(asked.url, seams).then((outcome) => {
            if (outcome.to !== `card`) {
                return;
            }
            peek(asked.url);
            if (box !== undefined && tellsWhy(outcome, box.id, asked.fromCard, said)) {
                notify(linkNotice(outcome, box.name, dock.addBrowser));
            }
        });
    };
    window.addEventListener(OS_OPEN_URL_EVENT, heard);
    onScopeDispose(() => window.removeEventListener(OS_OPEN_URL_EVENT, heard));
}
