import type { ViewRegistration } from "@intentic/extension-api";
import { formatOf } from "@intentic/ui";
import { onScopeDispose, toValue, watch } from "vue";
import { type Router, useRouter } from "vue-router";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { type ViewLoader, viewLoader } from "../../components/asyncView";
import { extensionChunk } from "../../core-views/extensionChunks";
import { here, linkOf, page, type PageLink, routeSandbox } from "../../lib/routes/links";
import { whenIdle } from "../../lib/whenIdle";
import { warmFileWindow } from "../../models/workspace/files/fileWindow";
import { useWorkspaceTabs } from "../../models/workspace/tabs/useWorkspaceTabs";
import { fetchHubSection } from "../../workbench/hub/lazySection";
import { registeredViews } from "../../workbench/views/registry";
import { readsBehind } from "./sources/sectionReads";

// A SECTION STARTS OPENING WHEN THE POINTER REACHES ITS DOOR, not when it is pressed. A hand rests on an icon for a
// fifth of a second or more before it presses, about what a section's first reads take: so a pointer resting on a door
// (or the keyboard reaching it, or a finger landing on it) fetches the code behind it and any of its first reads not
// already in hand, and a pointer arriving on the rail at all fetches the code behind every icon on it.
//
// The idle walk (prefetch.ts) and the background loader (backgroundLoader.ts) mostly have been here first, and then this
// costs nothing: only what is missing is asked for. It is for the seconds after a load, a sandbox just switched to, and
// what a push has marked as moved.

// Shorter than a pointer crossing an icon on its way to another, so a sweep down the rail asks for nothing.
const REST_MS = 60;

const { reachable } = useSandbox();

const isView =
    (id: string | undefined) =>
    (entry: { readonly registration: ViewRegistration }): boolean =>
        entry.registration.id === id;

// A hub's page is two chunks as well, its own and the section the address opens on, which only the first one knows. Made
// once for each, so the walks that ask for a loader once (prefetch.ts `seen`) know it again.
const hubSections = new Map<string, ViewLoader>();
const hubSection = (hubPage: string, tab: string | undefined, hub: ViewLoader): ViewLoader => {
    const key = `${hubPage}/${tab ?? ``}`;
    const kept = hubSections.get(key) ?? { load: () => hub.load().then(() => fetchHubSection(hubPage, tab)) };
    hubSections.set(key, kept);
    return kept;
};

const routeLoaders = (router: Router, address: string): readonly ViewLoader[] =>
    router.resolve(address).matched.flatMap((record) => {
        const load = record.components?.[`default`] === undefined ? undefined : viewLoader(record.components[`default`]);
        return load === undefined ? [] : [{ load }];
    });

const loadersOf = (router: Router, address: string, link: Pick<PageLink, `page` | `params`>): readonly ViewLoader[] => [
    ...routeLoaders(router, address),
    ...(link.page === `sandboxSettings`
        ? routeLoaders(router, address)
              .slice(-1)
              .map((hub) => hubSection(link.page, link.params[`tab`] || undefined, hub))
        : []),
    // The page that hosts an extension's view is one chunk, and the view itself another.
    ...(link.page === `extension`
        ? registeredViews()
              .filter(isView(link.params[`ext`]))
              .map(({ registration }) => ({ load: extensionChunk(registration).fetch }))
        : []),
];

const codeBehind = (router: Router, address: string): readonly ViewLoader[] => {
    const link = linkOf(address);
    return link === undefined ? [] : loadersOf(router, address, link);
};

/** The code of every section the rail opens: the shell's own pages, then each view with a tile of its own; each chunk once. */
const railLoaders = (router: Router): readonly ViewLoader[] => {
    const loaders = [
        ...[page.agents(), page.assistant(), page.workspace(), page.contacts(), page.capabilities(), page.browsers(), page.sandboxSettings()].flatMap(
            (link) => codeBehind(router, here(link)),
        ),
        ...registeredViews()
            .filter(({ registration }) => registration.surface === `rail`)
            .flatMap(({ registration }) => codeBehind(router, here(page.extension(registration.id)))),
    ];
    return [...new Map(loaders.map((loader) => [loader.load, loader])).values()];
};

