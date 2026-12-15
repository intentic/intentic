import type { Router } from "vue-router";
import { builtinModules } from "../extension-host/builtins";
import { coreViews } from "../core-views/coreViews";
import { settingsSections } from "../features/settings/settingsNav";
import { sandboxBuiltInSlugs } from "../models/sandbox/sandboxNav";

/**
 * The words a param may keep in analytics: for a param's name, whether this value is one of the product's own. A param
 * holds a file path, a conversation or a sandbox, so the default is the pattern; only a value from a closed set Intentic
 * itself wrote (a first-party view's id, a built-in settings section) is reported as it is, since it can carry nothing
 * of a workspace. The app's own are `productRouteWords` below.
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

const viewIds = (): ReadonlySet<string> =>
    new Set([
        ...coreViews().map((view) => view.id),
        ...[...builtinModules.values()].flatMap((module) => (module.manifest.contributes?.views ?? []).map((view) => view.id)),
        ...LISTED_FIRST_PARTY_VIEWS,
    ]);

// Every section and part of the sandbox's settings and the account's, whatever this reader is shown of them.
const settingsTabs = (): ReadonlySet<string> =>
    new Set([
        ...sandboxBuiltInSlugs(),
        ...settingsSections(true, false, false, false).flatMap((section) => [section.slug, ...(section.within ?? []).map((part) => part.slug)]),
    ]);

// Built on first use rather than at import: the core views and the settings rows read the message catalog for their
// labels, which is registered only once the app starts.
const lazily = (build: () => ReadonlySet<string>): ((value: string) => boolean) => {
    let words: ReadonlySet<string> | undefined;
    return (value) => (words ??= build()).has(value);
};

/** The param values analytics may report as they are: `:ext` a first-party view, `:tab` a built-in settings section. */
export const productRouteWords = (): RouteWords => ({ ext: lazily(viewIds), tab: lazily(settingsTabs) });
