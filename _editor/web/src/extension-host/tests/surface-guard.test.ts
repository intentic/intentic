import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import * as sdkModule from "@intentic/extension-api";
import { extensionApiVersion } from "@intentic/extension-api";
import { EXTENSION_WIRE } from "@intentic/extension-api/wire";
import { extensionUiDeprecated, extensionUiNames, extensionUiRetired } from "@intentic/extension-ui/names";
import { CONTRIBUTION_POINTS, ExtensionManifestSchema, ListenerContributionSchema, manifestJsonSchema } from "@intentic/extension-manifest";

// extensionApiVersion is an author's only signal for host compatibility, so every member of the surface it stands for has
// the version it arrived in in extension-api's surface.json, and this fails when the live surface and that record
// disagree. Its README ("Recording a version") says how to record one.
// Lives in the web app, where the extension-contract conformance tests already run, since extension-api itself ships no
// test harness.

const sdkRoot = join(repoRoot(import.meta.url), `_shared/extension-api`);

// A member's name to a version, per group of members.
type Versions = Readonly<Record<string, Readonly<Record<string, string>>>>;

interface RecordedSurface {
    // The extensionApiVersion the record is of.
    readonly version: string;
    // The digest below: the runtime parse drops a manifest key it does not know at ANY depth, so a field added inside an
    // entry is as silent to an older host as one at the top level, and no group of names sees it.
    readonly manifestSchema: string;
    // The version each member arrived in. A group's earliest version is when its record began, so a member dated to it may
    // be older.
    readonly since: Versions;
    // The major a member left in; it keeps its `since`. Absent while none has left.
    readonly left?: Versions;
}

const recorded: RecordedSurface = JSON.parse(readFileSync(resolve(sdkRoot, `src/surface.json`), `utf8`));

// IntenticApi is a type, so its members are parsed from source text, not enumerated at runtime.
// Depth is inferred from indent: prettier holds this file at four spaces, so a top-level member is the only `readonly`
// at column 4.
const apiMembers = (file = `src/api.ts`, anchor = `export interface IntenticApi {`): string[] => {
    const text = readFileSync(resolve(sdkRoot, file), `utf8`);
    const start = text.indexOf(anchor);
    const open = text.indexOf(`{`, start);
    let depth = 0;
    let end = text.length;
    for (let i = open; i < text.length; i++) {
        if (text[i] === `{`) {
            depth++;
        } else if (text[i] === `}` && --depth === 0) {
            end = i;
            break;
        }
    }
    return [...text.slice(open + 1, end).matchAll(/^ {4}readonly (\w+)\??:/gm)].map((match) => match[1] ?? ``);
};

