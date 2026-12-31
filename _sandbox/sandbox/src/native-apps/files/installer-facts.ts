import { open } from "node:fs/promises";
import { extname } from "node:path";
import type { AppBuild, AppFile, AppListing, AppMark } from "@intentic/sandbox-contract/schemas/native-apps";
import { opt } from "../../opt.js";
import { colorOf } from "../debian/installed.js";
import { iconPng } from "./icon-png.js";
import { appName, isNameless, knownApp } from "./known-app.js";
import { type ReadRange, readProgram } from "./pe.js";

/* WHAT AN INSTALLER IS (2026-12-31), for the sheet a press on a downloaded one opens: the app's name, its maker, version and
   picture as the file says them, and whether it is what its ending says at all. A page saved under an installer's name is
   the usual broken download, and is said so here rather than by a wizard that never opens. Nothing of the file is run, and
   nothing it says is checked: where it came from is the sandbox's own word (find-installer.ts). */

// Which system each kind of installer is for.
const BUILDS: Readonly<Record<string, AppBuild>> = {
    ".exe": "windows",
    ".msi": "windows",
    ".msix": "windows",
    ".msixbundle": "windows",
    ".appx": "windows",
    ".appxbundle": "windows",
    // Taken by the Windows apps source: a program that needs no installer, in an archive.
    ".zip": "windows",
    ".deb": "linux",
    ".appimage": "linux",
    ".rpm": "linux",
    ".run": "linux",
    ".sh": "linux",
    ".bundle": "linux",
    ".flatpak": "linux",
    ".flatpakref": "linux",
    ".snap": "linux",
    ".dmg": "macos",
    ".pkg": "macos",
};

export const fileType = (name: string): string => extname(name).toLowerCase();
/** The system an installer is for, by its ending; undefined for a file that installs nothing. */
export const buildOf = (name: string): AppBuild | undefined => BUILDS[fileType(name)];

/** What reading one takes beside the file: the two programs that know Debian's and Windows Installer's packages. */
export interface InstallerReaders {
    // This sandbox's processor as Debian names it.
    readonly arch: string;
    readonly debField: (file: string, field: string) => Promise<string | undefined>;
    // What `file` says of it in one line.
    readonly fileWords: (file: string) => Promise<string | undefined>;
}

type Facts = Pick<AppFile, "name" | "publisher" | "version" | "problem"> & {
    // Every name it goes by, for the catalog.
    readonly names: readonly string[];
    readonly icon?: Buffer | undefined;
};

const NOT_ONE = {
    windows: "This file is not a Windows program, whatever its name says. The download may have failed: try it again.",
    msi: "This file is not a Windows installer, whatever its name says. The download may have failed: try it again.",
    deb: "This file is not a Debian package, whatever its name says. The download may have failed: try it again.",
    appimage: "This file is not an AppImage, whatever its name says. The download may have failed: try it again.",
} as const;

const PROCESSORS: Readonly<Record<string, string>> = { amd64: "Intel and AMD", x86_64: "Intel and AMD", x64: "Intel and AMD", arm64: "ARM", aarch64: "ARM" };
const otherProcessor = (is: string, here: string): string =>
    `It is made for ${PROCESSORS[is] ?? is} processors, and this sandbox runs on ${PROCESSORS[here] ?? here}.`;

const clipped = (text: string | undefined, most: number): string | undefined => (text === undefined || text === "" ? undefined : text.slice(0, most));

const ranges = async <T>(file: string, use: (read: ReadRange) => Promise<T>): Promise<T> => {
    const handle = await open(file, "r");
    try {
        return await use(async (at, length) => {
            const bytes = Buffer.alloc(length);
            const { bytesRead } = await handle.read(bytes, 0, length, at);
            return bytes.subarray(0, bytesRead);
        });
    } finally {
        await handle.close();
    }
};

const programFacts = async (file: string, fallback: string): Promise<Facts> => {
    // A header that points outside the file reads as no program rather than failing the sheet.
    const program = await ranges(file, readProgram).catch(() => undefined);
    if (program === undefined) {
        return { name: fallback, names: [], problem: NOT_ONE.windows };
    }
    const says = (key: string): string | undefined => clipped(program.strings.get(key)?.replaceAll(/\s+/gu, " "), 120);
    const product = says("ProductName");
    const described = says("FileDescription");
    const said = product ?? described;
    return {
        // Installer kits leave their own name where the maker filled nothing in.
        name: said === undefined ? fallback : appName(said),
        names: [product, described].filter((name) => name !== undefined),
        publisher: says("CompanyName"),
        version: says("ProductVersion") ?? says("FileVersion"),
        icon: program.icon,
    };
};

