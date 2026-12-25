import { grammars } from "./grammars.js";
import { codeLineStat, lineStat } from "./stat.js";

test.each([
    [`a change and an addition`, `a\nb\nc`, `a\nB\nc\nd`, 2, 1],
    [`identical sides`, `a\nb`, `a\nb`, 0, 0],
    [`an added file`, ``, `a\nb\nc`, 3, 0],
    [`a deleted file`, `a\nb\nc\n`, ``, 0, 3],
    [`a move, as the lines it moved`, `one\ntwo\nthree\nfour`, `two\nthree\nfour\none`, 1, 1],
])(`lineStat counts what a minimal diff would: %s`, (_what, before, after, additions, deletions) => {
    expect(lineStat(before, after)).toEqual({ additions, deletions });
});

test(`lineStat gives up on two large sides with nothing in common, so the caller shows git's numbers`, () => {
    const side = (name: string): string => Array.from({ length: 1200 }, (_, index) => `${name} ${index}`).join(`\n`);
    expect(lineStat(side(`old`), side(`new`))).toBeUndefined();
});

// Against the real grammars: the comment spans are the tokenizer's, which a fake one could not show.
test.each([
    [`only comments`, `a.ts`, `// old wording\nconst a = 1;`, `// new wording\n// and a second line\nconst a = 1;`, 0, 0],
    [`mostly prose`, `a.ts`, `const a = 1;`, `/* a paragraph\n * about it */\nconst a = 1;\nconst b = 2;`, 1, 0],
    [`a trailing comment alone`, `a.ts`, `const a = 1; // why`, `const a = 1; // a better why`, 0, 0],
    [`the code before a trailing comment`, `a.ts`, `const a = 1; // why`, `const a = 2; // why`, 1, 1],
    [`another language's comments`, `run.sh`, `# a shell note\necho hi`, `# a different note\necho hi\necho bye`, 1, 0],
])(`codeLineStat counts code alone: %s`, async (_what, path, before, after, additions, deletions) => {
    expect(await codeLineStat(before, after, path, grammars)).toEqual({ stat: { additions, deletions } });
});

test(`codeLineStat declines a file it has no grammar to strip, so the caller keeps git's numbers`, async () => {
    expect(await codeLineStat(`one`, `two`, `notes.unknownext`, grammars)).toBeUndefined();
});
