import type { ColorScheme } from "@intentic/ui/theme";

// Also bundled into the inline script that runs before the first paint. Keep this module free of Vue and storage.
// In the order Settings offers them, the default first. It calls `dark` Sanctum dark and `light` Sanctum light; the names
// here are the ones the desktop and Android apps keep and send, so they stay.
const LOOKS = {
    sunset: { scheme: `dark`, skin: `sanctum-sunset` },
    dark: { scheme: `dark`, skin: `sanctum` },
    light: { scheme: `light`, skin: `none` },
    silver: { scheme: `dark`, skin: `silver` },
} as const;

export type ThemeRow = keyof typeof LOOKS;
interface ThemeLook {
    readonly scheme: ColorScheme;
    readonly skin: (typeof LOOKS)[ThemeRow][`skin`];
}

/** Worn until somebody chooses. */
const DEFAULT_LOOK: ThemeRow = `sunset`;

export const THEME_ROW = Object.keys(LOOKS) as readonly ThemeRow[];
export const themeRowLook = (row: ThemeRow): ThemeLook => LOOKS[row];

/** Older native builds call Sanctum dark by its skin's name, and may still say System, which is gone. */
const OLDER_NAMES: ReadonlyMap<unknown, ThemeRow> = new Map([
    [`sanctum`, `dark`],
    [`system`, DEFAULT_LOOK],
]);
export const lookName = (value: unknown): ThemeRow | undefined => OLDER_NAMES.get(value) ?? THEME_ROW.find((row) => row === value);

/**
 * The look the two stored halves make; one may be missing or unreadable. A light scheme is Sanctum light whatever skin is
 * beside it. A stored `system` counts as no choice: until 2026-11 every link from intentic.dev wrote one into the browser.
 */
export const resolveLook = (scheme: string | null, skin: string | null): ThemeRow => {
    if (scheme === `light`) {
        return `light`;
    }
    const skinned = THEME_ROW.find((row) => row !== `light` && LOOKS[row].skin === skin);
    return skinned ?? (scheme === `dark` ? `dark` : DEFAULT_LOOK);
};
