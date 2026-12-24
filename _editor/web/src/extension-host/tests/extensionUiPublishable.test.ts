import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";

// The kit is published, a different set of obligations from every other package in `_editor`. An outside author
// installs `@intentic/extension-ui` to compile a screen against, getting declarations plus a bridge to the host's
// components, deliberately no source, since the components live in the unpublished `@intentic/ui`.
//
// That arrangement's failure mode is silent: the package keeps working here, where `@intentic/ui` is a directory away,
// and breaks only for whoever installs it. `_tools/checks/publish-set.mjs` catches the version of that which would 403
// the release; these are the ones it cannot see.
//
// It lives in the web app for the same reason extensionUiNames.test.ts does: the kit is a `.vue` graph with no test
// runner of its own.

const manifestPath = join(repoRoot(import.meta.url), `_shared/extension-ui/package.json`);
const manifest = JSON.parse(readFileSync(manifestPath, `utf8`)) as {
    dependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    exports: Record<string, unknown>;
    bin?: Record<string, string>;
    files: string[];
    scripts: Record<string, string>;
};

// A `workspace:` runtime dependency is the trap: it resolves here, packs as a version specifier npm cannot satisfy, and the
// failure lands on the installer rather than the release.
test(`declares no workspace package as a runtime dependency`, () => {
    const specs = Object.entries({ ...manifest.dependencies, ...manifest.peerDependencies });
    expect(specs.filter(([, spec]) => spec.startsWith(`workspace:`))).toEqual([]);
});

// The `@intentic/src` condition is exempt: it is the in-repo branch, whose whole job is to point at source.
test(`every published entry point is inside the packed files, which are built at pack time`, () => {
    const pathsIn = (value: unknown): string[] =>
        typeof value === `string`
            ? [value]
            : Object.entries(value ?? {}).flatMap(([condition, nested]) => (condition === `@intentic/src` ? [] : pathsIn(nested)));
    const packed = (path: string): boolean => manifest.files.some((entry) => path.replace(/^\.\//u, ``).startsWith(entry));
    expect([...pathsIn(manifest.exports), ...pathsIn(manifest.bin)].filter((path) => !packed(path))).toEqual([]);
    // `dist/` is gitignored: a pack without a build would be a tarball whose `main` resolves to nothing.
    expect(manifest.scripts[`prepack`]).toEqual(expect.any(String));
    expect(manifest.scripts[`prepack`]).toBe(manifest.scripts[`build`]);
});
