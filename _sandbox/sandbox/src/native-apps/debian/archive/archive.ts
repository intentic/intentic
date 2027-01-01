import { parse } from "yaml";
import { APP_LISTING_ID_PATTERN, ARCHIVE_PAGE_SIZE, type AppCategory, type AppFit, type AppListing, type ArchiveAnswer, type ArchiveQuery } from "@intentic/sandbox-contract/schemas/native-apps";
import { opt } from "../../../opt.js";
import { fitFor } from "../fits.js";
import { colorOf } from "../installed.js";
import { type CatalogApp, listingOf } from "../linux-catalog.js";

/* DEBIAN'S OWN APPS WITH A WINDOW (2027-01-01), from the archive's AppStream data (DEP-11), behind the curated recipes.
   A recipe wins when it is the same app. What this offers was not tried here: the fit says so, and it carries no run,
   no pictures and no ticks. Shells, display managers, hardware and partition settings, drivers and input methods are
   left out. The Apps view's poll does not carry this list; a search reads it. */

const SHELL = "A desktop shell or one of its parts.";
const DISPLAY = "The sandbox already has its display.";
const HARDWARE = "System settings for hardware or partitions.";
const KEYBOARD = "Would take over the keyboard.";
const DRIVER = "Hardware the sandbox does not own.";

// Short on purpose. Each pattern is a package name; the type rule already drops shells that are not desktop apps.
const EXCLUSIONS: readonly { readonly pattern: RegExp; readonly reason: string }[] = [
    { pattern: /^gnome-shell(-.+)?$/, reason: SHELL },
    { pattern: /^gnome-session(-.+)?$/, reason: SHELL },
    { pattern: /^plasma-workspace(-.+)?$/, reason: SHELL },
    { pattern: /^plasma-desktop(-.+)?$/, reason: SHELL },
    { pattern: /^xfce4-session$/, reason: SHELL },
    { pattern: /^xfce4-panel$/, reason: SHELL },
    { pattern: /^cinnamon(-session)?$/, reason: SHELL },
    { pattern: /^mate-session$/, reason: SHELL },
    { pattern: /^lxqt-session$/, reason: SHELL },
    { pattern: /^budgie(-.+)?$/, reason: SHELL },
    { pattern: /^phosh(-.+)?$/, reason: SHELL },
    { pattern: /^compizconfig-settings-manager$/, reason: SHELL },
    { pattern: /^picom-conf$/, reason: SHELL },
    { pattern: /^(?:gdm3|sddm|lightdm|xdm|lxdm|slim)$/, reason: DISPLAY },
    { pattern: /^(?:gnome-control-center|systemsettings|budgie-control-center|mate-control-center|gnome-disk-utility|gparted|partitionmanager|gnome-firmware|cpupower-gui|ddcui|corectrl|system-config-printer|nm-connection-editor|cmst|usermode)$/, reason: HARDWARE },
    { pattern: /^calamares(-.+)?$/, reason: HARDWARE },
    { pattern: /^fcitx5?(-.+)?$/, reason: KEYBOARD },
    { pattern: /^kde-config-fcitx$/, reason: KEYBOARD },
    { pattern: /^ibus(-.+)?$/, reason: KEYBOARD },
    { pattern: /^(?:input-pad|xinput-calibrator|keyman)$/, reason: KEYBOARD },
    { pattern: /^nvidia-settings$/, reason: DRIVER },
    { pattern: /^nvidia-driver(-.+)?$/, reason: DRIVER },
];

/** Why this package is not offered in a sandbox; undefined when the rules let it through. Pure. */
export const exclusionOf = (pkg: string): string | undefined => EXCLUSIONS.find((rule) => rule.pattern.test(pkg))?.reason;

