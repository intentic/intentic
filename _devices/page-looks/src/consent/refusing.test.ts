import { waitFor } from "@intentic/testing/bun";
import "@intentic/testing/dom";
import { encodeRules } from "@duckduckgo/autoconsent";
import { type Asks, refuse } from "./refusing.js";

const pressed: string[] = [];
const said: string[] = [];
const notice = (...words: readonly string[]): void => {
    document.body.innerHTML = `<div id="notice" role="dialog" style="position:fixed">
        <p>We and our partners use cookies to store information on your device. You can accept or reject them.</p>
        ${words.map((word) => `<button id="${word.split(` `)[0]?.toLowerCase()}">${word}</button>`).join(``)}</div>`;
    for (const button of document.querySelectorAll(`button`)) {
        button.addEventListener(`click`, () => {
            pressed.push(button.id);
            document.querySelector(`#notice`)?.remove();
        });
    }
};
const asks = (rules: Parameters<typeof encodeRules>[0] | undefined, more: Partial<Asks> = {}): Asks => ({
    rules: async () => (rules === undefined ? undefined : { autoconsent: [], compact: encodeRules(rules, null) }),
    run: async () => false,
    refused: () => void said.push(`refused`),
    over: (isAnswered) => void said.push(`over ${isAnswered}`),
    ...more,
});

describe(`a site that asks about cookies`, () => {
    beforeEach(() => {
        pressed.length = 0;
        said.length = 0;
        Object.defineProperty(document, `adoptedStyleSheets`, { configurable: true, writable: true, value: [] });
        // Nothing is laid out here: what is fixed on the page is taken to be seen (`isElementVisible`).
        jest.spyOn(HTMLElement.prototype, `offsetParent`, `get`).mockImplementation(() => document.body);
    });
    afterEach(() => jest.restoreAllMocks());

    it(`is told no by the rule for it, and that is said once it is done`, async () => {
        notice(`Accept all`, `Reject all`);
        await refuse(
            asks([
                {
                    name: `house`,
                    detectCmp: [{ exists: `#notice` }],
                    detectPopup: [{ visible: `#notice` }],
                    optOut: [{ waitForThenClick: `#reject` }],
                    optIn: [],
                },
            ]),
        );
        await waitFor(() => expect(said).toEqual([`refused`, `over true`]), { timeout: 4000 });
        expect(pressed).toEqual([`reject`]);
        // Nothing it hides by is in the page's own elements.
        expect(document.querySelector(`style`)).toBe(null);
    });

    it(`is left alone where nothing is to be refused`, async () => {
        notice(`Accept all`, `Reject all`);
        await refuse(asks(undefined));
        expect(said).toEqual([`over false`]);
        expect(pressed).toEqual([]);
    });

    it(`is asked in its own world where a notice answers only there`, async () => {
        notice(`Reject all`);
        const ran: string[] = [];
        await refuse(
            asks(
                [
                    {
                        name: `own`,
                        detectCmp: [{ eval: `EVAL_DIDOMI_OPT_OUT` }],
                        detectPopup: [{ exists: `#notice` }],
                        optOut: [{ click: `#reject` }],
                        optIn: [],
                    },
                ],
                { run: async (code) => code.includes(`Didomi`) && ran.push(code) > 0 },
            ),
        );
        await waitFor(() => expect(pressed).toEqual([`reject`]), { timeout: 4000 });
        expect(ran[0]).toContain(`Didomi`);
    });

    it(`is given the time an answer takes, and is over as that ends`, async () => {
        const later = globalThis.setTimeout;
        // The long wait for a notice, cut short.
        jest.spyOn(globalThis, `setTimeout`).mockImplementation(((run: () => void, ms?: number) => later(run, ms === 8000 ? 200 : ms)) as typeof setTimeout);
        const slow = {
            name: `slow`,
            intermediate: true,
            detectCmp: [{ exists: `#notice` }],
            detectPopup: [{ exists: `#notice` }],
            optOut: [{ wait: 600 }, { click: `#reject` }],
            optIn: [],
        };
        notice(`Accept all`, `Reject all`);
        await refuse(asks([slow], { over: (isAnswered) => void said.push(`over ${isAnswered} after ${pressed.length}`) }));
        await waitFor(() => expect(said).toEqual([`over false after 1`]), { timeout: 4000 });
    });
});
