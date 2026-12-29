import "@intentic/testing/dom";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DEFAULT_TEXT_SIZE, TEXT_SIZES } from "@intentic/ui/text-size";

import { bootScript } from "./bootScript.test-helper";

const read = (path: string): string => readFileSync(resolve(import.meta.dirname, path), `utf8`);
const PAGES = [`../index.html`, `../../desktop-app/local.html`, `../../desktop-app/sandbox.html`];
const painted = TEXT_SIZES.filter((size) => size !== DEFAULT_TEXT_SIZE);

describe(`the text size ladder before a module loads`, () => {
    it.each(PAGES)(`%s paints every rung but the default`, async (page) => {
        const run = new Function(await bootScript(page));
        for (const size of TEXT_SIZES) {
            localStorage.setItem(`ui-text-size`, size);
            document.documentElement.removeAttribute(`data-text-size`);
            run();
            expect(document.documentElement.getAttribute(`data-text-size`)).toBe(size === DEFAULT_TEXT_SIZE ? null : size);
        }
    });

    it(`has a rule for every rung in the stylesheet`, () => {
        const tokens = read(`../../ui/src/styles/tokens.css`);
        for (const size of painted) {
            expect(tokens).toContain(`[data-text-size="${size}"]`);
        }
    });
});