// Members of one nested block of an api interface (e.g. IntenticApi's sandbox), found the same way as apiMembers but one
// indent level deeper. Column 8 is where a block's own members sit, since prettier holds the file at four-space indents.
const nestedMembers = (block: string, file = `src/api.ts`): string[] => {
    const text = readFileSync(resolve(sdkRoot, file), `utf8`);
    const start = text.indexOf(`readonly ${block}: {`);
    const open = text.indexOf(`{`, start);
    let depth = 0;
    let end = text.length;
    for (let i = open; i < text.length; i++) {
        if (text[i] === `{`) {
            depth++;
        } else if (text[i] === `}` && --depth === 0) {
            end = i;
            break;
        }
    }
    return [...text.slice(open + 1, end).matchAll(/^ {8}(?:readonly )?(\w+)\??[(:<]/gm)].map((match) => match[1] ?? ``);
};

// sha256 of the generated authoring schema without its descriptions, which change nothing a host parses.
const manifestSchema = (): string =>
    createHash(`sha256`)
        .update(JSON.stringify(manifestJsonSchema(), (key, value) => (key === `description` && typeof value === `string` ? undefined : value)))
        .digest(`hex`);

const liveSurface = (): Record<string, readonly string[]> => ({
    manifest: Object.keys(ExtensionManifestSchema.shape),
    // Read off the registry, not the schema: a broken point then shows as missing here, not invisible everywhere.
    contributes: CONTRIBUTION_POINTS.map((point) => point.name),
    api: apiMembers(),
    listener: Object.keys(ListenerContributionSchema.shape),
    sandboxApi: nestedMembers(`sandbox`),
    backendApi: nestedMembers(`backend`),
    workspaceApi: nestedMembers(`workspace`),
    terminalApi: nestedMembers(`terminal`),
    chatApi: nestedMembers(`chat`),
    modelsApi: nestedMembers(`models`),
    daemonApi: nestedMembers(`daemon`, `src/server.ts`),
    serverApi: apiMembers(`src/server.ts`, `export interface ExtensionServerApi {`),
    toolDefinition: apiMembers(`src/server.ts`, `export interface ToolDefinition {`),
    sideViewsApi: nestedMembers(`sideViews`),
    sideViewRegistration: apiMembers(`src/api.ts`, `export interface SideViewRegistration {`),
    viewRegistration: apiMembers(`src/api.ts`, `export interface ViewRegistration {`),
    serverSettingsApi: nestedMembers(`settings`, `src/server.ts`),
    serverWorkspaceApi: nestedMembers(`workspace`, `src/server.ts`),
    // The runtime exports only. Types are the api object's business (recorded above) and a package that
    // re-exports thirty interfaces would drown the one line that says a new FUNCTION arrived. A namespace of functions
    // (`conversions`, 2.19.0) is a set of functions arriving under one name, so an object counts too.
    moduleExports: Object.keys(sdkModule).filter((name) => {
        const value = (sdkModule as Record<string, unknown>)[name];
        return typeof value === `function` || (typeof value === `object` && value !== null) || name === `extensionApiVersion`;
    }),
    // What @intentic/extension-ui exports (names.mjs, the list its shim re-exports): a bundle links these by name as it
    // does the package's own, and RepoRail left them on 2026-10-12 with nothing recording it.
    uiKitExports: extensionUiNames,
});

const MINOR = /^\d+\.\d+\.0$/u;
const MAJOR = /^\d+\.0\.0$/u;
const byVersion = (a: string, b: string): number => {
    const [x, y] = [a.split(`.`).map(Number), b.split(`.`).map(Number)];
    return (x[0] ?? 0) - (y[0] ?? 0) || (x[1] ?? 0) - (y[1] ?? 0) || (x[2] ?? 0) - (y[2] ?? 0);
};

interface Deprecation {
    readonly name: string;
    readonly removableIn: string;
}

// The groups whose names a bundle links, with what each has declared deprecated: a name leaves one only after that, at or
// past the floor it was given. The package's own exports retire the same way, declared here first (none is yet).
const LINKED: Readonly<Record<string, readonly Deprecation[]>> = { moduleExports: [], uiKitExports: extensionUiDeprecated };

// What is wrong with the record against the live members, empty when it is honest. The surface only grows within a major,
// so `engines.intentic` alone keeps an extension off a host that lacks a member it was built with: one joins in a minor,
// and one leaves in a major.
const surfaceProblems = (
    record: Pick<RecordedSurface, `version` | `since` | `left`>,
    live: Readonly<Record<string, readonly string[]>>,
    linked: Readonly<Record<string, readonly Deprecation[]>> = {},
): string[] => {
    const problems: string[] = [];
    const reached = (version: string): boolean => byVersion(version, record.version) <= 0;
    for (const group of new Set([...Object.keys(live), ...Object.keys(record.since)])) {
        const present = new Set(live[group]);
        const since = new Map(Object.entries(record.since[group] ?? {}));
        const left = new Map(Object.entries(record.left?.[group] ?? {}));
        const deprecated = linked[group];
        for (const name of [...present].filter((entry) => !since.has(entry))) {
            problems.push(`${group} ${name} joined unrecorded: move extensionApiVersion a minor and date it to that version in surface.json`);
        }
        for (const [name, version] of since) {
            if (!MINOR.test(version) || !reached(version)) {
                problems.push(`${group} ${name} is dated ${version}: an addition is a minor or a major, up to ${record.version}`);
            }
            if (!present.has(name) && !left.has(name)) {
                problems.push(
                    `${group} ${name} left, and every extension using it would break: put it back, or drop it in a major and date that in surface.json's \`left\``,
                );
            }
        }
        for (const [name, version] of left) {
            const floor = deprecated?.find((entry) => entry.name === name)?.removableIn;
            if (present.has(name)) {
                problems.push(`${group} ${name} is recorded as gone, and is there`);
            }
            if (!MAJOR.test(version) || !reached(version)) {
                problems.push(`${group} ${name} left in ${version}: a member leaves in a major, up to ${record.version}`);
            }
            if (deprecated !== undefined && floor === undefined) {
                problems.push(`${group} ${name} left without being declared deprecated first`);
            }
            if (floor !== undefined && byVersion(version, floor) < 0) {
                problems.push(`${group} ${name} left in ${version}, before ${floor}, the floor its deprecation set`);
            }
        }
        for (const { name } of (deprecated ?? []).filter((entry) => !since.has(entry.name))) {
            problems.push(`${group} ${name} is declared deprecated, and was never recorded`);
        }
    }
    return problems;
};

test(`the surface this version promises is the surface it has`, () => {
    expect(recorded.version).toBe(extensionApiVersion);
    expect(surfaceProblems(recorded, liveSurface(), LINKED)).toEqual([]);
});

test(`the manifest schema is the one this version recorded`, () => {
    // A failure means the manifest changed at some depth: move extensionApiVersion a minor, and record the received digest.
    expect(manifestSchema()).toBe(recorded.manifestSchema);
});

test(`what the kit asks an author to change is dated to a version there is`, () => {
    const dated = [...extensionUiDeprecated, ...extensionUiRetired].map(({ name, since }) => ({ name, since }));
    expect(dated.filter(({ since }) => !MINOR.test(since) || byVersion(since, extensionApiVersion) > 0)).toEqual([]);
});

test(`every part of the wire contract an extension may import is there to import`, () => {
    const { resolve: found } = createRequire(join(sdkRoot, `package.json`));
    expect(EXTENSION_WIRE.filter((specifier) => !existsSync(found(specifier)))).toEqual([]);
});

describe(`the record's rule`, () => {
    const deprecatedB = { kit: [{ name: `B`, removableIn: `3.0.0` }] };
    const since = { kit: { A: `2.31.0`, B: `2.31.0` } };
    const both = { kit: [`A`, `B`] };
    const onlyA = { kit: [`A`] };

    test(`a member that joins needs the version it joined in, a minor or a major`, () => {
        expect(surfaceProblems({ version: `2.31.0`, since }, { kit: [`A`, `B`, `C`] })).toEqual([
            `kit C joined unrecorded: move extensionApiVersion a minor and date it to that version in surface.json`,
        ]);
        expect(surfaceProblems({ version: `2.31.1`, since: { kit: { A: `2.31.0`, B: `2.31.1` } } }, both)).toEqual([
            `kit B is dated 2.31.1: an addition is a minor or a major, up to 2.31.1`,
        ]);
        expect(surfaceProblems({ version: `2.31.0`, since: { kit: { A: `2.31.0`, B: `2.32.0` } } }, both)).toEqual([
            `kit B is dated 2.32.0: an addition is a minor or a major, up to 2.31.0`,
        ]);
        expect(surfaceProblems({ version: `2.32.0`, since: { kit: { A: `2.31.0`, B: `2.32.0` } } }, both)).toEqual([]);
    });

    test(`a member that leaves unrecorded fails, whatever the version`, () => {
        for (const version of [`2.31.0`, `3.0.0`]) {
            expect(surfaceProblems({ version, since }, onlyA, deprecatedB)).toEqual([
                `kit B left, and every extension using it would break: put it back, or drop it in a major and date that in surface.json's \`left\``,
            ]);
        }
    });

    test(`a member leaves in a major, and keeps its record`, () => {
        expect(surfaceProblems({ version: `2.32.0`, since, left: { kit: { B: `2.32.0` } } }, onlyA)).toEqual([
            `kit B left in 2.32.0: a member leaves in a major, up to 2.32.0`,
        ]);
        expect(surfaceProblems({ version: `3.1.0`, since, left: { kit: { B: `3.0.0` } } }, onlyA)).toEqual([]);
        expect(surfaceProblems({ version: `3.0.0`, since, left: { kit: { B: `3.0.0` } } }, both)).toEqual([
            `kit B is recorded as gone, and is there`,
        ]);
    });

    test(`a name a bundle links is declared deprecated first, and leaves at or past the floor that set`, () => {
        const gone = { version: `3.0.0`, since, left: { kit: { B: `3.0.0` } } };
        expect(surfaceProblems(gone, onlyA, deprecatedB)).toEqual([]);
        expect(surfaceProblems(gone, onlyA, { kit: [] })).toEqual([`kit B left without being declared deprecated first`]);
        expect(surfaceProblems(gone, onlyA, { kit: [{ name: `B`, removableIn: `4.0.0` }] })).toEqual([
            `kit B left in 3.0.0, before 4.0.0, the floor its deprecation set`,
        ]);
        expect(surfaceProblems({ version: `2.31.0`, since }, both, { kit: [{ name: `Typo`, removableIn: `3.0.0` }] })).toEqual([
            `kit Typo is declared deprecated, and was never recorded`,
        ]);
    });
});

test(`the SDK README names exactly the contribution points the schema has`, () => {
    // The README's list is what an author reads before the schema; it must not silently go stale.
    const readme = readFileSync(resolve(sdkRoot, `README.md`), `utf8`);
    const sentence = /Contribution points:([\s\S]*?), plus the/.exec(readme);
    expect(sentence).not.toBeNull();
    const named = [...(sentence?.[1] ?? ``).matchAll(/`(\w+)`/g)].map((match) => match[1] ?? ``).toSorted();
    expect<readonly string[]>(named).toEqual(CONTRIBUTION_POINTS.map((point) => point.name).toSorted());
});

test(`every file the SDK README points at exists`, () => {
    // Catches a stale relative link in the README: it still renders as valid markdown and only fails for the reader
    // when a linked file moves.
    // Anchors and external URLs are skipped; only relative file links, which can actually rot, are checked.
    const readme = readFileSync(resolve(sdkRoot, `README.md`), `utf8`);
    const links = [...readme.matchAll(/\]\(([^)]+)\)/gu)]
        .map((match) => (match[1] ?? ``).split(`#`)[0] ?? ``)
        .filter((target) => target !== `` && !/^[a-z]+:/u.test(target));
    const broken = links.filter((target) => !existsSync(resolve(sdkRoot, target)));
    expect(broken).toEqual([]);
});
