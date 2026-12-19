import type { Activation, CapabilityFacts, Disposable, RepoFacts, ViewBadge, ViewRegistration } from "@intentic/extension-api";
import { computed, shallowRef } from "vue";
import { type Audience, useAudience } from "../../app/useAudience";
import { useTier } from "../../client/sandbox/useTier";
import { guestFenceOf } from "../../lib/routes/guestPaths";
import { here, page } from "../../lib/routes/links";
import { badgeSpeaks } from "./viewBadge";
import { t } from "@intentic/ui/i18n";

// Runtime extension registry: the core views are handed in at startup, third-party bundles join via api.views.register.
// Module-level singleton ref, so every host (rail, mobile menu, ExtensionHost, DirectoryOperator) recomputes
// off the same list.

export interface RegisteredView {
    // "builtin" or the owning extension's id; error attribution and manifest-gating key off this.
    readonly owner: string;
    readonly registration: ViewRegistration;
}

// The core views are READ rather than seeded: their labels are words, and at import time — which is when a
// module-level seed would run — no message catalog is registered yet, so every label taken then would be a dotted
// key for the life of the tab. Extension registrations are the ref; the core list is recomputed beside it, which
// also means a language change reaches the rail.
// The app's own built-in views (core-views/coreViews.ts) sit above this registry, so the app hands their reader in at
// startup (main.ts) rather than the registry importing them.
// allow(module-state): the one reader main.ts provides, before anything reads the registry
const builtinViews = shallowRef<() => readonly ViewRegistration[]>(() => []);
export const provideBuiltinViews = (read: () => readonly ViewRegistration[]): void => {
    builtinViews.value = read;
};
// allow(module-state): registrations an extension or a surface made, retired by whoever registered them
const contributed = shallowRef<readonly RegisteredView[]>([]);
const views = computed<readonly RegisteredView[]>(() => [
    ...builtinViews.value().map((registration) => ({ owner: `builtin`, registration })),
    ...contributed.value,
]);

// Every live registration regardless of detection, read by the background loader to warm what each view
// wants. Not filtered by detection: that needs panels/capabilities, which are themselves being warmed.
export const registeredViews = (): readonly RegisteredView[] => views.value;

// Whether a view with this id is registered right now: what a core surface asks before linking to a view a LISTED
// extension contributes (its page is there only where it is installed and on). Reactive, read inside a computed.
export const viewRegistered = (id: string): boolean => views.value.some(({ registration }) => registration.id === id);

// A registration is identified by owner + view id, not object identity: re-registering the same id replaces
// it in place (a hot-reloaded or re-activated extension), so the rail never grows a duplicate icon.
export const registerView = (owner: string, registration: ViewRegistration): Disposable => {
    const entry: RegisteredView = { owner, registration };
    const index = contributed.value.findIndex((existing) => existing.owner === owner && existing.registration.id === registration.id);
    contributed.value = index === -1 ? [...contributed.value, entry] : contributed.value.with(index, entry);
    return {
        // Filtered by this entry, so a stale disposable from a superseded activation finds nothing to remove.
        dispose: (): void => {
            contributed.value = contributed.value.filter((existing) => existing !== entry);
        },
    };
};

// One resolved sidebar element: the view registration plus the activation it contributed, and who registered it
// (RegisteredView.owner), which the Sandbox hub's slots are kept by.
export interface ActiveExtension {
    readonly owner: string;
    readonly extension: ViewRegistration;
    readonly activation: Activation;
}

// Deep-link path to a sidebar element, in the frame and the sandbox the reader is in. `:key` is dropped when it only
// repeats the view id (a singleton view); ExtensionHost resolves the missing segment back.
export const extensionPath = (extension: ViewRegistration, activation: Activation): string =>
    here(page.extension(extension.id, activation.key === extension.id ? undefined : activation.key));

// Rail order and which tiles show, declared here so the desktop rail and mobile menu agree. `always` tiles
// are constant destinations (chat, agents, workspace, preview); everything else is `signal`, on the rail only
// while it badges. Bands are declared, not derived, covering core shell tiles alongside extensions in one table.
// Whether a tile holds its place unconditionally or only while it has something to say (see onRail).
export type RailPolicy = "always" | "signal";

export interface RailItem {
    readonly id: string;
    readonly policy: RailPolicy;
}

