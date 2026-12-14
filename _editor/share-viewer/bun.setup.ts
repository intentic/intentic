import { join } from "node:path";
import { plugin } from "bun";
import { repoRoot } from "@intentic/constants/node";

// Preloaded after the app's own setup (bunfig.toml lists ../web/bun.setup.ts before this): the page compiles the app's
// components and share-view's conversation by source (vite.config.ts), so a test resolves them the same way.

const fromRoot = (path: string): string => join(repoRoot(import.meta.url), path);

// The aliases vite.config.ts states ahead of the workspace ones.
const aliases: readonly (readonly [string, string])[] = [
    [`@intentic/share-view/mount`, fromRoot(`_editor/share-view/src/mount.ts`)],
    [`@intentic/api-contract/ingress/share-schemas`, fromRoot(`_shared/api-contract/src/ingress/share-schemas.ts`)],
    [`@intentic/web`, fromRoot(`_editor/web/src`)],
    [`@intentic/ui/src`, fromRoot(`_editor/ui/src`)],
];

plugin({
    name: `share-viewer-test-resolution`,
    setup(build) {
        build.onResolve({ filter: /^@intentic\/(web|ui\/src|share-view\/mount|api-contract\/ingress\/share-schemas)(\/|$)/ }, ({ path }) => {
            const hit = aliases.find(([key]) => path === key || path.startsWith(`${key}/`));
            return hit === undefined ? undefined : { path: hit[1] + path.slice(hit[0].length) };
        });
    },
});