const KEPT_LANG = /^(?:en|de|es|fr|pl)(?:[-_]|$)/;
const LOCALE_KEY = /^(?:[a-z]{2,3}(?:[-_][A-Za-z0-9]+)*)$/;
const KEEP_KEY = new Set(["Type", "ID", "Package", "Name", "Summary", "Icon", "Categories", "Launchable", "Url", "Developer", "DeveloperName"]);
const PACKAGE_NAME = /^[a-z0-9][a-z0-9+.-]+$/;
const DESKTOP_ID = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;
const HTTPS = /^https:\/\/[^\s'"`$\\]+$/;
const LANGS = ["en", "de", "es", "fr", "pl"] as const;
type Lang = (typeof LANGS)[number];

export interface ArchiveText {
    readonly C: string;
    readonly en?: string;
    readonly de?: string;
    readonly es?: string;
    readonly fr?: string;
    readonly pl?: string;
}

export interface ArchiveApp {
    readonly id: string;
    readonly name: ArchiveText;
    readonly summary: ArchiveText;
    readonly pkg: string;
    readonly category: AppCategory;
    readonly desktop: string;
    readonly icon?: string;
    readonly homepage?: string;
    readonly publisher?: string;
}

export interface ArchiveIndex {
    readonly apps: readonly ArchiveApp[];
    readonly byId: ReadonlyMap<string, ArchiveApp>;
    readonly catalog: readonly CatalogApp[];
}

export interface ArchiveStats {
    readonly apps: number;
    readonly notApp: number;
    readonly excluded: number;
    readonly unopenable: number;
    readonly curated: number;
    readonly duplicate: number;
}

export interface ArchiveHit {
    readonly listing: AppListing;
    readonly fit: AppFit;
}

export interface ArchiveLookup {
    // Already in memory. Empty until a search or an install has loaded the list: the poll must not start that.
    readonly resident: () => readonly CatalogApp[];
    readonly search: (input: ArchiveQuery) => Promise<ArchiveAnswer>;
    readonly resolve: (id: string) => Promise<CatalogApp | undefined>;
}

export const noArchive: ArchiveLookup = {
    resident: () => [],
    search: async () => ({ hits: [] }),
    resolve: async () => undefined,
};

export interface CuratedRef {
    readonly id: string;
    readonly name: string;
    readonly packages: readonly string[];
}

/** The curated catalog as the overlap check sees it: id, name, and the package that would install it here. Pure. */
export const curatedRefs = (catalog: readonly CatalogApp[]): CuratedRef[] =>
    catalog.map((app) => ({
        id: app.id,
        name: app.name,
        packages: [app.packages.debian, app.sandbox?.vendor?.package].filter((name): name is string => name !== undefined),
    }));

const clip = (text: string, max: number): string => [...text].slice(0, max).join("");

const record = (value: unknown): Record<string, unknown> | undefined =>
    value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : typeof value === "string" ? [value] : []);

const scalar = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value.trim() : undefined);

/** A listing id AppStream's id can be: lower case, `_` written `-`, a trailing `.desktop` dropped. Pure. */
export const listingIdOf = (raw: string): string | undefined => {
    const id = raw.trim().toLowerCase().replaceAll("_", "-").replace(/\.desktop$/, "");
    return APP_LISTING_ID_PATTERN.test(id) ? id : undefined;
};

// Name and Summary keep C and the languages the editor speaks. Other locales are dropped before the parse.
const lighten = (doc: string): string => {
    const out: string[] = [];
    let keep = false;
    for (const line of doc.split("\n")) {
        if (line.startsWith("---")) {
            continue;
        }
        if (/^[A-Za-z]/.test(line)) {
            // split's limit is a count of pieces, not of cuts: "Type: …".split(":", 1) is the whole line.
            const colon = line.indexOf(":");
            const key = colon === -1 ? line : line.slice(0, colon);
            keep = KEEP_KEY.has(key);
            if (keep) {
                out.push(line);
            }
            continue;
        }
        if (!keep || line.trim() === "") {
            continue;
        }
        const nested = /^\s+([A-Za-z0-9_.-]+):/.exec(line)?.[1];
        if (nested !== undefined && (nested === "C" || LOCALE_KEY.test(nested)) && nested !== "C" && !KEPT_LANG.test(nested)) {
            continue;
        }
        out.push(line);
    }
    return out.join("\n");
};

