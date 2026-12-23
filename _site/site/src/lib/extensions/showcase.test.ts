import { readdirSync } from "node:fs";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import type { RegistryEntry } from "@intentic/registry";
import fallback from "../registry.fallback.json";
import { galleryLine, galleryTitle, HIDDEN, isShown, LINES, loadProblem, publisherOf } from "./showcase";

const entry = (name: string, extra: Partial<RegistryEntry> = {}): RegistryEntry => ({
    name,
    kind: "extension",
    trust: "listed",
    admitted: true,
    ...extra,
});

const words = (text: string): number => text.split(/\s+/u).filter((token) => /[\p{L}\p{N}]/u.test(token)).length;

describe("the gallery's listing", () => {
    it.each([
        ["intentic.deployments", "Deployments"],
        ["intentic.everyday-viewers", "Everyday viewers"],
        ["intentic.windows-apps", "Windows apps"],
        ["intentic.e-urzad", "e-Urząd"],
        ["someone.tiny_clock", "Tiny clock"],
    ])("%s is called %s", (name, title) => {
        expect(galleryTitle(entry(name))).toBe(title);
    });

    it("calls a listing what it calls itself", () => {
        expect(galleryTitle(entry("intentic.e-urzad", { title: "Urząd online" }))).toBe("Urząd online");
    });

    it("leaves out the reference build and the debug log", () => {
        expect(isShown(entry("intentic.example"))).toBe(false);
        expect(isShown(entry("intentic.logs"))).toBe(false);
        expect(isShown(entry("intentic.deployments"))).toBe(true);
    });

    it("uses the site's words, else the author's cut to a line", () => {
        expect(galleryLine(entry("intentic.issues", { description: "Issues — the inbox" }))).toBe("An inbox for the bugs your users report");
        expect(galleryLine(entry("someone.tiny", { description: "Shows a clock." }))).toBe("Shows a clock");
        expect(galleryLine(entry("someone.blank"))).toBeUndefined();
    });

    it("keeps every line the site writes to twelve words", () => {
        for (const [name, line] of Object.entries(LINES)) {
            expect([name, words(line) <= 12]).toEqual([name, true]);
        }
    });

    it("names the account that owns the source", () => {
        expect(publisherOf(entry("a.b", { install: { url: "https://github.com/intentic/extension-issues.git", ref: "x" } }))).toBe("intentic");
        expect(publisherOf(entry("a.b", { install: { url: "git@github.com:radarsu/intentic-feeds.git" } }))).toBe("radarsu");
        expect(publisherOf(entry("a.b", { install: { url: "https://git.example.org/team/thing.git" } }))).toBe("git.example.org");
        expect(publisherOf(entry("a.b"))).toBeUndefined();
    });

    it("says so only when the listed version does not load", () => {
        const checks = { sha: "s", manifest: "ok", bundle: "none" };
        expect(loadProblem(entry("a.b", { checks }))).toBeUndefined();
        expect(loadProblem(entry("a.b", { checks: { ...checks, bundle: "fails to import" } }))).toBe("Doesn't load at the listed version");
        expect(loadProblem(entry("a.b", { checks: { ...checks, manifest: "missing name" } }))).toBe("Doesn't load at the listed version");
    });

    it("has a drawn mark for every listing it shows from the registry", () => {
        const drawn = new Set(readdirSync(join(packageRoot(import.meta.url), "src/assets/extensions")).map((file) => file.replace(/\.svg$/u, "")));
        const shown = fallback.file.plugins.map((plugin) => plugin.name).filter((name) => !HIDDEN.has(name));
        expect(shown.filter((name) => !drawn.has(name))).toEqual([]);
    });
});
