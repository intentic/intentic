import { randomBytes } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { CopyKind } from "../kind.js";
import type { AppFamily } from "./apps/family.js";

/* THE INSTALLED PROGRAMS WITH A WINDOW, each with its settings, data and sign-ins: this sandbox's own Linux apps
 * (apps/linux-apps.ts) and the Windows programs beside them (apps/windows-apps.ts). */

/** A folder of its own for one pack, gone once it is let go of. */
export interface PackingRoom {
    readonly room: () => Promise<{ readonly path: string; readonly clear: () => Promise<void> }>;
}

/** `dir` is this daemon's alone: what a pack cut short left in it goes with the first one after a start. */
export const packingRoom = (dir: string): PackingRoom => {
    let swept: Promise<void> | undefined;
    return {
        room: async () => {
            swept ??= rm(dir, { recursive: true, force: true });
            await swept;
            const path = join(dir, randomBytes(8).toString("hex"));
            await mkdir(path, { recursive: true, mode: 0o700 });
            return { path, clear: async () => await rm(path, { recursive: true, force: true }) };
        },
    };
};

/** `families` in the order they are asked; the last owns whatever none before it does. */
export const appKind = (families: readonly AppFamily[], packing: PackingRoom): CopyKind => {
    const familyOf = (id: string): AppFamily => {
        const family = families.find((each) => each.owns(id));
        if (family === undefined) {
            throw new Error("There is no such app.");
        }
        return family;
    };
    return {
        kind: "app",
        // It is installed all the same, and signed in here.
        withoutCredentials: true,
        // They share a package manager.
        oneAtATime: true,
        list: async (listing) => (await Promise.all(families.map(async (family) => await family.list(listing)))).flat(),
        measure: async (id, listing) => await familyOf(id).measure(id, listing),
        pack: async (id, { credentials, signal }) => {
            const { path, clear } = await packing.room();
            try {
                const packed = await familyOf(id).pack(id, { credentials, scratch: path, signal });
                return { ...packed, release: clear };
            } catch (error) {
                await clear();
                throw error;
            }
        },
        after: async (id, document) => (await familyOf(id).after?.(document)) ?? [],
        place: async (placing) => await familyOf(placing.id).place(placing),
        undo: async (id, undo) => await familyOf(id).undo(id, undo),
    };
};
