import { freed, withoutNumbers } from "./addresses.js";

describe(`an address`, () => {
    it(`loses the number of the click, and nothing else of it`, () => {
        expect(withoutNumbers(`https://shop.test/a?id=7&fbclid=IwAR0&q=a+b%20c#at`)).toBe(`https://shop.test/a?id=7&q=a+b%20c#at`);
        expect(withoutNumbers(`https://shop.test/a?GCLID=x`)).toBe(`https://shop.test/a`);
    });

    it(`stays the very same text where it has none, or is none of the web`, () => {
        const kept = [`https://shop.test/a?utm_source=x&ref=y&q=%7e`, `https://shop.test/a?`, `mailto:a@b.test?subject=gclid`, `not an address`];
        expect(kept.map(withoutNumbers)).toEqual(kept);
    });

    it(`keeps what a letter's own link knows its reader by`, () => {
        const letter = `https://news.test/unsubscribe?mkt_tok=abc`;
        expect(withoutNumbers(letter)).toBe(letter);
    });
});

describe(`a link followed`, () => {
    it(`goes past a site that only notes who leaves for where`, () => {
        const to = encodeURIComponent(`https://shop.test/a?id=7&fbclid=1`);
        const between = [
            `https://l.facebook.com/l.php?u=${to}&h=AT0`,
            `https://www.google.com/url?sa=t&url=${to}&ved=2ah`,
            `https://www.youtube.com/redirect?event=video&q=${to}`,
        ];
        expect(between.map(freed)).toEqual([`https://shop.test/a?id=7`, `https://shop.test/a?id=7`, `https://shop.test/a?id=7`]);
    });

    it(`goes where it says where the place it names is no web page`, () => {
        const odd = [
            `https://l.facebook.com/l.php?u=javascript%3Aalert(1)`,
            `https://www.google.com/url?q=weather`,
            `https://shop.test/url?q=https%3A%2F%2Fa.test`,
        ];
        expect(odd.map(freed)).toEqual(odd);
    });
});
