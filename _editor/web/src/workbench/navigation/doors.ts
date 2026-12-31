import { memoryScope, recall, remember, rememberPer, useDevice } from "@intentic/ui";
import { shallowRef, watch } from "vue";
import type { RouteLocationNormalizedLoaded, Router } from "vue-router";
import { z } from "zod";
import { localFace } from "../../app/environments/local";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { currentRoute, here, linkOf, type LinkQuery, type PageLink, type PageName, routeSandbox, type RouteRead } from "../../lib/routes/links";
import { onScreen } from "../window/onScreen";

// A SECTION'S DOOR LEADS BACK TO WHERE ITS READER WAS (2026-12-26). A rail tile, a settings row, a palette's "Go to" all
// name a section by its bare address, so every way back into one opened it from the top: the agent under review, the
// connection being edited and the part of Settings last read were each found again by hand. Now every navigation notes the
// address it landed on under the section it is in, and `doorTo` gives a door that address while it is recent
// (@intentic/ui remembered.ts has the kinds and how long each is kept).
//
// - ANOTHER SECTION'S DOOR goes back to the address last left in it.
// - THE DOOR OF THE SECTION ON SCREEN steps out: whatever is open closes, and what the list is narrowed to stays. So one
//   press more is always the section's front page, whatever a door brought back.
// - A LINK THAT NAMES A THING is no door and is never changed: it opens what it names.
//
// It reads and writes addresses alone, so it holds for every view that keeps its state in one, a published extension's
// included. What a view does not say in its address it keeps with `useRemembered`.

/** What a page's query keys are: `open` names what is open in it, `narrow` which part of it is shown, `find` hides rows. */
interface AddressKeys {
    readonly open: readonly string[];
    readonly narrow: readonly string[];
    readonly find: readonly string[];
}

// The shell's own pages, by the keys that are theirs. Listed rather than taken whole, since the rest of what these pages read
// from an address is an errand run once: `?add=` opens a dialog, `?provider=` starts a sign-in, `?setup=` a walk. A key left
// out is only not remembered; an errand let in would run again on a press that asked for a place.
// Never here: a computer's live screen, camera or microphone (`screen`, `transcript`, `watching` on Devices). Coming back to
// a page must not start looking at or listening to somebody's room.
const PAGE_KEYS: Partial<Record<PageName, AddressKeys>> = {
    agents: { open: [], narrow: [], find: [] },
    agent: { open: [`sandbox`], narrow: [], find: [] },
    agentPage: { open: [`sandbox`], narrow: [], find: [] },
    // A phone's alone (`remembers` below).
    workspace: { open: [`dir`, `diff`], narrow: [`panel`, `agent`, `branch`, `repo`], find: [] },
    messages: { open: [`info`], narrow: [], find: [] },
    capabilities: { open: [`edit`], narrow: [`category`], find: [`q`] },
    devices: { open: [`device`, `part`], narrow: [`view`], find: [] },
    sandboxSettings: { open: [`section`, `view`, `open`, `ext`, `step`], narrow: [], find: [`window`, `source`, `q`, `agent`] },
    account: { open: [], narrow: [], find: [] },
};

// A view an extension draws (and the core's own drawn the same way) says what its keys are by what it calls them: these are
// what a list is narrowed to and searched by, and any other names what is open. All of them are remembered, since what an
// extension's page reads once it takes out of the address (api.route.setQuery).
const VIEW_NARROW = [`repo`, `scope`, `shelf`, `filter`, `show`, `order`, `view`, `window`, `source`, `company`];
const VIEW_FIND = [`q`];

const keysOfPage = (link: Pick<PageLink, `page` | `query`>): AddressKeys | undefined =>
    link.page === `extension`
        ? {
              open: Object.keys(link.query).filter((key) => !VIEW_NARROW.includes(key) && !VIEW_FIND.includes(key)),
              narrow: VIEW_NARROW,
              find: VIEW_FIND,
          }
        : PAGE_KEYS[link.page];

// The view whose tile stands for another's page (a source's board is the Inbox's), handed in by the shell, since what the
// Inbox holds is a feature's to know (shell/rail/tileShows.ts).
// allow(module-state): the app's one rule for it, as the shell hands it in
const areaOf = shallowRef<(view: string) => string | undefined>(() => undefined);

/** Hands the doors the rule for which view's tile a board belongs to; the shell's to call. */
export const areasFrom = (rule: (view: string) => string | undefined): void => {
    areaOf.value = rule;
};

/**
 * The doors a page is behind, the widest first: a settings section is behind the hub's own door and behind its row in the
 * hub, a source's board behind the Inbox's tile and behind its row there. None for a page no door opens.
 */
const doorsOf = (link: Pick<PageLink, `page` | `params`>): readonly string[] => {
    const { page: name, params } = link;
    if (name === `agent` || name === `agentPage` || name === `need`) {
        return [`agents`];
    }
    // Devices is a filter of the Connections page with an address of its own, and the rail has one door for both.
    if (name === `devices`) {
        return [`capabilities`, `devices`];
    }
    if (name === `sandboxSettings` || name === `account`) {
        const tab = params[`tab`];
        return tab === undefined || tab === `` ? [name] : [name, `${name}/${tab}`];
    }
    if (name === `extension`) {
        // allow(route-literal): a name to keep it under, not an address
        const own = [`ext`, params[`ext`], params[`key`]].filter((part) => part !== undefined && part !== ``).join(`/`);
        const area = params[`ext`] === undefined ? undefined : areaOf.value(params[`ext`]);
        return area === undefined ? [own] : [`ext/${area}`, own];
    }
    return PAGE_KEYS[name] === undefined ? [] : [name];
};