const textMap = (value: unknown): ArchiveText | undefined => {
    if (typeof value === "string") {
        const C = scalar(value);
        return C === undefined ? undefined : { C };
    }
    const map = record(value);
    if (map === undefined) {
        return undefined;
    }
    const C = scalar(map["C"]) ?? scalar(map["en"]) ?? strings(Object.values(map))[0];
    if (C === undefined) {
        return undefined;
    }
    const extra: Partial<Record<Lang, string>> = {};
    for (const lang of LANGS) {
        const exact = scalar(map[lang]);
        const regional = exact ?? Object.entries(map).find(([key]) => key !== "C" && (key === lang || key.startsWith(`${lang}-`) || key.startsWith(`${lang}_`)))?.[1];
        const text = scalar(regional);
        if (text !== undefined) {
            extra[lang] = text;
        }
    }
    return { C, ...extra };
};

const categoryOf = (categories: readonly string[]): AppCategory => {
    if (categories.some((category) => category.endsWith("Game"))) {
        return "games";
    }
    const has = (names: readonly string[]): boolean => categories.some((category) => names.includes(category));
    if (has(["InstantMessaging", "Chat", "IRCClient", "VideoConference", "Telephony"])) {
        return "chat";
    }
    if (has(["Office", "WordProcessor", "Spreadsheet", "Presentation", "Calendar", "ContactManagement", "Email", "Chart", "Finance"])) {
        return "office";
    }
    if (has(["Graphics", "2DGraphics", "3DGraphics", "VectorGraphics", "RasterGraphics", "Photography", "Art", "Publishing"])) {
        return "design";
    }
    if (has(["AudioVideo", "Audio", "Video", "Player", "Music", "AudioVideoEditing", "Recorder", "Mixer"])) {
        return "media";
    }
    return "tools";
};

const desktopOf = (launchable: unknown): string | undefined => {
    const stem = strings(record(launchable)?.["desktop-id"])[0]?.replace(/\.desktop$/, "");
    return stem !== undefined && DESKTOP_ID.test(stem) ? stem : undefined;
};

const publisherOf = (data: Record<string, unknown>): string | undefined => {
    const named = textMap(data["DeveloperName"])?.C;
    const nested = textMap(record(data["Developer"])?.["name"])?.C;
    const text = named ?? nested;
    return text === undefined ? undefined : clip(text, 80);
};

const homepageOf = (data: Record<string, unknown>): string | undefined => {
    const page = strings(record(data["Url"])?.["homepage"])[0] ?? scalar(record(data["Url"])?.["homepage"]);
    return page !== undefined && HTTPS.test(page) ? page : undefined;
};

// Only a file name in the signed icon tarball. Never follow a remote URL from the metadata.
const iconOf = (value: unknown): string | undefined => {
    const cached = record(value)?.["cached"];
    if (!Array.isArray(cached)) {
        return undefined;
    }
    for (const candidate of cached) {
        const item = record(candidate);
        if (item?.["width"] === 64 && item["height"] === 64) {
            return scalar(item["name"]);
        }
    }
    return undefined;
};

// The dock skips Terminal=true. DEP-11 usually omits that flag, so keep the verified terminal entries
// by desktop id, not by package: Emacs, for example, also ships a graphical launcher.
const TERMINAL_ENTRIES = new Set([
    "emacs-term", "far2l-tty", "far2ledit-tty", "jmacs", "joe", "jpico", "jstar", "mc", "mcedit", "nbsdgames",
    "org.bpython-interpreter.bpython", "vim",
]);

const readApp = (data: unknown): { readonly app: ArchiveApp } | { readonly skip: "excluded" | "unopenable" } => {
    const doc = record(data);
    if (doc === undefined || doc["Type"] !== "desktop-application") {
        return { skip: "unopenable" };
    }
    const pkg = scalar(doc["Package"]);
    if (pkg === undefined || pkg.length > 64 || !PACKAGE_NAME.test(pkg)) {
        return { skip: "unopenable" };
    }
    const excluded = exclusionOf(pkg);
    if (excluded !== undefined) {
        return { skip: "excluded" };
    }
    const id = typeof doc["ID"] === "string" ? listingIdOf(doc["ID"]) : undefined;
    const desktop = desktopOf(doc["Launchable"]);
    const categories = strings(doc["Categories"]);
    if (categories.includes("ConsoleOnly") || (desktop !== undefined && TERMINAL_ENTRIES.has(desktop))) {
        return { skip: "excluded" };
    }
    const name = textMap(doc["Name"]);
    const summary = textMap(doc["Summary"]) ?? name;
    if (id === undefined || desktop === undefined || name === undefined || summary === undefined) {
        return { skip: "unopenable" };
    }
    return {
        app: {
            id,
            name,
            summary,
            pkg,
            category: categoryOf(categories),
            desktop,
            ...opt("icon", iconOf(doc["Icon"])),
            ...opt("homepage", homepageOf(doc)),
            ...opt("publisher", publisherOf(doc)),
        },
    };
};

