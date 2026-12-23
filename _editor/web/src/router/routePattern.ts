import type { Router } from "vue-router";
import type { ProductWords } from "../app/analyticsEvents/productWords";
import { builtinModules } from "../extension-host/builtins";
import { coreViews } from "../core-views/coreViews";
import { settingsSections } from "../features/settings/settingsNav";
import { sandboxBuiltInSlugs } from "../models/sandbox/sandboxNav";
import { BUILTIN_COMMANDS } from "../workbench/commands/builtinCommands";
import { railGroups } from "../workbench/views/registry";

/**
 * The words a param may keep in analytics: for a param's name, whether this value is one of the product's own. A param
 * holds a file path, a conversation or a sandbox, so the default is the pattern; only a value from a closed set Intentic
 * itself wrote (a first-party view's id, a built-in settings section) is reported as it is, since it can carry nothing
 * of a workspace. The app's own are `productRouteWords` below, from `productWords`.
 */
export type RouteWords = Readonly<Record<string, (value: string) => boolean>>;

const NO_WORDS: RouteWords = {};

/**
 * The route pattern a browser path matches, with the regex parts of each param dropped: `/workspace/src/a.ts` is
 * `/workspace/:path*` and `/agents/cnv_1` is `/agents/:id`. A param holds a file path, a conversation or a sandbox, so
 * analytics reports the pattern and never the value, unless `words` names the value as one of the product's own:
 * `/ext/approvals` stays `/ext/approvals/:key?` while `/ext/my-client-portal` is `/ext/:ext/:key?`. Undefined when the
 * router cannot match the path at all.
 *
 * `path` is what the browser shows, base included. The router's own base is cut off first, since `resolve` expects a
 * path inside the app.
 */
export const routePatternOf = (router: Pick<Router, "resolve" | "options">, path: string, words: RouteWords = NO_WORDS): string | undefined => {
    const { base } = router.options.history;
    const inApp = base !== `` && (path === base || path.startsWith(`${base}/`)) ? path.slice(base.length) || `/` : path;
    const resolved = router.resolve(inApp);
    const pattern = resolved.matched.at(-1)?.path.replace(/\([^)]*\)/g, ``);
    if (pattern === undefined) {
        return undefined;
    }
    let kept = pattern;
    for (const [name, value] of Object.entries(resolved.params)) {
        const known = words[name];
        // A repeated param (`:path*`) is an array: never one word.
        if (known !== undefined && !Array.isArray(value) && value !== `` && known(value)) {
            kept = kept.replace(new RegExp(`:${name}[?*+]?(?=/|$)`), value);
        }
    }
    return kept;
};

// WHICH PAGE OF THE PRODUCT, NOT JUST WHICH KIND (2026-12-15). From 2026-09-29 every address in analytics became its route
// pattern, so every extension's page was one `/ext/:ext/:key?` and every settings section one `/settings/:tab?`: whether
// anyone opens Approvals, Pipelines or the Guardrails section could no longer be read at all. These are the values a
// param keeps (`routePatternOf` above): closed sets the product itself wrote, so none can carry a workspace's words. A view an
// owner wrote or installed, a repository-scoped view's `:key`, a connection's entry and a browser's tab stay patterns.

// The views of first-party extensions that ship from their own repositories, by view id (each one's
// intentic-extension.json, `contributes.views`), since their manifests are not in this bundle. Read off /work/extensions
// on 2026-12-15; `example` is a template and saldeo a single customer's, so neither is the product's.
const LISTED_FIRST_PARTY_VIEWS = [
    `acceptance`,
    `apps`,
    `dependencies`,
    `deployments`,
    `documentation`,
    `documentation-repo`,
    `issues`,
    `knowledge`,
    `logs`,
    `maintenance`,
    `maintenance-repo`,
    `needs`,
    `network`,
    `network-settings`,
] as const;

