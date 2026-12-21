import { downloadOf } from "./apt-status.js";
import type { CatalogApp } from "./linux-catalog.js";
import type { LinuxAppsSystem } from "./linux-system.js";

/* EACH LISTING'S DOWNLOAD HERE (2026-12-21), for the size beside its Install button: counted in the background one
   package at a time with apt's --print-uris, once the package lists have been read and while no job holds apt, and
   counted again after any job ends, since an install changes what the next one would fetch. */

export interface Sizes {
    // Bytes apt would fetch for this package; undefined until counted, or when nothing is left to fetch.
    readonly of: (name: string) => number | undefined;
    // Counts what is not counted yet, unless a count is running.
    readonly sweep: () => void;
    readonly forget: () => void;
}

export const createSizes = (system: Pick<LinuxAppsSystem, "apt" | "listsRead" | "publish">, catalog: readonly CatalogApp[], busy: () => boolean): Sizes => {
    const sizes = new Map<string, number>();
    let sizing: Promise<void> | undefined;
    const count = async (): Promise<void> => {
        if (!(await system.listsRead())) {
            return;
        }
        for (const listing of catalog) {
            const name = listing.packages.debian;
            if (name === undefined || sizes.has(name) || busy()) {
                continue;
            }
            const ran = await system.apt(["install", "-y", "-qq", "--no-install-recommends", "--print-uris", name], () => undefined).done;
            if (ran.code === 0) {
                sizes.set(name, downloadOf(ran.output).bytes);
            }
        }
        system.publish();
    };
    return {
        of: (name) => sizes.get(name) || undefined,
        sweep: () => {
            sizing ??= count()
                // allow(silent-catch): a count apt refused leaves those sizes unknown, drawn as no size; the next job's end counts again.
                .catch(() => undefined);
        },
        forget: () => {
            sizes.clear();
            sizing = undefined;
        },
    };
};
