import type { ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";
import { t } from "@intentic/ui/i18n";

// The sandbox routes an extension declared, each with what the per-route call ledger saw it do. The method is split off
// so a reader's eye lands on the path, which is the part that says what it touches.

export interface ExtensionRoute {
    /** As declared: `GET /settings`. */
    readonly route: string;
    /** `GET`, `POST`…, or empty for a route declared without one. */
    readonly method: string;
    readonly path: string;
    readonly calls: number;
    /** Observed and never called. Not observed at all is not this: then every route reads as declared. */
    readonly unused: boolean;
}

export const routesOf = (extension: ExtensionSummary): ExtensionRoute[] =>
    (extension.manifest.permissions?.sandbox ?? []).map((route) => {
        const calls = extension.usage?.[route]?.calls ?? 0;
        const space = route.indexOf(` `);
        return {
            route,
            method: space === -1 ? `` : route.slice(0, space),
            path: space === -1 ? route : route.slice(space + 1),
            calls,
            unused: extension.usage !== undefined && calls === 0,
        };
    });

// A read only looks; anything else may change what it touches, and a route with no method may do either.
const READS = new Set([`GET`, `HEAD`]);
export const readsOnly = (method: string): boolean => READS.has(method);

/** What a route may do, in the word that leads its line wherever the page lists one: asked for, given up or approved. */
export const routeVerb = (method: string): string => {
    if (method === ``) {
        return t(`sandbox.extensionRow.routeAny`);
    }
    return readsOnly(method) ? t(`sandbox.extensionRow.routeReads`) : t(`sandbox.extensionRow.routeChanges`);
};

/** The method worth naming beside that word: which change it is. A read's says nothing the word didn't. */
export const changeMethod = (method: string): string | undefined => (method === `` || readsOnly(method) ? undefined : method);
