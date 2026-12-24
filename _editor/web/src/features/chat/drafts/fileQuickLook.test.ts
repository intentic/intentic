import { dropPartialFirst, dropPartialLast, type FileQuickLook, quickLookLead, quickLookLines, quickLookOmitted } from "./fileQuickLook";

// What a look may claim about a file it has only read the ends of: never a line count of a clipped window, nor a
// fragment of a line drawn as though it were one.
const look = (over: Partial<FileQuickLook> = {}): FileQuickLook => ({ present: true, size: 12, head: `one\ntwo\nthree`, headBytes: 12, tailBytes: 0, binary: false, ...over });

it.each([
    [`a file read whole`, {}, 3],
    [`a trailing newline, which starts no other line`, { head: `one\ntwo\n` }, 2],
    [`an empty file`, { head: ``, size: 0, headBytes: 0 }, 0],
    [`a clipped window, of which three is no fact about the file`, { size: 900_000 }, undefined],
    [`a missing file`, { present: false }, undefined],
    [`a binary one`, { binary: true, head: `` }, undefined],
])(`counts the lines of %s`, (_name, over, lines) => {
    expect(quickLookLines(look(over))).toBe(lines);
});

it(`drops the fragment each window boundary cuts, but not a window that is all one line`, () => {
    expect([dropPartialLast(`21:26 up\n21:27 WA`), dropPartialFirst(`7 up\n21:41 done`)]).toEqual([`21:26 up`, `21:41 done`]);
    expect([dropPartialLast(`{"a":1,"b":2`), dropPartialFirst(`,"b":2}`)]).toEqual([`{"a":1,"b":2`, `,"b":2}`]);
});

it(`leads with the first lines that say something, and states the bytes neither window quotes`, () => {
    expect(quickLookLead(look({ head: `\n   \n21:26 starting  \n21:27 retry\n21:28 gave up` }), 2)).toEqual([`21:26 starting`, `21:27 retry`]);
    expect([quickLookOmitted(look({ size: 100_000, headBytes: 8_192, tailBytes: 8_192 })), quickLookOmitted(look())]).toEqual([83_616, 0]);
});
