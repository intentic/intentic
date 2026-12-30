// WHAT AN EXTENSION MUST CHANGE FOR THE KIT IT BUILDS AGAINST, judged where the extension is built. The kit's decisions
// and deprecations were enforced only on the templates inside the intentic repository, so an extension shipped from its
// own repository kept a retired look (a skeleton wired by hand, a caption beside a header, an icon nudged by a pixel) or
// imported a name its `engines.intentic` floor did not promise, with nothing saying so until a host refused it. This
// reads an extension's sources against the same records the host is held to:
// - a deprecated kit name imported (names.mjs `extensionUiDeprecated`), with what replaced it;
// - a retired prop passed or recipe member called (names.mjs `extensionUiRetired`), with why;
// - the kit's decided looks (kit-decisions.mjs: a header decision at the call site, a header drawn by hand, a card in a
//   card, sections nothing spaces, a row's own height, an icon nudged by hand);
// - a name imported from the kit or the API that the manifest's `engines.intentic` floor does not have, read off the
//   API's surface record (surface.json), so a bundle never reaches a host whose link would fail;
// - a recipe called off the kit's own `ui` (`ui.disc`) that floor does not have, which would throw as the view draws: such
//   an extension takes `ui` from the `roles` subpath instead, which carries the recipes to an older editor;
// - a look the kit has a name for, spelled out in classes (check/drawn-roles.mjs), which the kit's next change leaves behind;
// - a @intentic/sandbox-contract subpath extension-api's EXTENSION_WIRE does not list: the contract keeps those within a
//   major of the extension API, and any other can go in a product release, under a `^1.x` range, with nothing saying so.
// Pure: the caller hands in the files, the manifest, the surface record and the wire list. check/cli.mjs is the command
// around it.
import { extensionUiDeprecated, extensionUiNames, extensionUiRetired } from "../names.mjs";
import { drawnRoles, isPicture, uncommented } from "./drawn-roles.mjs";
import { glyphFindings, sectionFindings } from "./kit-decisions.mjs";
import { blank } from "./scan.mjs";

const KIT = `@intentic/extension-ui`;
const API = `@intentic/extension-api`;
const CONTRACT = `@intentic/sandbox-contract`;

// A finding at a line excused by `allow(kit-check): <reason>` on that line or the one above it, in any comment form.
const ALLOW = /allow\(kit-check\):\s*\S/u;
const excused = (lines, line) => ALLOW.test(lines[line - 1] ?? ``) || ALLOW.test(lines[line - 2] ?? ``);

const lineOf = (text, index) => text.slice(0, index).split(`\n`).length;

