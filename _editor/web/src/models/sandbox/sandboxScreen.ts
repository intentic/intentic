import { watch } from "vue";
import { isNavigationFailure, NavigationFailureType, type RouteLocationNormalized } from "vue-router";
import { inIntenticBrowser } from "../../app/environments/presence/intenticBrowser";
import { isOwnSandbox } from "../../app/environments/presence/ownSandbox";
import { onNavigation } from "../../workbench/navigation/navigation";
import { RUN_VIEW_ID } from "../../workbench/views/registry";
import { readWindowState, writeWindowState } from "../../workbench/window/windowStore";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { useTier } from "../../client/sandbox/useTier";
import { insideScreen, isScreen, type LandingTier, sandboxEntry, sandboxLanding } from "../../lib/routes/firstScreens";
import { showsHomeChat } from "../../lib/routes/home";
import { type HomeSection, homeSection, sectionLink, sectionOfPage, showsSection } from "../../lib/routes/homeSection";
import { frameOf, isSandboxPage, linkOf, page, pageOf, routeSandbox, routeSegment, segmentOf, toHome, toInside } from "../../lib/routes/links";

// Remembers which screen each sandbox was last on and lands there on a switch, since a route naming something
// in the outgoing sandbox means nothing in the incoming one. Kept per window. Registered at module scope, like
// sandboxScope, since the active sandbox can change while the shell is unmounted. A screen is kept as its address
// inside the sandbox (`/s/<sandbox>/…`), whichever frame it was seen in, since it is the sandbox's screen either way.

const screenKey = (sandboxId: string): string => `intentic.sandboxScreen.${sandboxId}`;

// A stored screen is a path or nothing; whether it is still a screen of that sandbox is asked where it is read
// (firstScreens.ts `insideScreen`), which also reads one an older build kept in the form addresses had before frames.
const parseScreen = (raw: string): string | undefined => (raw.startsWith(`/`) ? raw : undefined);

const { activeSandboxId } = useSandbox();
// Read on first use rather than on import: the router imports this module, and the tier reads a sandbox query.
let tier: ReturnType<typeof useTier> | undefined;
const tierNow = (): LandingTier => {
    tier ??= useTier();
    return { isGuest: tier.isGuest.value, homeOnly: tier.homeOnly.value };
};

// The one a PC with Intentic OS came with opens on its apps the first time: what that PC's person has it for, before any
// agent has done anything on its board.
const firstOfOwn = (sandboxId: string, { isGuest }: LandingTier): string | undefined =>
    isOwnSandbox(sandboxId) && !isGuest ? toInside(sandboxId, page.extension(RUN_VIEW_ID)) : undefined;

/**
 * Where opening a sandbox goes, from Home or a link naming it: the screen it was last left on in this window, else its
 * first screen, as an address inside it. Read after the sandbox is selected, since the landing depends on the person's
 * standing in it.
 */
export const sandboxEntryPath = (sandboxId: string): string => {
    const standing = tierNow();
    return sandboxEntry(sandboxId, readWindowState(screenKey(sandboxId), parseScreen) ?? firstOfOwn(sandboxId, standing), standing);
};

/**
 * Where a sandbox opens in Home's frame, on the section chosen there (lib/routes/homeSection.ts): the screen it was last
 * left on in this window when that is the section's own (a file open in its Workspace), else the section itself.
 */
const sectionEntryPath = (sandboxId: string, section: Pick<HomeSection, `page`>): string => toHome(sandboxId, sectionScreen(sandboxId, section));

// The page of a section a sandbox opens on: the screen it was last left on in this window when that is the section's
// own, else the section itself.
const sectionScreen = (sandboxId: string, section: Pick<HomeSection, `page`>) => {
    const stored = readWindowState(screenKey(sandboxId), parseScreen);
    const last = stored === undefined ? undefined : insideScreen(sandboxId, stored);
    const link = last === undefined ? undefined : linkOf(last);
    return link !== undefined && showsSection(section, link) ? link : sectionLink(section);
};

/** Where a sandbox opens in Home's frame: the section chosen there of it, else its home conversation. */
export const homeEntryPath = (sandboxId: string): string => {
    const section = tierNow().homeOnly ? undefined : homeSection.value;
    return section === undefined ? toHome(sandboxId) : sectionEntryPath(sandboxId, section);
};

// What these read of the route on screen: its frame, its sandbox, and the address the page is named by.
type ScreenRoute = Pick<RouteLocationNormalized, `meta` | `params` | `fullPath`>;

// The page a route in Home's frame shows, as a link: none for Home's own page, and none with the rail folded.
const unrolledPage = (route: ScreenRoute) => (frameOf(route) === `home` && pageOf(route) !== undefined ? linkOf(route.fullPath) : undefined);

