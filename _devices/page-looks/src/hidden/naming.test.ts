import "@intentic/testing/dom";
import { isGiven, nameOf } from "./naming.js";

const named = (html: string, of: string): string | undefined => {
    document.body.innerHTML = html;
    const one = document.querySelector(of);
    if (one === null) {
        throw new Error(`nothing is ${of}`);
    }
    const name = nameOf(one);
    expect([...document.querySelectorAll(name ?? `none`)]).toEqual([one]);
    return name;
};

it(`tells what a site calls a thing from what a build made up`, () => {
    const given = [`newsletter`, `card__header`, `col-md-12`, `Header`, `promo_box-2`, `chat-launcher`, `w-1/2`];
    const made = [`css-1q2w3e`, `sc-bdVaJa`, `Card_root__x3Kp2`, `Button_button__TvXpL`, `:r1a:`, `item-20481`, `x1yztbdb`, `a`, `jsx-3928471`];
    expect(given.filter((name) => !isGiven(name))).toEqual([]);
    expect(made.filter(isGiven)).toEqual([]);
    // No name takes long to look at, however long it is.
    const began = performance.now();
    isGiven(`${`a`.repeat(5000)}!`);
    isGiven(`${`a-`.repeat(2500)}!`);
    expect(performance.now() - began).toBeLessThan(200);
});

it.each([
    [`its id`, `<div id="chat"><p id="x"></p></div>`, `#chat`, `#chat`],
    [`its class, where nothing else has it`, `<div class="css-1a2b3c promo"></div><div class="css-1a2b3c"></div>`, `.promo`, `div.promo`],
    [`classes together`, `<i class="box red"></i><i class="box"></i><i class="red"></i>`, `.box.red`, `i.box.red`],
    [`what it says of itself`, `<div aria-label="Sign up"></div><div></div>`, `[aria-label]`, `div[aria-label="Sign up"]`],
    [`what it is, where there is one`, `<aside></aside><div></div>`, `aside`, `aside`],
    [
        `its place under what has a name`,
        `<main id="feed"><div></div><div><b></b><b></b></div></main>`,
        `b:last-child`,
        `#feed > div:nth-of-type(2) > b:nth-of-type(2)`,
    ],
    [`its place on the page`, `<div><p></p></div><div><p></p></div>`, `div:last-child > p`, `body > div:nth-of-type(2) > p`],
    [`what is in a name`, `<div aria-label='Say "hi" \\ now'></div><div></div>`, `[aria-label]`, `div[aria-label="Say \\"hi\\" \\\\ now"]`],
])(`finds a thing by %s`, (_what, html, of, name) => {
    expect(named(html, of)).toBe(name);
});
