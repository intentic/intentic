import type { ColorScheme, SchemeChoice } from "@intentic/ui/theme";

// Also bundled into the inline script that runs before the first paint. Keep this module free of Vue and storage.
const LOOKS = {
    system: { scheme: `system`, skin: `system` },
    light: { scheme: `light`, skin: `none` },
    dark: { scheme: `dark`, skin: `sanctum` },
    silver: { scheme: `dark`, skin: `silver` },
    sunset: { scheme: `dark`, skin: `sanctum-sunset` },
} as const;

export type ThemeRow = keyof typeof LOOKS;
export type SkinChoice = (typeof LOOKS)[ThemeRow][`skin`];
type Skin = Exclude<SkinChoice, "system">;
interface ThemeLook {
    readonly scheme: SchemeChoice;
    readonly skin: SkinChoice;
}

export const THEME_ROW = Object.keys(LOOKS) as readonly ThemeRow[];
export const themeRowLook = (row: ThemeRow): ThemeLook => LOOKS[row];

/** Older native builds call Dark by the name of its skin. */
export const lookName = (value: unknown): ThemeRow | undefined => (value === `sanctum` ? `dark` : THEME_ROW.find((row) => row === value));

const rowForSkin = (skin: string | null) => THEME_ROW.find((row) => LOOKS[row].skin === skin);
const isDarkSkin = (skin: SkinChoice): skin is Exclude<Skin, "none"> => skin !== `none` && skin !== `system`;

/** Absence is distinct from an explicit System choice. Older browsers may have saved only a skin. */
export const resolveLook = (scheme: string | null, skin: string | null): ThemeLook => {
    if (scheme === null && skin === null) {
        return LOOKS.sunset;
    }
    const selected = rowForSkin(skin);
    const choice = selected === undefined ? `system` : LOOKS[selected].skin;
    if (scheme === null && isDarkSkin(choice)) {
        return { scheme: `dark`, skin: choice };
    }
    return { scheme: scheme === `light` || scheme === `dark` ? scheme : `system`, skin: choice };
};

/** Whether the app is the whole screen, on Intentic OS: its own word, as it says it before a page loads. */
export const onOwnScreen = (): boolean => window[`__INTENTIC_DESKTOP__`]?.osScreen === true;

/** On Intentic OS (`own`) System is the system's own look, Sunset: the app is the whole of it, with no light of another's to
 *  follow. The app says the same of what it draws itself (state.rs `own_look`). */
export const systemScheme = (dark: boolean, own: boolean): ColorScheme => (own || dark ? `dark` : `light`);

export const wornSkin = (scheme: ColorScheme, skin: SkinChoice, own = false): Skin => {
    if (isDarkSkin(skin)) {
        return skin;
    }
    if (scheme === `light`) {
        return LOOKS.light.skin;
    }
    return own && skin === `system` ? LOOKS.sunset.skin : LOOKS.dark.skin;
};

export const themeRowValue = (scheme: SchemeChoice, choice: SkinChoice, skin: Skin): ThemeRow => {
    if (scheme === `system` && choice === `system`) {
        return `system`;
    }
    return skin === `none` ? scheme : (rowForSkin(skin) ?? scheme);
};
