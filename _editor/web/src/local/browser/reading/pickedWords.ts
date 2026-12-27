// Longer than this it is no words to look for, but a passage somebody was reading (its browser/find.rs `WORDS`).
const WORDS = 120;

/** What is selected on this page as words to look for: one line of them. */
export const pickedWords = (selection: Pick<Selection, `toString`> | null): string | undefined => {
    const words = selection?.toString().trim() ?? ``;
    return words === `` || /[\n\r]/u.test(words) || words.length > WORDS ? undefined : words;
};
