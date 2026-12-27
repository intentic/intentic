import { isOwnSandbox } from "../../../app/environments/presence/ownSandbox";
import { seenOnThisComputer } from "../../../client/endpoint/onThisComputer";
import { useEndpoint } from "../../../client/endpoint/useEndpoint";

// THE READER AT THE SANDBOX'S OWN COMPUTER (2026-12-22): its screen is theirs, so an app there opens in a window of its own,
// drawn by the computer itself. Anyone else has its picture in a tab: a window on a computer they are not at would look
// like a dead press.

/** Whether the reader is at the computer sandbox `id` runs on, as far as this browser knows now. Reactive. */
export const atItsComputer = (id: string | undefined): boolean => id !== undefined && (isOwnSandbox(id) || seenOnThisComputer(id));

/** The same, asked of the route first where nothing says so yet: a page just opened has not looked. */
export const findAtItsComputer = async (id: string | undefined): Promise<boolean> => {
    if (!atItsComputer(id)) {
        // a look that could not be taken leaves what was known, which is the picture in the tab.
        await useEndpoint()
            .resolve()
            .catch(() => undefined);
    }
    return atItsComputer(id);
};