// Of those views, the ones that open as a section of the sandbox's settings (`surface: "sandbox"`): their address is
// `/settings/<id>`, so without them every visit to one was counted as `/settings/:tab?`, no page in particular. Read off
// /work/extensions on 2026-12-23, `knowledge` for the versions of that extension that still draw a page of its own there
// (its notes are listed on Agent ▸ Instructions since).
const LISTED_FIRST_PARTY_SECTIONS: readonly (typeof LISTED_FIRST_PARTY_VIEWS)[number][] = [`knowledge`, `logs`, `needs`];

// The commands the editor's own shell registers with a fixed id beside the declared built-ins (BUILTIN_COMMANDS): the
// destinations of shell/commands/useNavigationCommands.ts and the one project command of useProjectCommands.ts that names
// no project. useNavigationCommands.test.ts holds every destination the shell registers to a product word.
const SHELL_COMMANDS = [
    `view.agents`,
    `view.workspace`,
    `view.preview`,
    `view.browsers`,
    `view.capabilities`,
    `view.devices`,
    `view.deletedSandboxes`,
    `view.desktop`,
    `sandbox.add`,
    `project.showAll`,
] as const;

// The commands first-party extensions that ship from their own repositories declare (`contributes.commands`), keyed by
// extension id, read off /work/extensions on 2026-12-15 like the views above.
const LISTED_FIRST_PARTY_COMMANDS: Readonly<Record<string, readonly string[]>> = {
    "intentic.documentation": [`documentation.generate`],
    "intentic.visitor-chat": [`visitor-chat.install`],
};

// Every view the product ships, and every tile of the rail's own table (its core sections among them: Agents, the
// Workspace, Messages, Devices).
const placeIds = (): ReadonlySet<string> =>
    new Set([
        ...coreViews().map((view) => view.id),
        ...[...builtinModules.values()].flatMap((module) => (module.manifest.contributes?.views ?? []).map((view) => view.id)),
        ...LISTED_FIRST_PARTY_VIEWS,
        ...railGroups().flatMap((group) => group.items.map((item) => item.id)),
    ]);

// Every section and part of the sandbox's settings and the account's, whatever this reader is shown of them.
const settingsTabs = (): ReadonlySet<string> =>
    new Set([
        ...sandboxBuiltInSlugs(),
        ...LISTED_FIRST_PARTY_SECTIONS,
        ...settingsSections(true, false, false, false).flatMap((section) => [section.slug, ...(section.within ?? []).map((part) => part.slug)]),
    ]);

// Each owner's declared commands, `builtin` the editor's own.
const commandIds = (): ReadonlyMap<string, ReadonlySet<string>> =>
    new Map([
        [`builtin`, new Set<string>([...Object.keys(BUILTIN_COMMANDS), ...SHELL_COMMANDS])],
        ...[...builtinModules].map(([id, module]): [string, ReadonlySet<string>] => [id, new Set((module.manifest.contributes?.commands ?? []).map((entry) => entry.command))]),
        ...Object.entries(LISTED_FIRST_PARTY_COMMANDS).map(([id, list]): [string, ReadonlySet<string>] => [id, new Set(list)]),
    ]);

// Built on first use rather than at import: the core views and the settings rows read the message catalog for their
// labels, which is registered only once the app starts.
const once = <T>(build: () => T): (() => T) => {
    let built: T | undefined;
    return () => (built ??= build());
};

/**
 * The product's own names (app/analyticsEvents/productWords.ts), from the tables that define them: the views and the
 * rail's tiles, the settings and hub sections, and each owner's declared commands. main.ts hands them to analytics.
 */
export const productWords = (): ProductWords => {
    const places = once(placeIds);
    const sections = once(settingsTabs);
    const declared = once(commandIds);
    return {
        place: (id) => places().has(id),
        section: (slug) => sections().has(slug),
        command: (owner, command) => declared().get(owner)?.has(command) === true,
    };
};

/** The param values analytics may report as they are: `:ext` a place the product names, `:tab` a built-in settings section. */
export const productRouteWords = (words: ProductWords = productWords()): RouteWords => ({ ext: words.place, tab: words.section });
