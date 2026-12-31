import { computed, ref, watch } from "vue";
import { definePreference } from "@intentic/ui/preference";
import { useTheme } from "@intentic/ui/theme";
import { resolveLook, themeRowLook, type ThemeRow } from "./themeRow";

const theme = useTheme();
const stored = definePreference<string | null>({
    key: `ui-skin`,
    read: (raw) => raw,
    write: (value) => value,
});

// Android hands its WebView a look without replacing the browser's own preferences.
const handed = ref<ThemeRow>();
// Re-evaluated when either stored half arrives from another window or the account.
const row = computed(() => handed.value ?? resolveLook(theme.storedChoice.value, stored.value));
const skin = computed(() => themeRowLook(row.value).skin);

watch(
    skin,
    (value) => {
        if (value === `none`) {
            document.documentElement.removeAttribute(`data-skin`);
        } else {
            document.documentElement.setAttribute(`data-skin`, value);
        }
    },
    { immediate: true, flush: `sync` },
);

const setLook = (value: ThemeRow): void => {
    const pair = themeRowLook(value);
    stored.value = pair.skin;
    theme.set(pair.scheme);
};

const handLook = (value: ThemeRow | undefined): void => {
    handed.value = value;
    theme.hand(value === undefined ? undefined : themeRowLook(value).scheme);
};

export function useSkin() {
    return { skin, row, setLook, handLook };
}
