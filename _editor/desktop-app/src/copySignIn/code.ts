// The code `ic sandbox code` prints (the daemon's auth/host/sign-in-code.ts): ten letters and digits, in two fives. The
// daemon drops the dash and the case itself, so what is kept here is only what was typed.

export const CODE_LENGTH = 10;
const HALF = CODE_LENGTH / 2;

/** The letters and digits of what was typed or pasted, no more of them than a code has. */
export const codeOf = (typed: string): string =>
    typed
        .toUpperCase()
        .replace(/[^0-9A-Z]/gu, ``)
        .slice(0, CODE_LENGTH);

/** A code as the terminal prints it; the dash comes with the sixth character, so deleting back over it needs no second press. */
export const shownCode = (code: string): string => (code.length > HALF ? `${code.slice(0, HALF)}-${code.slice(HALF)}` : code);

/** Where the caret stands in `shownCode`, `before` being what of the typed text was left of it. */
export const caretAfter = (before: string): number => shownCode(codeOf(before)).length;

/** Why a code opened nothing: not one this sandbox takes, too many tried at once, or no usable answer. */
export type CodeRefusal = `refused` | `throttled` | `failed`;

export interface CopySignInProps {
    /** Trades a code for a session and opens the editor on it; answers only when it did not. */
    readonly signIn: (code: string) => Promise<CodeRefusal | undefined>;
    /** The app's cached outage screen on this sandbox, which hands over the sign-in this browser already holds. */
    readonly appUrl: string;
}
