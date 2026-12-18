import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ICONS } from "@intentic/ui/icons";
import { automateCard } from "../components/figures/automate-flow";
import { diagramGlyph } from "./diagram-glyphs";

const SITE_SRC = resolve(import.meta.dirname, "..");
const MIGRATED_DIAGRAM_COMPONENTS = [
    "components/figures/DiagramGlyph.astro",
    "components/figures/FigureNode.astro",
    "components/figures/AutomateFigure.astro",
    "components/figures/AccessMapFigure.astro",
    "components/figures/RoleMark.astro",
    "components/figures/FigureGroup.astro",
    "components/figures/ArchitectureFigure.astro",
    "components/figures/SandboxingFigure.astro",
    "components/kit/Flow.astro",
    "components/figures/BigPictureFigure.astro",
    "components/figures/BigPicturePeeks.astro",
    "components/figures/SandboxMark.astro",
] as const;
// The editor's own drawings, rendered: the only migrated components that may hold shapes.
const SHARED_DRAWINGS = new Set<string>(["components/figures/DiagramGlyph.astro", "components/figures/RoleMark.astro"]);

const stripComments = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/<!--[\s\S]*?-->/g, "");
// The docs pages' scenes (every component in these folders) and the parts they are drawn with.
const MIGRATED_DOCS_SCENES = ["components/figures/between-sandboxes", "components/figures/network"] as const;
const MIGRATED_DOCS_PARTS = [
    "components/figures/DocsFigure.astro",
    "components/figures/FigureBox.astro",
    "components/figures/FigureWire.astro",
] as const;

