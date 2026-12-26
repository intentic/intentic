// When a mark asks for its brand, and what it is drawn with once the brand is known: a catalog draws fifty at a time.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { BrandMark } from "@intentic/ui";
import { type App, createApp, h } from "vue";

const LOGO = `<svg xmlns="http://www.w3.org/2000/svg" fill="#5865F2" viewBox="0 0 24 24"><path d="M0 0h24v24H0z"/></svg>`;

const real = globalThis.fetch;
const apps: App[] = [];
afterEach(() => {
    globalThis.fetch = real;
    for (const app of apps.splice(0)) {
        app.unmount();
    }
});

const mount = (logos: readonly string[]): HTMLElement => {
    const host = document.createElement(`div`);
    document.body.appendChild(host);
    const app = createApp({ render: () => logos.map((logo) => h(BrandMark, { size: 28, name: logo, logo, key: logo })) });
    apps.push(app);
    app.mount(host);
    return host;
};

it(`draws its marks before it asks for their brands, and one already known with it from the first`, async () => {
    const asked: string[] = [];
    // SAFETY: the runtime's own `fetch` type carries `preconnect`, which nothing here calls.
    globalThis.fetch = ((url: string) => {
        asked.push(url);
        return Promise.resolve(new Response(LOGO));
    }) as unknown as typeof fetch;

    const host = mount([`loads-one`, `loads-two`]);
    expect([asked, host.textContent]).toEqual([[], `LOLT`]);
    await waitFor(() => expect(host.querySelectorAll(`.brand-mark`)).toHaveLength(2));
    expect(asked).toHaveLength(2);

    expect(mount([`loads-one`]).querySelectorAll(`.brand-mark`)).toHaveLength(1);
    expect(asked).toHaveLength(2);
});
