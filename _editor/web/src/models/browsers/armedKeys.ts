import { reactive } from "vue";
import type { InputMessage, KeyMessage } from "./inputWire";

// A MODIFIER FOR A KEYBOARD WITH NONE. A phone's keyboard writes letters and has no Ctrl to hold while it does, so a press
// on Ctrl arms it and the next key typed goes with it, once: Ctrl then c copies. Whole words (a swipe, a suggestion) were
// not meant for it and go as they are.

export type Modifier = `ctrl` | `alt` | `shift`;
export type TypedKey = Pick<KeyMessage, `key` | `code`>;

export interface ArmedKeys {
    readonly on: Readonly<Record<Modifier, boolean>>;
    readonly toggle: (modifier: Modifier) => void;
    readonly clear: () => void;
    // The message with what is armed, which it uses up; anything but a key or one character goes by as it is.
    readonly over: (message: InputMessage) => InputMessage;
}

// The physical key of a character, where the layout leaves no doubt.
const codeOf = (character: string): string | undefined =>
    /^[a-z]$/iu.test(character) ? `Key${character.toUpperCase()}` : /^\d$/u.test(character) ? `Digit${character}` : undefined;

const keyOf = (message: InputMessage): KeyMessage | undefined => {
    if (message.type === `key`) {
        return message.action === undefined || message.action === `press` ? message : undefined;
    }
    if (message.type !== `text` || [...message.text].length !== 1) {
        return undefined;
    }
    const code = codeOf(message.text);
    return { type: `key`, key: message.text.toLowerCase(), action: `press`, ...(code === undefined ? {} : { code }) };
};

export const armedKeys = (): ArmedKeys => {
    const on = reactive({ ctrl: false, alt: false, shift: false });
    const clear = (): void => void Object.assign(on, { ctrl: false, alt: false, shift: false });
    return {
        on,
        toggle: (modifier) => {
            on[modifier] = !on[modifier];
        },
        clear,
        over: (message) => {
            const key = on.ctrl || on.alt || on.shift ? keyOf(message) : undefined;
            if (key === undefined) {
                return message;
            }
            const held: Pick<KeyMessage, Modifier> = {
                ...(on.ctrl && { ctrl: true }),
                ...(on.alt && { alt: true }),
                ...(on.shift && { shift: true }),
            };
            clear();
            return { ...key, ...held };
        },
    };
};