/**
 * Where a press on a sandbox's tile goes while the rail is unrolled: the view on screen, of that sandbox. The section the
 * page belongs to (lib/routes/homeSection.ts `sectionOfPage`), on the screen that sandbox was last left on when that is
 * the section's own, so a look along the rail compares the same thing in each. Around no page of a sandbox (Home's own
 * chat, the account's pages), where Home opens that sandbox.
 */
export const sameViewPath = (sandboxId: string, route: ScreenRoute): string => {
    const link = unrolledPage(route);
    const section = link === undefined || tierNow().homeOnly ? undefined : sectionOfPage(link);
    return section === undefined ? homeEntryPath(sandboxId) : sectionEntryPath(sandboxId, { page: section });
};

/**
 * The view on screen, of another sandbox, in the frame on screen: the section the page belongs to, on the screen that
 * sandbox was last left on when that is the section's own (`sectionScreen`), so the board of one opens the board of the
 * other and an agent opened on one's board opens the other's board, never that agent. Nothing around no page of a
 * sandbox (Home's own page, the desktop, an account page), where the caller opens the sandbox its own way. Intentic OS's
 * press on another sandbox lands here (router/shellGates.ts `openNamedSandbox`, 2026-12-07).
 */
export const sameViewIn = (sandboxId: string, route: ScreenRoute): string | undefined => {
    const frame = frameOf(route);
    const link = frame === undefined || pageOf(route) === undefined ? undefined : linkOf(route.fullPath);
    const section = link === undefined || tierNow().homeOnly ? undefined : sectionOfPage(link);
    if (section === undefined) {
        return undefined;
    }
    const shown = sectionScreen(sandboxId, { page: section });
    return frame === `home` ? toHome(sandboxId, shown) : toInside(sandboxId, shown);
};

/**
 * Where Alt+1…9 takes this page: the sandbox as it was last left, and in a tab of Intentic Browser the view on screen, of
 * that sandbox. There the keys are the browser's, which goes to the sandbox's own tab, and this is the palette's row.
 */
export const pickedPath = (sandboxId: string, route: ScreenRoute): string =>
    (inIntenticBrowser() ? sameViewIn(sandboxId, route) : undefined) ?? sandboxEntryPath(sandboxId);

/**
 * The address on screen with the rail unrolled: the same page of the same sandbox in Home's frame, so "All sandboxes"
 * changes the rail and nothing else. One of the account's pages keeps its own address there; with no page to keep (no
 * sandbox open, a page outside the shell), Home as it opens.
 */
export const unrolledPath = (route: ScreenRoute): string => {
    if (frameOf(route) === `home`) {
        return route.fullPath;
    }
    const link = frameOf(route) === `inside` ? linkOf(route.fullPath) : undefined;
    const sandboxId = routeSandbox(route) ?? activeSandboxId.value;
    if (link === undefined) {
        return sandboxId === undefined ? toHome() : homeEntryPath(sandboxId);
    }
    if (!isSandboxPage(link.page)) {
        return toHome(undefined, link);
    }
    return sandboxId === undefined ? toHome() : toHome(sandboxId, link);
};

/**
 * The address on screen with the rail folded onto a sandbox (the one on screen unless another is named): the same page,
 * inside it. Another sandbox than the one on screen is folded onto the same view of it (`sameViewPath`); Home's own
 * page is no page of a sandbox, so from there the sandbox opens where it was last left. Nothing with no sandbox to fold
 * onto.
 */
export const foldedPath = (route: ScreenRoute, sandboxId: string | undefined = routeSandbox(route) ?? activeSandboxId.value): string | undefined => {
    if (sandboxId === undefined) {
        return undefined;
    }
    if (frameOf(route) !== `home`) {
        return route.fullPath;
    }
    const named = routeSandbox(route);
    const shown = named === undefined || named === sandboxId ? unrolledPage(route) : linkOf(sameViewPath(sandboxId, route));
    return shown === undefined ? sandboxEntryPath(sandboxId) : toInside(sandboxId, shown);
};

/**
 * Where a sandbox's assistant is, with the rail as it stands: its home conversation beside its own rail. A guest of the
 * sandbox has none but the chat it was let into, or the home it is alone with.
 */
const assistantPath = (sandboxId: string): string => {
    const standing = tierNow();
    return standing.isGuest ? sandboxLanding(sandboxId, standing) : toInside(sandboxId, page.assistant());
};

/**
 * Where a press on the assistant's door goes (the sandbox's logo on its rail, `view.home`, its button on Intentic
 * Browser's bar): to the assistant of the sandbox on screen, and from it back to the screen that sandbox was last left on,
 * so one press looks in and the next returns. With the rail unrolled around another page it stays unrolled.
 */
export const assistantDoor = (route: ScreenRoute & Pick<RouteLocationNormalized, `name`>): string => {
    const sandboxId = routeSandbox(route) ?? activeSandboxId.value;
    if (sandboxId === undefined) {
        return toHome();
    }
    if (showsHomeChat(route)) {
        return sandboxEntryPath(sandboxId);
    }
    return frameOf(route) === `home` ? toHome(sandboxId) : assistantPath(sandboxId);
};

