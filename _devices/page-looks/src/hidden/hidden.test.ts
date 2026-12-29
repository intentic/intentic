import { waitFor } from "@intentic/testing/bun";
import "@intentic/testing/dom";
import { Hidden } from "./hidden.js";

const worn = (): string => document.adoptedStyleSheets.map((sheet) => [...sheet.cssRules].map((rule) => rule.cssText).join(``)).join(``);

it(`hides what it is told, puts it back, and is worn again where the page drops it`, async () => {
    Object.defineProperty(document, `adoptedStyleSheets`, { configurable: true, writable: true, value: [] });
    const known = CSS.supports;
    CSS.supports = (asked: string): boolean => !asked.includes(`:::`);
    const hidden = new Hidden();
    hidden.set([{ at: `#chat` }, { at: `:::` }, { at: `.wall`, frees: true }]);
    expect(worn()).toContain(`#chat`);
    expect(worn()).not.toContain(`:::`);
    expect(worn()).toContain(`html:has(.wall)`);
    document.adoptedStyleSheets = [];
    document.body.append(document.createElement(`p`));
    await waitFor(() => expect(worn()).toContain(`#chat`));
    hidden.set([]);
    expect(worn()).not.toContain(`#chat`);
    CSS.supports = known;
});
