import { CAMEO_PALETTES, CAMEO_TRAITS, type Cameo, cameoOfBytes, drawCameo } from "./cameo.js";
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
});