export interface RailGroup {
    readonly id: string;
    // Used as the mobile menu's section heading; the desktop rail is 44px wide and separates with a hairline.
    readonly label: string;
    readonly items: readonly RailItem[];
}

const always = (id: string): RailItem => ({ id, policy: `always` });
const signal = (id: string): RailItem => ({ id, policy: `signal` });

const WORKSPACE_VIEW_ID = `workspace`;
// The contacts and the conversation with each, tiled by the shell itself (sectionTiles.ts), a page of its own (/messages).
export const MESSAGES_VIEW_ID = `messages`;
// Apps: every app the repositories declare, what runs where and what can be started where, the sandbox and each of the
// owner's computers as lanes, a built-in view (core-views/coreViews.ts). Its id is the Run view's, which it was until
// 2026-12-19, so a pinned tile and a link made before keep opening it.
export const RUN_VIEW_ID = `run`;
// (2026-12-19) The problems found in the work, every source's in one list (features/inbox/): what the owner's users hit,
// the forges' issues and pull requests, CI, PostHog, other sandboxes' reports. A built-in view; each source's own view
// leaves the rail for it and opens from its rows.
export const INBOX_VIEW_ID = `inbox`;
// (2026-12-19) Everything waiting on a person's answer, from every conversation and every place that asks, in one list
// (features/asks/). A built-in view; the Approvals view it replaced on the rail is a source's board now, opened from it.
export const ASKS_VIEW_ID = `asks`;
// The sandbox's own desktop, watched and taken over by the owner. Not a band's tile: a live surface, drawn by the shell
// behind the Browsers tool at the rail's foot (shell/rail/tools/), counted on it while there is a window to watch.
export const DESKTOP_VIEW_ID = `desktop`;

// Every tile here badges when it needs the owner, and lights while a run of its own is in flight; being
// on the rail by lighting up costs them nothing. acceptance, deployments, maintenance and documentation (below) are LISTED
// first-party extensions, installed from the registry: their tiles are declared here so an install lands them in the
// band a product decision put them in, not at the end of the column like an unlisted stranger. Deployments sits directly
// above Maintenance, so the judge band reads down the road a change travels once CI has spoken.
const judge = (): RailGroup => ({
    id: `judge`,
    label: t(`views.registry.judge`),
    // Asks leads the band: nothing in it moves until a person answers. It lists what agents wait on too, which the Agents
    // tile counts; its own count is only what no other tile counts (features/asks/asksList.ts). It took the Approvals
    // tile's place on 2026-12-19; the Needs you tile led here from 2026-10-04 to 2026-10-12, with a count of its own.
    items: [signal(ASKS_VIEW_ID), signal(`acceptance`), signal(`deployments`), signal(`maintenance`)],
});
// Authored once, then left alone. Automations never badges: a held wake is a card on the board, counted on Agents.
// Workflows is a LISTED first-party extension like the judge band's (installed from the registry), declared here so an
// install lands its tile beside Automations.
const setup = (): RailGroup => ({ id: `setup`, label: t(`views.words.setUp`), items: [signal(`workflows`), signal(`automations`)] });
// Consulted deliberately, not summoned; Documentation badges rarely and meaningfully.
const know = (): RailGroup => ({ id: `know`, label: t(`views.registry.know`), items: [signal(`documentation`)] });

// The Work band. Apps follows the Workspace, a signal tile since 2026-11-24 (always there before; called Run until
// 2026-12-19): with nothing running it said nothing, so it waits behind More and comes onto the rail by itself while an
// app runs (its count), starts (its turning mark) or stopped with an error (its count in danger, held until it is run
// again: runLanes.ts), which is when it is worth a look. Starting one is asked where the files are, by the ▷ on a
// repository's row in the Workspace tree and an app preview's Run on computer; a reader who opens it all day pins it. A
// workspace of documents alone detects no Apps tile at all (core-views/coreViews.ts). Messages stands after the Workspace: the contacts and a conversation with each, a
// messenger rather than a settings page. A signal tile like Run (2026-11-30, the owner's call: always there for a few hours
// before): a reader who messages all day pins it, and it comes onto the rail by itself while something waits on the reader
// there (an unread message, a contact request, a contact's task waiting for an Allow), which is its badge.
// Devices closed the band until 2026-12-19: the machines this sandbox reaches are a filter of the Connections page now,
// whose door at the rail's foot wears what the tile did (a machine being worked on, a port held). Browsers (the agents' windows),
// the sandbox's own Desktop and an app's open preview are not in any band: they are live surfaces, not places, so they
// are behind the one Browsers tool at the rail's foot beside the terminal (shell/rail/tools/), its dot saying while they
// are live.
// The Inbox stands where Pipelines did (2026-12-19): CI's failures are one of its sources now, beside the forges'
// issues and pull requests, PostHog's findings and the users' and other sandboxes' reports, each of which had a tile.
// The project scope (app/projectScope.ts) has no tile: it is chosen where the files are, from a repository's menu in the
// tree or the palette's Project commands, and said by the chips of the surfaces it narrows. A Projects tile at the head
// of this band read as a second place to start, when the place to start is the chat.
const work = (): RailGroup => ({
    id: `work`,
    label: t(`views.registry.work`),
    items: [always(`chat`), always(`agents`), always(WORKSPACE_VIEW_ID), signal(MESSAGES_VIEW_ID), signal(RUN_VIEW_ID), signal(INBOX_VIEW_ID)],
});

