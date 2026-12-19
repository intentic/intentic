import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import { specialDrawingFiles } from "../../components/kit/samples";

// THE FIGURE GRAMMAR (DESIGN.md, "Figure grammar"), held over every file that draws a figure, a chart or a scene, and
// every <figure> a page draws inline. A figure is composed from the kit's parts and reads the figure roles in
// system.css; it brings no palette, line weight, tracked type, frame or motion loop of its own. The special drawings
// listed with their reasons in the kit (`specialDrawings`) keep their own shapes and choreography, and nothing else.

const SITE_SRC = resolve(packageRoot(import.meta.url), "src");
const VISUAL_DIRS = ["components/figures", "components/benchmarks", "components/landing", "components/download", "components/devices"];
const VISUAL_FILES = [
    "components/kit/Flow.astro",
    "components/kit/Stat.astro",
    "components/kit/FeatureTile.astro",
    "components/content/PlanAccounts.astro",
    "components/content/NumberedSteps.astro",
    "components/DiscordThread.astro",
    "components/ProductShot.astro",
    "components/Window.astro",
];

const astroUnder = (dir: string): string[] =>
    readdirSync(resolve(SITE_SRC, dir), { recursive: true, encoding: "utf8" })
        .filter((name) => name.endsWith(".astro"))
        .map((name) => `${dir}/${name}`);
const read = (relative: string): string =>
    readFileSync(resolve(SITE_SRC, relative), "utf8")
        .replace(/\/\*[\s\S]*?\*\//gu, "")
        .replace(/<!--[\s\S]*?-->/gu, "")
        .replace(/^\s*\/\/.*$/gmu, "");

// What each rule refuses, and what to reach for instead.
const RULES = {
    "a raw colour (use a figure role)": /#[0-9a-f]{3,8}\b(?![\w-])|\b(?:rgba?|hsla?|oklch|oklab)\(/iu,
    "a Tailwind palette step the site does not have (use a status or figure role)":
        /\b(?:bg|text|border|fill|stroke|from|to|via|ring|outline)-(?:red|blue|green|amber|yellow|emerald|sky|slate|gray|zinc|stone|orange|violet|purple|pink|rose|teal|cyan|lime|indigo|black|white)(?:-\d{2,3})?\b/u,
    "an alpha of the brand ramp (use lit, picked or the chip fill)":
        /\b(?:bg|border|from|to|via|ring|fill|stroke|shadow)-(?:primary-\d{2,3}|gold(?:-bright)?|accent)\/|color-mix\(in \w+,\s*var\(--color-(?:primary-\d{2,3}|gold(?:-bright)?|accent)\)\s*\d/u,
    "a frame or glow of the figure's own (stand on the band; group with FigureGroup)": /\bbg-(?:canvas|overlay|card)\/[\w.[\]]+|\bblur-(?:sm|md|lg|xl|2xl|3xl)\b/u,
    "tracked capitals (labels are sentence case)":
        /\buppercase\b|text-transform\s*:\s*uppercase|tracking-(?:wide|wider|widest)\b|tracking-\[(?!-)|letter-spacing\s*[:=]\s*["']?(?:0?\.(?:0[5-9]|[1-9])|[1-9])/u,
} as const;
// Shapes, line weights and choreography: the special drawings' own, everyone else's from the parts and tokens.
const DRAWING_RULES = {
    "a motion loop of its own (figures are still)": /@keyframes\b/u,
    "a line weight of its own (use --role-edge-weight or .fig-wire)": /stroke-width\s*[:=]\s*["']?\d/u,
    "an SVG paint of its own (use the .fig-svg classes)": /\b(?:fill|stroke)="(?!none"|currentColor"|url\(|var\(--role-|\{)[^"]+"/u,
    "a duration or curve of its own (use --motion-* and --ease-*)":
        /(?:transition|animation)(?:-duration|-delay)?\s*:[^;{}]*?(?<![\w-])\d*\.?\d+m?s\b(?<!\b0m?s\b)|cubic-bezier\(|(?<![\w-])ease(?:-in-out|-in|-out)?(?=[\s;,])/u,
} as const;

const special = new Set(specialDrawingFiles);
const visualFiles = [...new Set([...VISUAL_DIRS.flatMap(astroUnder), ...VISUAL_FILES])].sort();
// A page's inline figures, photographs aside: a portrait is not a diagram.
const pageFigures = astroUnder("pages").flatMap((page) =>
    (read(page).match(/<figure\b[\s\S]*?<\/figure>/gu) ?? [])
        .filter((figure) => !/<(?:Image|img)\b/u.test(figure))
        .map((figure, index) => ({ where: `${page} <figure> #${index + 1}`, source: figure })),
);

const ALL_RULES = Object.entries({ ...RULES, ...DRAWING_RULES });
const SPECIAL_RULES = Object.entries(RULES);
const breaches = (where: string, source: string, drawing: boolean): string[] =>
    (drawing ? ALL_RULES : SPECIAL_RULES).filter(([, rule]) => rule.test(source)).map(([what]) => `${where}: ${what}`);

describe("the figure grammar", () => {
    it("covers the site's figures", () => {
        expect(visualFiles.length).toBeGreaterThan(60);
        expect(visualFiles).toContain("components/figures/AccessMapFigure.astro");
        expect(visualFiles).toContain("components/benchmarks/FieldChart.astro");
    });

    it("draws every figure, chart and scene from the figure roles and parts", () => {
        const found = visualFiles.flatMap((file) => breaches(file, read(file), !special.has(file)));
        expect(found).toEqual([]);
    });

    it("draws every inline figure on a page the same way", () => {
        const found = pageFigures.flatMap(({ where, source }) => breaches(where, source, !special.has(where.split(" ")[0] ?? "")));
        expect(found).toEqual([]);
    });

    it("lists every special drawing that is still on disk, and stills each one's motion when asked", () => {
        for (const file of special) {
            const source = readFileSync(resolve(SITE_SRC, file), "utf8");
            if (/@keyframes\b/u.test(source)) {
                expect([file, /prefers-reduced-motion|--motion-loop/u.test(source)]).toEqual([file, true]);
            }
        }
    });
});
