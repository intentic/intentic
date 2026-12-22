import { computed, type ComputedRef, shallowRef, toRaw, watch, type App } from "vue";
import { createI18n, type TranslateOptions } from "vue-i18n";
import { definePreference } from "../composables/preference.js";
import { setFormatLocale } from "../lib/format.js";
import { BASE_LOCALE, isLocale, type Locale, LOCALE_KEY, negotiate } from "./locales.js";

/** A slice of the message tree as it is authored: nested objects down to strings. */
export type MessageTree = { readonly [key: string]: string | MessageTree };

/**
 * One package's contribution to the message tree. `base` is compiled in, every other language is one chunk fetched
 * on demand, so shipping a fifth language costs the app's initial bundle nothing.
 */
export interface Catalog {
    /**
     * Where this slice mounts, dotted (`ui`, `ext.projects`). Omitted means the root, which only the app itself
     * uses — everything else is namespaced, so two packages can never claim the same key.
     */
    readonly namespace?: string;
    /** The `en` messages, imported statically: the fallback for a key no other language has yet must never be a fetch. */
    readonly base: MessageTree;
    /** One chunk per language. Called at most once per language, and never for `en`. */
    readonly load: (locale: Exclude<Locale, typeof BASE_LOCALE>) => Promise<{ readonly default: MessageTree }>;
}

// One global composition-mode instance: useT() in components and t in modules access it directly, so bare createApp tests need no plugin.
// Disable globalInjection and component-local messages; installI18n only registers i18n-t.
// Keep the runtime message compiler: installed extensions bring JSON catalogs unknown at build time.
// registerCatalog assembles slices with mergeLocaleMessage; an initial messages literal would require every augmented package slice.

// A `|` message is chosen by INDEX, and the index a count maps to is the language's own grammar. vue-i18n's default
// rule is English's — one form for 1, another for everything else — which is right for German and Spanish and wrong
// for the other two. Only languages that disagree with it are listed; a language absent here gets the default.
const pluralRules = {
    // Three forms, because Polish has three: "1 plik", "2 pliki", "5 plików". The teens are the exception the
    // modulo-10 test alone gets wrong — 12, 13, 14 take the third form, while 22, 23, 24 take the second.
    pl: (choice: number, choicesLength: number): number => {
        const count = Math.abs(choice);
        if (count === 1) {
            return 0;
        }
        // A message a translator wrote with two forms only: keep the second for everything that is not exactly one,
        // rather than indexing past the end of what it carries.
        if (choicesLength < 3) {
            return 1;
        }
        const tens = count % 10;
        const hundreds = count % 100;
        return tens >= 2 && tens <= 4 && !(hundreds >= 12 && hundreds <= 14) ? 1 : 2;
    },
    // French counts zero as singular — "0 fichier", not "0 fichiers" — which is the one place it parts from English.
    fr: (choice: number): number => (Math.abs(choice) <= 1 ? 0 : 1),
};

const i18n = createI18n({
    legacy: false,
    globalInjection: false,
    locale: BASE_LOCALE,
    fallbackLocale: BASE_LOCALE,
    // A translation holds a subset of `en`, so falling back is normal; a key no catalog has is i18n-keys.mjs's to refuse.
    missingWarn: false,
    fallbackWarn: false,
    pluralRules,
});

// WORDS ALREADY SAID, kept by key for the language on screen (2026-12-22). vue-i18n finds a message anew on every call: it
// walks the tree through a deep reactive proxy, noting each step for the render that asked, then builds the message's
// context and runs its compiled form. That is a few microseconds, and going back to the board asked 5,900 times, most of
// them for a table of labels one of which was wanted. A message asked for with no values reads the same every time, so it
// is found once, and the render that asks notes this one ref.
//
// Only a message the language itself has is kept: one that fell back to English, or that no catalog has yet, may read
// otherwise once its catalog arrives, and vue-i18n's own reading is what wakes the render then.
const said = shallowRef<ReadonlyMap<string, string>>(new Map());
const forget = (): void => {
    said.value = new Map();
};

const catalogs = new Set<Catalog>();

