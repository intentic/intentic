import { computed, ref, watch, type ComputedRef, type Ref } from "vue";
import { definePreference } from "@intentic/ui/preference";
import { useTheme } from "@intentic/ui/theme";

// A skin (`sanctum`, `silver`) is the workspace's whole look, applied as one `data-skin` attribute on <html>; a skin's
// CSS is scoped to `[data-skin=...]`, so `none` writes no attribute. Both skins are built on a dark canvas and have no
// daylight dress, so pinning either forces the dark scheme. A skin used to fetch its own webfont as it was applied; every
// face the app uses is served from this origin now (src/styles/faces.css), so there is nothing left for a skin to load.

/** What is on <html>. */
export type Skin = "none" | "sanctum" | "silver";
/** What the setting holds; `system` is the default, and means "whatever the resolved scheme asks for". */
export type SkinChoice = "system" | Skin;

const STORAGE_KEY = `ui-skin`;
const ATTRIBUTE = `data-skin`;
const SKINS: ReadonlySet<unknown> = new Set<Skin>([`none`, `sanctum`, `silver`]);
const isSkin = (value: unknown): value is Skin => SKINS.has(value);

const apply = (value: Skin): void => {
    if (value === `none`) {
        document.documentElement.removeAttribute(ATTRIBUTE);
    } else {
        document.documentElement.setAttribute(ATTRIBUTE, value);
    }
};

const choice: Ref<SkinChoice> = definePreference<SkinChoice>({
    key: STORAGE_KEY,
    read: (raw) => (isSkin(raw) ? raw : `system`),
    write: (value) => value,
});

const { scheme, set: setScheme } = useTheme();

// allow(module-state): the skin the window is handed, worn over the setting and never stored: the Android app's look,
// beside the scheme it hands useTheme (app/environments/nativeApp.ts). One window's, not one sandbox's. Undefined while
// the setting decides.
const given = ref<SkinChoice | undefined>(undefined);

// THE APP'S OWN LOOK, IN EACH LIGHT: sanctum is the dark one and there is no light one, so daylight is the app
// undressed. Silver is only ever worn when picked. Derived rather than stored, so an OS that flips at dusk carries the whole look with it.
// `none` is the plain look, and the plain look has no dark of its own any more (2026-12-03: Dark is Sanctum), so under
// a dark scheme it wears sanctum too, whatever stored or handed it.
const skin: ComputedRef<Skin> = computed(() => {
    const asked = given.value ?? choice.value;
    if (asked === `silver` || asked === `sanctum`) {
        return asked;
    }
    return scheme.value === `dark` ? `sanctum` : `none`;
});

watch(skin, apply, { immediate: true, flush: `sync` });

const setSkin = (value: SkinChoice): void => {
    choice.value = value;
    // Only an explicit pick of the skin drags the scheme with it: `system` is already agreeing with the scheme, and
    // forcing dark there would pin the very setting the reader just handed back to the OS.
    if (value === `sanctum` || value === `silver`) {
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
