import "@intentic/testing/dom";
import { provideSandboxFaces, type SandboxFace, SandboxMark } from "@intentic/ui";
import { type App, createApp, h, nextTick, ref } from "vue";

// A sandbox drawn from its address alone: every way its logo can be missing still leaves a mark, and says whose it is.

const faces = ref<Record<string, SandboxFace>>({});
provideSandboxFaces((url) => faces.value[url]);

let app: App | undefined;
const mount = (url?: string): HTMLElement => {
    const host = document.createElement(`div`);
    document.body.append(host);
    app = createApp({ render: () => h(SandboxMark, { url, size: 20 }) });
    app.directive(`tooltip`, {});
    app.mount(host);
    return host;
};
const said = (host: HTMLElement): string | null | undefined => host.querySelector(`[role=img]`)?.getAttribute(`aria-label`);

afterEach(() => {
    app?.unmount();
    app = undefined;
    faces.value = {};
    document.body.innerHTML = ``;
});

it(`draws the logo, named`, () => {
    faces.value = { a: { name: `Shinobi`, image: `data:image/png;base64,AA==` } };
    const host = mount(`a`);
    expect(host.querySelector(`img`)?.getAttribute(`src`)).toBe(`data:image/png;base64,AA==`);
    expect(said(host)).toBe(`Shinobi`);
});

it(`draws the initial for a sandbox with no logo, and for one whose logo does not load`, async () => {
    faces.value = { a: { name: `Shinobi`, image: null }, b: { name: `Broken`, image: `data:image/png;base64,no` } };
    expect(mount(`a`).textContent?.trim()).toBe(`S`);
    app?.unmount();
    const host = mount(`b`);
    host.querySelector(`img`)?.dispatchEvent(new Event(`error`));
    await nextTick();
    expect(host.querySelector(`img`)).toBeNull();
    expect(host.textContent?.trim()).toBe(`B`);
});

it(`draws a glyph for a sandbox the reader does not know, until their list says who it is`, async () => {
    const host = mount(`a`);
    expect(host.querySelector(`img`)).toBeNull();
    expect(said(host)).toBe(`Another sandbox`);
    faces.value = { a: { name: `Shinobi`, image: null } };
    await nextTick();
    expect(said(host)).toBe(`Shinobi`);
});

it(`draws the glyph where not even an address was recorded`, () => {
    expect(said(mount())).toBe(`Another sandbox`);
});
