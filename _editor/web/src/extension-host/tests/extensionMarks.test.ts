import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import { ExtensionManifestSchema } from "@intentic/extension-manifest";
import { artSrc } from "@intentic/ui/brand-mark";
import { isIconName } from "@intentic/ui/icons";

// Every first-party extension's mark names a glyph that exists. `icon` is an open string in the manifest, so a typo in
// one of ours is not a schema, compile, or runtime error; <BrandMark> falls through to initials, which looks
// deliberate.
//
// Read off disk rather than off builtins.ts: many of these extensions contribute no code to this bundle at all, so a
// test over the compiled-in modules would silently skip the third of the list with nowhere else to be checked.
//
// `logo` is not checked, since a simple-icons slug can only be confirmed by fetching it and a test that reaches a CDN
// fails on a train; a dead slug degrades on its own. `art` is checked, since its whole document is already here and
// costs nothing to verify.

const EXTENSIONS_DIR = join(repoRoot(import.meta.url), "_extensions");

const manifests = readdirSync(EXTENSIONS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => {
        const path = join(EXTENSIONS_DIR, entry.name, "intentic-extension.json");
        try {
            return [{ dir: entry.name, manifest: ExtensionManifestSchema.parse(JSON.parse(readFileSync(path, "utf8"))) }];
        } catch {
            // A directory here with no manifest is not an extension (docs and test-only packages); one whose manifest
            // doesn't parse is a failure the daemon's own suite owns.
            return [];
        }
    });

it(`every first-party extension declares a mark this build draws`, () => {
    // A glob that silently matches nothing asserts nothing.
    expect(manifests.length).toBeGreaterThan(15);
    const problems = manifests.flatMap(({ dir, manifest }) => {
        const { capabilities = [], commands = [], modelRoles = [], watchKinds = [], automationTemplates = [] } = manifest.contributes ?? {};
        const icons = [
            manifest.icon,
            ...capabilities.map((capability) => capability.catalog.icon),
            ...[...commands, ...modelRoles, ...watchKinds, ...automationTemplates].map((contribution) => contribution.icon),
        ];
        return [
            ...icons.filter((icon) => icon !== undefined && !isIconName(icon)).map((icon) => `${dir}: no icon is called ${icon}`),
            ...((manifest.art ?? manifest.logo ?? manifest.icon) === undefined ? [`${dir}: declares no art, logo or icon`] : []),
            ...(manifest.art !== undefined && artSrc(manifest.art) === undefined ? [`${dir}: its art is not a drawable SVG document`] : []),
        ];
    });
    expect(problems).toEqual([]);
});
