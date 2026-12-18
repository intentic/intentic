import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { packageRoot, repoRoot } from "@intentic/constants/node";
import { trustAdmission, trustClaims, trustHead } from "@intentic/site-content/about";
import { heldTip } from "../../components/kit/kit";
import { held } from "./copy-budgets";

// The trust claims are said once, in site-content's about.ts, and the home page's band and /about/ both read them
// there. A second wording of a claim (the long and short pairs the two pages used to keep) is the drift this guards.

const CONTENT_SRC = resolve(repoRoot(import.meta.url), "_site/site-content/src");
const SITE_SRC = resolve(packageRoot(import.meta.url), "src");

const sources = (dir: string): string[] =>
    readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && /\.(?:ts|astro|mdx?)$/u.test(entry.name) && !entry.name.endsWith(".test.ts"))
        .map((entry) => resolve(entry.parentPath, entry.name));

describe("trust claims", () => {
    it("fit the kit's copy budgets, since both pages render them through it", () => {
        expect(held("eyebrow", trustHead.eyebrow, "trustHead")).toBe(trustHead.eyebrow);
        expect(held("heading", trustHead.heading, "trustHead")).toBe(trustHead.heading);
        expect(held("lede", trustAdmission, "trustAdmission")).toBe(trustAdmission);
        for (const claim of trustClaims) {
            expect(held("title", claim.title, claim.title)).toBe(claim.title);
            expect(held("line", claim.line, claim.title)).toBe(claim.line);
            expect(held("action", claim.evidence.label, claim.title)).toBe(claim.evidence.label);
            expect(heldTip(claim.tip, claim.title).body).toBe(claim.tip.body);
        }
    });

    it("each link to where a reader checks them", () => {
        for (const claim of trustClaims) {
            expect(claim.evidence.href, claim.title).toMatch(/^(?:https:\/\/|\/)/u);
        }
        expect(new Set(trustClaims.map((claim) => claim.glyph)).size).toBe(trustClaims.length);
    });

    it("keep one copy of their words", () => {
        const files = [...sources(CONTENT_SRC), ...sources(SITE_SRC)].map((path) => ({ path, text: readFileSync(path, "utf8") }));
        const phrases = [trustAdmission, ...trustClaims.flatMap((claim) => [claim.line, claim.tip.body])];
        for (const phrase of phrases) {
            // The claim's opening words, so a copy edited at its end still counts as a copy.
            const opening = phrase.split(" ").slice(0, 6).join(" ");
            const holders = files.filter((file) => file.text.includes(opening)).map((file) => file.path.slice(file.path.indexOf("_site/")));
            expect(holders, opening).toEqual(["_site/site-content/src/about.ts"]);
        }
    });
});
