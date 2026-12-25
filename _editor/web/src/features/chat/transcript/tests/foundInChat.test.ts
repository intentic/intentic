import "@intentic/testing/dom";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { effectScope, type EffectScope, nextTick, ref } from "vue";
import { lookedFor } from "../../../../models/conversations/panel/lookedFor";
import { foundWords } from "../../../../models/messages/rich/foundWords";
import { quotedMatch, useFoundInChat, wordsOnPage } from "../foundInChat";

// Pins where a chat opened from a search goes: to the message the board quoted, as soon as its row is drawn; to the newest
// one with the words when the quoted one never comes; nowhere for a title's hit, for another chat, or once the reader has
// taken the pane over.

const row = (text: string): string => `<div data-message-text><p>${text}</p></div>`;

const running: EffectScope[] = [];
beforeEach(() => {
    jest.useFakeTimers();
});
afterEach(() => {
    for (const effects of running.splice(0)) {
        effects.stop();
    }
    lookedFor.value = undefined;
    document.body.innerHTML = ``;
    jest.useRealTimers();
});

// A pane of rows, recording the text of every row it was brought to. The test DOM lays nothing out, so what the pane was
// asked to bring into view is read off the element asked.
const paneOf = (rows: string[]) => {
    const scroller = document.createElement(`div`);
    const content = document.createElement(`div`);
    content.innerHTML = rows.map(row).join(``);
    scroller.append(content);
    document.body.append(scroller);
    const brought: string[] = [];
    jest.spyOn(Element.prototype, `scrollIntoView`).mockImplementation(function (this: Element) {
        brought.push(this.textContent ?? ``);
    });
    const left = jest.fn();
    const id = ref(`a1`);
    const effects = effectScope();
    running.push(effects);
    effects.run(() => useFoundInChat({ scroller: ref(scroller), content: ref(content), conversationId: () => id.value, leave: left }));
    const ask = async (over: Partial<NonNullable<typeof lookedFor.value>> = {}): Promise<void> => {
        lookedFor.value = { conversationId: `a1`, words: `browser`, matchCase: false, quote: `open the browser and look`, ...over };
        await nextTick();
        await advanceTimersByTimeAsync(1);
    };
    return { scroller, content, brought, left, id, ask };
};

it(`goes to the message that was quoted, not the first or the newest one with the words`, async () => {
    const pane = paneOf([`a browser`, `Please open the <b>browser</b> and look at it`, `the browser is open`]);
    await pane.ask({ quote: `…open the browser and look at` });
    expect([pane.brought, pane.left.mock.calls.length]).toEqual([[`browser`], 1]);
});

it(`waits for the quoted row to be drawn`, async () => {
    const pane = paneOf([`the browser is open`, `nothing here`]);
    await pane.ask();
    expect(pane.brought).toEqual([]);
    pane.content.insertAdjacentHTML(`afterbegin`, row(`now open the browser and look`));
    await advanceTimersByTimeAsync(50);
    expect(pane.brought).toEqual([`now open the browser and look`]);
});

it(`settles for the newest message with the words when the quoted one never comes`, async () => {
    const pane = paneOf([`a browser`, `the browser is open`, `nothing here`]);
    await pane.ask();
    await advanceTimersByTimeAsync(2_000);
    expect(pane.brought).toEqual([`the browser is open`]);
});

it(`stays at the end for a title's hit, for another chat's search, and for words that are not there`, async () => {
    const pane = paneOf([`open the browser and look`]);
    await pane.ask({ quote: undefined });
    await pane.ask({ conversationId: `a2` });
    await pane.ask({ words: `elsewhere`, quote: `elsewhere again` });
    await advanceTimersByTimeAsync(2_000);
    expect([pane.brought, pane.left.mock.calls.length]).toEqual([[], 0]);
});

it(`leaves the pane where a reader who scrolled first has put it`, async () => {
    const pane = paneOf([`the browser is open`]);
    await pane.ask();
    pane.scroller.dispatchEvent(new Event(`wheel`));
    pane.content.insertAdjacentHTML(`afterbegin`, row(`now open the browser and look`));
    await advanceTimersByTimeAsync(2_000);
    expect(pane.brought).toEqual([]);
});

it(`finds the quoted message by the words around the match, cut and spaced as the board cuts them`, () => {
    const pane = paneOf([`Is the browser open?`, `In the  browser panel, press Run`]);
    const found = foundWords(pane.content.querySelectorAll(`[data-message-text]`), `browser`);
    expect(quotedMatch(found, `…the browser panel, press…`, `browser`)?.root.textContent).toBe(`In the  browser panel, press Run`);
    expect(quotedMatch(found, `never said in a browser there`, `browser`)).toBeUndefined();
});

it(`finds on the page what the board's search found: a word where one is asked for, else the words apart`, () => {
    const page = document.createElement(`div`);
    page.innerHTML = [`an icon and an IC, public`, `a sidebar of any width`].map(row).join(``);
    const found = (words: string, matchCase = false): string[] =>
        wordsOnPage(page.querySelectorAll(`[data-message-text]`), { words, matchCase }).map((match) =>
            (match.startContainer.textContent ?? ``).slice(match.startOffset, match.endOffset),
        );
    expect(found(` ic `)).toEqual([`IC`]);
    expect(found(` ic `, true)).toEqual([]);
    expect(found(`ic`)).toEqual([`ic`, `IC`]);
    expect(found(`width sidebar`)).toEqual([`sidebar`, `width`]);
});