/** The code one click away on a desktop: every section the rail opens, and the page a card of the board does. */
export const nearLoaders = (router: Router): readonly ViewLoader[] => [...railLoaders(router), ...codeBehind(router, here(page.agent(`-`)))];

const fetchNow = (loader: ViewLoader): Promise<unknown> =>
    // a warm that fails is the mount's to retry and to say (viewChunk.ts).
    loader.load().catch(() => undefined);

// The Workspace opens on the file last open in it, whose text is a trip to the sandbox of its own. Only what is read as
// text: a picture or a recording is fetched by the viewer that draws it.
const warmOpenFile = (): void => {
    const tab = useWorkspaceTabs().activeTab.value;
    if (tab?.kind === `file` && formatOf(tab.path).binary !== true) {
        warmFileWindow(tab.path);
    }
};

/** Fetches what opening `address` needs and is not here yet: its code, and its first reads in the sandbox on screen. */
export const warmDoor = (router: Router, address: string): void => {
    const link = linkOf(address);
    if (link === undefined) {
        return;
    }
    for (const loader of loadersOf(router, address, link)) {
        void fetchNow(loader);
    }
    // The reads are all the open sandbox's own; another's page is read once it is the one open.
    const sandbox = routeSandbox(router.resolve(address));
    if (toValue(reachable) !== true || (sandbox !== undefined && sandbox !== activeSandboxId.value)) {
        return;
    }
    for (const wish of readsBehind(link)) {
        if (!wish.have()) {
            // a read that fails here is made again by the page, which says so.
            void wish.read().catch(() => undefined);
        }
    }
    if (link.page === `workspace`) {
        warmOpenFile();
    }
};

// The address a link in the app leads to, as the router reads it; none for a link out of the app, or in a window that
// keeps its route in the hash.
const addressOf = (router: Router, link: Element): string | undefined => {
    const href = link.getAttribute(`href`);
    const { base } = router.options.history;
    return href === null || base.includes(`#`) || !href.startsWith(`${base}/`) ? undefined : href.slice(base.length);
};

const doorUnder = (event: Event): Element | undefined =>
    event.target instanceof Element ? (event.target.closest(`a[href]`) ?? undefined) : undefined;

/** Listeners for whatever holds doors (a rail, a menu of sections): bound to it with `v-on`, they see to every link inside. */
export const useDoorWarmth = () => {
    const router = useRouter();
    let resting: { readonly door: Element; readonly timer: ReturnType<typeof setTimeout> } | undefined;
    const leave = (): void => {
        clearTimeout(resting?.timer);
        resting = undefined;
    };
    const warm = (door: Element): void => {
        const address = addressOf(router, door);
        if (address !== undefined) {
            warmDoor(router, address);
        }
    };
    const rest = (event: Event): void => {
        const door = doorUnder(event);
        if (door === resting?.door) {
            return;
        }
        leave();
        if (door !== undefined) {
            resting = { door, timer: setTimeout(() => warm(door), REST_MS) };
        }
    };
    // One chunk per idle moment: each is evaluated as it lands, on the thread the pointer's own hover is drawn on.
    let sweeping = false;
    const arrive = (): void => {
        if (sweeping) {
            return;
        }
        sweeping = true;
        const cold = [...railLoaders(router)];
        const next = (): void => {
            const loader = sweeping ? cold.shift() : undefined;
            if (loader !== undefined) {
                whenIdle(() => void (sweeping ? fetchNow(loader).then(next) : undefined));
            }
        };
        next();
    };
    // What was pressed is all that matters now: the code of sections nobody pressed, landing while it was being built, is
    // evaluated on the same thread and made the press slower than no sweep at all.
    const press = (event: Event): void => {
        const door = doorUnder(event);
        if (door !== undefined) {
            sweeping = false;
            leave();
            warm(door);
        }
    };
    // A view registered since (an extension the sandbox has just listed) is fetched at the next arrival.
    watch(registeredViews, () => {
        sweeping = false;
    });
    onScopeDispose(() => {
        sweeping = false;
        leave();
    });
    return { pointerenter: arrive, pointerover: rest, pointerleave: leave, focusin: rest, pointerdown: press };
};
