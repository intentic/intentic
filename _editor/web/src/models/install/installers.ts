// WHICH FILES INSTALL AN APP (2026-12-31), by their endings: a press on one in Downloads offers to install it, as a press on it
// would on anybody's own computer. What each is, and whether anything here takes it, the sandbox says (GET /apps/file).

// Endings nothing else has.
export const INSTALLER_TYPES = [
    `.exe`,
    `.msi`,
    `.msix`,
    `.msixbundle`,
    `.appx`,
    `.appxbundle`,
    `.deb`,
    `.appimage`,
    `.rpm`,
    `.flatpak`,
    `.flatpakref`,
    `.dmg`,
] as const;
const INSTALLERS: ReadonlySet<string> = new Set(INSTALLER_TYPES);
// Installers among what was downloaded, and plain files of a project anywhere else: a script, a test's snapshot, a git bundle.
const DOWNLOADED: ReadonlySet<string> = new Set([`.run`, `.sh`, `.bundle`, `.snap`, `.pkg`]);
const SCRIPTS: ReadonlySet<string> = new Set([`.sh`, `.run`, `.bundle`]);

/** Its ending, lower case with the dot; empty where it has none. */
export const fileType = (name: string): string => {
    const at = name.lastIndexOf(`.`);
    return at <= 0 ? `` : name.slice(at).toLowerCase();
};

/** Whether a file of the workspace installs an app. */
export const isInstaller = (name: string): boolean => INSTALLERS.has(fileType(name));

/** Whether a downloaded file does. */
export const isDownloadedInstaller = (name: string): boolean => isInstaller(name) || DOWNLOADED.has(fileType(name));

/** Whether it is a script that can be read before anybody runs it. */
export const isScript = (name: string): boolean => fileType(name) === `.sh`;

/** Who it is for, where nothing here takes its kind: the word its sheet says why with. */
export type ForeignKind = "rpm" | "flatpak" | "snap" | "mac" | "store" | "script";
const FOREIGN: Readonly<Record<string, ForeignKind>> = {
    ".rpm": `rpm`,
    ".flatpak": `flatpak`,
    ".flatpakref": `flatpak`,
    ".snap": `snap`,
    ".dmg": `mac`,
    ".pkg": `mac`,
    ".msix": `store`,
    ".msixbundle": `store`,
    ".appx": `store`,
    ".appxbundle": `store`,
};
export const foreignKind = (name: string): ForeignKind | undefined => (SCRIPTS.has(fileType(name)) ? `script` : FOREIGN[fileType(name)]);
