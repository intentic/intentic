import { errnoCode, errorMessage } from "@intentic/base/errors";
import { CopyRefusal } from "./wire/asks.js";
import { StreamBrokenError } from "./wire/frames.js";
import { DiskFullError } from "./target/disk-room.js";

const SYSTEM = {
    here: "This sandbox could not write it to its disk.",
    there: "The other sandbox could not read all of it.",
} as const;

/**
 * What went wrong with an item, for the person: the engine's and the kind's own words as they are (kind.ts holds them to
 * plain ones), and one sentence for whatever the system said, whose own words are paths and codes. `where` is the side it
 * happened on, as the person reading it stands.
 */
export const itemWords = (error: unknown, where: keyof typeof SYSTEM): string => {
    if (error instanceof CopyRefusal || error instanceof DiskFullError || error instanceof StreamBrokenError) {
        return error.message;
    }
    const code = errnoCode(error);
    if (code === "ENOSPC" || code === "EDQUOT") {
        return where === "here" ? new DiskFullError().message : "The other sandbox's disk is full.";
    }
    return (code === undefined ? errorMessage(error) : SYSTEM[where]).slice(0, 500);
};
