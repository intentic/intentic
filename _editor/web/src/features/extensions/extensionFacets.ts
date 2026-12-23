import type { ExtensionManifest } from "@intentic/extension-manifest";
import { t } from "@intentic/ui/i18n";
import { z } from "zod";

// Manifest `contributes` entries in the reader's words, not raw schema keys: a facet names where a contribution shows
// up (e.g. `rail tile`) and carries the real names for the page's breakdown. `DESCRIBERS` holds every kind known; anything
// else still emits a plain `kind (n)` facet, for the page alone: a schema key is never a tile's line.

type Contributes = NonNullable<ExtensionManifest["contributes"]>;

export interface ExtensionFacet {
    /** The `contributes` key it came from, the row's stable v-for key, and what a filter matches on. */
    readonly kind: string;
    /** The one-line strip's noun, counted: "2 rail tiles", "offers 9 connections", "agent CLI". */
    readonly label: string;
    /** The real names behind the noun, for the expanded breakdown, view labels, providers, file extensions. */
    readonly names: readonly string[];
    /** Whether a tile with no description of its own may say it; false for wiring with no place of its own (watched files). */
    readonly surface: boolean;
    /** Where on screen, when a kind lands in more than one place: a view's surface (`rail`, `sandbox`, `directory`). */
    readonly place?: string;
}

// An unknown contribution kind is named by its schema key, so it is counted the same way in every language.
const counted = (count: number, noun: string): string => (count === 1 ? noun : `${count} ${noun}`);

// Sidebar families a view can claim, named for where the user finds it, not the enum. Functions, so the words are
// built in the language active when the row renders.
const VIEW_SURFACES = {
    rail: (count: number): string => t(`extensions.extensionFacets.railTiles`, { count }, count),
    sandbox: (count: number): string => t(`extensions.extensionFacets.sandboxTabs`, { count }, count),
    directory: (count: number): string => t(`extensions.extensionFacets.workspacePanels`, { count }, count),
} as const;

// (2026-12-21) Programs with a window it offers in the Apps view's Get apps, named by what the catalog calls them. Read by
// key rather than through `DESCRIBERS`, since a manifest package from before the `appSources` point does not type it; first,
// since the Apps view is where a reader looks for what it brought.
const APP_SOURCES = `appSources`;
const AppSourcePoint = z.object({ label: z.string().optional() });
const appSourceFacets = (contributes: Contributes): ExtensionFacet[] => {
    const declared = AppSourcePoint.safeParse(Object.entries(contributes).find(([kind]) => kind === APP_SOURCES)?.[1]);
    if (!declared.success) {
        return [];
    }
    const names = declared.data.label === undefined ? [] : [declared.data.label];
    return [{ kind: APP_SOURCES, label: t(`extensions.extensionFacets.appSource`), names, surface: true }];
};

// One facet of a kind, which is what every kind but `views` yields.
const one = (kind: string, label: string, names: readonly string[], surface = true): ExtensionFacet[] => [{ kind, label, names, surface }];

type Describers = { readonly [K in keyof Contributes]?: (value: NonNullable<Contributes[K]>) => ExtensionFacet[] };

