import { computed, ref, watch } from "vue";
import { definePreference } from "@intentic/ui/preference";
import { useTheme } from "@intentic/ui/theme";
import { onOwnScreen, resolveLook, systemScheme, themeRowLook, themeRowValue, wornSkin, type SkinChoice, type ThemeRow } from "./themeRow";

const theme = useTheme();
const ownScreen = onOwnScreen();
if (ownScreen) {
    theme.ownSystem.value = systemScheme(false, ownScreen);
}
const stored = definePreference<string | null>({
    key: `ui-skin`,
    read: (raw) => raw,
    write: (value) => value,
});

// Re-evaluate the pair when either preference arrives from another window or the account.
const look = computed(() => resolveLook(theme.storedChoice.value, stored.value));
watch(
    look,
    (value) => {
        theme.fallback.value = value.scheme;
    },
    { immediate: true, flush: `sync` },
);

// Android hands its WebView a look without replacing the browser's own preferences.
const given = ref<SkinChoice>();
const handed = computed(() => given.value);
const choice = computed(() => look.value.skin);
const skin = computed(() => wornSkin(theme.scheme.value, given.value ?? choice.value, ownScreen));
const row = computed(() => themeRowValue(theme.handed.value ?? theme.choice.value, given.value ?? choice.value, skin.value));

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
    const pair = value === undefined ? undefined : themeRowLook(value);
    given.value = pair?.skin;
    theme.hand(pair?.scheme);
};

export function useSkin() {
    return { skin, choice, handed, row, setLook, handLook };
}
