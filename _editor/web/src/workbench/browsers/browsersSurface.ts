import { parseJsonOr } from "@intentic/base/json";
import { sandboxRef } from "@intentic/extension-api";
import { computed } from "vue";
import type { Router } from "vue-router";
import { z } from "zod";
import { storedValue, storeValue } from "../../app/storage/browserStorage";
import { guestAllowedPath } from "../../lib/routes/guestPaths";
import { isPage } from "../../lib/routes/links";
import { sideDocked, type SideInput } from "../side/sideTabs";
import { lookBeside } from "../side/sideViews";
import { handOffToMainWindow } from "../window/mainWindow";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { useTier } from "../../client/sandbox/useTier";
import { browsersPath, parseTabKey, sameTab, tabKey, WEB_FRONT, type LiveTab, type PinnedTab } from "./browsersPaths";

// THE BROWSERS VIEW'S OWN STATE: which tabs its strip holds besides the web pages of the window in front, which tab is in
// front, what each tab is called, and whether the view exists at all. Module-level, like the chat's and the terminal's, since the view is one
// panel per window that mounts above the router and moves between /browsers, the side panel and a window of its own
// (PoppablePanels.vue). Nothing mounts until someone first looks, and once opened it stays mounted, parked, so a
// previewed app keeps its state between looks.
//
// Tabs and their keys are browsersPaths.ts's.

// --- Persistence ----------------------------------------------------------------------------------------------------
// The pins and the tab in front, per sandbox, so a reload opens on the same strip. The live app the old Preview view
// showed last becomes the first pin, once, so nobody loses the app they were looking at to the move.

const tabsKey = (sandboxId: string | undefined): string => `intentic-browsers-tabs:${sandboxId ?? ``}`;
const legacyPreviewKey = (sandboxId: string | undefined): string => `intentic-preview-target:${sandboxId ?? ``}`;

interface StoredTabs {
    readonly pinned: readonly PinnedTab[];
    readonly front: LiveTab;
}

const restore = (): StoredTabs => {
    const sandboxId = useSandbox().activeSandboxId.value;
    const raw = storedValue(tabsKey(sandboxId));
    if (raw !== undefined) {
        // A stored strip that is not JSON is no strip; the view opens on its start page.
        const parsed: unknown = parseJsonOr(raw, undefined);
        if (typeof parsed === `object` && parsed !== null && `pinned` in parsed && Array.isArray(parsed.pinned)) {
            const pinned = parsed.pinned
                .filter((key): key is string => typeof key === `string`)
                .map(parseTabKey)
                .filter((tab): tab is PinnedTab => tab.kind !== `web`);
            const front = `front` in parsed && typeof parsed.front === `string` ? parseTabKey(parsed.front) : WEB_FRONT;
            return { pinned, front };
        }
    }
    const legacy = storedValue(legacyPreviewKey(sandboxId));
    if (legacy !== undefined && legacy !== `` && legacy !== `address`) {
        const tab: PinnedTab = { kind: `preview`, id: legacy };
        return { pinned: [tab], front: tab };
    }
    return { pinned: [], front: WEB_FRONT };
};

const persist = (): void => {
    storeValue(tabsKey(useSandbox().activeSandboxId.value), JSON.stringify({ pinned: pinned.value.map(tabKey), front: tabKey(front.value) }));
};

// --- State ----------------------------------------------------------------------------------------------------------

// A switch closes the parked view rather than keep the outgoing sandbox's apps loaded, and brings back the incoming
// one's own strip.
const opened = sandboxRef(() => false);
const restored = sandboxRef<StoredTabs>(restore);
const pinned = computed<readonly PinnedTab[]>({
    get: () => restored.value.pinned,
    set: (next) => {
        restored.value = { ...restored.value, pinned: next };
        persist();
    },
});
const front = computed<LiveTab>({
    get: () => restored.value.front,
    set: (next) => {
        restored.value = { ...restored.value, front: next };
        persist();
    },
});
// Asked for "the live app" without naming one (the palette, the status bar's chip): the view picks the app most worth
// seeing once it knows which apps there are, since only it reads that list.
const wantsPreview = sandboxRef(() => false);
// A page the reader opened here from Intentic Browser on their computer, whose sandbox is too old to take it itself (the
// desktop app's browser/send.rs): the view opens it in their own window, and says that their sign-in stayed behind where
// they had meant it to come.
const sent = sandboxRef<{ readonly url: string; readonly signInLeft: boolean } | undefined>(() => undefined);
// Drawn as the person's own browser alone (2026-12-09, the owner: the browsers agents run and the one meant for them
// were "mixed up and presented in one view" on Intentic OS, whose bar opened the view on a live app's tab). Their own
// window's tabs and nothing else: no live apps, no desktop, no agent's window, which are a press away on the full
// view. Set by the route (BrowsersArea.vue, `/browsers/yours`), never beside the section.
const personal = sandboxRef(() => false);

