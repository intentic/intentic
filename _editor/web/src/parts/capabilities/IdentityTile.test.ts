import "@intentic/testing/dom";
import { IconStub } from "@intentic/ui/testing";
import { type App, createApp } from "vue";

const { default: IdentityTile } = await import("./IdentityTile.vue");

let app: App | undefined;
afterEach(() => app?.unmount());

const countOf = (total: number): Element | null => {
    const host = document.createElement(`div`);
    app = createApp(IdentityTile, { session: undefined, children: { total, running: 0, runs: false, hint: `${total} agents started` } });
    app.component(`Icon`, IconStub).mount(host);
    return host.querySelector(`[data-children-count]`);
};

describe(`the family count in the disc`, () => {
    it(`is the number while it has two digits`, () => {
        const count = countOf(99);
        expect(count?.textContent?.trim()).toBe(`99`);
    });

    it(`is the agents glyph past that, the exact figure still in its label`, () => {
        const count = countOf(120);
        expect(count?.textContent).not.toMatch(/\d/u);
        expect(count?.innerHTML).toContain(`subagents`);
        expect(count?.getAttribute(`aria-label`)).toBe(`120 agents started`);
    });
});