// Every kind known, ordered by how visible the contribution is: what the reader can point at first, plumbing last.
const DESCRIBERS: Describers = {
    views: (views) =>
        Object.entries(VIEW_SURFACES).flatMap(([surface, label]) => {
            const matching = views.filter((view) => view.surface === surface);
            if (matching.length === 0) {
                return [];
            }
            return [{ kind: `views`, label: label(matching.length), names: matching.map((view) => view.label), surface: true, place: surface }];
        }),
    viewers: (viewers) =>
        one(
            `viewers`,
            t(`extensions.extensionFacets.fileViewers`, { count: viewers.length }, viewers.length),
            viewers.flatMap((viewer) => viewer.extensions.map((extension) => `.${extension}`)),
        ),
    // Named for the folder, not the tab: the reader notices an icon on directories in their file tree.
    documents: (documents) =>
        one(
            `documents`,
            t(`extensions.extensionFacets.folderDocuments`, { count: documents.length }, documents.length),
            documents.map((document) => document.label),
        ),
    sideViews: (views) =>
        one(
            `sideViews`,
            t(`extensions.extensionFacets.sideViews`, { count: views.length }, views.length),
            views.map((view) => view.label),
        ),
    commands: (commands) =>
        one(
            `commands`,
            t(`extensions.extensionFacets.commands`, { count: commands.length }, commands.length),
            commands.map((command) => command.title),
        ),
    capabilities: (cards) =>
        one(
            `capabilities`,
            t(`extensions.extensionFacets.capabilityCards`, { count: cards.length }, cards.length),
            cards.map((card) => card.catalog.name),
        ),
    automationTemplates: (templates) =>
        one(
            `automationTemplates`,
            t(`extensions.extensionFacets.automationTemplates`, { count: templates.length }, templates.length),
            templates.map((template) => template.title),
        ),
    // Provider rides the label; event types are the detail underneath, not part of the name.
    listener: (listener) =>
        one(
            `listener`,
            t(`extensions.extensionFacets.listener`, { provider: listener.provider }),
            listener.events.map((event) => event.type),
        ),
    processes: (processes) =>
        one(
            `processes`,
            t(`extensions.extensionFacets.backgroundServices`, { count: processes.length }, processes.length),
            processes.map((process) => process.name),
        ),
    agent: () => one(`agent`, t(`extensions.extensionFacets.agentPlugin`), [t(`extensions.extensionFacets.agentPluginNames`)]),
    // Notes agents look up, listed on Agent ▸ Instructions; named by their folder, which is what is in the file tree.
    notes: (notes) => one(`notes`, t(`extensions.extensionFacets.notes`), [`${notes.folder}/`]),
    bin: (bin) => one(`bin`, t(`extensions.extensionFacets.agentCli`), [t(`extensions.extensionFacets.binNames`, { dir: bin })]),
    tools: () => one(`tools`, t(`extensions.extensionFacets.agentTools`), []),
    environment: (environment) =>
        one(`environment`, t(`extensions.extensionFacets.imageLayer`), [
            t(`extensions.extensionFacets.environmentNames`, { fragment: environment.fragment }),
        ]),
    settings: (settings) =>
        one(
            `settings`,
            t(`extensions.extensionFacets.settings`, { count: settings.length }, settings.length),
            settings.map((setting) => setting.title),
        ),
    // The agents it starts by itself, by the names their jobs wear on the Models page.
    modelRoles: (jobs) =>
        one(
            `modelRoles`,
            t(`extensions.extensionFacets.agentJobs`, { count: jobs.length }, jobs.length),
            jobs.map((job) => job.label),
            false,
        ),
    watchKinds: (kinds) =>
        one(
            `watchKinds`,
            t(`extensions.extensionFacets.watchKinds`, { count: kinds.length }, kinds.length),
            kinds.map((kind) => kind.label),
        ),
    // Reached from outside the sandbox, so worth reading on its page, by path.
    publicRoutes: (routes) =>
        one(
            `publicRoutes`,
            t(`extensions.extensionFacets.publicRoutes`, { count: routes.length }, routes.length),
            routes.map((route) => route.path),
            false,
        ),
    // Not a place; explains why a view refreshes without polling. Worth stating once the row is open, not on it.
    files: (files) =>
        one(
            `files`,
            t(`extensions.extensionFacets.watchedFiles`),
            files.map((file) => file.path),
            false,
        ),
};

const describe = <K extends keyof Contributes>(kind: K, contributes: Contributes): ExtensionFacet[] => {
    const value = contributes[kind];
    if (value === undefined || (Array.isArray(value) && value.length === 0)) {
        return [];
    }
    return DESCRIBERS[kind]?.(value as NonNullable<Contributes[K]>) ?? [];
};

// Whatever the table doesn't know, counted under its schema key.
const untaught = (contributes: Contributes): ExtensionFacet[] =>
    Object.entries(contributes).flatMap(([kind, value]) => {
        const count = Array.isArray(value) ? value.length : 1;
        if (Object.hasOwn(DESCRIBERS, kind) || kind === APP_SOURCES || value === undefined || count === 0) {
            return [];
        }
        return [{ kind, label: counted(count, kind), names: [], surface: false }];
    });

export const facetsOf = (manifest: ExtensionManifest): ExtensionFacet[] => {
    const contributes: Contributes = manifest.contributes ?? {};
    const known = (Object.keys(DESCRIBERS) as (keyof Contributes)[]).flatMap((kind) => describe(kind, contributes));
    return [...appSourceFacets(contributes), ...known, ...untaught(contributes)];
};

// Every string a reader might filter by for this extension: its id, what it is called and does (`said`), where it shows
// up, and the real names inside those places.
export const searchTextOf = (manifest: ExtensionManifest, facets: readonly ExtensionFacet[], said: readonly (string | undefined)[] = []): string =>
    [
        `${manifest.publisher}.${manifest.name}`,
        ...said.filter((words) => words !== undefined),
        ...facets.flatMap((facet) => [facet.label, ...facet.names]),
    ]
        .join(` `)
        .toLowerCase();
