import { sheetOfDelimited } from "./delimitedSheet";

describe(`parsing delimited text`, () => {
    it(`sniffs the delimiter and honours quotes, doubled quotes and quoted newlines, and drops blank lines`, () => {
        expect(sheetOfDelimited(`a;b\n"x;y";"say ""hi"""\n"two\nlines";z\n\n\n`, `data.csv`).rows).toEqual([
            [`a`, `b`],
            [`x;y`, `say "hi"`],
            [`two\nlines`, `z`],
        ]);
        expect(sheetOfDelimited(`a\tb\n1\t2`, `t.tsv`).rows).toEqual([
            [`a`, `b`],
            [`1`, `2`],
        ]);
    });
});
