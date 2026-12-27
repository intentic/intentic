import { mkdir, rename } from "node:fs/promises";
import { dirname } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { exists, putFolder, putFolderBack } from "../folders.js";

/** A file or folder that goes to one place, what stands there kept beside. */
export interface Part {
    readonly to: string;
    readonly aside: string;
    readonly had: boolean;
}

export interface ArrivingPart extends Part {
    readonly staged: string | undefined;
    // It came with the item, so it is staged, or in place already from a run before this one.
    readonly comes: boolean;
}

/** What is here under an item's name that was not when the person picked it: nobody said it may be replaced. `here` is what
 *  stood before the first run of this copy, so one after a crash does not take its own work for somebody else's. */
export const refuseUnasked = (label: string, here: boolean, replaces: boolean | undefined): void => {
    if (here && replaces === false) {
        throw new Error(`${label} came to this sandbox after you looked. Look again, and pick it there to replace it.`);
    }
};

/** Puts back what stood in these places. */
export const putPartsBack = async (parts: readonly Part[]): Promise<void> => {
    for (const part of parts) {
        await putFolderBack(part);
    }
};

/** Puts the parts in place, all of them or none: one that fails puts the rest back, and what had arrived to its stage, where
 *  the next try finds it. */
export const putParts = async (parts: readonly ArrivingPart[]): Promise<void> => {
    const moved: { readonly from: string; readonly to: string }[] = [];
    try {
        for (const { staged, comes, ...part } of parts) {
            await putFolder({ staged, ...part });
            if (staged !== undefined) {
                moved.push({ from: staged, to: part.to });
            }
            if (comes && !(await exists(part.to))) {
                throw new Error("It did not all arrive. Copy it again.");
            }
        }
    } catch (error) {
        for (const { from, to } of moved) {
            await mkdir(dirname(from), { recursive: true });
            await rename(to, from).catch(undefinedIfMissing);
        }
        await putPartsBack(parts);
        throw error;
    }
};
