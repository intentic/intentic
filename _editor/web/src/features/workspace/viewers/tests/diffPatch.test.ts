import { PATCH_GAP, patchedSides } from "../diffPatch";

// Both sides rebuilt from a patch, each line numbered the way the file numbers it; 0 is a marker, which came from nowhere.
it(`rebuilds both sides, holding regions far apart in the file apart with a marker on each side`, () => {
    const patch = [`@@ -1,4 +1,4 @@`, ` one`, `-two`, `+TWO`, ` three`, ` four`, `@@ -120,3 +120,4 @@ context heading`, ` a`, `+b`, ` c`, ` d`];
    expect(patchedSides(patch.join(`\n`))).toEqual({
        before: [`one`, `two`, `three`, `four`, PATCH_GAP, `a`, `c`, `d`].join(`\n`),
        after: [`one`, `TWO`, `three`, `four`, PATCH_GAP, `a`, `b`, `c`, `d`].join(`\n`),
        beforeLines: [1, 2, 3, 4, 0, 120, 121, 122],
        afterLines: [1, 2, 3, 4, 0, 120, 121, 122, 123],
        regions: 2,
    });
});

it.each([
    [`opens with a marker below the top of the file`, [`@@ -50,2 +50,2 @@`, `-x`, `+y`, ` z`], false, [PATCH_GAP, `x`, `z`], [0, 50, 51]],
    [`gives an added file an empty before side`, [`@@ -0,0 +1,2 @@`, `+a`, `+b`], false, [``], []],
    [`ignores git's headers above the first region`, [`diff --git a/x b/x`, `--- a/x`, `+++ b/x`, `@@ -1,1 +1,1 @@`, `-x`, `+y`], false, [`x`], [1]],
    [`reads a context line whose leading space was stripped`, [`@@ -1,3 +1,3 @@`, ` a`, ``, `-c`, `+C`], false, [`a`, ``, `c`], [1, 2, 3]],
    // The header claims 900 lines; the daemon cut the patch at its byte budget. Numbers count the lines received.
    [`says a patch was cut short`, [`@@ -10,900 +10,900 @@`, ` a`, `-b`, `+B`], true, [PATCH_GAP, `a`, `b`, PATCH_GAP], [0, 10, 11, 0]],
])(`%s`, (_, patch, cut, before, lines) => {
    const sides = patchedSides(patch.join(`\n`), cut);
    expect([sides?.before.split(`\n`), sides?.beforeLines]).toEqual([before, lines]);
});

it(`has nothing to render for a patch without regions`, () => {
    expect([patchedSides(``), patchedSides(`Binary files a/x and b/x differ`)]).toEqual([undefined, undefined]);
});
