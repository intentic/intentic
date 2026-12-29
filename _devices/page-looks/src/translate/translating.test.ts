import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import type { Words } from "./parts.js";
import { Translating } from "./translating.js";

// No page is laid out here: which elements are in sight is said by hand.
type Entries = (entries: readonly { target: Element; isIntersecting: boolean }[]) => void;
let sight: { heard: Entries; near: Set<Element> } | undefined;
class Sight {
    readonly near = new Set<Element>();
    constructor(heard: Entries) {
        sight = { heard, near: this.near };
    }
    observe(target: Element): void {
        this.near.add(target);
        if (!target.closest(`.far`)) {
            queueMicrotask(() => this.near.has(target) && sight?.heard([{ target, isIntersecting: true }]));
        }
    }
    unobserve(target: Element): void {
        this.near.delete(target);
    }
    disconnect(): void {
        this.near.clear();
    }
}
const see = (selector: string): void => {
    const target = document.querySelector(selector)!;
    sight!.heard([{ target, isIntersecting: true }]);
};

const until = (is: () => boolean): Promise<void> => waitFor(() => expect(is()).toBe(true), { timeout: 3000, interval: 5 });
const rest = (ms = 250) => new Promise((resolve) => setTimeout(resolve, ms));

/** Every word in capitals, its marks as they were. */
const loud = (text: string): string => text.replaceAll(/<[^>]*>|[^<]+/gu, (part) => (part.startsWith(`<`) ? part : part.toUpperCase()));

let asked: Words[][] = [];
let translating: Translating | undefined;
const begin = (html: string, translate?: (texts: readonly Words[]) => Promise<string[] | undefined>): Translating => {
    asked = [];
    document.documentElement.setAttribute(`lang`, `de`);
    document.body.innerHTML = html;
    translating = new Translating(async (_, texts) => {
        asked.push([...texts]);
        return translate === undefined ? texts.map(({ text }) => loud(text)) : translate(texts);
    });
    translating.turn({ turn: 1, from: `de`, to: `en` });
    return translating;
};

beforeEach(() => {
    globalThis.IntersectionObserver = Sight as unknown as typeof IntersectionObserver;
});
afterEach(() => {
    translating?.turn(null);
    document.body.innerHTML = ``;
    document.documentElement.removeAttribute(`lang`);
});

const PAGE = `<h1>Das Gesetz</h1><p>Der <a href="/b">Bundestag</a> hat beschlossen.</p><input placeholder="Suche hier" value="mein text"><input type="submit" value="Senden"><p class="far">Weit unten</p>`;

test(`a page is translated as it is read, and shown as it was`, async () => {
    const page = begin(PAGE);
    await until(() => document.querySelectorAll(`input`)[1]!.value === `SENDEN`);
    expect(document.querySelector(`h1`)!.textContent).toBe(`DAS GESETZ`);
    expect(document.querySelector(`p`)!.innerHTML).toBe(`DER <a href="/b">BUNDESTAG</a> HAT BESCHLOSSEN.`);
    const field = document.querySelector(`input`)!;
    expect([field.value, field.placeholder]).toEqual([`mein text`, `SUCHE HIER`]);
    expect(document.documentElement.lang).toBe(`en`);
    expect(page.langOf()).toBe(`de`);
    expect(page.wordsOf(document.querySelector(`h1`)!.firstChild as Text)).toBe(`Das Gesetz`);
    const far = document.querySelector(`.far`)!;
    expect(far.textContent).toBe(`Weit unten`);
    see(`.far`);
    await until(() => far.textContent === `WEIT UNTEN`);
    page.turn(null);
    expect(document.body.innerHTML).toBe(PAGE);
    expect(document.documentElement.lang).toBe(`de`);
});

