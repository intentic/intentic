import { t } from "@intentic/ui/i18n";
import { computed, onScopeDispose, readonly, ref } from "vue";

// The keys a soft keyboard has not got, drawn over it (TouchKeys.vue). Ctrl arms, and the next key typed goes out as its
// control code. It is bent on its way out of xterm (terminalSession.ts), not caught as a keydown: a phone's keyboard
// writes into the field and its keydown names no key, so Ctrl then C typed a plain `c` on every Android phone.

// A printable character's control code (c to \x03, d to \x04, …); anything outside the letters passes through.
export const controlCode = (ch: string): string => {
    const code = ch.toUpperCase().charCodeAt(0);
    return code >= 64 && code <= 95 ? String.fromCharCode(code - 64) : ch;
};

const ESC = `\x1b`;
// An arrow in either of the spellings a program asks for, and what it is with Ctrl: a word at a time.
const ARROW = new RegExp(`^${ESC}[[O]([A-D])$`, `u`);

const armed = ref(false);

/** What typed input is sent as: with Ctrl armed the next key is its control code, once. What xterm answers a program by
 *  itself (an escape sequence nobody typed) goes by, and leaves Ctrl armed. */
export const withArmedCtrl = (data: string): string => {
    if (!armed.value) {
        return data;
    }
    const arrow = ARROW.exec(data)?.[1];
    if (arrow === undefined && data.startsWith(ESC)) {
        return data;
    }
    armed.value = false;
    if (arrow !== undefined) {
        return `${ESC}[1;5${arrow}`;
    }
    // A whole word, from a keyboard that writes one at a time, was not meant for Ctrl.
    return data.length === 1 ? controlCode(data) : data;
};

/** An arrow as the program in front asked for it: vim and less take the other spelling while they have the screen. */
export const arrowFor = (data: string, applicationKeys: boolean): string => (applicationKeys ? data.replace(ARROW, `${ESC}O$1`) : data);

export interface TouchKey {
    readonly label: string;
    // Its name for a screen reader, where the label is a sign.
    readonly name?: string;
    readonly data: string;
    // Goes on for as long as it is held.
    readonly repeats?: true;
}

export const useTouchKeys = () => {
    onScopeDispose(() => (armed.value = false));
    // In reach without a swipe: stopping what runs, completing, and walking the line and the history. The rest a phone's
    // keyboard has, a page or two away.
    const KEYS = computed((): { readonly interrupt: TouchKey; readonly rest: readonly TouchKey[] } => ({
        interrupt: { label: `^C`, name: `${t(`terminal.terminalPanel.ctrl`)}+C`, data: `\x03` },
        rest: [
            { label: t(`terminal.terminalPanel.tab`), data: `\t` },
            { label: t(`terminal.terminalPanel.esc`), data: ESC },
            { label: `←`, data: `${ESC}[D`, repeats: true },
            { label: `↑`, data: `${ESC}[A`, repeats: true },
            { label: `↓`, data: `${ESC}[B`, repeats: true },
            { label: `→`, data: `${ESC}[C`, repeats: true },
            { label: `/`, data: `/` },
            { label: `-`, data: `-` },
            { label: `|`, data: `|` },
            { label: `~`, data: `~` },
        ],
    }));
    return { ctrlArmed: readonly(armed), toggleCtrl: (): void => void (armed.value = !armed.value), KEYS };
};
