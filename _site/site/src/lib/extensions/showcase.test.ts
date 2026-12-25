import { readdirSync } from "node:fs";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import type { RegistryEntry } from "@intentic/registry";
import fallback from "../registry.fallback.json";
import { HIDDEN, loadProblem, publisherOf } from "./showcase";

const entry = (name: string, extra: Partial<RegistryEntry> = {}): RegistryEntry => ({
    name,
    kind: "extension",
    trust: "listed",
    admitted: true,
    ...extra,
});

describe("the gallery's listing", () => {
    it("names the account that owns the source", () => {
        expect(publisherOf(entry("a.b", { install: { url: "https://github.com/intentic/extension-issues.git", ref: "x" } }))).toBe("intentic");
        expect(publisherOf(entry("a.b", { install: { url: "git@github.com:radarsu/intentic-feeds.git" } }))).toBe("radarsu");
        expect(publisherOf(entry("a.b", { install: { url: "https://git.example.org/team/thing.git" } }))).toBe("git.example.org");
        expect(publisherOf(entry("a.b"))).toBeUndefined();
    });

    it("says so only when the listed version does not load", () => {
        const checks = { sha: "s", manifest: "ok", bundle: "none" };
        expect(loadProblem(entry("a.b", { checks }))).toBeUndefined();
        expect(loadProblem(entry("a.b", { checks: { ...checks, bundle: "fails to import" } }))).not.toBeUndefined();
        expect(loadProblem(entry("a.b", { checks: { ...checks, manifest: "missing name" } }))).not.toBeUndefined();
    });

    it("has a drawn mark for every listing it shows from the registry", () => {
        const drawn = new Set(readdirSync(join(packageRoot(import.meta.url), "src/assets/extensions")).map((file) => file.replace(/\.svg$/u, "")));
        const shown = fallback.file.plugins.map((plugin) => plugin.name).filter((name) => !HIDDEN.has(name));
        expect(shown.filter((name) => !drawn.has(name))).toEqual([]);
    });
});