// A door's own key: the narrowest of what its address is behind.
const doorOf = (link: Pick<PageLink, `page` | `params`>): string | undefined => doorsOf(link).at(-1);

const only = (query: LinkQuery, keys: readonly string[]): Readonly<Record<string, string>> =>
    Object.fromEntries(
        keys.flatMap((key) => {
            const value = query[key];
            return value === undefined || value === `` ? [] : [[key, value] as const];
        }),
    );

// On a desktop the Workspace keeps its own tabs, folders and copy, which know a closed tab from an open one; its bare address
// is all of them. A phone has one screen, named by its address alone.
const remembers = (name: PageName): boolean => name !== `workspace` || useDevice().mobile.value;

// The account's pages are the same whichever sandbox is open beside them.
const scopeFor = (name: PageName, route: Pick<RouteRead, `params`> | undefined): string =>
    name === `account` ? `account` : ((route === undefined ? undefined : routeSandbox(route)) ?? memoryScope());

// Storage tells nobody it changed: moved by every write here, and whenever the window is come back to, so a door drawn
// yesterday is not still yesterday's when it is pressed.
// allow(module-state): a counter invalidating the doors on screen
const written = shallowRef(0);

// A place as stored: the page, its values, and the keys that name what is open and what is shown. What hides rows is kept
// beside it under its own, shorter term, so a place outlives the search it was found by.
const placeId = (door: string): string => `door.${door}`;
const findId = (door: string): string => `door.${door}.find`;

const Texts = z.record(z.string(), z.string());
const Place = z.object({ page: z.string(), params: Texts, query: Texts });

const isRemembered = (name: string): name is PageName => name === `extension` || Object.hasOwn(PAGE_KEYS, name);

const placeKept = (door: string, scope: string): PageLink | undefined => {
    const place = Place.safeParse(recall(placeId(door), `place`, scope)).data;
    if (place === undefined || !isRemembered(place.page)) {
        return undefined;
    }
    const find = Texts.safeParse(recall(findId(door), `filter`, scope)).data;
    return { page: place.page, params: place.params, query: { ...place.query, ...find }, hash: `` };
};

/** Keeps a page's address under every door it is behind, from now. */
const note = (route: Pick<RouteLocationNormalizedLoaded, `fullPath` | `params`>, now: number = Date.now()): void => {
    const link = linkOf(route.fullPath);
    const keys = link === undefined ? undefined : keysOfPage(link);
    if (link === undefined || keys === undefined || !remembers(link.page)) {
        return;
    }
    const scope = scopeFor(link.page, route);
    const place = { page: link.page, params: only(link.params, Object.keys(link.params)), query: only(link.query, [...keys.open, ...keys.narrow]) };
    const find = only(link.query, keys.find);
    for (const door of doorsOf(link)) {
        remember(placeId(door), `place`, place, scope, now);
        remember(findId(door), `filter`, Object.keys(find).length === 0 ? undefined : find, scope, now);
    }
    written.value += 1;
};

// The section on screen, stepped out of: its own front page, still narrowed to what its list was.
const steppedOut = (door: PageLink, shown: PageLink): string => {
    const keys = doorOf(shown) === doorOf(door) && shown.page === door.page ? keysOfPage(shown) : undefined;
    return here({ ...door, query: keys === undefined ? door.query : only(shown.query, [...keys.narrow, ...keys.find]) });
};

/**
 * Where a door leads: from anywhere else, the address its reader last left in that section, while it is recent; on the
 * section itself, its front page. `address` is the section's bare one, and the answer to a door that remembers nothing.
 * Reactive.
 */
export const doorTo = (address: string): string => {
    void written.value;
    const door = linkOf(address);
    const key = door === undefined ? undefined : doorOf(door);
    // A window on a folder draws pages of its own, at addresses of its own.
    if (door === undefined || key === undefined || localFace() !== undefined) {
        return address;
    }
    const route = currentRoute();
    const shown = route === undefined ? undefined : linkOf(route.fullPath);
    if (shown !== undefined && doorsOf(shown).includes(key)) {
        return steppedOut(door, shown);
    }
    const kept = remembers(door.page) ? placeKept(key, scopeFor(door.page, route)) : undefined;
    return kept === undefined ? address : here(kept);
};

/**
 * Notes every page the reader stands on, and the one they leave as they leave it, so how long a place is kept counts from
 * when they were last there. The router's to call, once.
 */
export const installDoors = (router: Pick<Router, `afterEach` | `currentRoute`>): void => {
    rememberPer(() => activeSandboxId.value);
    router.afterEach((to, from, failure) => {
        if (failure === undefined) {
            note(from);
            note(to);
        }
    });
    watch(onScreen, (seen) => {
        if (seen) {
            written.value += 1;
        }
    });
    if (typeof window !== `undefined`) {
        window.addEventListener(`pagehide`, () => note(router.currentRoute.value));
    }
};