// One table per audience, the same for both today: a maker reads the same rail in plainer words (useVocabulary), with
// the file tree as home like a developer's. Kept keyed by audience so a band that ought to differ has a place to.
const railGroupsByAudience = (): Record<Audience, readonly RailGroup[]> => ({
    developer: [work(), judge(), setup(), know()],
    maker: [work(), judge(), setup(), know()],
});

export const railGroupsFor = (audience: Audience): readonly RailGroup[] => railGroupsByAudience()[audience];

// A guest's rail: the chat it drives and the board of its own conversations, whichever audience it answered. Every
// other tile opens on a read the daemon refuses a guest, and a tile that only ever shows a refusal is not a tile.
// A home-only guest's rail holds nothing: its one conversation is the master view's, which draws its own rail.
export const guestRailGroups = (homeOnly = false): readonly RailGroup[] =>
    homeOnly ? [] : [{ id: `work`, label: t(`views.registry.work`), items: [always(`chat`), always(`agents`)] }];

// Whether this reader can open a tile at all, asked of every list of sections the shell draws: the rail's tiles, its
// More menu, the phone's rail. A guest is fenced to a handful of paths (lib/routes/guestPaths.ts) and a tile
// outside them answers a press by bouncing to the chat, which reads as a broken tile rather than as a boundary —
// so the offer is withdrawn instead. Keyed on the destination, not the id, so a section added later is covered by the
// fence it will actually meet.
// A home-only guest stands only in the master view and the sessions its home started (guestPaths.ts homeOnlyAllowedPath).
export const sectionReachable = (to: string): boolean => {
    const { isGuest, homeOnly } = useTier();
    return !isGuest.value || guestFenceOf(homeOnly.value).allowed(to);
};

// The developer's table, which is also what every surface read before there were two.
export const railGroups = (): readonly RailGroup[] => railGroupsByAudience().developer;

// The table for whoever is looking; reactive when read inside a computed, like everything below that reads it.
const activeGroups = (): readonly RailGroup[] => {
    const { isGuest, homeOnly } = useTier();
    return isGuest.value ? guestRailGroups(homeOnly.value) : railGroupsFor(useAudience().audience.value);
};

// An unlisted id is `signal`, matching railRank's default: it appends and earns its place by badging.
export const railPolicy = (id: string): RailPolicy =>
    activeGroups()
        .flatMap((group) => group.items)
        .find((item) => item.id === id)?.policy ?? `signal`;

// Whether a tile is on the rail now, in one predicate. `pinned` overrules the table; `active` keeps the current section
// on the rail while you're in it. The More menu asks the negative with `active: false`, so a visited section shows in
// both (marked current in the menu) and the menu's rows don't shift with where you stand.
// A badge tiles a tile whatever it says, an errand or only that something is running there. The rail has always
// on the rail live work (an open browser, a subagent, a workflow run), so a running pipeline earning no tile would be
// arbitrary — and a tile that stays away until the run fails hides the half hour when watching it is the point.
export const onRail = (
    tile: { readonly id: string; readonly badge?: ViewBadge | undefined },
    context: { readonly pinned: boolean; readonly active: boolean },
): boolean => railPolicy(tile.id) === `always` || context.pinned || context.active || tile.badge !== undefined;

