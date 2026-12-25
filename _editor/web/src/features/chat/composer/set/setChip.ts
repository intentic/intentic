import type { IconName, RoleLike, Tip } from "@intentic/ui";
import type { Ref } from "vue";
import type { ComposerControl } from "../composerMore";

/** One control set to something other than its default, as the composer's line draws it (ComposerSetLine.vue). */
export interface SetChip {
    readonly key: ComposerControl;
    readonly icon: IconName;
    readonly spin?: boolean;
    /** Something it was asked to do failed: its picker says what. */
    readonly failed?: boolean;
    /** The role's own mark, in place of the glyph. */
    readonly face?: RoleLike;
    /** What the value is, quiet before it; absent where the value says so alone ("Private"). */
    readonly lead?: string;
    readonly name: string;
    /** What else the send would spend or do, quiet after the name (a loop's end and its ceilings). */
    readonly detail?: string;
    readonly tip?: Tip;
    /** The picker the press opens; absent where there is nothing to pick between but this and the default. */
    readonly opens?: Ref<boolean>;
    /** The way back to the default; absent once it cannot be undone, which the chip says with a lock. */
    readonly clear?: {
        readonly label: string;
        /** What the press leaves running or costs, where its label alone would mislead. */
        readonly tip?: Tip;
        readonly run: () => void;
        readonly disabled?: boolean;
    };
    /** A picked workflow decides this instead of the chat: greyed, with the row's other settings. */
    readonly steered?: boolean;
}
