import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CAPABILITY_CATALOG, CAPABILITY_CATEGORIES, type CapabilityCatalogEntry, coreFields } from "@intentic/capability-catalog";
import { repoRoot } from "@intentic/constants/node";
import type { CapabilityKind } from "@intentic/sandbox-contract/schemas/capabilities";
import { type MessageTree, setLocale, t } from "@intentic/ui/i18n";
import en from "../../app/i18n/locales/en.json";
import pl from "../../app/i18n/locales/pl.json";
import {
    categoryHint,
    categoryLabel,
    EXTENSION_TILES,
    entryDescription,
    entryFields,
    entryGuide,
    entryHint,
    entryName,
    fieldSlot,
    optionSlot,
} from "./catalogCopy";

// The built-in catalog's words live in @intentic/capability-catalog, in English, and en.json carries a copy the
// Polish is translated from. These hold the copy to the package, so a sentence changed there cannot go on being shown
// in its old translation, and hold the helpers to the copy, so a key they spell wrong cannot quietly fall back.

const leaves = (tree: MessageTree, prefix = ``): [string, string][] =>
    Object.entries(tree).flatMap<[string, string]>(([name, value]) =>
        typeof value === `string` ? [[`${prefix}${name}`, value]] : leaves(value, `${prefix}${name}.`),
    );

type Words = Pick<CapabilityCatalogEntry, `name` | `description` | `hint` | `guide` | `fields`>;
type Field = CapabilityCatalogEntry[`fields`][number];

// Every sentence of a set of fields under the key path its copy takes, `<slot>.label`, `<slot>.options.<value>`.
const fieldSentences = (prefix: string, fields: readonly Field[], slotOf: (index: number) => string | undefined): [string, string][] =>
    fields.flatMap((field, index): [string, string][] => {
        const slot = slotOf(index);
        if (slot === undefined || field.label === ``) {
            return [];
        }
        return [
            [`${prefix}${slot}.label`, field.label],
            ...(field.hint === undefined ? [] : [[`${prefix}${slot}.hint`, field.hint] satisfies [string, string]]),
            ...(field.placeholder === undefined ? [] : [[`${prefix}${slot}.placeholder`, field.placeholder] satisfies [string, string]]),
            ...(field.options ?? []).map((option): [string, string] => [`${prefix}${slot}.options.${optionSlot(option.value)}`, option.label]),
        ];
    });

// Every sentence of a tile under the key path its copy takes, `<id>.guide.steps.<index>`, `<id>.fields.<slot>.label`
// and so on.
const sentences = (id: string, words: Words): [string, string][] => [
    [`${id}.name`, words.name],
    [`${id}.description`, words.description],
    ...(words.hint === undefined ? [] : [[`${id}.hint`, words.hint] satisfies [string, string]]),
    ...(words.guide?.linkLabel === undefined ? [] : [[`${id}.guide.linkLabel`, words.guide.linkLabel] satisfies [string, string]]),
    ...(words.guide?.scopes === undefined ? [] : [[`${id}.guide.scopes`, words.guide.scopes] satisfies [string, string]]),
    ...(words.guide?.steps ?? []).map((step, index): [string, string] => [`${id}.guide.steps.${index}`, step]),
    ...fieldSentences(`${id}.fields.`, words.fields, (index) => fieldSlot(words.fields, index)),
];

const PACKAGE_ENTRIES = new Map(CAPABILITY_CATALOG.flatMap((entry) => sentences(entry.id, entry)));

// The fields the core adds to every device, phone, browser and own-browser tile, under `<kind>.<key>`.
const CORE_KINDS: readonly CapabilityKind[] = [`device`, `webext`, `phone`, `browser`];
const coreSentences = (kind: CapabilityKind, fields: readonly Field[]): [string, string][] =>
    fieldSentences(`${kind}.`, fields, (index) => fields[index]?.key);
