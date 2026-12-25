import "@intentic/testing/dom";
import { Leftovers } from "./leftovers.js";

const MARK = `data-mark`;
const said = (id: string): string | null | undefined => document.querySelector(`#${id}`)?.getAttribute(MARK);
const one = (id: string): Element => {
    const found = document.querySelector(`#${id}`);
    if (found === null) {
        throw new Error(`no #${id} on the page`);
    }
    return found;
};

/** A page with `html` on it, looked through once `blocked` was taken out. */
const page = (html: string, ...blocked: string[]): Leftovers => {
    document.body.innerHTML = html;
    const leftovers = new Leftovers(MARK);
    for (const element of document.querySelectorAll(`[class],[id]`)) {
        leftovers.meet(element);
    }
    leftovers.meetWords(document.body);
    for (const id of blocked) {
        one(id).setAttribute(MARK, ``);
        leftovers.gone(one(id));
    }
    leftovers.look(true);
    return leftovers;
};

describe(`what an advert leaves behind`, () => {
    // Nothing is laid out here: a box is as tall as its `data-tall` says.
    beforeEach(() => {
        jest.spyOn(Element.prototype, `getBoundingClientRect`).mockImplementation(function tall(this: Element) {
            return new DOMRect(0, 0, 300, Number(this.getAttribute(`data-tall`) ?? 0));
        });
        Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 60, 14);
    });
    afterEach(() => jest.restoreAllMocks());

    it(`is closed as far out as there is nothing else`, () => {
        page(
            `<section id="row"><p>News</p><div id="grey" data-tall="280"><span>REKLAMA</span><div id="in" data-tall="250"><i id="ad"></i></div></div></section>`,
            `ad`,
        );
        expect([said(`row`), said(`grey`), said(`in`)]).toEqual([null, ``, null]);
    });

    it(`is closed under the word alone, on a page that has adverts`, () => {
        const html = `<div id="grey" data-tall="250"><b>Advertisement</b></div><p>News</p>`;
        page(html);
        expect(said(`grey`)).toBe(null);
        page(`${html}<i id="ad"></i>`, `ad`);
        expect(said(`grey`)).toBe(``);
    });

    it(`is closed flat where the name of the place is all there is to go by, but for one in a row, which would be a hole there`, () => {
        page(`<div id="place" class="ad-container" data-tall="250"></div><p>News</p>`);
        expect(said(`place`)).toBe(`flat`);
        page(`<div style="display:flex"><div id="place" class="ad-container" data-tall="250"></div><p>News</p></div>`);
        expect(said(`place`)).toBe(``);
    });

    it(`takes the picture under the word with it, where that leads to another site`, () => {
        page(
            `<div id="grey" data-tall="150"><span>REKLAMA</span><a href="https://shop.test/"><img src="/b.png"></a></div>
             <div id="own" data-tall="150"><span>REKLAMA</span><a href="/more"><img src="/c.png"></a></div><i id="ad"></i>`,
            `ad`,
        );
        expect([said(`grey`), said(`own`)]).toEqual([``, null]);
    });

    it(`is opened again once there is something in it, and left alone the third time`, () => {
        const leftovers = page(`<div id="grey" data-tall="250"><b>Advertisement</b></div><p>News</p><i id="ad"></i>`, `ad`);
        const times: (string | null | undefined)[] = [said(`grey`)];
        for (let time = 0; time < 2; time += 1) {
            one(`grey`).append(`Weather`);
            leftovers.look(true);
            times.push(said(`grey`));
            one(`grey`).lastChild?.remove();
            leftovers.look(true);
            times.push(said(`grey`));
        }
        expect(times).toEqual([``, null, ``, null, null]);
    });

    it(`is nothing the page speaks of itself, nor what it has yet to fill`, () => {
        page(
            `<footer><a id="link" href="/ads" data-tall="60">Reklama</a></footer>
             <h2 id="head" data-tall="60">Advertising</h2>
             <div id="lazy" data-tall="400"><i id="ad"></i><div class="lazy-section"></div></div>
             <div id="room" data-tall="400"><i id="ad2"></i><div id="app" data-tall="300"></div></div>`,
            `ad`,
            `ad2`,
        );
        expect([`link`, `head`, `lazy`, `room`].map(said)).toEqual([null, null, null, null]);
    });
});

describe(`a paid tile in a row`, () => {
    const tile = (id: string, word = ``): string => `<article class="card" id="${id}"><small>${word}</small><a href="/${id}">A story</a></article>`;

    it(`goes, and comes back when another story takes its place`, () => {
        const leftovers = page(tile(`a`) + tile(`b`, `Artykuł sponsorowany`) + tile(`c`) + tile(`d`));
        expect([`a`, `b`, `c`, `d`].map(said)).toEqual([null, ``, null, null]);
        one(`b`).querySelector(`small`)?.replaceChildren(`Sport`);
        leftovers.look(true);
        expect(said(`b`)).toBe(null);
    });

    it(`is one thing: neither a box of several, nor one with a place for adverts beside a story`, () => {
        const box = (id: string, html: string): string => `<div class="box" id="${id}">${html}</div>`;
        const story = `<article><h3>News</h3><a href="/x">A story</a></article>`;
        page(
            box(`several`, `<article><i>Sponsored</i><a href="/s">Buy</a></article>${story}`) +
                box(`beside`, `<div><b>Reklama</b><div class="ad-slot"></div></div>${story}`) +
                [`a`, `b`, `c`, `d`].map((id) => box(id, story)).join(``),
        );
        expect([`several`, `beside`].map(said)).toEqual([null, null]);
    });

    it(`is no link of a menu`, () => {
        page([`Contact`, `Reklama`, `About`, `Jobs`].map((word) => `<a class="link" id="${word}" href="/${word}"><span>${word}</span></a>`).join(``));
        expect(said(`Reklama`)).toBe(null);
    });

    const paid = [`a`, `b`, `c`].map((id) => tile(id, `Sponsored`)).join(``);

    it(`stays on a page that is about such`, () => {
        page(paid + tile(`d`));
        expect([`a`, `b`, `c`, `d`].map(said)).toEqual([null, null, null, null]);
    });

    it(`goes with the whole row and its title where there is much else, and the row comes back with a story in it`, () => {
        const rest = Array.from({ length: 20 }, (_, at) => `<a href="/${at}">Story</a>`).join(``);
        const leftovers = page(`<section id="more"><h2>Discover more</h2><div>${paid}</div></section><p>${rest}</p>`);
        expect([`more`, `a`, `b`, `c`].map(said)).toEqual([``, ``, ``, ``]);
        one(`b`).querySelector(`small`)?.replaceChildren(`Sport`);
        one(`b`).querySelector(`a`)?.replaceChildren(`A story longer than any title over a row of them is`);
        leftovers.look(true);
        expect([`more`, `a`, `b`, `c`].map(said)).toEqual([null, ``, null, ``]);
    });
});