export const browsersOpened = opened;
export const browsersPinned = pinned;
export const browsersFront = front;
export const browsersWantPreview = wantsPreview;
export const browsersSent = sent;
export const browsersPersonal = personal;

// What each tab is called, by key, as the view itself names them (it alone reads the apps, windows and pages): what a
// side tab standing for one says, since a side tab's words are a lookup, never a fetch. A web window's key names its page
// in front; the empty key, the web as it stands.
export interface BrowsersTabName {
    readonly title: string;
    // The hover's second line: an address, or whose window.
    readonly note?: string | undefined;
}
export const browsersTabNames = sandboxRef<ReadonlyMap<string, BrowsersTabName>>(() => new Map());

export const markBrowsersOpened = (): void => {
    opened.value = true;
};

// Puts a tab in front, pinning it first when it is one of the reader's own kinds and not on the strip yet.
export const showTab = (tab: LiveTab): void => {
    if (tab.kind !== `web` && !pinned.value.some((held) => sameTab(held, tab))) {
        pinned.value = [...pinned.value, tab];
    }
    if (!sameTab(front.value, tab)) {
        front.value = tab;
    }
};

// Takes a pin off the strip. The one in front hands the front to its neighbour (the one after it, else the one before),
// or back to the web windows when it was the last.
export const unpinTab = (tab: PinnedTab): void => {
    const at = pinned.value.findIndex((held) => sameTab(held, tab));
    if (at < 0) {
        return;
    }
    const rest = pinned.value.filter((_, index) => index !== at);
    if (sameTab(front.value, tab)) {
        front.value = rest[at] ?? rest[at - 1] ?? WEB_FRONT;
    }
    pinned.value = rest;
};

/** `tab` is of another window now, which its app put in the place of the last: the same place on the strip, and in front if it
 *  was; one that is there already takes over from it. */
export const repinTab = (tab: PinnedTab, now: PinnedTab): void => {
    const wasFront = sameTab(front.value, tab);
    pinned.value = pinned.value.some((held) => sameTab(held, now))
        ? pinned.value.filter((held) => !sameTab(held, tab))
        : pinned.value.map((held) => (sameTab(held, tab) ? now : held));
    if (wasFront) {
        front.value = now;
    }
};

export const requestDefaultPreview = (): void => {
    wantsPreview.value = true;
};

// --- Ways in --------------------------------------------------------------------------------------------------------

// The side panel's name for the view. Beside the section each of the view's tabs is a side tab of its own (an app, the
// desktop, a web window), so the panel's strip is the only one there; the one view a window draws is shared between them
// and shows whichever is on screen (shell/side/SideBrowsers.vue).
export const BROWSERS_SIDE_VIEW = `browsers`;

// The side tab that stands for a tab of the view: `{ tab: <key> }`, or nothing for the web as it stands.
export const browsersSideInput = (tab: LiveTab): SideInput => {
    const key = tabKey(tab);
    return key === `` ? {} : { tab: key };
};

// The tab of the view a side tab stands for.
const BrowsersSideInputSchema = z.object({ tab: z.string().min(1).optional() });
export const browsersTabOfInput = (input: SideInput): LiveTab => parseTabKey(BrowsersSideInputSchema.safeParse(input).data?.tab);

// Opens the view on a tab (or where it was) and goes to its route.
export const openBrowsers = (router: Router, tab?: LiveTab): Promise<unknown> => {
    if (tab !== undefined) {
        showTab(tab);
    }
    markBrowsersOpened();
    return router.push(browsersPath(front.value));
};

// The live app on a target, or the one most worth seeing.
export const openPreview = (router: Router, targetId?: string): void => {
    if (targetId === undefined) {
        requestDefaultPreview();
        void openBrowsers(router);
        return;
    }
    void openBrowsers(router, { kind: `preview`, id: targetId });
};

// A tab shown beside the section the reader is in rather than taking the main area: a running app a turn left
// for them, a localhost link. Standing on the view's page it simply comes to front there; a window with no side panel, or
// a reader the view is closed to, goes to that page; a popped-out panel hands it to the app's own window. Kept, not a
// peek: replacing it with the next file looked at would reload the app.
export const openBrowsersBeside = (router: Router, tab?: LiveTab): void => {
    const beside = sideDocked.value && !isPage(router.currentRoute.value, `browsers`) && (!useTier().isGuest.value || guestAllowedPath(browsersPath()));
    if (!beside) {
        if (!handOffToMainWindow({ kind: `browsers`, tab: tab === undefined ? undefined : tabKey(tab) })) {
            void openBrowsers(router, tab);
        }
        return;
    }
    if (tab !== undefined) {
        showTab(tab);
    }
    markBrowsersOpened();
    lookBeside(BROWSERS_SIDE_VIEW, browsersSideInput(front.value), { keep: true });
};

export const openPreviewBeside = (router: Router, targetId?: string): void => {
    if (targetId === undefined) {
        requestDefaultPreview();
    }
    openBrowsersBeside(router, targetId === undefined ? undefined : { kind: `preview`, id: targetId });
};