// Chunks already in the tree, keyed language-and-namespace, so a catalog that arrives after boot (an extension
// activating) fetches only what it is missing, and two callers asking at once share one fetch.
const merged = new Map<string, Promise<void>>();

const slotOf = (locale: Locale, catalog: Catalog): string => `${locale}/${catalog.namespace ?? ``}`;

// A dotted namespace has to become real nesting: vue-i18n resolves `ext.projects.title` by walking the tree, so a
// literal `"ext.projects"` key would never be found.
const nest = (namespace: string | undefined, tree: MessageTree): MessageTree =>
    namespace === undefined ? tree : namespace.split(`.`).reduceRight<MessageTree>((inner, key) => ({ [key]: inner }), tree);

// vue-i18n types this argument against the augmented schema, and a catalog is by definition a slice that schema has
// not seen yet — an extension's, or the app's own before its `declare module` block is in the program. So the tree
// crosses the boundary untyped, and `t`'s key checking is what re-establishes safety on the way out. Derived from
// the function rather than written out, so the cast cannot drift from whatever signature the library actually has.
type MergeableMessages = Parameters<typeof i18n.global.mergeLocaleMessage>[1];
type SettableMessages = Parameters<typeof i18n.global.setLocaleMessage>[1];

// The plain words of every message merged so far, for `staticCopy`. Collected on the way in, from the tree a catalog
// hands over, so nothing has to read vue-i18n's store back out.
const words = new Set<string>();

// A message with a placeholder, a link to another message or an escape renders to something the catalog does not
// spell out, so it is left out. A reader of `words` treats text it lacks as not ours, which is the safe direction.
const RENDERS_DIFFERENTLY = /[{}@]/;

// A message whose only syntax is named or numbered placeholders (`{count}`, `{0}`) is our sentence around values that
// came from somewhere, kept apart for `copyTemplates`. Links (`@:`) and literal escapes (`{'{'}`) stay out of both sets.
const PLACEHOLDER = /\{\s*[\w.]+\s*\}/g;
const templates = new Set<string>();

const isMessage = (node: string | MessageTree): node is string => typeof node === `string`;

// An extension's catalog is JSON from outside this repository, so a value that is neither a string nor an object
// (a null, say) is skipped rather than allowed to break the registration.
const isTree = (node: string | MessageTree): node is MessageTree => typeof node === `object` && node !== null;

// `|` separates the forms of a plural message, and each form is a sentence a reader can be shown.
const collect = (tree: MessageTree): void => {
    for (const node of Object.values(tree)) {
        if (isTree(node)) {
            collect(node);
        } else if (isMessage(node)) {
            for (const form of node.split(`|`)) {
                const plain = form.replace(/\s+/g, ` `).trim();
                if (plain === ``) {
                    continue;
                }
                if (!RENDERS_DIFFERENTLY.test(plain)) {
                    words.add(plain);
                } else if (!RENDERS_DIFFERENTLY.test(plain.replace(PLACEHOLDER, ``))) {
                    templates.add(plain);
                }
            }
        }
    }
};

// Trees merged but not yet collected into `words` and `templates`. Collecting walks every message, and the app's own
// catalog is ~15,000 of them: done as each catalog merged, it took ~34 ms of the start in a profile at 4x CPU throttling,
// for sets only session replay reads, and only once a recording starts. So the walk waits for the first reader.
const uncollected: MessageTree[] = [];

const collected = (): void => {
    for (const tree of uncollected.splice(0)) {
        collect(tree);
    }
};

// A MERGE DEEP-COPIES THE TREE INTO A REACTIVE STORE: vue-i18n keeps its messages in a deep `ref`, so merging the app's
// own catalog wrote its ~15,000 messages one proxied property at a time, ~8 ms of the start in a profile without CPU
// throttling. Catalogs sit side by side at the top of the tree (the app's at the root, every other under its namespace),
// so one whose top-level keys are all new to the language is laid beside what is there as it is, with no walk; one that
// shares a top-level key (two extensions under `ext`) is merged into it as before.
const merge = (locale: Locale, catalog: Catalog, tree: MessageTree): void => {
    const slice = nest(catalog.namespace, tree);
    const held: MessageTree = toRaw(i18n.global.getLocaleMessage(locale));
    if (Object.keys(slice).some((key) => Object.hasOwn(held, key))) {
        // SAFETY: a catalog is a slice the augmented schema has not seen (MergeableMessages, above); `t` checks keys on the way out.
        i18n.global.mergeLocaleMessage(locale, slice as MergeableMessages);
    } else {
        // SAFETY: the same slice beside the language's messages as they stand, which is all the tree vue-i18n held before.
        i18n.global.setLocaleMessage(locale, { ...held, ...slice } as SettableMessages);
    }
    uncollected.push(tree);
};

