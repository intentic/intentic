import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { IconStub } from "@intentic/ui/testing";
import PrimeVue from "primevue/config";
import { type App, createApp, h, nextTick } from "vue";
import { LOGO_ICONS, logoStyleImage, readLogoStyle, SWATCHES, swatchHex } from "@intentic/ui";
import SandboxLogoStyleDialog from "./SandboxLogoStyleDialog.vue";

let app: App | undefined;
const write = jest.fn<(image: string) => Promise<void>>();
const closed = jest.fn<() => void>();
const ember = swatchHex(SWATCHES.find((swatch) => swatch.key === `ember`)!);
const savedImage = logoStyleImage({ icon: `shop`, color: ember });

const mount = async (image: string | null = savedImage): Promise<void> => {
    const root = document.createElement(`div`);
    document.body.append(root);
    app = createApp({ render: () => h(SandboxLogoStyleDialog, { image, name: `My sandbox`, write, onClose: closed }) });
    app.use(PrimeVue);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(root);
    await nextTick();
};
const button = (label: string): HTMLButtonElement =>
    [...document.querySelectorAll<HTMLButtonElement>(`button`)].find(
        (candidate) => candidate.getAttribute(`aria-label`) === label || candidate.textContent?.trim() === label,
    )!;
const preview = (): HTMLImageElement => document.querySelector<HTMLImageElement>(`[aria-label="Logo preview"] img`)!;

beforeEach(() => {
    write.mockReset().mockResolvedValue(undefined);
    closed.mockClear();
});
afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

it(`restores saved choices and keeps the matching preview when reopened`, async () => {
    await mount();
    expect(button(`Shop`).getAttribute(`aria-pressed`)).toBe(`true`);
    expect(button(`Ember`).getAttribute(`aria-checked`)).toBe(`true`);
    expect(preview().getAttribute(`src`)).toBe(savedImage);
    expect(button(`Save`).disabled).toBe(true);
});

it(`previews both choices before saving the exact image being previewed`, async () => {
    await mount();
    button(`Research`).click();
    button(`Slate`).click();
    await nextTick();
    const image = preview().getAttribute(`src`)!;
    expect(readLogoStyle(image)?.icon).toBe(`flask`);
    const ink = document.createElement(`span`);
    ink.style.color = readLogoStyle(image)!.color;
    expect(ink.style.color).toBe(button(`Slate`).style.backgroundColor);
    expect(button(`Slate`).getAttribute(`aria-checked`)).toBe(`true`);
    expect(button(`Ember`).getAttribute(`aria-checked`)).toBe(`false`);
    expect(button(`Research`).getAttribute(`aria-pressed`)).toBe(`true`);
    expect(button(`Shop`).getAttribute(`aria-pressed`)).toBe(`false`);
    expect(image).not.toBe(savedImage);
    expect(write).not.toHaveBeenCalled();
    button(`Save`).click();
    await waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith(image);
});

it(`starts a sandbox with no preset on Personal in Ember`, async () => {
    await mount(`data:image/webp;base64,CUSTOM`);
    expect(readLogoStyle(preview().getAttribute(`src`))).toEqual({ icon: `home`, color: ember });
    expect(button(`Personal`).getAttribute(`aria-pressed`)).toBe(`true`);
});

it(`draws every choice as the logo it would save, in the colour picked`, async () => {
    await mount();
    button(`Slate`).click();
    await nextTick();
    const slate = swatchHex(SWATCHES.find((swatch) => swatch.key === `slate`)!);
    const drawn = [...document.querySelectorAll<HTMLImageElement>(`button[aria-pressed] img`)].map((image) => image.getAttribute(`src`));
    expect(drawn).toEqual(LOGO_ICONS.map((icon) => logoStyleImage({ icon, color: slate })));
});

it(`opens a preset whose glyph has left the picker on Personal, ready to save in the current look`, async () => {
    const retired = `data:image/svg+xml,${encodeURIComponent(`<svg data-intentic-logo="moon:${ember}"></svg>`)}`;
    await mount(retired);
    expect(button(`Personal`).getAttribute(`aria-pressed`)).toBe(`true`);
    expect(button(`Save`).disabled).toBe(false);
});

it(`reopens an older preset on the swatch nearest its colour, so the picker says which one it wears`, async () => {
    await mount(logoStyleImage({ icon: `globe`, color: `#e07400` }));
    expect(button(`Website`).getAttribute(`aria-pressed`)).toBe(`true`);
    expect(document.querySelectorAll(`button[aria-checked="true"]`)).toHaveLength(1);
});

it(`cancels a draft without replacing an uploaded image`, async () => {
    await mount(`data:image/webp;base64,CUSTOM`);
    button(`Travel`).click();
    await nextTick();
    button(`Cancel`).click();
    expect(closed).toHaveBeenCalledTimes(1);
    expect(write).not.toHaveBeenCalled();
});

it(`keeps the draft and the dialog open after a failed save, allowing a retry`, async () => {
    write.mockRejectedValueOnce(new Error(`Please try again.`));
    await mount();
    button(`Bot`).click();
    await nextTick();
    const image = preview().getAttribute(`src`);
    button(`Save`).click();
    await waitFor(() => expect(document.querySelector(`[role="alert"]`)?.textContent).toBe(`Please try again.`));
    expect(closed).not.toHaveBeenCalled();
    expect(preview().getAttribute(`src`)).toBe(image);
    expect(button(`Save`).disabled).toBe(false);
    button(`Save`).click();
    await waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
    expect(write).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenLastCalledWith(image);
});
