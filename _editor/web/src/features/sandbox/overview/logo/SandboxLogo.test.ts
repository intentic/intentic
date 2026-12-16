import "@intentic/testing/dom";
import { SandboxLogo, logoStyleImage } from "@intentic/ui";
import { IconStub } from "@intentic/ui/testing";
import { type App, createApp, h, nextTick } from "vue";

let app: App | undefined;

const drawn = async (image: string): Promise<string> => {
    const root = document.createElement(`div`);
    document.body.append(root);
    app = createApp({ render: () => h(SandboxLogo, { image, size: 32 }) });
    app.component(`Icon`, IconStub);
    app.mount(root);
    await nextTick();
    return root.querySelector(`img`)!.getAttribute(`src`)!;
};

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

// A preset as the picker saved it before the Glaze look (2026-12-16): the line glyph, with the tinted square the
// earliest ones painted behind it.
const savedBefore = (icon: string, color: string): string =>
    `data:image/svg+xml,${encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" data-intentic-logo="${icon}:${color}">
        <rect width="64" height="64" rx="14" fill="${color}" fill-opacity=".14"/>
        <g transform="translate(12 12) scale(1.666667)" color="${color}"><path d="M3 3h18v18H3z" stroke="currentColor"/></g>
    </svg>`,
    )}`;

it(`redraws a preset saved in an earlier look in the current one, from its marker`, async () => {
    expect(await drawn(savedBefore(`box`, `#2b8fd9`))).toBe(logoStyleImage({ icon: `box`, color: `#2b8fd9` }));
});

it(`keeps the saved picture of a preset whose glyph has left the picker, minus its tinted square`, async () => {
    const drawnSvg = decodeURIComponent(await drawn(savedBefore(`moon`, `#2b8fd9`)));
    expect(drawnSvg).toContain(`data-intentic-logo="moon:#2b8fd9"`);
    expect(drawnSvg).not.toContain(`<rect`);
});

it(`leaves an uploaded image as it is`, async () => {
    const svg = `data:image/svg+xml,${encodeURIComponent(`<svg><rect width="64" height="64" rx="14" fill="#2b8fd9" fill-opacity=".14"/></svg>`)}`;
    expect(await drawn(svg)).toBe(svg);
});
