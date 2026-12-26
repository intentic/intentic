import "@intentic/testing/dom";
import { readStyledAttributes, styledAttributes } from "../../../ui/src/lib/skeleton/styledAttributes";

// The page's sheets are thousands of rules, read for the first look taken of any screen: in one go that was a fifth of a
// second on a slow phone, just after the screen had been drawn. So they can be read a slice at a time, and what comes out
// is the same however many slices it took.

const RULES = 400;
const sheet = (): HTMLStyleElement => {
    const element = document.createElement(`style`);
    element.textContent = Array.from({ length: RULES }, (_, at) => `[data-rule-${at}="on"]{color:red}`).join(``);
    document.head.append(element);
    return element;
};

afterEach(() => {
    document.head.innerHTML = ``;
});

it(`reads the sheets a slice at a time, and says when that was all of them`, () => {
    sheet();
    expect(readStyledAttributes(0)).toBe(false);
    let slices = 1;
    while (!readStyledAttributes(0.05)) {
        slices += 1;
        expect(slices).toBeLessThan(RULES * 10);
    }
    expect(slices).toBeGreaterThan(1);
    expect(readStyledAttributes(0)).toBe(true);
    expect(styledAttributes().tested.size).toBe(RULES);
});

it(`answers whole to whoever cannot wait, wherever the slices had got to`, () => {
    sheet();
    expect(readStyledAttributes(0)).toBe(false);
    const { tested } = styledAttributes();
    expect(tested.size).toBe(RULES);
    expect(tested.get(`data-rule-399`)).toEqual(new Set([`on`]));
});
