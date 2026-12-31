import { computed, ref, watch, type ComputedRef } from "vue";
import { definePreference } from "./preference.js";

export type ColorScheme = "light" | "dark";

const STORAGE_KEY = `ui-color-scheme`;
const DARK_ATTRIBUTE = `data-mode`;
const SKIN_ATTRIBUTE = `data-skin`;

// Skin flips inside dark mode (e.g. sanctum <-> silver) keep `scheme` at "dark" while changing the CSS tokens
// baked into rendered SVGs (Mermaid diagrams). One shared observer tracks `data-skin` changes for the whole app.
const skinVersion = ref(0);
if (typeof document !== `undefined` && typeof MutationObserver !== `undefined`) {
    new MutationObserver(() => {
        skinVersion.value += 1;
    }).observe(document.documentElement, { attributes: true, attributeFilter: [SKIN_ATTRIBUTE] });
}

// The scheme is an account preference, live in every window at once. It flips `data-mode` on <html>, the selector both the
// PrimeVue dark preset and role tokens key off. There is no personal accent colour since 2026-11-24, and no per-sandbox
// colour since 2026-12-04: a sandbox is told apart by its logo.

const apply = (value: ColorScheme): void => {
    if (value === `dark`) {
        document.documentElement.setAttribute(DARK_ATTRIBUTE, `dark`);
    } else {
        document.documentElement.removeAttribute(DARK_ATTRIBUTE);
    }
};

// A SCHEME THE WINDOW IS HANDED rather than one this page keeps. The desktop app's own faces (its setup card, its close
// question) are handed the workspace's scheme by the binary before they paint (`face_init_script` in windows.rs), and
// the Android app hands its WebView the look it wears (web's app/environments/nativeApp.ts, through `hand`). That is a
// fact about the window they stand in, not a preference this page may hold, so it wins over the setting and is never
// stored: the reader's own choice is still there underneath once nothing is handed. The desktop app leaves its key unset
// when it has nothing to announce. Read as a KEY rather than a property: the name belongs to the binary that writes it,
// not to this file.
const announced = (globalThis as unknown as Record<string, unknown>)[`__INTENTIC_MODE__`];
const given = ref<ColorScheme | undefined>(announced === `light` || announced === `dark` ? announced : undefined);

// Null until somebody chooses, so choosing what is already worn still stores a choice. A stored `system`, from when the app
// could follow the OS, reads as nobody's choice.
const stored = definePreference<ColorScheme | null>({
    key: STORAGE_KEY,
    read: (raw) => (raw === `light` || raw === `dark` ? raw : null),
    write: (value) => value,
});
const storedChoice = computed(() => stored.value);
/** The setting: dark until somebody chooses, which is the scheme of the look the app opens in (web's skins/themeRow.ts). */
const choice = computed<ColorScheme>(() => stored.value ?? `dark`);

/** The scheme actually on screen; read-only because the way to change it is `set`. */
const scheme: ComputedRef<ColorScheme> = computed(() => given.value ?? choice.value);

/** The scheme the window was handed, undefined while the setting decides. */
const handed: ComputedRef<ColorScheme | undefined> = computed(() => given.value);

// `sync` for the reason definePreference applies synchronously: a frame in the old look is the bug.
watch(scheme, apply, { immediate: true, flush: `sync` });

const set = (value: ColorScheme): void => {
    stored.value = value;
};

/** Wears `value` over the setting without storing it; undefined hands the scheme back to the setting. */
const hand = (value: ColorScheme | undefined): void => {
    given.value = value;
};

/** Chooses the scheme opposite to the one on screen. */
const toggle = (): void => {
    set(scheme.value === `dark` ? `light` : `dark`);
};

export function useTheme() {
    return { scheme, choice, storedChoice, handed, set, hand, toggle, skinVersion };
}