const sameName = (app: ArchiveApp, name: string): boolean => {
    const wanted = name.trim().toLocaleLowerCase();
    if (wanted === "") {
        return false;
    }
    return [app.name.C, app.name.en, app.name.de, app.name.es, app.name.fr, app.name.pl].some((each) => each?.trim().toLocaleLowerCase() === wanted);
};

/** Whether a curated recipe is this same app, by id, desktop id, package or name. Not by the last piece of a reverse-DNS id. Pure. */
export const coveredBy = (app: ArchiveApp, curated: readonly CuratedRef[]): boolean =>
    curated.some((row) => row.id === app.id || app.desktop.toLowerCase() === row.id || row.packages.includes(app.pkg) || sameName(app, row.name));

const desktopDoc = (doc: string): boolean => {
    let seen = 0;
    for (const line of doc.split("\n")) {
        if (line.startsWith("Type:")) {
            return line.startsWith("Type: desktop-application");
        }
        if (line.startsWith("---") || line.trim() === "") {
            continue;
        }
        if (++seen > 8) {
            return false;
        }
    }
    return false;
};

/** One Components YAML file into the apps a sandbox can offer, recipes already removed. Pure. */
export const parseDep11 = (text: string, curated: readonly CuratedRef[]): { readonly index: ArchiveIndex; readonly stats: ArchiveStats } => {
    const stats = { apps: 0, notApp: 0, excluded: 0, unopenable: 0, curated: 0, duplicate: 0 };
    const apps: ArchiveApp[] = [];
    const catalog: CatalogApp[] = [];
    const seen = new Set<string>();
    // `$` matches a line end only with `m`. Without it, a `---` between apps never splits.
    for (const doc of text.split(/\n(?=---[ \t]*$)/m)) {
        if (!desktopDoc(doc)) {
            stats.notApp += 1;
            continue;
        }
        let data: unknown;
        try {
            data = parse(lighten(doc));
        } catch {
            stats.unopenable += 1;
            continue;
        }
        const read = readApp(data);
        if ("skip" in read) {
            stats[read.skip] += 1;
            continue;
        }
        if (seen.has(read.app.id)) {
            stats.duplicate += 1;
            continue;
        }
        if (coveredBy(read.app, curated)) {
            stats.curated += 1;
            seen.add(read.app.id);
            continue;
        }
        const row = catalogAppOf(read.app, undefined);
        if (row === undefined) {
            stats.unopenable += 1;
            continue;
        }
        seen.add(read.app.id);
        apps.push(read.app);
        catalog.push(row);
    }
    stats.apps = apps.length;
    return { index: { apps, byId: new Map(apps.map((app) => [app.id, app])), catalog }, stats };
};

/** The name or summary a reader of `lang` sees; C when that language has none. Pure. */
export const textOf = (text: ArchiveText, lang: string | undefined): string => {
    const primary = lang?.split("-")[0]?.toLowerCase();
    if (primary === "en" || primary === "de" || primary === "es" || primary === "fr" || primary === "pl") {
        const local = text[primary];
        if (local !== undefined && local.trim() !== "") {
            return local;
        }
    }
    return text.C;
};

const lineOf = (text: string): string => text.replace(/\s+/g, " ").trim();

