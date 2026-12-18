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
    "components/kit/Flow.astro",
] as const;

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
        for (const relative of MIGRATED_DIAGRAM_COMPONENTS) {
            const source = stripComments(readFileSync(resolve(SITE_SRC, relative), "utf8"));
            if (relative !== "components/figures/DiagramGlyph.astro") {
                expect(source).not.toMatch(/<svg\b/iu);
            }
            expect(source).not.toMatch(rawColor);
        }
    });

    it("keeps the full Automation figure still and the compact card free of nested actions", () => {
        const automate = readFileSync(resolve(SITE_SRC, "components/figures/AutomateFigure.astro"), "utf8");
        expect(automate).not.toMatch(/@keyframes\b/u);
        expect(automateCard.nodes.every((node) => node.tip === undefined)).toBe(true);
    });
});
