import { useDevice } from "@intentic/ui";
import { turn } from "@intentic/ui/motion";

// A PANEL FOLDS INTO THE EDGE IT STANDS ON, and comes back out of it, the page taking the room or giving it back in the same
// move (@intentic/ui/motion turn.ts; the panel says its edge as `data-turn-panel`). For a press or a chord: an edge drawn by
// the pointer is under it already, and what opens a panel by itself is not somebody watching one.

const { mobile } = useDevice();

/** Makes `change`, which folds or unfolds `panel`, as one move. A phone has pages in their place, which turn by themselves. */
export const foldPanel = (panel: `chat` | `tabs` | `terminal`, change: () => void): void => {
    if (mobile.value) {
        change();
        return;
    }
    void turn(change, { panel });
};
