import type { Tip } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { computed, nextTick, type Ref, watch } from "vue";
import { commandShortcut } from "../../../../workbench/commands/useCommands";

// Which pane the keyboard is in, and where the caret goes: working in a pane raises it as the focused one, only the
// focused pane's close button teaches the shortcut, and the caret lands in the composer when the shell asks for it (a
// New agent) or the chat connects, never on a phone (its keyboard would pop unasked) nor in a pane not focused.

export interface PaneFocusHost {
    readonly focused: () => boolean;
    // Raises this pane as the focused one; the panel decides what that means.
    readonly raise: () => void;
    // The shell-wide ask for the caret, a counter since asking twice is still two asks (useChat-tabs.composerFocus).
    readonly composerFocus: Readonly<Ref<number>>;
    readonly connected: Readonly<Ref<boolean>>;
    readonly mobile: Readonly<Ref<boolean>>;
    readonly input: Readonly<Ref<HTMLTextAreaElement | null>>;
    // Sizes the box to what it holds before the caret lands in it.
    readonly grow: () => void;
}

// A chat connecting is nobody's ask for the caret, so it leaves a search being typed: the board's filter walks its
// matches with Enter, opening a chat at each, and the third Enter was landing in that chat's composer (2026-12-24).
const searching = (): boolean => document.activeElement?.getAttribute(`role`) === `searchbox`;

export const usePaneFocus = (pane: PaneFocusHost) => {
    // The ask names no conversation, and the tab it opened took the focus, so only the focused pane answers it.
    watch(pane.composerFocus, () => {
        if (!pane.focused()) {
            return;
        }
        void nextTick(() => {
            pane.grow();
            const field = pane.input.value;
            field?.focus();
            // A composer that arrives already filled keeps the caret where the sentence stops, not in front of it.
            field?.setSelectionRange(field.value.length, field.value.length);
        });
    });
    watch(
        pane.connected,
        (connected) => {
            if (!connected) {
                return;
            }
            void nextTick(() => {
                pane.grow();
                if (!pane.mobile.value && pane.focused() && !searching()) {
                    pane.input.value?.focus();
                }
            });
        },
        { immediate: true },
    );
    return {
        // A click in the focused pane never re-seats it: only a pane not holding the focus raises itself.
        takeFocus: (): void => {
            if (!pane.focused()) {
                pane.raise();
            }
        },
        // Only the focused pane's button teaches `chat.closePane`, since the shortcut acts on the focused pane. Ends the
        // column, not the conversation: the chat stays in the rail.
        closeHint: computed(
            (): Tip => ({
                title: t(`chat.chatPane.closePane`),
                keys: pane.focused() ? commandShortcut(`chat.closePane`) : undefined,
                note: t(`chat.chatPane.chatStaysOpen`),
            }),
        ),
    };
};