// `file` prints a Windows Installer package's summary as "Key: value" pairs after commas, which a value may hold too.
const summaryField = (words: string, key: string): string | undefined => new RegExp(`(?:^|, )${key}: (.*?)(?=, [A-Z][\\w ]*: |$)`, "u").exec(words)?.[1]?.trim();

const msiFacts = async (file: string, fallback: string, { fileWords }: InstallerReaders): Promise<Facts> => {
    const words = await fileWords(file);
    if (words !== undefined && !words.startsWith("Composite Document File")) {
        return { name: fallback, names: [], problem: NOT_ONE.msi };
    }
    const subject = words === undefined ? undefined : clipped(summaryField(words, "Subject"), 120);
    return { name: subject === undefined ? fallback : appName(subject), names: subject === undefined ? [] : [subject], publisher: clipped(words && summaryField(words, "Author"), 120) };
};

const debFacts = async (file: string, fallback: string, { arch, debField }: InstallerReaders): Promise<Facts> => {
    const [name, version, maintainer, built] = await Promise.all(["Package", "Version", "Maintainer", "Architecture"].map((field) => debField(file, field)));
    if (name === undefined) {
        return { name: fallback, names: [], problem: NOT_ONE.deb };
    }
    return {
        name: name.slice(0, 120),
        names: [name],
        // "Name <address>": the name, or the address where there is no more.
        publisher: clipped(maintainer?.replace(/\s*<[^>]*>\s*$/u, "") || maintainer, 120),
        version: clipped(version, 60),
        ...opt("problem", built === undefined || built === "all" || built === arch ? undefined : otherProcessor(built, arch)),
    };
};

// An ELF program with "AI" and its kind where ELF leaves room; its processor at 18.
const APPIMAGE_FOR: ReadonlyMap<number, string> = new Map([
    [0x3e, "amd64"],
    [0xb7, "arm64"],
]);
const appImageFacts = async (file: string, fallback: string, { arch }: InstallerReaders): Promise<Facts> => {
    const head = await ranges(file, (read) => read(0, 20));
    const isOne = head.length === 20 && head.toString("latin1", 0, 4) === "\u007fELF";
    const built = isOne ? APPIMAGE_FOR.get(head.readUInt16LE(18)) : undefined;
    return {
        name: fallback,
        names: [],
        ...opt("problem", isOne ? (built === undefined || built === arch ? undefined : otherProcessor(built, arch)) : NOT_ONE.appimage),
    };
};

const factsOf = async (file: string, name: string, readers: InstallerReaders): Promise<Facts> => {
    const stem = name.slice(0, name.length - fileType(name).length);
    const fallback = appName(stem).slice(0, 120) || name;
    switch (fileType(name)) {
        case ".exe":
            return await programFacts(file, fallback);
        case ".msi":
            return await msiFacts(file, fallback, readers);
        case ".deb":
            return await debFacts(file, fallback, readers);
        case ".appimage":
            return await appImageFacts(file, fallback, readers);
        default:
            return { name: fallback, names: [] };
    }
};

// A picture of its own is a page of pixels at most: past this the letter stands in.
const MAX_PICTURE_BYTES = 256 * 1024;
const pictureOf = (icon: Buffer | undefined): string | undefined => {
    const png = icon === undefined ? undefined : iconPng(icon);
    return png === undefined || png.length > MAX_PICTURE_BYTES ? undefined : `data:image/png;base64,${png.toString("base64")}`;
};

export interface DescribedInstaller extends Pick<AppFile, "name" | "publisher" | "version" | "listing" | "problem"> {
    readonly mark: AppMark;
}

/** Reads the installer `file`, called `name` and from the site `host`, against the catalog's `listings`. */
export const describeInstaller = async (
    { file, name, host }: { readonly file: string; readonly name: string; readonly host?: string | undefined },
    listings: readonly AppListing[],
    readers: InstallerReaders,
): Promise<DescribedInstaller> => {
    const { names, icon, ...facts } = await factsOf(file, name, readers);
    const listing = listings.find(({ id }) => id === knownApp([...names, name.slice(0, name.length - fileType(name).length)], listings));
    // A package's name is spelled for its manager ("google-chrome-stable"), so the catalog's is said where there is one.
    const named = fileType(name) === ".deb" && listing !== undefined ? listing.name : facts.name;
    // Every other site's is called "install.sh", and its reader knows it by the site.
    const said = host !== undefined && isNameless(named) ? host.replace(/^www\./u, "") : named;
    const image = pictureOf(icon);
    return {
        name: said,
        ...opt("publisher", facts.publisher),
        ...opt("version", facts.version?.slice(0, 60)),
        ...opt("problem", facts.problem),
        ...opt("listing", listing?.id),
        mark: { ...(listing?.mark ?? { color: colorOf(said) }), ...opt("image", image) },
    };
};
