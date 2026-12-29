import { freed, passedOn, withoutNumbers } from "./tracking.js";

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

describe(`a link passed on`, () => {
    it.each([
        [`https://shop.test/a?id=7&utm_source=x&UTM_medium=mail&fbclid=1#at`, `https://shop.test/a?id=7#at`],
        [`https://www.youtube.com/watch?v=abc&si=Kx9&t=42`, `https://www.youtube.com/watch?v=abc&t=42`],
        [`https://youtu.be/abc?si=Kx9`, `https://youtu.be/abc`],
        [`https://x.com/somebody/status/1?s=20&t=Ab`, `https://x.com/somebody/status/1`],
        [
            `https://www.amazon.co.uk/Kettle/dp/B0ABC/ref=sr_1_3?crid=2&keywords=kettle&qid=17&tag=paid-21&th=1`,
            `https://www.amazon.co.uk/Kettle/dp/B0ABC?keywords=kettle&tag=paid-21&th=1`,
        ],
        [`https://www.google.com/search?q=weather&sca_esv=1&ei=2&ved=3`, `https://www.google.com/search?q=weather`],
        [`https://l.facebook.com/l.php?u=${encodeURIComponent(`https://news.test/a?utm_source=fb&page=2`)}&h=AT0`, `https://news.test/a?page=2`],
    ])(`says where %s is, and nothing of who copies it`, (address, passed) => {
        expect(passedOn(address)).toBe(passed);
        // Once is enough.
        expect(passedOn(passed)).toBe(passed);
    });

    it(`stays the very same text where nothing is to go`, () => {
        // `s` is a search and `t` a time at sites that are not X, and a letter knows its reader by what is in its link.
        const kept = [
            `https://blog.test/?s=kettle&t=42&si=1&ref=nav`,
            `https://shop.test/a?q=%7e`,
            `https://news.test/unsubscribe?utm_id=1`,
            `mailto:a@b.test`,
            ``,
        ];
        expect(kept.map(passedOn)).toEqual(kept);
    });
});
