import { computed, watch, type Ref, type WritableComputedRef } from "vue";
import { definePreference } from "@intentic/ui/preference";
import { useSkin } from "./useSkin";

// A wallpaper is a picture behind the agents board, chosen on its own and worn under any look: it is one
// `data-wallpaper` attribute on <html>, and wallpapers.css draws it, picking each picture's dark or light master from
// the scheme. `none` writes no attribute. Until somebody picks one it is the look's own: `sunset` under the Sunset look,
// which is made for that picture, and `mist` under every other. A picked one stays put whatever look is worn after it.

/** Every wallpaper there is; the list the Appearance row offers, in order. */
export const WALLPAPERS = [`none`, `mist`, `valley`, `sunset`] as const;
export type Wallpaper = (typeof WALLPAPERS)[number];

const STORAGE_KEY = `ui-wallpaper`;
const ATTRIBUTE = `data-wallpaper`;
const isWallpaper = (value: unknown): value is Wallpaper => WALLPAPERS.includes(value as Wallpaper);

const apply = (value: Wallpaper): void => {
    if (value === `none`) {
        document.documentElement.removeAttribute(ATTRIBUTE);
    } else {
        document.documentElement.setAttribute(ATTRIBUTE, value);
    }
};

const choice: Ref<Wallpaper | undefined> = definePreference<Wallpaper | undefined>({
    key: STORAGE_KEY,
    read: (raw) => (isWallpaper(raw) ? raw : undefined),
    write: (value) => value ?? null,
});

const { skin } = useSkin();

const wallpaper: WritableComputedRef<Wallpaper> = computed({
    get: () => choice.value ?? (skin.value === `sanctum-sunset` ? `sunset` : `mist`),
    set: (value) => {
        choice.value = value;
    },
});

watch(wallpaper, apply, { immediate: true, flush: `sync` });

// THE PICTURE IS KEPT LOADED for as long as it is worn, not only while a board draws it. A CSS background holds its
// image only while an element shows it: once the board was left, the browser was free to drop the picture, and coming
// back after a while fetched it again (through a service worker that had gone idle) and decoded it, which showed the
// bare canvas, black at night, for a second or two. An Image held here keeps it in the browser's memory cache, so the
// board's background finds it at once. Its address is read back from wallpapers.css (`--wallpaper-art` on <html>),
// which alone knows which cut a scheme, a skin and a screen wear.
let held: HTMLImageElement | undefined;

const artUrl = (): string | undefined => {
    const art = getComputedStyle(document.documentElement).getPropertyValue(`--wallpaper-art`).trim();
    if (!art.startsWith(`url(`)) {
        return undefined;
    }
    const inner = art.slice(4, -1).trim();
    const quote = inner.at(0);
    return quote === `"` || quote === `'` ? inner.slice(1, -1) : inner;
};

const hold = (): void => {
    const url = artUrl();
    if (url === undefined) {
        held = undefined;
    } else if (held?.src !== new URL(url, document.baseURI).href) {
        held = new Image();
        held.src = url;
    }
};

new MutationObserver(hold).observe(document.documentElement, { attributes: true, attributeFilter: [ATTRIBUTE, `data-mode`, `data-skin`] });
window.matchMedia?.(`(max-width: 40rem) and (max-resolution: 1.5dppx)`).addEventListener(`change`, hold);
// The stylesheet may land after this module runs (the dev server injects it): look again once the page has loaded.
window.addEventListener(`load`, hold, { once: true });
hold();

export function useWallpaper() {
    return { wallpaper };
}