// On the rail only because you're standing on it (the `active` clause alone): the one tile gone the moment you
// leave. A label predicate for that case, not a tile one; derived from onRail so the two can't drift.
export const onRailOnlyByVisit = (
    tile: { readonly id: string; readonly badge?: ViewBadge | undefined },
    context: { readonly pinned: boolean; readonly active: boolean },
): boolean => context.active && !onRail(tile, { pinned: context.pinned, active: false });

const railOrder = (): readonly string[] => activeGroups().flatMap((group) => group.items.map((item) => item.id));

export const railRank = (id: string): number => {
    const order = railOrder();
    const at = order.indexOf(id);
    return at === -1 ? order.length : at;
};

// An unlisted id lands in the last group, matching railRank, so it can't sort under the wrong divider.
const railGroupOf = (id: string): RailGroup => {
    const groups = activeGroups();
    return groups.find((group) => group.items.some((item) => item.id === id)) ?? groups.at(-1)!;
};

// Cuts a rail-ordered run into its bands, dropping empty ones so nothing draws a separator over an
// unactivated band. Shared by the desktop rail and mobile menu so they can't disagree.
// Matched on the band's id, never on object identity: `activeGroups()` builds the table each time it is asked, since
// the labels in it are words that follow the reader's language, so two calls hand back equal groups that are not the
// same objects. An `===` here is how the rail silently emptied itself.
export const railBands = <T>(items: readonly T[], idOf: (item: T) => string): { readonly group: RailGroup; readonly items: readonly T[] }[] =>
    activeGroups()
        .map((group) => ({ group, items: items.filter((item) => railGroupOf(idOf(item)).id === group.id) }))
        .filter((band) => band.items.length > 0);

// detect() failures are contained: one broken extension contributes nothing this round, not a blanked sidebar.
const safeDetect = (entry: RegisteredView, repos: readonly RepoFacts[], capabilities: readonly CapabilityFacts[]): Activation[] => {
    try {
        return entry.registration.detect(repos, capabilities);
    } catch (error) {
        console.error(`extension ${entry.owner}/${entry.registration.id}: detect() failed`, error);
        return [];
    }
};

// Whether one registered view detects anything now: what the Inbox's tile asks of each source's own view, which it stands
// in for on the rail. Never the Inbox itself, so it cannot ask itself.
export const viewDetects = (owner: string, id: string, repos: readonly RepoFacts[], capabilities: readonly CapabilityFacts[]): boolean => {
    const entry = views.value.find((view) => view.owner === owner && view.registration.id === id);
    return entry !== undefined && safeDetect(entry, repos, capabilities).length > 0;
};

// Runs every detect() and composes the sidebar; fallback activations drop for repos a claiming view already
// serves. Neither `fallback` nor `auxiliary` claims; repo-less activations sit outside the rule.
export const detectActivations = (repos: readonly RepoFacts[], capabilities: readonly CapabilityFacts[]): ActiveExtension[] => {
    const detected = views.value.map((entry) => ({ owner: entry.owner, extension: entry.registration, activations: safeDetect(entry, repos, capabilities) }));
    const claimed = new Set(
        detected
            .filter(({ extension }) => extension.fallback !== true && extension.auxiliary !== true)
            .flatMap(({ activations }) => activations.flatMap((a) => (a.repo === undefined ? [] : [a.repo]))),
    );
    const resolved = detected.flatMap(({ owner, extension, activations }) =>
        (extension.fallback === true ? activations.filter((a) => a.repo === undefined || !claimed.has(a.repo)) : activations).map((activation) => ({
            owner,
            extension,
            activation,
        })),
    );
    // Ordered here, not per-surface, so the rail and menu can't disagree; unlisted ids share the last rank.
    return resolved.toSorted((left, right) => railRank(left.extension.id) - railRank(right.extension.id));
};

// An element's badge, contained like detect(): a throwing badge costs its own tile, not the whole rail.
// Normalizes to undefined when there's nothing to draw, so callers only test for presence. `badgeSpeaks`
// counts a running mark as something to draw: a view whose only news is "this is happening now" keeps its
// badge, and with it its tile.
export const activationBadge = ({ extension, activation }: Pick<ActiveExtension, "extension" | "activation">): ViewBadge | undefined => {
    if (extension.badge === undefined) {
        return undefined;
    }
    try {
        const badge = extension.badge(activation);
        return badge === undefined || !badgeSpeaks(badge) ? undefined : badge;
    } catch (error) {
        console.error(`extension view ${extension.id}: badge() failed`, error);
        return undefined;
    }
};
