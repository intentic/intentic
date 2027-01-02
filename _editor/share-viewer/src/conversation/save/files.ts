import { zipSync } from "fflate";

// A file's name made from the conversation's title, and several files as one.

// What Windows, macOS or a shell refuses in a name, and the characters nobody sees.
const REFUSED = /[\\/:*?"<>|\p{C}]+/gu;
const LONGEST = 80;

/** A name every system takes, without its extension. */
export const fileStem = (title: string, otherwise: string): string => {
    const clean = title.replaceAll(REFUSED, ` `).replaceAll(/\s+/gu, ` `).trim();
    // Cut between characters, never through one; a name may not end in a dot or a space.
    const cut = [...clean].slice(0, LONGEST).join(``).replace(/^\.+|[. ]+$/gu, ``);
    return cut === `` ? otherwise : cut;
};

export interface SavedFile {
    readonly name: string;
    readonly bytes: Uint8Array;
}

// Pictures come compressed already.
const PACKED = /\.(?:png|jpe?g|gif|webp|avif)$/iu;

export const zipped = (files: readonly SavedFile[]): Uint8Array =>
    zipSync(Object.fromEntries(files.map(({ name, bytes }) => [name, [bytes, { level: PACKED.test(name) ? 0 : 6 }]])));
