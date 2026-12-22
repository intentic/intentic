import { chmod, copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { readDesktopEntry } from "@intentic/desktop-automation/desktop-entries";
import { APPIMAGE_KEY, type AppImagePlaces } from "./installed.js";
import { JobFailure, type JobContext } from "./jobs.js";

/* APPIMAGES, INSTALLED BY UNPACKING THEM (2026-12-21). An AppImage mounts itself with FUSE, which a sandbox container
   does not give it, so it is unpacked once (`--appimage-extract`, which needs no FUSE) and its desktop entry written
   pointing at the unpacked AppRun, where every launcher reads entries:

     /opt/intentic-appimages/<slug>/                                    the unpacked AppImage
     /usr/local/share/applications/intentic-appimage-<slug>.desktop    its entry, marked X-Intentic-AppImage

   Both are the container's, like a .deb installed from a file: a rebuild leaves it out, and the job says so. The file
   came from the owner (uploaded through the Apps view), and unpacking runs its own runtime: installing it is their
   press. */

const APPIMAGE_PREFIX = "intentic-appimage-";

export const APPIMAGE_PLACES: AppImagePlaces = { apps: "/opt/intentic-appimages", entries: "/usr/local/share/applications" };

export const appImageEntryPath = (places: AppImagePlaces, slug: string): string => join(places.entries, `${APPIMAGE_PREFIX}${slug}.desktop`);

/** A folder name for an app, from its desktop id or file name: lowercase letters, digits and dashes. Pure. */
export const slugOf = (name: string): string =>
    name
        .toLowerCase()
        .replace(/\.appimage$/, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 48)
        .replace(/-+$/, "") || "app";

// An Exec argument quoted as the Desktop Entry Specification quotes: inside double quotes, `"`, `` ` ``, `$` and `\`
// escaped, and each backslash then doubled again for the string value's own escaping.
const quoted = (path: string): string => `"${path.replace(/(["`$\\])/g, "\\$1")}"`.replaceAll("\\", "\\\\");

/** The entry this source writes for an unpacked AppImage. Pure. */
export const appImageEntry = (fields: {
    readonly name: string;
    readonly comment: string | null;
    readonly folder: string;
    readonly icon: string | null;
    readonly slug: string;
}): string =>
    [
        "[Desktop Entry]",
        "Type=Application",
        `Name=${fields.name.replace(/\n/g, " ")}`,
        ...(fields.comment === null ? [] : [`Comment=${fields.comment.replace(/\n/g, " ")}`]),
        `Exec=${quoted(join(fields.folder, "AppRun"))} %U`,
        ...(fields.icon === null ? [] : [`Icon=${fields.icon}`]),
        "Terminal=false",
        `${APPIMAGE_KEY}=${fields.slug}`,
        "",
    ].join("\n");

const ICON_TYPES = [".png", ".svg"];

// The icon an AppImage carries: the one its entry names, at its top level, or the .DirIcon every AppImage has.
const iconIn = async (folder: string, named: string | null): Promise<string | null> => {
    const top = await readdir(folder).catch((): string[] => []);
    if (named !== null) {
        const base = ICON_TYPES.includes(extname(named)) ? named.slice(0, -extname(named).length) : named;
        const found = ICON_TYPES.map((type) => `${base}${type}`).find((file) => top.includes(file));
        if (found !== undefined) {
            return join(folder, found);
        }
    }
    const dirIcon = join(folder, ".DirIcon");
    const head = await readFile(dirIcon).catch(undefinedIfMissing);
    // A PNG's signature, or an SVG's text: what an <img> draws (screen-apps.ts takes these two by extension, so the
    // .DirIcon is copied under one).
    if (head === undefined) {
        return null;
    }
    const type = head.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" ? ".png" : head.subarray(0, 512).toString().includes("<svg") ? ".svg" : undefined;
    if (type === undefined) {
        return null;
    }
    const copy = join(folder, `.intentic-icon${type}`);
    await copyFile(dirIcon, copy);
    return copy;
};

/** Unpacks an AppImage into this source's folder and writes its entry; answers the entry's desktop id. */
export const installAppImage = async (context: JobContext, places: AppImagePlaces, file: string): Promise<{ readonly id: string; readonly name: string }> => {
    context.move({ phase: "install", progress: undefined, detail: `Unpacking ${basename(file)}` });
    const apps = places.apps;
    const work = join(apps, `.unpacking-${Date.now().toString(36)}`);
    await mkdir(work, { recursive: true });
    try {
        const image = join(work, "app.AppImage");
        await copyFile(file, image);
        await chmod(image, 0o755);
        const unpacked = await context.command(image, ["--appimage-extract"], work);
        const extracted = join(work, "squashfs-root");
        if (unpacked.code !== 0 || (await stat(join(extracted, "AppRun")).catch(undefinedIfMissing)) === undefined) {
            throw new JobFailure(
                `${basename(file)} did not unpack as an AppImage (exit ${unpacked.code}): only type 2 AppImages, the kind every current one is, unpack without FUSE.`,
                unpacked.output,
            );
        }
        context.check();
        const entryFile = (await readdir(extracted)).find((name) => name.endsWith(".desktop"));
        const text = entryFile === undefined ? "" : await readFile(join(extracted, entryFile), "utf8");
        const read = readDesktopEntry(text, { id: entryFile ?? "", file: entryFile ?? "" }, () => true);
        const name = read.shown ? read.entry.name : basename(file).replace(/\.appimage$/i, "");
        const slug = slugOf(entryFile === undefined ? basename(file) : entryFile.replace(/\.desktop$/, ""));
        const folder = join(apps, slug);
        // The same app again (a newer AppImage of it) replaces the old one.
        await rm(folder, { recursive: true, force: true });
        await rename(extracted, folder);
        const icon = await iconIn(folder, read.shown ? read.entry.icon : null);
        const entryPath = appImageEntryPath(places, slug);
        await mkdir(places.entries, { recursive: true });
        await writeFile(entryPath, appImageEntry({ name, comment: read.shown ? read.entry.note : null, folder, icon, slug }));
        return { id: `${APPIMAGE_PREFIX}${slug}`, name };
    } finally {
        await rm(work, { recursive: true, force: true });
    }
};

/** Takes an unpacked AppImage out: its folder and its entry. */
export const removeAppImage = async (places: AppImagePlaces, folder: string): Promise<void> => {
    const slug = basename(folder);
    await rm(appImageEntryPath(places, slug), { force: true });
    await rm(folder, { recursive: true, force: true });
};
