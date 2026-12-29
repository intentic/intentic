import { type Piece, read, wordsOf, written } from "./marks.js";

test(`a line goes and comes back the same, with signs of HTML's in it as the words they are`, () => {
    const line: Piece[] = [`AT&T says `, { of: 0, in: [`<b>`, { of: 1, in: [`now`] }] }, { of: 2, in: [] }, ` "ok"`];
    const text = written(line, (of) => (of === 2 ? `img` : `i`));
    expect(text).toBe(`AT&amp;T says <i x="0">&lt;b&gt;<i x="1">now</i></i><img x="2"> "ok"`);
    expect(read(text)).toEqual(line);
});

test(`nothing but its own marks is read as one, whatever comes`, () => {
    const all = read(`<script x="1">alert(1)</script><i x="3">a</b></i></i><img src=x onerror=y> &copy; 1 < 2`);
    expect(all.filter((piece) => typeof piece !== `string`)).toEqual([{ of: 3, in: [`a</b>`] }]);
    expect(wordsOf(all)).toBe(`<script x="1">alert(1)</script>a</b><img src=x onerror=y> &copy; 1 < 2`);
});
