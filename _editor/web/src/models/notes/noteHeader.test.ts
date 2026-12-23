import { noteParts, withKeep } from "./noteHeader";

// Keeping a note writes one line of its header and leaves every other line, and the words, as they were.

const NOTE = `---\ntype: decision # settled\ntitle: "Tea"\n---\n# Tea\n\n---\nkeep: calm\n`;

describe(`a note's header`, () => {
    it(`is set apart from the words, whatever they hold`, () => {
        expect(noteParts(NOTE)).toEqual({ header: `---\ntype: decision # settled\ntitle: "Tea"\n---\n`, body: `# Tea\n\n---\nkeep: calm\n` });
        expect(noteParts(`---\ntype: term\n---\n\nWords.`)).toEqual({ header: `---\ntype: term\n---\n\n`, body: `Words.` });
        expect(noteParts(`Just words.`)).toEqual({ header: ``, body: `Just words.` });
    });

    it(`gains and loses keep, and nothing else`, () => {
        const kept = withKeep(NOTE, true);
        expect(kept).toBe(NOTE.replace(`"Tea"\n---`, `"Tea"\nkeep: true\n---`));
        expect(withKeep(kept, true)).toBe(kept);
        expect(withKeep(kept, false)).toBe(NOTE);
        expect(withKeep(`---\ntype: term\n---\n\nWords.`, true)).toBe(`---\ntype: term\nkeep: true\n---\n\nWords.`);
        expect(withKeep(NOTE.replaceAll(`\n`, `\r\n`), true)).toBe(kept.replaceAll(`\n`, `\r\n`));
    });

    it(`is made for a note that has none, and goes when nothing is left in it`, () => {
        expect(withKeep(`Just words.`, true)).toBe(`---\nkeep: true\n---\nJust words.`);
        expect(withKeep(`---\nkeep: true\n---\nJust words.`, false)).toBe(`Just words.`);
        expect(withKeep(`Just words.`, false)).toBe(`Just words.`);
    });
});