const PACKAGE_CORE = new Map(CORE_KINDS.flatMap((kind) => coreSentences(kind, coreFields(kind))));
// A contributed tile of each kind, carrying only the core's fields.
const coreTile = (kind: CapabilityKind): CapabilityCatalogEntry => ({
    id: `contributed-${kind}`,
    name: kind,
    kind,
    category: `devices`,
    description: ``,
    fields: coreFields(kind),
});
const PACKAGE_CATEGORIES = new Map(
    CAPABILITY_CATEGORIES.flatMap((category): [string, string][] => [
        [`${category.id}.label`, category.label],
        [`${category.id}.hint`, category.hint],
    ]),
);

// The first-party extensions' tiles, read off their manifests as the daemon serves them to the catalog. en.json and pl.json
// carry the whole of some (EXTENSION_TILES) and the one line of every other.
const EXTENSIONS_DIR = join(repoRoot(import.meta.url), `_extensions`);
const MANIFEST_ENTRIES: readonly CapabilityCatalogEntry[] = readdirSync(EXTENSIONS_DIR).flatMap((dir) => {
    let raw: string;
    try {
        raw = readFileSync(join(EXTENSIONS_DIR, dir, `intentic-extension.json`), `utf8`);
    } catch {
        // allow(silent-catch): a directory with no manifest is no extension.
        return [];
    }
    // SAFETY: a first-party manifest, parsed by the daemon's own suite; only the card's words are read here.
    const cards =
        (JSON.parse(raw) as { contributes?: { capabilities?: (Words & { id: string; kind: string; catalog: Words })[] } }).contributes
            ?.capabilities ?? [];
    return cards.map((card): CapabilityCatalogEntry => ({ ...card.catalog, id: card.id, kind: `cli`, category: `communication`, fields: card.fields }));
});
const EXTENSION_ENTRIES = MANIFEST_ENTRIES.filter((entry) => EXTENSION_TILES.has(entry.id));
const LINE_ENTRIES = MANIFEST_ENTRIES.filter((entry) => !EXTENSION_TILES.has(entry.id));
const EXTENSION_LINES = new Map(LINE_ENTRIES.map((entry) => [entry.id, entry.description]));
const EXTENSION_SENTENCES = new Map(EXTENSION_ENTRIES.flatMap((entry) => sentences(entry.id, entry)));

const saidBy = (entry: CapabilityCatalogEntry): [string, string][] =>
    sentences(entry.id, {
        name: entryName(entry),
        description: entryDescription(entry),
        hint: entryHint(entry),
        guide: entryGuide(entry),
        fields: entryFields(entry),
    });

// Each family of copies: where en.json keeps it, the English it copies, and what the helpers put on screen for it in
// whichever language is active.
const FAMILIES = [
    { family: `catalog`, source: PACKAGE_ENTRIES, shown: () => CAPABILITY_CATALOG.flatMap(saidBy) },
    { family: `coreFields`, source: PACKAGE_CORE, shown: () => CORE_KINDS.flatMap((kind) => coreSentences(kind, entryFields(coreTile(kind)))) },
    {
        family: `categories`,
        source: PACKAGE_CATEGORIES,
        shown: () =>
            CAPABILITY_CATEGORIES.flatMap((category): [string, string][] => [
                [`${category.id}.label`, categoryLabel(category)],
                [`${category.id}.hint`, categoryHint(category)],
            ]),
    },
    { family: `extensionCatalog`, source: EXTENSION_SENTENCES, shown: () => EXTENSION_ENTRIES.flatMap(saidBy) },
    {
        family: `extensionLines`,
        source: EXTENSION_LINES,
        shown: () => LINE_ENTRIES.map((entry): [string, string] => [entry.id, entryDescription(entry)]),
    },
] as const;

// A proper name ("Docker", "SSH") is the one part a translated tile may leave without a key, and a placeholder or an
// option may be one too ("root", "IKEv2", a figure the package computes).
const exempt = (key: string): boolean => key.endsWith(`.name`) || key.endsWith(`.placeholder`) || key.includes(`.options.`);