describe("diagram glyphs and pilot guardrails", () => {
    it("uses the editor's drawing for every Automation subject", () => {
        expect(diagramGlyph("push")).toBe(ICONS["git-branch"]);
        expect(diagramGlyph("alert")).toBe(ICONS["exclamation-circle"]);
        expect(diagramGlyph("payment")).toBe(ICONS["credit-card"]);
        expect(diagramGlyph("email")).toBe(ICONS.envelope);
        expect(diagramGlyph("message")).toBe(ICONS.comments);
        expect(diagramGlyph("schedule")).toBe(ICONS.automations);
        expect(diagramGlyph("command")).toBe(ICONS.terminal);
        expect(diagramGlyph("agents")).toBe(ICONS.robot);
        expect(diagramGlyph("skip")).toBe(ICONS.minus);
    });

    it("keeps duplicate product SVGs and raw color literals out of migrated diagram components", () => {
        const rawColor = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab)\(/iu;
        // A hand-drawn glyph: shapes in markup, or an icon's 24-unit box. An empty <svg> a script draws lines into is not one.
        const handDrawn = /<(?:path|circle|rect|line|polygon|polyline|ellipse)\b|viewBox="0 0 24 24"/iu;
        for (const relative of MIGRATED_DIAGRAM_COMPONENTS) {
            const source = stripComments(readFileSync(resolve(SITE_SRC, relative), "utf8"));
            if (!SHARED_DRAWINGS.has(relative)) {
                expect(source).not.toMatch(handDrawn);
            }
            expect(source).not.toMatch(rawColor);
        }
    });

    it("draws the access map with the app map's glyphs and no private motion loop", () => {
        expect(diagramGlyph("bolt")).toBe(ICONS.bolt);
        expect(diagramGlyph("sandbox")).toBe(ICONS.box);
        expect(diagramGlyph("pencil")).toBe(ICONS.pencil);
        expect(diagramGlyph("eye")).toBe(ICONS.eye);
        const map = readFileSync(resolve(SITE_SRC, "components/figures/AccessMapFigure.astro"), "utf8");
        expect(map).not.toMatch(/@keyframes\b|animateMotion|setInterval/u);
    });

    it("draws the big picture still, with the app's glyphs and no colour of a sandbox's own", () => {
        expect(diagramGlyph("browsers")).toBe(ICONS.browsers);
        expect(diagramGlyph("mobile")).toBe(ICONS.mobile);
        expect(diagramGlyph("cloud")).toBe(ICONS.cloud);
        expect(diagramGlyph("github")).toBe(ICONS.github);
        for (const relative of ["components/figures/BigPictureFigure.astro", "components/figures/BigPicturePeeks.astro"]) {
            const source = stripComments(readFileSync(resolve(SITE_SRC, relative), "utf8"));
            // A loop, a timed intro, or a hue per sandbox (`--h`) is what this figure moved away from.
            expect(source).not.toMatch(/@keyframes\b|animation\s*:|setInterval|IntersectionObserver|--h\b/u);
            expect(source).not.toMatch(/big-picture-art/u);
        }
    });

    it("keeps the full Automation figure still and the compact card free of nested actions", () => {
        const automate = readFileSync(resolve(SITE_SRC, "components/figures/AutomateFigure.astro"), "utf8");
        expect(automate).not.toMatch(/@keyframes\b/u);
        expect(automateCard.nodes.every((node) => node.tip === undefined)).toBe(true);
    });

    it("draws the docs' maps with the editor's place glyphs, complete at rest", () => {
        expect(diagramGlyph("browser")).toBe(ICONS.browsers);
        expect(diagramGlyph("platform")).toBe(ICONS.server);
        expect(diagramGlyph("lock")).toBe(ICONS.lock);
        expect(diagramGlyph("capabilities")).toBe(ICONS.plug);
        expect(diagramGlyph("automations")).toBe(ICONS.automations);
        for (const relative of ["components/figures/ArchitectureFigure.astro", "components/figures/SandboxingFigure.astro"]) {
            const figure = readFileSync(resolve(SITE_SRC, relative), "utf8");
            expect(figure).not.toMatch(/@keyframes\b|<script\b|setInterval/u);
        }
    });

    it("draws the download page's glyphs from the editor, keeping only the systems' own marks", () => {
        expect(diagramGlyph("download")).toBe(ICONS.download);
        expect(diagramGlyph("warning")).toBe(ICONS["exclamation-triangle"]);
        expect(diagramGlyph("sandbox")).toBe(ICONS.box);
        const glyphs = stripComments(readFileSync(resolve(SITE_SRC, "components/download/glyphs.ts"), "utf8"));
        // A brand mark is a fill; a stroke here would be a second icon table.
        expect(glyphs).not.toMatch(/stroke/u);
    });

    it("draws the docs pages' scenes still, with the kit's parts and the app's glyphs", () => {
        const scenes = MIGRATED_DOCS_SCENES.flatMap((folder) =>
            readdirSync(resolve(SITE_SRC, folder))
                .filter((name) => name.endsWith(".astro"))
                .map((name) => `${folder}/${name}`),
        );
        expect(scenes.length).toBeGreaterThan(20);
        for (const relative of [...scenes, ...MIGRATED_DOCS_PARTS]) {
            const source = stripComments(readFileSync(resolve(SITE_SRC, relative), "utf8"));
            // No drawing of its own (an svg, a shape, an icon's 24-unit box), no raw colour, nothing that moves on its own.
            expect(source).not.toMatch(/<(?:svg|path|circle|rect|line|polygon|polyline|ellipse)\b|viewBox="0 0 24 24"/iu);
            expect(source).not.toMatch(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab)\(/iu);
            expect(source).not.toMatch(/@keyframes\b|animation\s*:|setInterval|IntersectionObserver/u);
        }
    });

    it("draws nothing of its own outside the kit's inventory of special drawings", () => {
        // The kit's Drawings section (`specialDrawings` in components/kit/samples.ts) says why each of these draws its own
        // shapes. A new file here is a new exception: compose it from the editor's parts instead, or add it to that
        // inventory with its reason after reviewing it against the nearest existing one.
        const drawings = new Set([
            "components/CreatorLinks.astro",
            "components/DownloadCta.astro",
            "components/Landing.astro",
            "components/MobileNav.astro",
            "components/Nav.astro",
            "components/ProviderMark.astro",
            "components/ornaments.ts",
            "components/download/SameSandbox.astro",
            "components/download/glyphs.ts",
            "components/figures/RoleMark.astro",
            "components/figures/TempleFigure.astro",
            "components/figures/WorksiteFigure.astro",
            "components/kit/Glyph.astro",
            "components/landing/SharedAgentEmblem.astro",
            "lib/navIcons.ts",
            "pages/about.astro",
            "pages/developers/index.astro",
            "pages/developers/publish.astro",
            "pages/extensions/index.astro",
        ]);
        const shapes = /<(?:path|circle|rect|polygon|polyline|line|ellipse)\b/u;
        const drawing = readdirSync(SITE_SRC, { recursive: true, encoding: "utf8" })
            .filter((relative) => /\.(?:astro|ts)$/u.test(relative) && !relative.endsWith(".test.ts"))
            .filter((relative) => shapes.test(readFileSync(resolve(SITE_SRC, relative), "utf8")))
            .sort();
        expect(drawing).toEqual([...drawings].sort());
    });
});