/** The catalog row of one Debian app, in `lang` (C when omitted). Undefined when it cannot be a listing. Pure. */
export const catalogAppOf = (app: ArchiveApp, lang: string | undefined): CatalogApp | undefined => {
    const name = clip(lineOf(textOf(app.name, lang)), 80);
    const full = lineOf(textOf(app.summary, lang)) || name;
    const summary = full.length <= 80 ? full : `${full.slice(0, 79).replace(/\s+\S*$/u, "").replace(/[\uD800-\uDBFF]$/, "")}…`;
    if (name === "" || summary === "") {
        return undefined;
    }
    return {
        id: app.id,
        name,
        summary,
        category: app.category,
        ...opt("publisher", app.publisher),
        ...opt("homepage", app.homepage),
        mark: { color: colorOf(name) },
        builds: ["linux"],
        packages: { debian: app.pkg },
        sandbox: { debian: app.pkg, desktop: [app.desktop] },
    };
};

const versionOf = (version: string | undefined): string | undefined => {
    const text = version?.trim();
    return text === undefined || text === "" ? undefined : clip(text, 80);
};

/** One search hit. `archive` is set and nothing about a run is: nobody tried this here. Pure. */
export const hitOf = (app: ArchiveApp, version: string | undefined, lang: string | undefined, png?: Buffer): ArchiveHit | undefined => {
    const row = catalogAppOf(app, lang);
    if (row === undefined) {
        return undefined;
    }
    const shown = versionOf(version);
    return {
        listing: {
            ...listingOf(row),
            mark: { ...row.mark, ...opt("image", png === undefined ? undefined : `data:image/png;base64,${png.toString("base64")}`) },
        },
        fit: {
            ...fitFor(row, { gpu: true, arch: "amd64" }, undefined),
            archive: shown === undefined ? {} : { version: shown },
        },
    };
};

/** Installed apps the curated catalog does not know, once the Debian list is already in memory. Pure. */
export const installedFromArchive = (
    catalog: readonly CatalogApp[],
    held: readonly { readonly listing: CatalogApp | undefined; readonly version: string | undefined }[],
    machine: { readonly gpu: boolean; readonly arch: string },
): { readonly listings: AppListing[]; readonly fits: AppFit[] } => {
    const known = new Set(catalog.map((app) => app.id));
    const listings: AppListing[] = [];
    const fits: AppFit[] = [];
    for (const app of held) {
        if (app.listing === undefined || known.has(app.listing.id)) {
            continue;
        }
        known.add(app.listing.id);
        listings.push(listingOf(app.listing));
        const shown = versionOf(app.version);
        fits.push({ ...fitFor(app.listing, machine, undefined), archive: shown === undefined ? {} : { version: shown } });
    }
    return { listings, fits };
};

const haystack = (app: ArchiveApp): string =>
    [app.id, app.pkg, app.name.C, app.name.en, app.name.de, app.name.es, app.name.fr, app.name.pl, app.summary.C, app.summary.en, app.summary.de, app.summary.es, app.summary.fr, app.summary.pl]
        .filter((part) => part !== undefined)
        .join(" ")
        .toLocaleLowerCase();

/** Apps whose name, summary, id or package holds every word, best first. A query under two characters matches nothing. Pure. */
export const searchArchive = (index: ArchiveIndex, query: string, lang: string | undefined): readonly ArchiveApp[] => {
    const q = query.trim().slice(0, 80);
    if (q.length < 2) {
        return [];
    }
    const words = q.toLocaleLowerCase().split(/\s+/u).filter((word) => word !== "");
    const wanted = q.toLocaleLowerCase();
    const found: { readonly app: ArchiveApp; readonly score: number; readonly shown: string }[] = [];
    for (const app of index.apps) {
        const text = haystack(app);
        if (!words.every((word) => text.includes(word))) {
            continue;
        }
        const shown = textOf(app.name, lang).toLocaleLowerCase();
        const score = shown === wanted ? 400 : shown.startsWith(wanted) ? 300 : app.pkg === wanted || app.id === wanted ? 200 : shown.includes(wanted) ? 100 : 1;
        found.push({ app, score, shown });
    }
    return found
        .toSorted((a, b) => b.score - a.score || a.shown.localeCompare(b.shown))
        .map((item) => item.app);
};

/** Rank before slicing so every page follows the same order. Only the returned page needs versions and icons. */
export const archivePage = (index: ArchiveIndex, { q, lang, offset = 0 }: ArchiveQuery) => {
    const matches = searchArchive(index, q ?? "", lang);
    return { apps: matches.slice(offset, offset + ARCHIVE_PAGE_SIZE), total: matches.length };
};
