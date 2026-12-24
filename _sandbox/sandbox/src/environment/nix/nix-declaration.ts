import { readdir, readFile, rm } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { isInside } from "@intentic/base/contained";
import { undefinedIfMissing } from "@intentic/base/errors";
import { writeFileAtomic } from "@intentic/base/fs";
import { statePath } from "../../state-paths.js";

/* THE NIX DECLARATION AS FILES (2026-12-24): `.intentic/config/nix/`, read whole on a parent and put down whole on its
   runner (runners/runner-nix.ts sends it). Paths are relative to the folder, forward slashes. */

export interface NixDeclarationFile {
    readonly path: string;
    readonly bytesBase64: string;
}

const PACKAGES = "packages.nix";
const LOCK = "flake.lock";
// A declaration is a few kilobytes of Nix; a folder past this holds something else, which is not sent in one frame.
const MAX_BYTES = 1024 * 1024;

const nixDir = (root: string): string => statePath(root, ".intentic/config/nix/");

// The folder's regular files; a link is left out, as a `path:` flake would not follow it out of the folder either.
const filesUnder = async (dir: string): Promise<string[]> => {
    const entries = (await readdir(dir, { recursive: true, withFileTypes: true }).catch(undefinedIfMissing)) ?? [];
    return entries
        .filter((entry) => entry.isFile())
        .map((entry) => relative(dir, join(entry.parentPath, entry.name)).split(sep).join("/"))
        .toSorted();
};

/** The workspace's declaration, undefined when it declares no packages.nix. Throws for a folder too large to be one. */
export const readNixDeclaration = async (root: string): Promise<NixDeclarationFile[] | undefined> => {
    const dir = nixDir(root);
    const paths = await filesUnder(dir);
    if (!paths.includes(PACKAGES)) {
        return undefined;
    }
    const files: NixDeclarationFile[] = [];
    let total = 0;
    for (const path of paths) {
        const bytes = await readFile(join(dir, path)).catch(undefinedIfMissing);
        total += bytes?.length ?? 0;
        if (total > MAX_BYTES) {
            throw new Error(`${dir} holds more than ${String(MAX_BYTES / 1024)} KB, too much for a Nix declaration`);
        }
        if (bytes !== undefined) {
            files.push({ path, bytesBase64: bytes.toString("base64") });
        }
    }
    return files;
};

// Everything but the lock, in one string: what decides whether two declarations ask for the same thing.
const asked = (files: readonly NixDeclarationFile[]): string =>
    JSON.stringify(
        files
            .filter((file) => file.path !== LOCK)
            .map((file) => [file.path, file.bytesBase64])
            .toSorted(([a = ""], [b = ""]) => (a < b ? -1 : 1)),
    );

/**
 * Whether what a parent sent may be put down: it names packages.nix, and every path stays inside the folder. The reason
 * it may not, else undefined. Pure.
 */
export const nixDeclarationRefusal = (root: string, files: readonly NixDeclarationFile[]): string | undefined => {
    const dir = nixDir(root);
    const outside = files.find((file) => !isInside(dir, join(dir, file.path)) || join(dir, file.path) === dir);
    if (outside !== undefined) {
        return `a file of the Nix declaration is outside its folder: ${outside.path}`;
    }
    return files.some((file) => file.path === PACKAGES) ? undefined : `the Nix declaration names no ${PACKAGES}`;
};

/**
 * Puts a parent's declaration in place of this workspace's: its files written, any other removed. Left alone when only
 * flake.lock differs: every build relocks it to the image it runs in, so the two sides' locks differ whenever their
 * images do, and one replaced while the boot's rebuild reads it would fail that build.
 */
export const writeNixDeclaration = async (root: string, files: readonly NixDeclarationFile[]): Promise<void> => {
    const dir = nixDir(root);
    const held = await readNixDeclaration(root);
    if (held !== undefined && asked(held) === asked(files)) {
        return;
    }
    for (const file of files) {
        await writeFileAtomic(join(dir, file.path), Buffer.from(file.bytesBase64, "base64"));
    }
    const sent = new Set(files.map((file) => file.path));
    for (const path of await filesUnder(dir)) {
        if (!sent.has(path)) {
            await rm(join(dir, path), { force: true });
        }
    }
};
