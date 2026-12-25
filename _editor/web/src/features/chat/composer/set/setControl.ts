import type { RoleLike, Tip } from "@intentic/ui";
import type { Ref } from "vue";
import type { ComposerControl, ComposerMoreRow } from "../composerMore";

/**
 * One control set to something other than its default: a name on the composer's settings button (ComposerSettingsButton.vue)
 * and a row at the top of the menu it opens (ComposerMoreMenu.vue).
 */
export interface SetControl {
    readonly key: ComposerControl;
    /** What it is set to, by itself: all the button has room for ("radarsu-omen", "Kept separate"). */
    readonly name: string;
    /** Its row in the menu, where the label asks and the value answers ("Where this runs", "radarsu-omen"). */
    readonly row: ComposerMoreRow;
    /** Something is under way: its glyph turns, on the button too. */
    readonly spin?: boolean;
    /** Something it was asked to do failed: its picker says what. */
    readonly failed?: boolean;
    /** The role's own mark, in place of the row's glyph. */
    readonly face?: RoleLike;
    /** What a press on its row does: opens this picker, or, for a yes or no, turns it back. A running loop has neither. */
    readonly press?: Ref<boolean> | `turnBack`;
    /** The way back to the default; absent once it cannot be undone. */
    readonly clear?: {
        readonly label: string;
        /** What the press leaves running or costs, where its label alone would mislead. */
        readonly tip?: Tip;
        readonly run: () => void;
        readonly disabled?: boolean;
    };
    /** A picked workflow decides this instead of the chat: greyed in the menu, left out of the button. */
    readonly steered?: boolean;
}
