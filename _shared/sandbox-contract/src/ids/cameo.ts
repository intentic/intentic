import { CAMEO_ART, CAMEO_SYMBOLS } from "./cameo-art.generated.js";

/* CAMEO: Intentic's own portrait engine. It assembles a face from the hand-drawn layers in art/key-portraits/v1 (hair,
   face shape, eyes, brows, nose, mouth, wardrobe, and the optional marks, facial hair, eyewear and jewelry) painted in
   the manifest's order and coloured from its palettes. Pure and deterministic: the art is compiled into this package
   (cameo-art.generated.ts, written by scripts/write-cameo-art.mjs), so drawing a face reads no file and fetches nothing.
   key-face.ts draws a key's face with it. */

/** Each trait's choices, in the manifest's order. */
export const CAMEO_TRAITS = CAMEO_ART.traits;
/** Each palette family's rows (skin, hairColor, eyeColor, colorway), in the palette file's order. */
export const CAMEO_PALETTES = CAMEO_ART.rows;

type Traits = typeof CAMEO_TRAITS;
type Rows = typeof CAMEO_PALETTES;
/** One choice per trait and one row per palette family: everything a portrait is drawn from. */
export type Cameo = { -readonly [K in keyof Traits]: Traits[K][number] } & { -readonly [F in keyof Rows]: Rows[F][number] };
type Optional = keyof typeof CAMEO_ART.presence;

const at = <T>(from: readonly T[], index: number): T => {
    const one = from[index % from.length];
    if (one === undefined) {
        throw new Error(`cameo: an empty choice list`);
    }
    return one;
};

/** How many bytes cameoOfBytes reads: one per required trait and palette family, two per optional trait. */
export const CAMEO_BYTES = 20;

/** The portrait a run of bytes picks (a hash's, say): each required trait and palette row from a byte, and each optional
 *  trait worn as often as the art direction's presence says, in a variant from a second byte. Missing bytes read as 0. */
export const cameoOfBytes = (bytes: readonly number[]): Cameo => {
    let next = 0;
    const byte = (): number => bytes[next++] ?? 0;
    const one = <T>(from: readonly T[]): T => at(from, byte());
    const maybe = <K extends Optional>(trait: K): Traits[K][number] | `none` => {
        const worn = byte() < Math.round(CAMEO_ART.presence[trait] * 256);
        const variant = one(CAMEO_TRAITS[trait].filter((value) => value !== `none`));
        return worn ? variant : `none`;
    };
    return {
        facing: one(CAMEO_TRAITS.facing),
        hair: one(CAMEO_TRAITS.hair),
        face: one(CAMEO_TRAITS.face),
        eyes: one(CAMEO_TRAITS.eyes),
        brows: one(CAMEO_TRAITS.brows),
        nose: one(CAMEO_TRAITS.nose),
        mouth: one(CAMEO_TRAITS.mouth),
        wardrobe: one(CAMEO_TRAITS.wardrobe),
        skin: one(CAMEO_PALETTES.skin),
        hairColor: one(CAMEO_PALETTES.hairColor),
        eyeColor: one(CAMEO_PALETTES.eyeColor),
        colorway: one(CAMEO_PALETTES.colorway),
        marks: maybe(`marks`),
        facialHair: maybe(`facialHair`),
        eyewear: maybe(`eyewear`),
        jewelry: maybe(`jewelry`),
    };
};

const colorsOf = (cameo: Cameo): Map<string, string> =>
    new Map(
        Object.entries({
            ...CAMEO_ART.palettes.constants,
            ...CAMEO_ART.palettes.skin[cameo.skin],
            ...CAMEO_ART.palettes.hairColor[cameo.hairColor],
            ...CAMEO_ART.palettes.eyeColor[cameo.eyeColor],
            ...CAMEO_ART.palettes.colorway[cameo.colorway],
        }),
    );

const PLACEHOLDER = /\{([A-Za-z]+)\}/gu;
const VARIABLE = /var\(--([a-z-]+)\)/gu;

/** The symbol ids a portrait paints, bottom first: a layer whose `when` the portrait misses, or whose placeholder picks
 *  `none`, is left out. */
export const cameoLayers = (cameo: Cameo): string[] => {
    const values = new Map<string, string>(Object.entries(cameo));
    return CAMEO_ART.layers.flatMap((layer) => {
        const when: readonly { readonly trait: string; readonly values: readonly string[] }[] = layer.when;
        if (!when.every(({ trait, values: allowed }) => allowed.includes(values.get(trait) ?? ``))) {
            return [];
        }
        let none = false;
        const symbol = layer.symbol.replace(PLACEHOLDER, (_, trait: string) => {
            const value = values.get(trait) ?? `none`;
            none ||= value === `none`;
            return value;
        });
        return none ? [] : [symbol];
    });
};

/** The portrait as standalone SVG markup, its colours written in (no custom properties), filling a square. */
export const drawCameo = (cameo: Cameo): string => {
    const colors = colorsOf(cameo);
    const body = cameoLayers(cameo)
        .map((symbol) => CAMEO_SYMBOLS.get(symbol) ?? ``)
        .join(``)
        .replace(VARIABLE, (whole, name: string) => colors.get(name) ?? whole);
    const matrix = CAMEO_ART.facing[cameo.facing].join(` `);
    const facing = matrix === `1 0 0 1 0 0` ? body : `<g transform="matrix(${matrix})">${body}</g>`;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${CAMEO_ART.viewBox.join(` `)}">${facing}</svg>`;
};

/** The reference portraits the art was directed with, each with its name. */
export const CAMEO_REFERENCES = CAMEO_ART.references;
