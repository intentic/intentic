import { filedSelectors } from "../../vite.selectors";

// The build respells the selectors a browser would otherwise ask of every element on the page (vite.selectors.ts), and the
// sheets this product writes leave it none it cannot respell. Each such rule is tried on every element at every restyle.

it(`cuts Tailwind's space and divide rules where the browser can skip them`, () => {
    expect(filedSelectors(`:where(.divide-y > :not(:last-child))`)).toBe(`:where(.divide-y) > :where(:not(:last-child))`);
    expect(filedSelectors(`:where(.divide-line\\/20>:not(:last-child))`)).toBe(`:where(.divide-line\\/20) > :where(:not(:last-child))`);
    // As the dev server hands it over, nested in its class.
    expect(filedSelectors(`:where(& > :not(:last-child))`)).toBe(`:where(&) > :where(:not(:last-child))`);
    expect(filedSelectors(`:where(.shot, .shot *)`)).toBe(`:where(.shot), :where(.shot) :where(*)`);
    expect(filedSelectors(`:is(.\\*\\:h-8 > *)`)).toBe(`.\\*\\:h-8 > *`);
});

it(`spells a list of choices out, where each choice weighs the same`, () => {
    expect(filedSelectors(`[data-skin="silver"] :is(.rail, .bar):hover::before`)).toBe(
        `[data-skin="silver"] .rail:hover::before, [data-skin="silver"] .bar:hover::before`,
    );
    expect(filedSelectors(`.prose > :is(h1, h2):not(:first-child), .x`)).toBe(`.prose > h1:not(:first-child), .prose > h2:not(:first-child), .x`);
    expect(filedSelectors(`:is(.a .b, .c .d):not(.e)`)).toBe(`.a .b:not(.e), .c .d:not(.e)`);
    expect(filedSelectors(`.shot :where(button, .b)`)).toBe(`.shot :where(button), .shot :where(.b)`);
});

it(`leaves what would come to weigh or match something else`, () => {
    for (const selector of [
        // The list gives the tag the class's weight.
        `.a :is(.b, h2)`,
        // `.a` may stand above `.x`, which `.x .a .b` would not match.
        `.x :is(.a .b, .c .d)`,
        `.a:is(.b, .c)`,
        `:is(.p, .q) svg`,
        `.a > :is(p:hover, .b)`,
        `.a[title=":is(b, c)"]`,
    ]) {
        expect(filedSelectors(selector)).toBe(selector);
    }
});

it(`matches the same elements as before`, () => {
    document.body.innerHTML = `<div class="a"><p class="b">1</p><section class="c"><h2 class="d">2</h2><h3>3</h3><p class="b d">4</p></section><i>5</i></div><p class="b">6</p>`;
    for (const selector of [
        `:where(.a > :not(:last-child))`,
        `:where(.a, .c *)`,
        `.a :is(h2, h3)`,
        `.c > :is(.b, .d)`,
        `:is(.a .b, .c .d):not(.x)`,
        `:is(.c > *)`,
    ]) {
        const found = (list: string): Element[] => [...document.querySelectorAll(list)];
        expect(found(filedSelectors(selector))).toEqual(found(selector));
        expect(found(selector).length).toBeGreaterThan(0);
    }
});