/**
 * Every message of every language loaded so far that renders as written, with its whitespace collapsed. It is for a
 * reader that must tell the app's own wording from what a person, an agent or the workspace put on screen: text found
 * here was written by us and reads the same for everyone, and text that is not could be anyone's. Session replay uses it
 * to keep the interface legible while it masks the rest (web/src/app/replayPrivacy.ts).
 */
export const staticCopy = (): ReadonlySet<string> => {
    collected();
    return words;
};

/**
 * Every loaded message whose only syntax is placeholders, as written (`{count} files changed`) with its whitespace
 * collapsed: the app's own wording around values it did not write. Session replay keeps the wording and judges each value
 * on its own (web/src/app/replayPrivacy.ts). Grows as catalogs arrive, like `staticCopy`.
 */
export const copyTemplates = (): ReadonlySet<string> => {
    collected();
    return templates;
};

const fetchInto = (locale: Locale, catalog: Catalog): Promise<void> => {
    const slot = slotOf(locale, catalog);
    const running = merged.get(slot);
    if (running !== undefined) {
        return running;
    }
    const job = catalog.load(locale as Exclude<Locale, typeof BASE_LOCALE>).then((module) => merge(locale, catalog, module.default));
    merged.set(slot, job);
    return job;
};

/** The language the reader has chosen. Changing it starts a fetch; nothing on screen moves until that fetch lands. */
const preference = definePreference<Locale>({
    key: LOCALE_KEY,
    // No stored choice means the browser's own preference order decides, which is what the pre-paint script in
    // index.html does with the same function.
    read: (raw) => (isLocale(raw) ? raw : negotiate(globalThis.navigator?.languages ?? [])),
    write: (value) => value,
});

/** The language on screen. Trails `preference` by exactly one chunk fetch, and never leads it. */
export const activeLocale: ComputedRef<Locale> = computed(() => i18n.global.locale.value as Locale);

const activate = async (locale: Locale): Promise<void> => {
    await Promise.all([...catalogs].map((catalog) => fetchInto(locale, catalog)));
    // A choice made while this one was in flight wins: a slow fetch resolving late must not repaint the language
    // the reader has already moved on from.
    if (preference.value !== locale) {
        return;
    }
    // THE ONLY PLACE THE VISIBLE LANGUAGE CHANGES, and it runs in one tick after every message is in hand. Swapping
    // the locale before the fetch is what makes an app flash keys, or English, on its way to the right words.
    i18n.global.locale.value = locale;
    forget();
    setFormatLocale(locale);
    globalThis.document?.documentElement.setAttribute(`lang`, locale);
};

// Another window changing the language reaches this ref through BroadcastChannel; it has to load and swap here too.
// Caught, unlike `setLocale`'s promise, because nobody is holding this one: a chunk that fails to arrive leaves the
// reader in the language already on screen, which is the same outcome as one still in flight.
watch(preference, (locale) => void activate(locale).catch(() => undefined));

/**
 * Adds a package's messages to the tree. `en` is live the moment this returns; the promise resolves once the
 * reader's actual language has been fetched, which is what a caller rendering the new strings must await.
 */
export const registerCatalog = (catalog: Catalog): Promise<void> => {
    catalogs.add(catalog);
    merge(BASE_LOCALE, catalog, catalog.base);
    // The same slice again (an extension updated in place, a hot reload) may word a key that was already said otherwise.
    if (merged.has(slotOf(BASE_LOCALE, catalog))) {
        forget();
    }
    merged.set(slotOf(BASE_LOCALE, catalog), Promise.resolve());
    // Keyed on the CHOICE, not on what is painted: registration happens while modules import, before the boot below
    // has swapped anything, and starting the fetch here means it is already in flight when the boot awaits it.
    return preference.value === BASE_LOCALE ? Promise.resolve() : fetchInto(preference.value, catalog);
};

