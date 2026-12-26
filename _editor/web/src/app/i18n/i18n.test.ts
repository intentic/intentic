import "@intentic/testing/dom";
import { freshImport } from "@intentic/testing/bun";
import { BASE_LOCALE, type Catalog, type MessageTree } from "@intentic/ui/i18n";
import { setFormatLocale } from "@intentic/ui/format";

// The layer's one hard promise: NOTHING ON SCREEN CHANGES LANGUAGE UNTIL THE WORDS FOR IT ARE IN HAND. Every test
// here is a way that promise could be broken — a swap that leads its fetch, a catalog arriving after the swap, two
// choices racing — because the failure is invisible in code review and obvious to a reader, as a flash of English.
//
// The module holds one instance and one preference, so each test re-imports it against a cleared store rather than
// sharing state with the last.

/** A promise this test resolves by hand, so a language can be left mid-fetch and inspected there. */
const deferred = <T>(): { promise: Promise<T>; settle: (value: T) => void } => {
    let settle!: (value: T) => void;
    const promise = new Promise<T>((resolve) => {
        settle = resolve;
    });
    return { promise, settle };
};

// The layer's state lives in the module the package barrel re-exports, so that is what a case evaluates afresh;
// re-evaluating the barrel alone would hand back the same instance and the same catalogs.
const I18N = new URL(`./i18n.ts`, import.meta.resolve("@intentic/ui/i18n")).href;

const freshI18n = (stored?: string): Promise<typeof import("@intentic/ui/i18n")> => {
    localStorage.clear();
    if (stored !== undefined) {
        localStorage.setItem(`ui-locale`, stored);
    }
    // The date formatter is one instance every layer shares, so a case that counts its readings has to open on the
    // base locale rather than wherever the last one left it.
    setFormatLocale(BASE_LOCALE);
    return freshImport<typeof import("@intentic/ui/i18n")>(I18N, import.meta.url);
};

/** A catalog whose non-English fetch this test controls. */
const heldCatalog = (namespace: string, base: MessageTree, held: Promise<{ default: MessageTree }>): Catalog => ({
    namespace,
    base,
    load: () => held,
});

// The app's own `t` is typed to the app's own keys, and these tests register fixture catalogs it has never heard of.
// Widening here rather than adding fixture keys to en.json, which would put test scaffolding in front of readers.
type AnyKeyT = (key: string) => string;

