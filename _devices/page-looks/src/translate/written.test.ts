import "@intentic/testing/dom";
import { type Written, Writing } from "./written.js";

const GERMAN = `Der Bundestag hat ein Gesetz beschlossen. `;

afterEach(() => {
    jest.useRealTimers();
    document.body.innerHTML = ``;
});

const writing = (wordsOf = (node: Text) => node.data) => {
    const said: Written[] = [];
    return {
        said,
        writing: new Writing(
            (word) => said.push(word),
            wordsOf,
            () => document.documentElement.getAttribute(`lang`),
        ),
    };
};

test(`a page says what it is about, and not what is round that, nor its code`, () => {
    document.body.innerHTML = `<nav>Home Search Menu</nav><main><p>${GERMAN.repeat(20)}</p><pre>const a = 1</pre></main>`;
    const { said, writing: page } = writing();
    page.begin();
    expect(said).toHaveLength(1);
    expect(said[0]!.text).toStartWith(`Der Bundestag`);
    expect(said[0]!.text).not.toMatch(/Home|const/);
    document.body.innerHTML = `<p>${GERMAN.repeat(500)}</p>`;
    const long = writing();
    long.writing.begin();
    expect(long.said[0]!.text.length).toBeLessThanOrEqual(3000);
});

test(`one that writes itself is looked at again, until it has said enough`, () => {
    jest.useFakeTimers();
    document.body.innerHTML = `<div>Lädt</div>`;
    const { said, writing: page } = writing();
    page.begin();
    document.body.innerHTML = `<p>${GERMAN.repeat(20)}</p>`;
    jest.advanceTimersByTime(6000);
    expect(said.map(({ text }) => text.length > 300)).toEqual([false, true]);
    page.again();
    jest.advanceTimersByTime(6000);
    expect(said).toHaveLength(3);
});

test(`a translated page says what it was written in`, () => {
    document.body.innerHTML = `<p>${`The law was passed. `.repeat(20)}</p>`;
    const { said, writing: page } = writing(() => GERMAN.repeat(10));
    page.begin();
    expect(said[0]!.text).toStartWith(`Der Bundestag`);
});
