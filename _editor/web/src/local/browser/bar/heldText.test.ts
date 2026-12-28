// The words in a field a page away: the reader's while they write, the page's once it has read them all.
import { effectScope, nextTick, shallowRef } from "vue";
import { LONGEST_TEXT, plainText, useHeldText } from "./heldText";

const field = () => {
    const said = shallowRef({ text: ``, heard: 0 });
    const gone = shallowRef(false);
    const told: (readonly [string, number])[] = [];
    const scope = effectScope();
    const text = scope.run(() => useHeldText({ said: () => said.value, isGone: () => gone.value, tell: (words, nth) => told.push([words, nth]) }));
    if (text === undefined) {
        throw new Error(`no field`);
    }
    return { said, gone, told, text };
};

it(`keeps what is written while the page is behind, and has the page's own words once it is not`, async () => {
    const { said, told, text } = field();
    text.value = `r`;
    text.value = `ru`;
    text.value = `rus`;
    expect(told).toEqual([
        [`r`, 1],
        [`ru`, 2],
        [`rus`, 3],
    ]);
    said.value = { text: `r`, heard: 1 };
    await nextTick();
    expect(text.value).toBe(`rus`);
    said.value = { text: `rus`, heard: 3 };
    await nextTick();
    expect(text.value).toBe(`rus`);
    // It cleared its filter itself.
    said.value = { text: ``, heard: 3 };
    await nextTick();
    expect(text.value).toBe(``);
    expect(told).toHaveLength(3);
});

it(`starts anew with a page loaded again, which has heard nothing`, async () => {
    const { said, gone, told, text } = field();
    text.value = `rust`;
    gone.value = true;
    await nextTick();
    expect(text.value).toBe(`rust`);
    said.value = { text: ``, heard: 0 };
    gone.value = false;
    await nextTick();
    expect(text.value).toBe(``);
    text.value = `a`;
    expect(told.at(-1)).toEqual([`a`, 1]);
});

it(`tells nothing the app would refuse`, () => {
    const { told, text } = field();
    text.value = `a\u0007b\u202ec`;
    expect(told).toEqual([[`abc`, 1]]);
    expect(plainText(`😀`.repeat(LONGEST_TEXT + 5))).toBe(`😀`.repeat(LONGEST_TEXT));
});