describe(`the language layer`, () => {
    beforeEach(() => {
        localStorage.clear();
    });

    it(`keeps the old words on screen until the new ones have loaded`, async () => {
        const { activeLocale, registerCatalog, setLocale, t: typed } = await freshI18n();
        const t = typed as AnyKeyT;
        const pack = deferred<{ default: MessageTree }>();
        await registerCatalog(heldCatalog(`probe`, { greeting: `Hello` }, pack.promise));

        const switching = setLocale(`pl`);
        // The whole guarantee, in three assertions: the choice is made, the fetch is out, and the screen has not moved.
        expect(activeLocale.value).toBe(`en`);
        expect(t(`probe.greeting`)).toBe(`Hello`);
        expect(document.documentElement.lang).not.toBe(`pl`);

        pack.settle({ default: { greeting: `Cześć` } });
        await switching;

        expect(activeLocale.value).toBe(`pl`);
        expect(t(`probe.greeting`)).toBe(`Cześć`);
        expect(document.documentElement.lang).toBe(`pl`);
    });

    // An extension activates long after boot. Its own words have to arrive in the language already on screen, not in
    // English with a correction a frame later.
    it(`loads the active language for a catalog that registers after the switch`, async () => {
        const { registerCatalog, setLocale, t: typed } = await freshI18n();
        // SAFETY: the fixture catalogs registered just below hold every key this case asks for.
        const t = typed as AnyKeyT;
        await setLocale(`pl`);

        await registerCatalog({
            namespace: `ext.probe`,
            base: { title: `Activity` },
            load: () => Promise.resolve({ default: { title: `Aktywność` } }),
        });

        expect(t(`ext.probe.title`)).toBe(`Aktywność`);
    });

    // Two choices in flight, the first one slower. The reader's last word wins; a late fetch must not repaint the
    // language they have already moved off.
    it(`ignores a fetch that lands after a newer choice`, async () => {
        const { activeLocale, registerCatalog, setLocale } = await freshI18n();
        const slow = deferred<{ default: MessageTree }>();
        const packs: Record<string, Promise<{ default: MessageTree }>> = {
            pl: slow.promise,
            de: Promise.resolve({ default: { greeting: `Hallo` } }),
        };
        await registerCatalog({
            namespace: `probe`,
            base: { greeting: `Hello` },
            load: (locale) => packs[locale] ?? Promise.resolve({ default: {} }),
        });

        const toPolish = setLocale(`pl`);
        await setLocale(`de`);
        expect(activeLocale.value).toBe(`de`);

        slow.settle({ default: { greeting: `Cześć` } });
        await toPolish;

        expect(activeLocale.value).toBe(`de`);
    });

    // A catalog whose top-level keys are new is laid beside the tree as it is; two extensions share the top-level `ext`,
    // so the second is merged into the first's branch rather than replacing it, in English and in a fetched language.
    it(`keeps both of two catalogs that share a top-level key`, async () => {
        const { registerCatalog, setLocale, t: typed } = await freshI18n();
        // SAFETY: the fixture catalogs registered just below hold every key this case asks for.
        const t = typed as AnyKeyT;
        await registerCatalog({ base: { title: `Root` }, load: async () => ({ default: { title: `Wurzel` } }) });
        await registerCatalog({ namespace: `ext.one`, base: { title: `One` }, load: async () => ({ default: { title: `Eins` } }) });
        await registerCatalog({ namespace: `ext.two`, base: { title: `Two` }, load: async () => ({ default: { title: `Zwei` } }) });

        expect([t(`title`), t(`ext.one.title`), t(`ext.two.title`)]).toEqual([`Root`, `One`, `Two`]);
        await setLocale(`de`);
        expect([t(`title`), t(`ext.one.title`), t(`ext.two.title`)]).toEqual([`Wurzel`, `Eins`, `Zwei`]);
    });

    // Session replay keeps the words the app wrote and masks the rest (web/src/app/replayPrivacy.ts), so this list is
    // what stands between a legible recording and one that shows a stranger's text. It errs by leaving words out: a
    // message with a hole in it, or a link to another, is not something a reader can compare a text node against.
    it(`lists the messages that render as written, in every language loaded, and none that are filled in`, async () => {
        const { registerCatalog, setLocale, staticCopy } = await freshI18n();
        await registerCatalog({
            namespace: `probe`,
            base: {
                save: `Save`,
                forms: `no file | one file`,
                spaced: `Open   the\n menu`,
                filled: `{count} changed`,
                escaped: `{'@'}x`,
                linked: `@:probe.save now`,
                empty: ``,
            },
            load: () => Promise.resolve({ default: { save: `Zapisz` } }),
        });

        expect([...staticCopy()]).toEqual([`Save`, `no file`, `one file`, `Open the menu`]);

        // The list was read once above; a language arriving must not be answered from that reading.
        await setLocale(`pl`);
        expect([...staticCopy()]).toEqual([`Save`, `no file`, `one file`, `Open the menu`, `Zapisz`]);
    });

    // The other half of what a replay keeps: our sentence around a value, whose wording is ours and whose value is
    // judged on its own (web/src/app/replayText.ts). Only placeholders qualify: a link or an escape renders something
    // the message does not spell out.
    it(`lists the messages that are only filled in, one per plural form, and none that are linked or escaped`, async () => {
        const { copyTemplates, registerCatalog } = await freshI18n();
        await registerCatalog({
            namespace: `probe`,
            base: {
                save: `Save`,
                filled: `{count}   changed`,
                forms: `one file | {n} files in { dir }`,
                escaped: `{'@'}x {n}`,
                linked: `@:probe.save {n} now`,
            },
            load: () => Promise.reject(new Error(`unused`)),
        });

        expect([...copyTemplates()]).toEqual([`{count} changed`, `{n} files in { dir }`]);
    });

    // What a render needs is a DEPENDENCY: every assertion above reads `t` after the switch and passed while the app on
    // screen did not change, dates and words alike.
    it(`re-runs a render that translates or formats a date when the language changes`, async () => {
        const { registerCatalog, setLocale, useT } = await freshI18n();
        const { watchEffect, nextTick } = await import(`vue`);
        const { formatDate } = await import(`@intentic/ui/format`);
        await registerCatalog({ namespace: `probe`, base: { greeting: `Hello` }, load: async () => ({ default: { greeting: `Cześć` } }) });
        const t = useT(`probe`);
        const words: string[] = [];
        const dates: string[] = [];
        const stops = [watchEffect(() => words.push(t(`greeting`))), watchEffect(() => dates.push(formatDate(Date.UTC(2026, 8, 17))))];
        await setLocale(`pl`);
        await nextTick();
        stops.forEach((stop) => stop());
        expect(words).toEqual([`Hello`, `Cześć`]);
        // The words are CLDR's; what this pins is that there are TWO readings and they differ.
        expect(new Set(dates).size).toBe(2);
    });

    // A `|` message is picked by INDEX, and the index a count maps to is the language's grammar, not English's.
    // vue-i18n's default rule is English's, so without the rules registered in `createI18n` a Polish reader gets
    // "2 plików" where the language wants "2 pliki", and a French one "0 fichiers" where it wants "0 fichier".
    it.each([
        [`pl`, `{count} plik | {count} pliki | {count} plików`, [`0 plików`, `1 plik`, `2 pliki`, `5 plików`, `13 plików`, `22 pliki`]],
        [`fr`, `{count} fichier | {count} fichiers`, [`0 fichier`, `1 fichier`, `2 fichiers`]],
        [`de`, `{count} Datei | {count} Dateien`, [`0 Dateien`, `1 Datei`, `2 Dateien`]],
    ] as const)(`counts in %s as the language does, teens included`, async (locale, forms, counted) => {
        const { registerCatalog, setLocale, t: typed } = await freshI18n();
        const t = typed as unknown as (key: string, values: Record<string, unknown>, plural: number) => string;
        await registerCatalog({
            namespace: `probe`,
            base: { files: `{count} file | {count} files` },
            load: async () => ({ default: { files: forms } }),
        });
        await setLocale(locale);
        const counts = counted.map((words) => Number.parseInt(words, 10));
        expect(counts.map((count) => t(`probe.files`, { count }, count))).toEqual([...counted]);
    });
});
