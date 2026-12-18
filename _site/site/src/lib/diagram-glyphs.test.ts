import { readFileSync } from "node:fs";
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
    "components/kit/Flow.astro",
] as const;
// The editor's own drawings, rendered: the only migrated components that may hold shapes.
const SHARED_DRAWINGS = new Set<string>(["components/figures/DiagramGlyph.astro", "components/figures/RoleMark.astro"]);

const stripComments = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/<!--[\s\S]*?-->/g, "");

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

    it("keeps the full Automation figure still and the compact card free of nested actions", () => {
        const automate = readFileSync(resolve(SITE_SRC, "components/figures/AutomateFigure.astro"), "utf8");
        expect(automate).not.toMatch(/@keyframes\b/u);
        expect(automateCard.nodes.every((node) => node.tip === undefined)).toBe(true);
    });
});