test(`what the page adds or writes anew is translated too, and what is typed is not`, async () => {
    const page = begin(`<ul><li>Eins</li></ul><p id="a">Noch <b>eins</b></p><div contenteditable>Mein Text</div>`);
    const text = (selector: string) => document.querySelector(selector)!.textContent;
    await until(() => text(`#a`) === `NOCH EINS`);
    document.querySelector(`ul`)!.insertAdjacentHTML(`beforeend`, `<li>Zwei <a>Dinge</a></li>`);
    document.querySelector(`[contenteditable]`)!.append(` geht weiter`);
    await until(() => text(`ul`) === `EINSZWEI DINGE`);
    document.querySelector(`b`)!.firstChild!.nodeValue = `zwei`;
    await until(() => text(`#a`) === `NOCH ZWEI`);
    document.querySelector(`#a`)!.append(` und drei`);
    await until(() => text(`#a`) === `NOCH ZWEI UND DREI`);
    document.querySelector(`li`)!.textContent = `Fertig`;
    await until(() => text(`li`) === `FERTIG`);
    expect(text(`[contenteditable]`)).toBe(`Mein Text geht weiter`);
    page.turn(null);
    expect(document.body.innerHTML).toBe(
        `<ul><li>Fertig</li><li>Zwei <a>Dinge</a></li></ul><p id="a">Noch <b>zwei</b> und drei</p><div contenteditable="">Mein Text geht weiter</div>`,
    );
});

// The app forgets what it was asked before the person said something else, and never answers.
test.each([
    [`turned off and on again`, [null, { turn: 3, from: `de`, to: `en` }]],
    [`to be in another language`, [{ turn: 2, from: `de`, to: `pl` }]],
    [`asked for once more`, [{ turn: 2, from: `de`, to: `en` }]],
])(`a page %s while its words are away does not wait for them`, async (_what, turns) => {
    let isLost = true;
    const page = begin(`<p>Guten Tag</p>`, (texts) => {
        const answers = isLost ? new Promise<undefined>(() => undefined) : Promise.resolve(texts.map(({ text }) => loud(text)));
        isLost = false;
        return answers;
    });
    await until(() => asked.length === 1);
    turns.forEach((turn) => page.turn(turn));
    await until(() => document.querySelector(`p`)!.textContent === `GUTEN TAG`);
    expect(asked).toHaveLength(2);
});

test(`the page's words are not asked for twice where it only says again that it is on`, async () => {
    const page = begin(`<p>Guten Tag</p>`, (texts) => rest(60).then(() => texts.map(({ text }) => loud(text))));
    await until(() => asked.length === 1);
    page.turn({ turn: 1, from: `de`, to: `en` });
    await until(() => document.querySelector(`p`)!.textContent === `GUTEN TAG`);
    expect(asked).toHaveLength(1);
});

test(`a page that writes a line all the time keeps it, and costs no more`, async () => {
    begin(`<p>Es ist spät</p>`);
    const line = document.querySelector(`p`)!;
    for (let at = 0; at < 9; at += 1) {
        line.textContent = `Es ist ${`viel `.repeat(at)}später`;
        await rest(130);
    }
    await rest();
    expect(line.textContent).toBe(`Es ist ${`viel `.repeat(8)}später`);
    expect(asked.length).toBeLessThan(9);
});

test(`the same words are asked for once, and a long page is asked for a little at a time`, async () => {
    begin(`<p>Mehr lesen</p>`.repeat(30) + Array.from({ length: 40 }, (_, at) => `<p>${`Absatz ${at} hat viele Worte. `.repeat(5)}</p>`).join(``));
    await until(() => /ABSATZ 39/.test(document.body.textContent));
    const texts = asked.flat().map(({ text }) => text);
    expect(new Set(texts).size).toBe(texts.length);
    expect(asked.length).toBeGreaterThan(1);
    for (const some of asked) {
        expect(some.reduce((sum, { text }) => sum + text.length, 0)).toBeLessThanOrEqual(3200);
    }
});

test(`where nothing comes back the page stays, and is asked for again only so often`, async () => {
    const page = begin(`<p>Guten Tag</p>`, async () => undefined);
    await until(() => asked.length === 1);
    await rest(100);
    expect(document.body.textContent).toBe(`Guten Tag`);
    // Asked for once more by the person, it goes on where it was.
    page.turn({ turn: 2, from: `de`, to: `en` });
    await until(() => asked.length === 2);
});

test(`what was asked for before the original was shown again changes nothing`, async () => {
    let answer: ((made: string[]) => void) | undefined;
    const page = begin(`<p>Guten Tag</p>`, () => new Promise((resolve) => (answer = resolve)));
    await until(() => answer !== undefined);
    page.turn(null);
    answer!([`Good day`]);
    await rest(50);
    expect(document.body.textContent).toBe(`Guten Tag`);
});
