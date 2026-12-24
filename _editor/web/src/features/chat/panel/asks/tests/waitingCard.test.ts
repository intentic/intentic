import "@intentic/testing/dom";
import { answerIn, askRowIn, focusAsk, revealRow, scrollToShow } from "../waitingCard";

// Between an ask in the dock above the composer and the row it was asked in: the dock's answer is handed the keyboard,
// and a row is brought into the room the sticky footer leaves, not centred behind it.

const pane = (html: string): HTMLElement => {
    const root = document.createElement(`div`);
    root.innerHTML = html;
    // The ring as the animations it starts, which jsdom lacks and nothing reads back.
    root.animate = jest.fn();
    document.body.append(root);
    return root;
};
afterEach(() => document.body.replaceChildren());

it(`finds the row an ask was made in by the key the dock lists it under`, () => {
    const root = pane(`<div data-ask-row="card:a" id="a"></div><div data-ask-row="need:b" id="b"></div>`);
    expect([askRowIn(root, `need:b`)?.id, askRowIn(root, `card:none`)]).toEqual([`b`, undefined]);
});

it.each([
    [`the option already picked`, `question`, `<button class="chat-option" id="one" aria-checked="false"></button><button class="chat-option" id="two" aria-checked="true"></button>`, `two`],
    [`the first option offered`, `question`, `<button class="chat-option" id="one" aria-checked="false"></button><button class="chat-option" id="two" aria-checked="false"></button>`, `one`],
    [`the first answer that can still be pressed`, `permission`, `<button id="disclose"></button><div class="chat-card-row"><button id="busy" disabled></button><button id="deny"></button></div>`, `deny`],
] as const)(`hands the keyboard to %s`, (_name, kind, html, id) => {
    expect(answerIn(pane(html), kind).id).toBe(id);
});

it(`hands it to a plan's body itself, read from its top, focusable from script only so Tab still walks the answers`, () => {
    const body = pane(`<button>Approve</button>`);
    focusAsk(body, `plan`);
    expect([document.activeElement === body, body.getAttribute(`tabindex`)]).toEqual([true, `-1`]);
});

// On a phone the footer is half the screen: a row centred in the whole scroller sat behind the composer.
it(`scrolls a row into the room above the footer: not at all, centred, or its head at the top when taller`, () => {
    const by = (top: number, bottom: number): number => scrollToShow({ top, bottom }, { top: 0, bottom: 300 });
    expect([by(100, 140), by(500, 540), by(500, 1_000)]).toEqual([0, 370, 488]);

    const [scroller, footer, row] = [pane(``), pane(``), pane(``)];
    const at = (element: HTMLElement, top: number, bottom: number): void => {
        element.getBoundingClientRect = () => new DOMRect(0, top, 0, bottom - top);
    };
    at(scroller, 0, 800);
    at(footer, 400, 800);
    at(row, 500, 540);
    scroller.scrollBy = jest.fn();
    revealRow(row, scroller, footer);
    expect(scroller.scrollBy).toHaveBeenCalledWith(expect.objectContaining({ top: 320 }));
});
