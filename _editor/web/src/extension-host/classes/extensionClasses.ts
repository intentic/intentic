import { within } from "@intentic/base/async";
import { messageOr } from "@intentic/ui/async";
import { z } from "zod";
import { reportClient } from "../../app/clientDiagnostics";
import { buildId } from "../../app/buildEpoch";
import { EXTENSION_CLASSES_KEY, storedJson, storeJson } from "../../app/storage/browserStorage";
import { sha256Hex } from "../../lib/files/contentHash";
import { classesIn, classesUsed, utilitiesFor, utilityNames } from "./classSheet";

// THE CLASSES AN INSTALLED EXTENSION USES, BROUGHT IN WITH IT (2026-12-27). An extension's bundle carries no utilities of
// its own: it is promised a surface of them (extension-surface.css), 5,600 the app draws nothing with. They stood in the
// app's stylesheet for every window, half of all its rules, and a DevTools open on the page tried each against each
// element it inspected, all the way up its ancestors: 0.6s a click. So the app's sheet holds what the app uses, and this
// adds what a bundle names once there is a bundle.
//
// IN TAILWIND'S ORDER, WHICH IS WHY IT IS NOT A SHEET OF THE MISSING ONES. Two utilities on one element are settled by
// which stands later: with `hidden` in a sheet after the app's, it would win over the app's own `md:flex` everywhere. So
// the sheet added holds the app's utilities and the bundle's as Tailwind wrote them together (extensionClasses.css), and
// takes the place of the app's.

// What each bundle was found to name, by its content, so that a bundle is read through once and not at every start (30-70ms
// each). It is also how the last visit's classes come back before the first paint: a page an extension draws is remembered
// in that extension's classes (@intentic/ui's skeletons), and drawn as that placeholder before any bundle has come.
const FoundSchema = z.object({ build: z.string(), bundles: z.array(z.tuple([z.string(), z.array(z.string())])) });
type Found = z.infer<typeof FoundSchema>;
// Newest first: more than any one sandbox runs, and a few of them visited.
const KEPT_BUNDLES = 40;

const lastFound = (): Found | undefined => storedJson(EXTENSION_CLASSES_KEY, FoundSchema);
// Another build may promise a class this one did not, so what it found is good for the first paint and no more.
const foundByThisBuild = (): Found[`bundles`] => {
    const last = lastFound();
    return last?.build === buildId() ? last.bundles : [];
};
const keepFound = (hash: string, names: string[]): void => {
    const newest: Found[`bundles`] = [[hash, names], ...foundByThisBuild().filter(([of]) => of !== hash)];
    storeJson(EXTENSION_CLASSES_KEY, { build: buildId(), bundles: newest.slice(0, KEPT_BUNDLES) } satisfies Found);
};

// The page has one stylesheet, whichever sandbox it shows: what follows is the page's, and outlives a switch.
// allow(module-state): the page's own stylesheet
let surface: Promise<string> | undefined;
// allow(module-state): the page's own stylesheet
let placed: CSSStyleSheet | undefined;
// The app's own classes, read off its sheet as its utilities are taken out of it. Only ever added to: a dev server writes
// that sheet anew at every save.
const own = new Set<string>();
const named = new Set<string>();

const readSurface = async (): Promise<string> => {
    surface ??= import(`./extensionClasses.css?inline`).then((sheet: { default: string }) => sheet.default);
    try {
        return await surface;
    } catch (error) {
        surface = undefined;
        throw error;
    }
};

interface OwnUtilities {
    readonly sheet: CSSStyleSheet;
    readonly at: number;
    readonly layer: CSSLayerBlockRule;
}

const isUtilities = (rule: CSSRule): rule is CSSLayerBlockRule => rule instanceof CSSLayerBlockRule && rule.name === `utilities`;

const ownUtilities = (): OwnUtilities | undefined => {
    for (const sheet of document.styleSheets) {
        let rules: CSSRule[];
        try {
            rules = [...sheet.cssRules];
        } catch {
            // another origin's sheet cannot be read, and the app's own is never one.
            continue;
        }
        const at = rules.findIndex(isUtilities);
        const layer = rules[at];
        if (layer !== undefined && isUtilities(layer)) {
            return { sheet, at, layer };
        }
    }
    return undefined;
};

const takeNames = (rules: CSSRuleList): void => {
    for (const rule of rules) {
        if (rule instanceof CSSStyleRule) {
            classesIn(rule.selectorText).forEach((name) => own.add(name));
        } else if (rule instanceof CSSGroupingRule) {
            takeNames(rule.cssRules);
        }
    }
};

const place = (css: string): void => {
    const utilities = ownUtilities();
    if (utilities !== undefined) {
        takeNames(utilities.layer.cssRules);
    }
    const sheet = new CSSStyleSheet();
    // With the app's own unknown, all of them: heavier, and right.
    sheet.replaceSync(utilitiesFor(css, own.size === 0 ? utilityNames(css) : new Set([...own, ...named])));
    document.adoptedStyleSheets = [...document.adoptedStyleSheets.filter((other) => other !== placed), sheet];
    placed = sheet;
    // Only once the same rules stand in the new one.
    utilities?.sheet.deleteRule(utilities.at);
};

const provide = (css: string, names: readonly string[]): void => {
    const before = named.size;
    names.forEach((name) => named.add(name));
    if (placed === undefined || named.size > before) {
        place(css);
    }
};

/**
 * Has the page style every class `bundle` names, before the extension draws anything. One that cannot be had costs the
 * extension part of its look, never its run.
 */
export const provideClasses = async (bundle: string): Promise<void> => {
    try {
        const [css, hash] = await Promise.all([readSurface(), sha256Hex(bundle)]);
        let names = foundByThisBuild().find(([of]) => of === hash)?.[1];
        if (names === undefined) {
            names = [...classesUsed(bundle, utilityNames(css))];
            keepFound(hash, names);
        }
        provide(css, names);
    } catch (error) {
        reportClient(`extension.classes`, messageOr(error, String(error)), { level: `warn` });
    }
};

// How long the first paint may wait for the last visit's classes, as for its placeholders (lib/skeletonPersistence.ts).
const RESTORE_BUDGET_MS = 250;
// allow(module-state): the page's own stylesheet
let restoring: Promise<void> | undefined;

/** Starts bringing back what the last visit's extensions used; nothing where it ran none. */
export const readExtensionClassesEarly = (): void => {
    const names = (lastFound()?.bundles ?? []).flatMap(([, of]) => of);
    if (names.length > 0) {
        // A failure is the first bundle's to meet again, and to report.
        restoring ??= readSurface()
            .then((css) => provide(css, names))
            .catch(() => undefined);
    }
};

/** Waits for the above, within the first paint's budget. */
export const restoreExtensionClasses = async (): Promise<void> => {
    if (restoring !== undefined) {
        await within(restoring, RESTORE_BUDGET_MS, undefined);
    }
};

// A save writes the app's sheet anew with its utilities back in it, and may have added a class to either.
if (import.meta.hot) {
    import.meta.hot.accept(`./extensionClasses.css?inline`, (sheet) => {
        if (sheet !== undefined) {
            surface = Promise.resolve(String(sheet[`default`]));
        }
    });
    import.meta.hot.on(`vite:afterUpdate`, () => {
        if (placed !== undefined) {
            void readSurface().then(place);
        }
    });
}
