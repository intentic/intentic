import { join } from "node:path";
import { extensionIdOf } from "@intentic/extension-manifest";
import { cachedEnabledExtensions } from "../capabilities/contributions.js";
import type { ExtensionHost } from "../capabilities/extension-inventory/installed-extensions.js";
import type { SecretVault } from "../capabilities/credentials/secret-vault.js";
import { readAllExtensionSettings } from "../extensions/extension-settings.js";

// Which folders hold notes agents look up: what the enabled extensions declare (`contributes.notes`), each at the folder
// it declares or the one its own setting points at.

export type NoteFoldersDeps = ExtensionHost & { readonly extensionSecretVault: SecretVault };

export interface NoteFolder {
    // Relative to the workspace, forward-slash, no trailing slash.
    readonly folder: string;
    readonly extension: string;
    // Whether notes nobody opens leave it: the declared folder alone. One the setting points at may be a vault its owner
    // keeps for themselves, where not being opened by an agent says nothing.
    readonly managed: boolean;
    readonly reader: string | undefined;
}

// The setting's folder as the extension's own command reads it: anything that is no folder inside the workspace falls back
// to the declared one, which is then managed, being where the notes really are.
const pointedAt = (value: unknown): string | undefined => {
    const folder = typeof value === "string" ? value.trim().replace(/^\.\//u, "").replace(/\/+$/u, "") : "";
    return folder === "" || folder.startsWith("/") || folder.split("/").includes("..") ? undefined : folder;
};

export const noteFolders = async (deps: NoteFoldersDeps): Promise<NoteFolder[]> => {
    const keepers = (await cachedEnabledExtensions(deps)).filter((extension) => extension.manifest.contributes?.notes !== undefined);
    if (keepers.length === 0) {
        return [];
    }
    const stored = await readAllExtensionSettings(deps.workspace.root, deps.extensionSecretVault);
    const folders = new Map<string, NoteFolder>();
    for (const { manifest } of keepers) {
        const notes = manifest.contributes?.notes;
        if (notes === undefined) {
            continue;
        }
        const extension = extensionIdOf(manifest);
        const pointed = notes.setting === undefined ? undefined : pointedAt(stored[extension]?.[notes.setting]);
        const folder = pointed ?? notes.folder;
        // Two extensions on one folder are one list; it is managed only if both would have it so.
        const managed = folder === notes.folder && (folders.get(folder)?.managed ?? true);
        folders.set(folder, { folder, extension: folders.get(folder)?.extension ?? extension, managed, reader: notes.reader ?? folders.get(folder)?.reader });
    }
    return [...folders.values()];
};

/** The folders alone, for a reader that only asks whether a file is a note. */
export const noteFolderNames = async (deps: NoteFoldersDeps): Promise<string[]> => (await noteFolders(deps)).map(({ folder }) => folder);

export const inFolder = (folder: string, path: string): boolean => path.startsWith(`${folder}/`);

export const noteFolderPath = (root: string, folder: string): string => join(root, folder);