// Overrides "land on the last screen" for a switch with a known destination (opening an agent from another
// sandbox's card). Recorded rather than pushed after the switch: the landing watch replaces at flush:post and
// would cancel a concurrent push. Either form of address, read as that sandbox's.
export const landOnAfterSwitch = (sandboxId: string, path: string): void => {
    const screen = insideScreen(sandboxId, path);
    if (screen !== undefined) {
        writeWindowState(screenKey(sandboxId), screen);
    }
};

// A navigation under way whose address names its sandbox selects that sandbox itself (router/shellGates.ts), and the
// selection must not be answered by the landing below as a switch asked for elsewhere: the route already is the answer.
// the one navigation in flight that chose its sandbox, until it lands or fails
let routeChoosing = false;

/** Says a navigation under way is choosing the sandbox its address names; it lands or fails before the next. */
export const routeChoosesSandbox = (): void => {
    routeChoosing = true;
};

// The screen a route shows, as its address inside its sandbox: a page of the sandbox's own, in either frame. Not the
// phone's Menu (firstScreens.ts `isScreen`), which a sandbox is left from: passing through it keeps the screen before.
const screenOf = (to: RouteLocationNormalized, sandboxId: string): string | undefined => {
    const shown = pageOf(to);
    if (frameOf(to) === `inside`) {
        return shown === undefined || !isScreen(shown) ? undefined : to.fullPath;
    }
    const link = shown === undefined || !isScreen(shown) ? undefined : linkOf(to.fullPath);
    return link === undefined ? undefined : toInside(sandboxId, link);
};

// The same frame's entry for the sandbox switched to: inside it, its last screen; in Home's frame, what a press on its
// tile opens there (`sameViewPath`). An account's page, or a sandbox's settings seen from Home, stays in view, now of the sandbox
// switched to, since whoever switched named nowhere else.
const entryAfterSwitch = (route: RouteLocationNormalized, sandboxId: string): string | undefined => {
    const shown = pageOf(route);
    const frame = frameOf(route);
    if (shown !== undefined && (!isSandboxPage(shown) || (frame === `home` && shown === `sandboxSettings`))) {
        const link = linkOf(route.fullPath);
        return link === undefined ? undefined : frame === `home` ? toHome(sandboxId, link) : toInside(sandboxId, link);
    }
    return frame === `home` ? sameViewPath(sandboxId, route) : sandboxEntryPath(sandboxId);
};

// Both wait for the router (workbench/navigation), which the route table installs after this module has run.
onNavigation((router) => {
    // Recorded on arrival under the sandbox the address names, so it's on file before the next switch reads it back;
    // a failed navigation is not recorded, or the next switch would land on a screen the user was denied.
    router.afterEach((to, _from, failure) => {
        if (!isNavigationFailure(failure, NavigationFailureType.cancelled)) {
            routeChoosing = false;
        }
        const sandboxId = routeSandbox(to);
        const screen = failure !== undefined || sandboxId === undefined ? undefined : screenOf(to, sandboxId);
        if (sandboxId !== undefined && screen !== undefined) {
            writeWindowState(screenKey(sandboxId), screen);
        }
    });
    router.onError(() => {
        routeChoosing = false;
    });

    // `replace`, not `push`, so a switch made without a navigation (the phone's menu, a removal, a card opening an agent
    // of another sandbox) doesn't bury Back under a stack of visits. Only where the address names another sandbox: a
    // switch the route made itself, or one on a page that names none, needs nothing. A sandbox never shown lands on its
    // own first screen. `flush: post` so useWorkspaceRoute's own pre-flush navigation wins the tie instead.
    watch(
        activeSandboxId,
        (sandboxId) => {
            const route = router.currentRoute.value;
            const named = routeSandbox(route);
            if (sandboxId === undefined || routeChoosing || named === undefined || named === sandboxId || frameOf(route) === undefined) {
                return;
            }
            const entry = entryAfterSwitch(route, sandboxId);
            if (entry !== undefined) {
                void router.replace(entry);
            }
        },
        { flush: `post` },
    );

    // The address on screen names its sandbox as the list writes it now (lib/routes/links.ts `segmentOf`): a sandbox
    // renamed while it is shown, or an address the list was not in yet to read, is written again in place.
    watch(
        () => {
            const route = router.currentRoute.value;
            const written = routeSegment(route);
            const sandboxId = routeSandbox(route);
            const current = sandboxId === undefined ? undefined : segmentOf(sandboxId);
            return written === undefined || current === written ? undefined : current;
        },
        (current) => {
            const route = router.currentRoute.value;
            if (current !== undefined && route.name !== undefined && route.name !== null) {
                void router.replace({ name: route.name, params: { ...route.params, sandbox: current }, query: route.query, hash: route.hash });
            }
        },
    );
});
