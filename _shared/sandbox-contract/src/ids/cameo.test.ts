import { CAMEO_BYTES, CAMEO_PALETTES, CAMEO_REFERENCES, CAMEO_TRAITS, type Cameo, cameoLayers, cameoOfBytes, drawCameo } from "./cameo.js";
import { CAMEO_ART, CAMEO_SYMBOLS } from "./cameo-art.generated.js";

const ALL_ONE = (cameo: Partial<Cameo>): Cameo => ({ ...cameoOfBytes([]), ...cameo });

describe(`Cameo`, () => {
    it(`has a symbol for every choice each layer can paint`, () => {
        const missing: string[] = [];
        for (const layer of CAMEO_ART.layers) {
            const traits = [...layer.symbol.matchAll(/\{([A-Za-z]+)\}/gu)].map(([, trait]) => trait ?? ``);
            const [trait] = traits;
            if (trait === undefined) {
                expect([...CAMEO_SYMBOLS.keys()]).toContain(layer.symbol);
                continue;
            }
            expect(traits).toHaveLength(1);
            const choices = new Map<string, readonly string[]>(Object.entries(CAMEO_TRAITS)).get(trait) ?? [];
            expect(choices.length).toBeGreaterThan(0);
            // A `when` on the trait the symbol is named by narrows what it paints; one on another trait does not.
            const painted = layer.when.find((when) => when.trait === trait)?.values ?? choices;
            for (const value of painted.filter((choice) => choice !== `none`)) {
                const symbol = layer.symbol.replace(`{${trait}}`, value);
                if (!CAMEO_SYMBOLS.has(symbol)) {
                    missing.push(symbol);
                }
            }
        }
        expect(missing).toEqual([]);
    });

    it(`colours every part from the palettes: no variable is left unfilled in any row`, () => {
        const family = <F extends keyof typeof CAMEO_PALETTES>(name: F): Cameo[] =>
            CAMEO_PALETTES[name].map((row) => ALL_ONE({ [name]: row, hair: `silk-bob`, facialHair: `boxed`, eyewear: `acetate`, jewelry: `hoop`, marks: `freckles` }));
        for (const cameo of [...family(`skin`), ...family(`hairColor`), ...family(`eyeColor`), ...family(`colorway`)]) {
            expect(drawCameo(cameo)).not.toContain(`var(`);
        }
        for (const hair of CAMEO_TRAITS.hair) {
            expect(drawCameo(ALL_ONE({ hair }))).not.toContain(`var(`);
        }
    });

    it(`paints a back of the hair only for the styles that have one, and the full beard only with the boxed beard`, () => {
        expect(cameoLayers(ALL_ONE({ hair: `silk-bob` }))).toContain(`hair-silk-bob-back`);
        expect(cameoLayers(ALL_ONE({ hair: `shaved` }))).not.toContain(`hair-shaved-back`);
        expect(cameoLayers(ALL_ONE({ facialHair: `boxed`, face: `round` }))).toEqual(expect.arrayContaining([`beard-round`, `facial-boxed`]));
        expect(cameoLayers(ALL_ONE({ facialHair: `pencil` })).some((symbol) => symbol.startsWith(`beard-`))).toBe(false);
        expect(cameoLayers(ALL_ONE({ eyewear: `none`, marks: `none` })).some((symbol) => symbol.endsWith(`-none`))).toBe(false);
    });

    it(`mirrors a portrait that faces left, the ground with it`, () => {
        expect(drawCameo(ALL_ONE({ facing: `left` }))).toContain(`<g transform="matrix(-1 0 0 1 120 0)">`);
        expect(drawCameo(ALL_ONE({ facing: `right` }))).not.toContain(`transform`);
    });

    it(`draws each reference portrait as standalone SVG that loads nothing`, () => {
        expect(CAMEO_REFERENCES.length).toBeGreaterThan(0);
        for (const { name: _name, ...cameo } of CAMEO_REFERENCES) {
            const svg = drawCameo(cameo);
            expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 120 120">.*<\/svg>$/u);
            expect(svg.replace(`http://www.w3.org/2000/svg`, ``)).not.toMatch(/https?:|href|url\(/u);
        }
    });

    it(`picks every trait from its own bytes, and wears the optional ones about as often as the art direction says`, () => {
        expect(CAMEO_BYTES).toBe(Object.keys(CAMEO_TRAITS).length + Object.keys(CAMEO_PALETTES).length + Object.keys(CAMEO_ART.presence).length);
        const count = 4096;
        const optional = [`marks`, `facialHair`, `eyewear`, `jewelry`] as const;
        const worn = new Map<(typeof optional)[number], number>();
        let seed = 1;
        const random = (): number => {
            seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
            return seed >>> 23;
        };
        for (let index = 0; index < count; index++) {
            const cameo = cameoOfBytes(Array.from({ length: CAMEO_BYTES }, random));
            for (const trait of optional) {
                worn.set(trait, (worn.get(trait) ?? 0) + (cameo[trait] === `none` ? 0 : 1));
            }
        }
        for (const trait of optional) {
            expect(Math.abs((worn.get(trait) ?? 0) / count - CAMEO_ART.presence[trait])).toBeLessThan(0.04);
        }
    });
});
