// The ladder as the component actually climbs it: brandMark.test.ts asserts what the artwork gate accepts, this asserts
// what <BrandMark> then draws, which a passing gate cannot promise on its own.
import "@intentic/testing/dom";
import { BrandMark } from "@intentic/ui";
import { createApp, h, nextTick } from "vue";

const MARK = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="#6C4FE0"/></svg>`;

// No network, ever: the brand tier fetches. Stubbed to never resolve rather than fail, so "art beats logo" cannot pass
// merely because the fetch lost a race.
const mount = async (props: { readonly art?: string; readonly logo?: string; readonly icon?: string }): Promise<HTMLElement> => {
    // SAFETY: the runtime's own `fetch` type carries `preconnect`, which nothing here calls.
    globalThis.fetch = (() => new Promise(() => {})) as unknown as typeof fetch;
    const host = document.createElement(`div`);
    document.body.appendChild(host);
    createApp({ render: () => h(BrandMark, { size: 28, name: `intentic.example`, ...props }) }).mount(host);
    await nextTick();
    return host;
};

// The monogram is the only tier that renders as text.
it.each([
    [`artwork over a brand slug and a glyph`, { art: MARK, logo: `discord`, icon: `sparkles` }, true, ``],
    [`the glyph when the artwork is truncated`, { art: `<svg xmlns="http://www.w3.org/2000/svg"><rect fill="#6C`, icon: `sparkles` }, false, ``],
    [`initials when nothing above them can draw`, { art: `not a document`, icon: `no-such-glyph-in-this-build` }, false, `IE`],
])(`BrandMark draws %s`, async (_label, props, artwork, text) => {
    const host = await mount(props);
    expect(host.querySelector(`img`) !== null).toBe(artwork);
    expect(host.textContent?.trim()).toBe(text);
});

it(`falls through from broken artwork to the tier beneath on img error`, async () => {
    const host = await mount({ art: MARK });
    const img = host.querySelector(`img`);
    expect(img).not.toBeNull();
    img!.dispatchEvent(new Event(`error`));
    await nextTick();
    expect(host.querySelector(`img`)).toBeNull();
    expect(host.textContent?.trim()).toBe(`IE`);
});
