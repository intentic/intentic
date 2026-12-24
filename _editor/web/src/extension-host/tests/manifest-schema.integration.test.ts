import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import {
    CONTRIBUTION_POINTS,
    ExtensionManifestSchema,
    MANIFEST_SCHEMA_URL,
    manifestJsonSchema,
    serializeManifestJsonSchema,
} from "@intentic/extension-manifest";

// Generated authoring schema for intentic-extension.json; zod silently strips unknown keys, so without this an editor
// can't catch a misspelt contribution point.
// Two copies are committed (the package, and the site's $schema URL) and checked here against a fresh generation, so
// neither drifts.
// Lives in the web app because the extension-contract conformance tests already run here (surface-guard.test.ts,
// permissions.conformance.test.ts).

const manifestPackage = join(repoRoot(import.meta.url), `_shared/extension-manifest`);

const committedCopies = {
    "the copy that ships inside the package": join(manifestPackage, `intentic-extension.schema.json`),
    "the copy the site serves at the $schema URL": join(repoRoot(import.meta.url), `_site/site/public/intentic-extension.schema.json`),
};

test.each(Object.entries(committedCopies))(`%s matches the contribution points`, (_label, path) => {
    expect(
        readFileSync(path, `utf8`),
        `the manifest's authoring schema moved — run \`pnpm --filter @intentic/extension-manifest schema\` and commit both copies with this change`,
    ).toEqual(serializeManifestJsonSchema(manifestJsonSchema()));
});

test(`every contribution point file is registered`, () => {
    // Adding a point needs a file under points/ plus a line in its index; an uncollected definition is invisible
    // everywhere (schema, generated doc, SDK surface).
    // Points are discovered from the directory, not listed here, so a new one is checked automatically.
    const pointsDir = join(manifestPackage, `src/points`);
    // A point's own tests sit beside it (watch-kinds.test.ts) and name manifests of their own, so they are not points.
    const files = readdirSync(pointsDir).filter((entry) => entry.endsWith(`.ts`) && !entry.endsWith(`.test.ts`) && entry !== `index.ts`);
    const declared = files.map((file) => /name:\s*"([^"]+)"/u.exec(readFileSync(resolve(pointsDir, file), `utf8`))?.[1]);
    expect(declared.filter((name) => name !== undefined).toSorted()).toEqual(CONTRIBUTION_POINTS.map((point) => point.name).toSorted());
});

// Finds every manifest in the repo (first-party extensions and the extension seed template) by walking, not hardcoded
// paths.
// Depth 4 covers the deepest path, _tools/extension-example/seed/.
const repoManifests = (dir = repoRoot(import.meta.url), depth = 4): string[] => {
    if (depth === 0) {
        return [];
    }
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        if (entry.name === `intentic-extension.json`) {
            return [join(dir, entry.name)];
        }
        if (!entry.isDirectory() || entry.name.startsWith(`.`) || entry.name === `node_modules` || entry.name === `dist`) {
            return [];
        }
        return repoManifests(join(dir, entry.name), depth - 1);
    });
};

// Discovered during module loading, outside the test's budget.
const manifests = repoManifests();

test(`every manifest in the repo points at the published schema, and has no key it drops`, () => {
    expect(manifests.length).toBeGreaterThan(20);
    for (const file of manifests) {
        const raw: { $schema?: string } = JSON.parse(readFileSync(file, `utf8`));
        // The published URL, not a relative path: manifests get copied into repos where a relative path resolves to nothing.
        expect(raw.$schema, file).toBe(MANIFEST_SCHEMA_URL);
        // zod silently strips keys it doesn't declare, so a misspelt or renamed field parses fine and does nothing.
        expect<unknown>(ExtensionManifestSchema.parse(raw), `${file} declares something the manifest schema does not`).toEqual(raw);
    }
});
