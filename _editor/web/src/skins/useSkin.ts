import { computed, ref, watch, type ComputedRef, type Ref } from "vue";
import { choosePreference, definePreference, storedPreference } from "@intentic/ui/preference";
import { useTheme } from "@intentic/ui/theme";

// A skin (`sanctum`, `sanctum-sunset`, `silver`) is the workspace's whole look, applied as one `data-skin` attribute on
// <html>; a skin's CSS is scoped to it, so `none` writes no attribute. `sanctum-sunset` is Sanctum cut in slate: it wears
// every rule of sanctum.css (`[data-skin|="sanctum"]`) and answers its materials in sunset.css. The skins are built on a
// dark canvas and have no daylight dress, so pinning one forces the dark scheme. A skin used to fetch its own webfont as
// it was applied; every face the app uses is served from this origin now (src/styles/faces.css), so there is nothing left
// for a skin to load.

/** What is on <html>. */
export type Skin = "none" | "sanctum" | "sanctum-sunset" | "silver";
/** What the setting holds; `system` follows the resolved scheme when chosen. */
export type SkinChoice = "system" | Skin;

const STORAGE_KEY = `ui-skin`;
const SCHEME_STORAGE_KEY = `ui-color-scheme`;
const ATTRIBUTE = `data-skin`;
const SKINS: ReadonlySet<unknown> = new Set<Skin>([`none`, `sanctum`, `sanctum-sunset`, `silver`]);
const isSkin = (value: unknown): value is Skin => SKINS.has(value);
// Each of these is a dark look worn whatever the scheme says; `none` follows it.
const isDarkSkin = (value: SkinChoice): value is Exclude<Skin, "none"> => value !== `none` && value !== `system`;

const apply = (value: Skin): void => {
    if (value === `none`) {
        document.documentElement.removeAttribute(ATTRIBUTE);
    } else {
        document.documentElement.setAttribute(ATTRIBUTE, value);
    }
};

const choice: Ref<SkinChoice> = definePreference<SkinChoice>({
    key: STORAGE_KEY,
    // Both halves absent means no look has been chosen: Sunset is the app default. If only one half is present, let
    // the missing half follow its old System behavior so a previously stored partial preference still reads the same.
    read: (raw) => {
        if (raw === `system` || isSkin(raw)) {
            return raw;
        }
        return raw === null && storedPreference(SCHEME_STORAGE_KEY) === null ? `sanctum-sunset` : `system`;
    },
    write: (value) => value,
});

const { scheme, set: setScheme } = useTheme();

// the skin the window is handed, worn over the setting and never stored: the Android app's look,
// beside the scheme it hands useTheme (app/environments/nativeApp.ts). One window's, not one sandbox's. Undefined while
// the setting decides.
const given = ref<SkinChoice | undefined>(undefined);

// THE APP'S OWN LOOK, IN EACH LIGHT: sanctum is the dark one and there is no light one, so daylight is the app
// undressed. Silver and Sunset are only ever worn when picked. Derived rather than stored, so an OS that flips at dusk
// carries the whole look with it.
// `none` is the plain look, and the plain look has no dark of its own any more (2026-12-03: Dark is Sanctum), so under
// a dark scheme it wears sanctum too, whatever stored or handed it.
const skin: ComputedRef<Skin> = computed(() => {
    const asked = given.value ?? choice.value;
    if (isDarkSkin(asked)) {
        return asked;
    }
    return scheme.value === `dark` ? `sanctum` : `none`;
});

watch(skin, apply, { immediate: true, flush: `sync` });

const setSkin = (value: SkinChoice): void => {
    // Picking the implicit default leaves the ref unchanged. Persist it so the other half of the look
    // cannot turn this missing skin into System on reload.
    if (value === `sanctum-sunset` && choice.value === value && storedPreference(STORAGE_KEY) === null) {
        choosePreference(STORAGE_KEY, value);
    } else {
        choice.value = value;
    }
    // Only an explicit pick of the skin drags the scheme with it: `system` is already agreeing with the scheme, and
    // forcing dark there would pin the very setting the reader just handed back to the OS.
    if (isDarkSkin(value)) {
        setScheme(`dark`);
    }
};

const handed: ComputedRef<SkinChoice | undefined> = computed(() => given.value);

/** Wears `value` over the setting without storing it; undefined hands the skin back to the setting. */
const hand = (value: SkinChoice | undefined): void => {
    given.value = value;
};

export function useSkin() {
    return { skin, choice, handed, setSkin, hand };
}
