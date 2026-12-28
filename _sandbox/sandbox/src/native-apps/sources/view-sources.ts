import { type ExtensionManifest, extensionIdOf, extensionTitleOf } from "@intentic/extension-manifest";
import {
    type AppCategory,
    AppCategorySchema,
    type AppFit,
    type AppInstall,
    type AppJob,
    type AppKeyInput,
    type AppListing,
    type AppMark,
    type InstalledApp,
    SANDBOX_PLACE,
} from "@intentic/sandbox-contract/schemas/native-apps";
import { appViewsOf, type InstalledExtension, installedExtensions } from "../../capabilities/extension-inventory/installed-extensions.js";
import type { Services } from "../../composition.js";
import { switchExtension } from "../../extensions/extension-switch.js";
import { opt } from "../../opt.js";
import { AppRefusal, type AppSource } from "../source.js";

// AN EXTENSION THAT IS AN APP (2026-12-28): one with a view of the `app` surface stands among the sandbox's programs, under
// its own title and mark, and opens as that view alone. One the image carries is in Get apps like any other listing, where
// getting it switches it on and removing it switches it off: there is nothing to download, and its code and what it keeps
// stay. One installed from a repository is there while it is on, and goes the way it came, from the Extensions page.

// The plate its mark stands on, seen only where it draws none of its own.
const PLATE = "#2b2f3a";
// A listing's line (AppListingSchema); a manifest's may be longer.
const SUMMARY_MAX = 80;

const markOf = ({ art }: ExtensionManifest): AppMark => ({
    color: PLATE,
    ...opt("image", art === undefined ? undefined : `data:image/svg+xml;base64,${Buffer.from(art).toString("base64")}`),
});

const categoryOf = ({ category }: ExtensionManifest): AppCategory => AppCategorySchema.safeParse(category).data ?? "other";

const summaryOf = (manifest: ExtensionManifest): string => {
    const line = manifest.description ?? extensionTitleOf(manifest);
    return line.length <= SUMMARY_MAX ? line : `${line.slice(0, SUMMARY_MAX - 1).trimEnd()}…`;
};

type View = ReturnType<typeof appViewsOf>[number];
const isOffered = (extension: InstalledExtension): boolean => extension.source === "builtin";

const listingOf = ({ manifest }: InstalledExtension, view: View): AppListing => ({
    id: view.id,
    name: view.label,
    summary: summaryOf(manifest),
    category: categoryOf(manifest),
    publisher: manifest.publisher === "intentic" ? "Intentic" : manifest.publisher,
    mark: markOf(manifest),
    builds: ["linux"],
    packages: {},
});

const fitOf = (source: string, view: View): AppFit => ({
    listing: view.id,
    place: SANDBOX_PLACE,
    source,
    build: "linux",
    how: "Comes with the sandbox",
    verdict: "works",
    facts: [],
    shots: [],
    recommended: true,
});

const appOf = (source: string, extension: InstalledExtension, view: View): InstalledApp => ({
    key: `${source}:${view.id}`,
    place: SANDBOX_PLACE,
    source,
    ...opt("listing", isOffered(extension) ? view.id : undefined),
    build: "linux",
    name: view.label,
    mark: markOf(extension.manifest),
    running: false,
    opens: "browsers",
    view: view.id,
    version: extension.manifest.version,
    removable: isOffered(extension),
});

const viewSource = (services: Services, extension: InstalledExtension, views: readonly View[]): AppSource => {
    const id = extensionIdOf(extension.manifest);
    const label = extensionTitleOf(extension.manifest);
    const viewOf = (name: string): View => {
        const found = views.find((view) => view.id === name);
        if (found === undefined) {
            throw new AppRefusal("unknown", `${label} has no app called "${name}".`);
        }
        return found;
    };
    const switched = async (op: AppJob["op"], view: View): Promise<AppJob> => {
        if (!isOffered(extension)) {
            throw new AppRefusal("refused", `${label} is installed and removed on the Extensions page.`);
        }
        await switchExtension(services, extension, op === "install");
        const at = new Date().toISOString();
        return {
            id: `${op}-${view.id}`,
            op,
            place: SANDBOX_PLACE,
            source: id,
            listing: view.id,
            key: `${id}:${view.id}`,
            name: view.label,
            mark: markOf(extension.manifest),
            phase: "done",
            fixable: false,
            startedAt: at,
            updatedAt: at,
        };
    };
    return {
        id,
        label,
        files: [],
        state: async () => ({
            listings: isOffered(extension) ? views.map((view) => listingOf(extension, view)) : [],
            fits: isOffered(extension) ? views.map((view) => fitOf(id, view)) : [],
            installed: extension.enabled ? views.map((view) => appOf(id, extension, view)) : [],
            jobs: [],
        }),
        install: async (input: AppInstall) => switched("install", viewOf(input.listing)),
        open: async ({ key }) => {
            const view = viewOf(key.slice(id.length + 1));
            if (!extension.enabled) {
                throw new AppRefusal("refused", `${view.label} is not installed here.`);
            }
            return { opens: "browsers", view: view.id };
        },
        remove: async ({ key }: AppKeyInput) => switched("remove", viewOf(key.slice(id.length + 1))),
        // It is there or gone by the time a press on it is answered.
        cancel: async () => undefined,
    };
};

/** One source per extension that is an app. One with an app source of its own answers for itself, its views included. */
export const createViewSources = async (services: Services): Promise<AppSource[]> =>
    (await installedExtensions(services)).flatMap((extension) => {
        const views = appViewsOf(extension.manifest);
        return views.length === 0 || extension.manifest.contributes?.appSources !== undefined ? [] : [viewSource(services, extension, views)];
    });
