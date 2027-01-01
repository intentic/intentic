import { createHash } from "node:crypto";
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

/** The file that lists its packages. */
export const NIX_PACKAGES = "packages.nix";
// A nixpkgs attribute, which is all a name taken from somebody else's declaration may be.
export const NIX_ATTR = /^[A-Za-z_][A-Za-z0-9_'-]*(?:\.[A-Za-z_][A-Za-z0-9_'-]*)*$/;
const LOCK = "flake.lock";
// Overlay retirement decisions sit beside the declaration (nix-profile.ts nixKeptPath), never read by Nix.
const KEPT = "keep-in-image.json";
const IGNORED_FILES = new Set([LOCK, KEPT]);
// A declaration is a few kilobytes of Nix; a folder past this holds something else, which is not sent in one frame.
const MAX_BYTES = 1024 * 1024;

const nixDir = (root: string): string => statePath(root, ".intentic/config/nix/");

/** Whether a path under `.intentic/config/nix/` affects what Nix builds (excludes `flake.lock` and `keep-in-image.json`). Pure. */
export const isNixDeclarationFile = (path: string): boolean => !IGNORED_FILES.has(path);

/**
 * Canonical digest (`sha256:<hex>`) of the declaration files that decide what Nix builds: every file except `flake.lock`
 * (relocked to each container's image) and `keep-in-image.json` (overlay metadata). Length-prefixed and path-sorted so
 * ordering never changes it and distinct files never collide. Pure.
 */
export const nixDeclarationHash = (files: readonly NixDeclarationFile[]): string => {
    const hash = createHash("sha256");
    const relevant = files
        .filter((file) => isNixDeclarationFile(file.path))
        .toSorted((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
    for (const file of relevant) {
        const bytes = Buffer.from(file.bytesBase64, "base64");
        hash.update(JSON.stringify(file.path));
        hash.update("\0");
        hash.update(String(bytes.length));
        hash.update("\0");
        hash.update(bytes);
        hash.update("\0");
    }
    return `sha256:${hash.digest("hex")}`;
};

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
    if (!paths.includes(NIX_PACKAGES)) {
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

// Everything but the lock and overlay metadata: what decides whether two declarations ask for the same thing.
const asked = (files: readonly NixDeclarationFile[]): string => nixDeclarationHash(files);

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
    return files.some((file) => file.path === NIX_PACKAGES) ? undefined : `the Nix declaration names no ${NIX_PACKAGES}`;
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
