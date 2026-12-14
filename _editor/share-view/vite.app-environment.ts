import type { Plugin } from "vite";

// The app's chat components are compiled into a shared page, and a few of them reach, through file references and the
// query cache, the app's diagnostics and analytics modules, which read the app's runtime config
// (web/src/app/environments/environment.ts) as they load. That config is a script the app's own index.html loads
// first; a shared page has none, so the read threw before anything rendered. Here the page gets a blank config
// instead: no API of the app's, no sign-in, analytics off. Both share pages build with it (this package's and
// share-viewer's), so neither depends on what the app's chat code happens to import today.

const ENVIRONMENT = /[\\/]_editor[\\/]web[\\/]src[\\/]app[\\/]environments[\\/]environment\.ts$/u;
const BLANK = `\0share-page-environment`;

export const sharePageEnvironment = (): Plugin => ({
    name: `share-page-environment`,
    enforce: `pre`,
    async resolveId(source, importer, options) {
        if (!source.includes(`environment`)) {
            return null;
        }
        const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
        return resolved !== null && ENVIRONMENT.test(resolved.id) ? BLANK : null;
    },
    load(id) {
        return id === BLANK
            ? `export const environment = { production: true, api: { url: "" }, auth: { googleClientId: "" }, analytics: { posthogKey: "", posthogHost: "" }, afterSignOut: "/" };`
            : null;
    },
});
