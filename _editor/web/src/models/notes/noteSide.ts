import { z } from "zod";
import { type SideInput, sideDocked } from "../../workbench/side/sideTabs";
import { revealSideView } from "../../workbench/side/sideViews";

// The core's note side view: one note agents look up, read and written beside whatever is open, from Agent ▸ Instructions
// or from under the answer of the turn that wrote it. Its input is built and parsed here, so the openers, the body
// (SideNote.vue) and the registration (coreSideViews.ts) cannot disagree about a note's tab.

export const NOTE_SIDE_VIEW = `note`;

export const NoteSideInputSchema = z.object({
    // As the daemon lists it: a workspace path.
    path: z.string().min(1),
});

const noteSideInput = (path: string): SideInput => ({ path });

/** Shows a note beside the section; false where there is no side panel to show it in. */
export const revealNote = (path: string): boolean => {
    if (!sideDocked.value) {
        return false;
    }
    revealSideView(NOTE_SIDE_VIEW, noteSideInput(path));
    return true;
};