describe.each(FAMILIES)(`$family`, ({ family, source, shown }) => {
    const keyed = new Set(leaves(en.capabilities[family]).map(([key]) => key));

    // Rendered, not raw: en.json holds the package's English as a vue-i18n message, so a `\` is doubled and a `<` is
    // written `{'<'}` there, and what has to match the package is what a reader is shown.
    test(`every sentence en.json holds is its source's current English`, () => {
        const drifted = [...keyed]
            .map((key) => ({ key, copy: t(`capabilities.${family}.${key}`), source: source.get(key) }))
            .filter((one) => one.copy !== one.source);

        expect(drifted).toEqual([]);
    });

    // A step appended to a translated guide, or a field added to a translated form, would otherwise be the one English
    // line in a Polish page.
    test(`whatever has a copy has one for each of its sentences`, () => {
        const ids = new Set([...keyed].map((key) => key.split(`.`)[0]));

        expect([...source.keys()].filter((key) => ids.has(key.split(`.`)[0]) && !exempt(key) && !keyed.has(key))).toEqual([]);
    });

    test(`in Polish the helpers reach every sentence pl.json translates`, async () => {
        await setLocale(`pl`);
        try {
            const said = new Map(shown());
            const unreached = leaves(pl.capabilities[family]).filter(([key]) => said.get(key) !== t(`capabilities.${family}.${key}`));

            expect(unreached).toEqual([]);
        } finally {
            await setLocale(`en`);
        }
    });
});

// The Connections page lists them all, so a connector added without its line's copy is the one English line on it.
test(`every first-party extension's tile has a copy of its one line`, () => {
    const keyed = new Set(Object.keys(en.capabilities.extensionLines));
    expect([...EXTENSION_LINES.keys()].filter((id) => !keyed.has(id))).toEqual([]);
});

// Two fields of one tile, or two options of one field, under one key would show one's words for the other.
test(`no two fields of a tile, and no two options of a field, share a key`, () => {
    const clashes = [
        ...CAPABILITY_CATALOG.map((entry) => [entry.id, entry.fields] as const),
        ...CORE_KINDS.map((kind) => [kind, coreFields(kind)] as const),
    ].flatMap(([id, fields]) => {
        const slots = fields.map((_, index) => fieldSlot(fields, index)).filter((slot) => slot !== undefined);
        const options = fields.flatMap((field, index) => {
            const values = (field.options ?? []).map((option) => optionSlot(option.value));
            return values.length === new Set(values).size ? [] : [`${id}.${fieldSlot(fields, index)} options`];
        });
        return [...(slots.length === new Set(slots).size ? [] : [`${id} fields`]), ...options];
    });

    expect(clashes).toEqual([]);
});

describe(`in Polish`, () => {
    beforeAll(async () => {
        await setLocale(`pl`);
    });
    afterAll(async () => {
        await setLocale(`en`);
    });

    test(`translating a form changes its words, never what it submits or gates on`, () => {
        const words = new Set([`label`, `hint`, `placeholder`, `options`]);
        const submits = (fields: readonly Field[]) =>
            fields.map((field) => ({
                ...Object.fromEntries(Object.entries(field).filter(([key]) => !words.has(key))),
                values: field.options?.map((option) => option.value),
            }));

        for (const entry of [...CAPABILITY_CATALOG, ...EXTENSION_ENTRIES]) {
            expect(submits(entryFields(entry))).toEqual(submits(entry.fields));
        }
    });

    test(`words of its own keep a tile's English, under a built-in id or an extension's the catalogs carry`, () => {
        const own = { name: `Reddit`, description: `Read, post and vote as you.`, category: `communication`, fields: [] } as const;

        for (const [id, kind] of [
            [`reddit`, `browser`],
            [`ssh`, `ssh`],
            [`microsoft365`, `cli`],
        ] as const) {
            const entry: CapabilityCatalogEntry = { ...own, id, kind };
            expect([entryName(entry), entryDescription(entry)]).toEqual([own.name, own.description]);
        }
    });
});
