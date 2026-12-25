import type { ActionItem, IconName } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";

// What holding a row of the phone's Changes list offers, the thumb's cut of its desktop menu (changeRowMenu.ts): one
// file at a time, since nothing on a phone picks several, and Discard last. Pure, no framework code.

export interface PhoneRowVerbs {
    readonly openFile: () => void;
    readonly copyPath: () => void;
    // Each is left out where it cannot be done from here, and its row with it.
    readonly ask?: (() => void) | undefined;
    readonly discard?: (() => void) | undefined;
}

export interface PhoneRowInput {
    /** The row's own glyph in words (Stage, Unstage, Mark resolved, Stop tracking); undefined for a reader who may not. */
    readonly index: { readonly label: string; readonly icon: IconName; readonly run: () => void } | undefined;
    /** Gone from the worktree: no file to open or to ask about, only its diff. */
    readonly deleted: boolean;
    readonly busy: boolean;
    readonly verbs: PhoneRowVerbs;
}

export const phoneRowActions = ({ index, deleted, busy, verbs }: PhoneRowInput): readonly ActionItem[] => {
    const { openFile, ask, copyPath, discard } = verbs;
    return [
        ...(index === undefined ? [] : [{ id: `index`, label: index.label, icon: index.icon, disabled: busy, run: () => index.run() }]),
        ...(deleted ? [] : [{ id: `openFile`, label: t(`chat.words.openFile`), icon: `file` as const, run: () => openFile() }]),
        ...(deleted || ask === undefined ? [] : [{ id: `ask`, label: t(`local.entryMenu.askAgent`), icon: `robot` as const, run: () => ask() }]),
        { id: `copyPath`, label: t(`workspace.workspaceMobile.copyPath`), icon: `copy`, run: () => copyPath() },
        ...(discard === undefined
            ? []
            : [{ id: `discard`, label: t(`ui.action.discard`), icon: `trash` as const, danger: true, disabled: busy, run: () => discard() }]),
    ];
};