// The value names one `import { … } from "<pkg>[/sub]"` brings in (type-only imports and members link nothing).
const IMPORT = /import\s+(type\s+)?\{([^}]*)\}\s*from\s*["'](@intentic\/extension-(?:ui|api))(?:\/[\w-]+)?["']/gu;
const importsOf = (text) =>
    [...text.matchAll(IMPORT)].flatMap((match) =>
        match[1] !== undefined
            ? []
            : match[2]
                  .split(`,`)
                  .map((entry) => entry.trim())
                  .filter((entry) => entry !== `` && !entry.startsWith(`type `))
                  .map((entry) => ({ name: entry.split(/\sas\s/u)[0].trim(), from: match[3], index: match.index })),
    );

// `^2.34.0` or `2.34.0`, the two forms the host's matcher (extension-api engines.ts) accepts; its floor, or undefined.
const floorOf = (range) => {
    const match = /^\s*(?:\^\s*)?(\d+)(?:\.(\d+))?(?:\.(\d+))?\s*$/u.exec(range ?? ``);
    return match === null ? undefined : `${match[1]}.${match[2] ?? 0}.${match[3] ?? 0}`;
};
const parts = (version) => version.split(`.`).map(Number);
const compare = (a, b) => {
    const [x, y] = [parts(a), parts(b)];
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
};

// When each name of one group arrived, and when the group was first recorded (a name dated to that version may be older
// than the record, so it says nothing about a floor below it).
const arrivals = (names) => {
    const since = new Map(Object.entries(names));
    return { since, start: [...since.values()].toSorted(compare)[0] };
};

const DEPRECATED = new Map(extensionUiDeprecated.map((entry) => [entry.name, entry]));
const KIT_NAMES = new Set(extensionUiNames);
// A recipe member called by its name (`ui.sectionLabel(`), from a template binding or a script alike.
const MEMBERS = extensionUiRetired
    .filter((entry) => entry.name.startsWith(`ui.`))
    .map((entry) => ({ ...entry, pattern: new RegExp(`\\b${entry.name.replace(`.`, `\\.`)}(?:Sm)?\\b`, `gu`) }));

const MANIFEST = `intentic-extension.json`;

// One file's findings at a source offset, unless the line (or the one above it) excuses them.
const sourceFindings = ({ path, text }, found) => {
    const lines = text.split(`\n`);
    return found
        .map(({ index, why }) => ({ line: lineOf(text, index), why }))
        .filter(({ line }) => !excused(lines, line))
        .map(({ line, why }) => ({ at: `${path}:${line}`, why }));
};

// A deprecated kit name, or one the kit does not have, imported.
const importFindings = (file) =>
    sourceFindings(
        file,
        importsOf(file.text)
            .filter(({ from }) => from === KIT)
            .flatMap(({ name, index }) => {
                const deprecated = DEPRECATED.get(name);
                return [
                    ...(deprecated === undefined
                        ? []
                        : [{ index, why: `\`${name}\` is deprecated since extension API ${deprecated.since}, removable in ${deprecated.removableIn}: use \`${deprecated.use}\`` }]),
                    ...(KIT_NAMES.has(name) ? [] : [{ index, why: `\`${name}\` is not a name the kit exports, so the bundle fails to link: see names.mjs in ${KIT}` }]),
                ];
            }),
    );

// A retired recipe member called, in a template binding or a script.
const memberFindings = (file) =>
    sourceFindings(
        file,
        MEMBERS.flatMap((member) =>
            [...file.text.matchAll(member.pattern)].map((match) => ({ index: match.index, why: `\`${member.name}\` is retired since extension API ${member.since}: ${member.why}` })),
        ),
    );

// The kit's decided looks, read off a template.
const templateFindings = ({ path, text }) => {
    if (!path.endsWith(`.vue`)) {
        return [];
    }
    const lines = text.split(`\n`);
    const scan = blank(text);
    return [...sectionFindings(path, scan), ...glyphFindings(path, scan)].filter(
        (finding) => !excused(lines, Number(finding.at.slice(finding.at.lastIndexOf(`:`) + 1))),
    );
};

// A role the kit draws, spelled out by hand.
const roleFindings = (file) => (isPicture(file.path) ? [] : sourceFindings(file, drawnRoles(file.path, uncommented(file.text))));

// The kit's `ui` taken from its root, which is the host's own and has the recipes of that host alone.
const HOST_UI = /import\s*\{[^}]*\bui\b(?!\s+as)[^}]*\}\s*from\s*["']@intentic\/extension-ui["']/u;
const RECIPE = /\bui\.(\w+)\s*\(/gu;

// A recipe the floor's host lacks, called on that host's `ui`.
const recipeFindings = (files, floor, recipes) => {
    if (recipes === undefined) {
        return [];
    }
    const { since, start } = arrivals(recipes);
    return files
        .filter((file) => HOST_UI.test(file.text))
        .flatMap((file) =>
            sourceFindings(
                file,
                [...uncommented(file.text).matchAll(RECIPE)].flatMap(({ index, 1: name }) => {
                    const arrived = since.get(name);
                    return arrived === undefined || arrived === start || compare(arrived, floor) <= 0
                        ? []
                        : [{ index, why: `\`ui.${name}\` came with extension API ${arrived}, and a host from ${floor} has none to call: import \`ui\` from "${KIT}/roles", which carries it, or raise engines.intentic to "^${arrived}"` }];
                }),
            ),
        );
};

// Whether `engines.intentic` is a range the host reads, and whether its floor has every name the sources import.
const enginesFindings = (files, range, surface) => {
    const floor = floorOf(range);
    if (range === undefined) {
        return [];
    }
    if (floor === undefined) {
        return [{ at: MANIFEST, why: `engines.intentic "${range}" is neither an exact version nor a caret range, the two the host reads: it refuses the extension` }];
    }
    const imports = files.flatMap((file) => importsOf(file.text).map((entry) => ({ ...entry, file })));
    if (surface?.since === undefined) {
        return imports.length === 0
            ? []
            : [{ at: MANIFEST, why: `${API}'s surface record (surface.json) could not be read, so whether engines.intentic "${range}" promises every name imported is unjudged: install the extension's dependencies, ${API} at the release of ${KIT} or newer` }];
    }
    if (compare(floor, surface.version) > 0) {
        return [{ at: MANIFEST, why: `engines.intentic "${range}" asks for an extension API newer than the ${API} installed here records: update ${API}` }];
    }
    const groups = { [KIT]: arrivals(surface.since.uiKitExports), [API]: arrivals(surface.since.moduleExports) };
    // Names the floor's host lacks, each with where it is imported and the version that brought it.
    const needs = imports
        .map(({ name, from, index, file }) => ({ name, at: `${file.path}:${lineOf(file.text, index)}`, since: groups[from].since.get(name), start: groups[from].start }))
        .filter(({ since, start }) => since !== undefined && since !== start && compare(since, floor) > 0);
    const highest = needs.map(({ since }) => since).toSorted(compare).at(-1);
    const uncarried = recipeFindings(files, floor, surface.since.uiRecipes);
    if (highest === undefined) {
        return uncarried;
    }
    const lacked = needs.map(({ name, at, since }) => `\`${name}\` (${at}, from ${since})`).join(`, `);
    return [
        { at: MANIFEST, why: `engines.intentic "${range}" admits hosts from ${floor}, which lack ${lacked}: such a host refuses the bundle at link, so raise it to "^${highest}"` },
        ...uncarried,
    ];
};

// Every specifier naming the wire contract, from an import, a re-export, a side-effect import or a dynamic one; a
// type-only import counts too, since a subpath that went breaks the extension's typecheck as well.
const CONTRACT_SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["'](@intentic\/sandbox-contract(?:\/[^"']*)?)["']/gu;

// A wire subpath kept for no extension, imported.
const wireFindings = (file, wire) =>
    wire === undefined
        ? []
        : sourceFindings(
              file,
              [...file.text.matchAll(CONTRACT_SPECIFIER)]
                  .filter((match) => !wire.includes(match[1]))
                  .map((match) => ({
                      index: match.index,
                      why: `\`${match[1]}\` is a part of ${CONTRACT} not kept for extensions, so it can go under the extension with nothing saying so: import from the subpaths EXTENSION_WIRE lists (${API}/wire), or have it added there`,
                  })),
          );

/**
 * Every place an extension's sources leave the kit's decisions or its engines floor, as `{ at: "path:line", why }`.
 * `files` are `{ path, text }` (.vue and .ts/.mts/.js/.mjs; tests and declarations are the caller's to leave out) and
 * `manifest` the parsed intentic-extension.json. The other two come from the extension API it builds against: `surface`
 * the parsed surface.json, or undefined when that cannot be read (the engines rule then says so instead of judging), and
 * `wire` its EXTENSION_WIRE, or undefined for an API from before the list, which holds an extension to nothing.
 */
export const extensionFindings = ({ files, manifest, surface, wire }) =>
    [
        ...enginesFindings(files, manifest?.engines?.intentic, surface),
        ...files.flatMap((file) => [...importFindings(file), ...memberFindings(file), ...templateFindings(file), ...roleFindings(file), ...wireFindings(file, wire)]),
    ].toSorted((a, b) => a.at.localeCompare(b.at, undefined, { numeric: true }));
