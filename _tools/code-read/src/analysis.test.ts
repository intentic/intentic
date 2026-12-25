import { analyzeCode, modelLineOf } from "./analysis.js";
import { grammars } from "./grammars.js";

// Against the real grammars: the comment spans are the tokenizer's, which a fake one could not show.
test.each<[what: string, lang: string, source: string[], text: string[], lines: number[]]>([
    [
        // The trailing comment goes, the one wedged inside the call stays, and a blank a removed block leaves collapses.
        `comment lines, trailing comments, and the blanks between`,
        `typescript`,
        [`/* header`, ` * lines */`, ``, `const a = 1; // why`, ``, `// a note`, ``, `const b = f(/* n */ 2);`],
        [`const a = 1;`, ``, `const b = f(/* n */ 2);`],
        [4, 5, 8],
    ],
    [`indented code and comments`, `typescript`, [`function f() {`, `    // explain`, `    return 1; // it`, `}`], [`function f() {`, `    return 1;`, `}`], [1, 3, 4]],
    [`nothing but comments`, `typescript`, [`// one`, `// two`], [], []],
    [`comment marks inside strings`, `typescript`, [`const url = "https://a.b"; // a link`, `const hash = "# no";`], [`const url = "https://a.b";`, `const hash = "# no";`], [1, 2]],
    [`a shell script`, `bash`, [`# a shell note`, `echo hi  # trailing`], [`echo hi`], [2]],
])(`the comment-free side of a file keeps each line's source line: %s`, async (_what, lang, source, text, lines) => {
    expect((await analyzeCode(source.join(`\n`), lang, grammars))?.code).toEqual({ text: text.join(`\n`), lines });
});

test(`a language with no grammar is declined`, async () => {
    expect(await analyzeCode(`# hi`, undefined, grammars)).toBeUndefined();
    expect(await analyzeCode(`# hi`, `not-a-language`, grammars)).toBeUndefined();
});

// The file viewer jumps to a line of the FILE, and the view it lands in is short by every comment above it.
test(`modelLineOf lands on the line that survived, else the code a removed comment introduces, else the last`, () => {
    const kept = [3, 4, 6];
    expect([1, 3, 4, 5, 6, 99].map((line) => modelLineOf(kept, line))).toEqual([1, 1, 2, 3, 3, 3]);
    // A view with nothing in it still has to name a line: Monaco has no line 0.
    expect(modelLineOf([], 1)).toBe(1);
});
