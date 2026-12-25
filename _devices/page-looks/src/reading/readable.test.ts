import "@intentic/testing/dom";
import { isReadable, Readable, type Reads } from "./readable.js";

const at = (pathname: string) => ({ protocol: `https:`, pathname });
const words = (many: number): string => `word `.repeat(many);
const page = (body: string): Document => new DOMParser().parseFromString(`<body>${body}</body>`, `text/html`);

afterEach(() => {
    jest.useRealTimers();
    document.body.innerHTML = ``;
});

test(`an article is one to read, and the front of its site, a list of links and a comment are not`, () => {
    const article = page(`<article><p>${words(60)}</p><p>${words(80)}</p></article>`);
    expect(isReadable(article, at(`/2026/a-story`))).toBe(true);
    expect(isReadable(article, at(`/`))).toBe(false);
    expect(isReadable(article, { protocol: `file:`, pathname: `/a.html` })).toBe(false);
    expect(isReadable(page(`<p>Short.</p>`.repeat(90)), at(`/list`))).toBe(false);
    expect(isReadable(page(`<ul>${`<li><p>${words(80)}</p></li>`.repeat(5)}</ul>`), at(`/list`))).toBe(false);
    expect(isReadable(page(`<p class="comment">${words(400)}</p>`), at(`/thread`))).toBe(false);
});

test(`it is said once, and again when the page writes itself or goes on`, () => {
    jest.useFakeTimers();
    const said: Reads[] = [];
    history.replaceState(null, ``, `/story`);
    const readable = new Readable((word) => said.push(word));
    readable.begin();
    expect(said).toEqual([]);
    document.body.innerHTML = `<p>${words(200)}</p>`;
    jest.advanceTimersByTime(3000);
    expect(said.map(({ yes }) => yes)).toEqual([true]);
    document.body.innerHTML = `<p>Gone.</p>`;
    history.replaceState(null, ``, `/other`);
    readable.again();
    jest.advanceTimersByTime(3000);
    expect(said.map(({ yes }) => yes)).toEqual([true]);
    document.body.innerHTML = `<p>${words(200)}</p>`;
    readable.again();
    jest.advanceTimersByTime(3000);
    expect(said).toHaveLength(2);
    expect(said[1]?.page).toEndWith(`/other`);
});

test(`it is said again of a page the engine held on to and shows once more`, () => {
    jest.useFakeTimers();
    const said: Reads[] = [];
    history.replaceState(null, ``, `/story`);
    document.body.innerHTML = `<p>${words(200)}</p>`;
    const readable = new Readable((word) => said.push(word));
    readable.listen();
    readable.begin();
    jest.advanceTimersByTime(3000);
    const shown = (persisted: boolean) => dispatchEvent(Object.assign(new Event(`pageshow`), { persisted }));
    shown(false);
    expect(said).toHaveLength(1);
    shown(true);
    expect(said).toHaveLength(2);
});
