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

export function useWallpaper() {
    return { wallpaper };
}
