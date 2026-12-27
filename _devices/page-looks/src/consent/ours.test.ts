import { waitFor } from "@intentic/testing/bun";
import "@intentic/testing/dom";
import { encodeRules } from "@duckduckgo/autoconsent";
import { OURS } from "./ours.js";
import { refuse } from "./refusing.js";

const pressed: string[] = [];
const press = (selector: string, then: () => void = () => {}): void =>
    document.querySelector(selector)?.addEventListener(`click`, () => {
        pressed.push(selector);
        then();
    });

const told = async (name: string): Promise<void> => {
    let isAnswered: boolean | undefined;
    await refuse({
        rules: async () => ({ autoconsent: OURS.filter((rule) => rule.name === name).map((rule) => ({ ...rule, runContext: {} })), compact: encodeRules([], null) }),
        run: async () => false,
        refused: () => {},
        over: (is) => (isAnswered = is),
    });
    await waitFor(() => expect(isAnswered).toBe(true), { timeout: 4500 });
};

describe(`the notices only our own rules know`, () => {
    beforeEach(() => {
        pressed.length = 0;
        Object.defineProperty(document, `adoptedStyleSheets`, { configurable: true, writable: true, value: [] });
        jest.spyOn(HTMLElement.prototype, `offsetParent`, `get`).mockImplementation(() => document.body);
    });
    afterEach(() => jest.restoreAllMocks());

    it(`are told no at Wirtualna Polska, whose second question goes unanswered and out of the way`, async () => {
        document.body.innerHTML = `<div id="over"><div role="dialog" aria-label="Plansza informacyjna WP">
            <button data-a11y="button" id="no">Odrzucam</button><button id="yes">Akceptuję</button></div></div><main>news</main>`;
        press(`#yes`);
        press(`#no`, () => (document.querySelector(`#no`)!.outerHTML = `<button id="pay">Kup</button>`));
        await told(`wirtualna-polska`);
        expect(pressed).toEqual([`#no`]);
        const worn = document.adoptedStyleSheets.flatMap((sheet) => [...sheet.cssRules].map((rule) => rule.cssText)).join(`\n`);
        expect(worn).toMatch(/display:\s*none/);
        expect(worn).toMatch(/filter:\s*none/);
    });

    it(`are told no at Empik with every switch off, whatever they came as`, async () => {
        document.body.innerHTML = `<div><div class="CookiesConsentsBannerRodo-module_wrapper"><div id="rodo-dialog-desc">
            <button id="yes">Zaakceptuj zgody</button><button id="choose">Dostosuj zgody</button></div></div></div>`;
        press(`#yes`);
        press(`#choose`, () => {
            document.querySelector(`#rodo-dialog-desc`)!.outerHTML = `<div role="dialog">
                <input type="checkbox" id="cookie-consent-switch-1-a"><input type="checkbox" checked id="cookie-consent-switch-2-b">
                <button id="all">Zaakceptuj wszystkie zgody</button><button id="save">Zapisz ustawienia</button></div>`;
            press(`#all`);
            press(`#save`, () => pressed.push(`${document.querySelectorAll(`input:checked`).length} on`));
        });
        await told(`empik`);
        expect(pressed).toEqual([`#choose`, `#save`, `0 on`]);
    });

    it(`are told no at Ikea, inside the element it draws its own in`, async () => {
        document.body.innerHTML = `<ikea-cookie-consent></ikea-cookie-consent>`;
        const root = document.querySelector(`ikea-cookie-consent`)!.attachShadow({ mode: `open` });
        root.innerHTML = `<ccm-button id="consent-banner-accept-all"></ccm-button><ccm-button id="consent-banner-reject-optional"></ccm-button>`;
        for (const button of root.querySelectorAll(`ccm-button`)) {
            button.addEventListener(`click`, () => pressed.push(button.id));
        }
        await told(`ikea`);
        expect(pressed).toEqual([`consent-banner-reject-optional`]);
    });
});