/** Change language. Persists the choice, mirrors it to every other window, and repaints once — never before. */
export const setLocale = (locale: Locale): Promise<void> => {
    preference.value = locale;
    // `watch` above has already started this same activation; `fetchInto` dedupes, so both await one fetch.
    return activate(locale);
};

/**
 * Brings the stored language on screen. Call once from `main.ts` and AWAIT IT BEFORE MOUNTING: that await is the
 * whole no-flicker guarantee on a cold load, and it costs nothing for a reader who is on `en`.
 */
export const startI18n = (): Promise<void> => activate(preference.value);

export const installI18n = (app: App): void => {
    app.use(i18n);
};

/**
 * Translating one of this app's own keys. Any string is taken, as vue-i18n's own `t` does; the gate on a key no catalog
 * has is `_tools/checks/i18n-keys.mjs`.
 *
 * Written out rather than `typeof i18n.global.t`, whose every overload takes `Key | ResourceKeys`: a union with each of
 * the app's ~15,000 keys, which TypeScript built again for every key at 18,000 calls and which refused nothing. It was
 * much of the editor's vue-tsc, 10 GB on 2026-12-22, when CI's memory guard killed the verify jobs running it.
 */
export interface TypedT {
    (key: string): string;
    (key: string, plural: number, options?: TranslateOptions): string;
    (key: string, values: Record<string, unknown>, more?: number | TranslateOptions): string;
}

/**
 * Translating someone else's. An extension's catalog belongs to its own package, so the host's schema has never seen
 * its keys and no amount of typing here could check them — the honest shape is a string.
 *
 * `plural` picks between the forms a message separates with `|`, and is the count the message also interpolates.
 */
export type LooseT = (key: string, values?: Record<string, unknown>, plural?: number) => string;

// Every argument is handed on only when it was given: vue-i18n reads a present-but-undefined one as an empty set of values.
const speak = ((key: string, ...values: readonly unknown[]): string => {
    if (values.length > 0) {
        // Its overloads take no list of arguments, and which of them was meant is the caller's to have said.
        return Reflect.apply(i18n.global.t, i18n.global, [key, ...values]) as string;
    }
    const kept = said.value;
    const known = kept.get(key);
    if (known !== undefined) {
        return known;
    }
    const found = i18n.global.t(key);
    if (i18n.global.te(key, i18n.global.locale.value)) {
        // SAFETY: the map this module made; readers get it read-only, and filling it changes no answer already given.
        (kept as Map<string, string>).set(key, found);
    }
    return found;
}) as TypedT;

/**
 * The translator. With no argument it is the app's own, typed against `en`; with a namespace it is bound to someone
 * else's slice, so an extension writes `t("title")` for what lands at `ext.projects.title`.
 *
 * Not a Vue hook despite the name — it reads a module singleton, so it is equally callable from a plain module,
 * which is how an extension binds one `t` once instead of in every component.
 */
export function useT(): TypedT;
export function useT(namespace: string): LooseT;
export function useT(namespace?: string): TypedT | LooseT {
    if (namespace === undefined) {
        return speak;
    }
    // The one cast in this module, and it buys the line above: `t` is typed to the app's own key union, and an
    // extension's keys are by definition outside it.
    const translate = speak as unknown as LooseT;
    // Each argument is passed only when there is one: vue-i18n reads a present-but-undefined second argument as an
    // empty interpolation set, not as an absent one, and a third as plural form zero.
    return (key: string, values?: Record<string, unknown>, plural?: number): string => {
        const path = `${namespace}.${key}`;
        if (plural !== undefined) {
            return translate(path, values ?? {}, plural);
        }
        return values === undefined ? translate(path) : translate(path, values);
    };
}

/** Translate outside a component — a router guard, a notice, a plain module. Reads the language live at call time. */
export const t: TypedT = speak;

export { BASE_LOCALE, isLocale, type Locale, LOCALE_CODES, LOCALE_KEY, LOCALES, negotiate } from "./locales.js";
