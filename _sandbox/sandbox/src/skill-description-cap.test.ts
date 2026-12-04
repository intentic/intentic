import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import { rosterSummary } from "./capabilities/browser-skill.js";
import { parseSkillFile, SKILL_DESCRIPTION_MAX, SKILL_FILE } from "./skill-file.js";

// Every skill this repository writes, held to the skills list's line (skill-file.ts SKILL_DESCRIPTION_MAX): the SKILL.md
// files the image seeds and the extensions and agent tools ship, and the skills the daemon writes from a template in its
// own source, found by their frontmatter so a new one is held to it without being listed here.

const ROOT = repoRoot(import.meta.url);
const SOURCES = ["_sandbox/sandbox/seed-skills", "_sandbox/sandbox/src", "_extensions", "_agent-tools", "_tools/extension-example"];
const SKIPPED = new Set(["node_modules", "dist", ".git", ".turbo", "fixtures"]);

const filesUnder = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        if (SKIPPED.has(entry.name)) {
            return [];
        }
        const path = join(dir, entry.name);
        return entry.isDirectory() ? filesUnder(path) : [path];
    });

const FILES = SOURCES.flatMap((source) => filesUnder(join(ROOT, source)));

// What fills a placeholder when the skill is written: an instance id or a site (`${id}`, `${site}`) in a pack, any
// interpolation in a daemon template, sized as the roster of two account ids `identities` lists.
const PACK_VALUE = "x".repeat(16);
const TEMPLATE_VALUE = "x".repeat(40);

interface Described {
    readonly source: string;
    readonly name: string;
    readonly description: string;
}

const packSkills: Described[] = FILES.filter((path) => path.endsWith(`/${SKILL_FILE}`)).map((path) => {
    const parsed = parseSkillFile(readFileSync(path, "utf8"));
    return {
        source: relative(ROOT, path),
        name: parsed.name ?? "",
        description: (parsed.description ?? "").replace(/\$\{(id|site)\}/g, PACK_VALUE),
    };
});

// A skill a daemon module writes from a template literal opening on its frontmatter, as the source spells it, escapes undone.
const TEMPLATE_FRONTMATTER = /`---\nname: ([^\n]+)\ndescription: ([^\n]+)\n---$/gm;
const templateSkills: Described[] = FILES.filter((path) => path.endsWith(".ts") && !/\.(test|testing)\.ts$/.test(path)).flatMap((path) =>
    [...readFileSync(path, "utf8").matchAll(TEMPLATE_FRONTMATTER)].map((match) => ({
        source: relative(ROOT, path),
        name: match[1] ?? "",
        description: (match[2] ?? "").replace(/\\`/g, "`").replace(/\$\{[^}]+\}/g, TEMPLATE_VALUE),
    })),
);

test("every skill this repository writes says what it does and when, within the skills list's line", () => {
    const skills = [...packSkills, ...templateSkills];
    // The walk found what it is meant to: the seeded guide, an extension's pack, a computer's, and daemon templates.
    expect(skills.map((skill) => skill.name)).toEqual(expect.arrayContaining(["intentic", "capabilities", "slack", "linux", "windows", "lsp", "approvals", "identities", "fileq"]));
    const over = skills.filter((skill) => skill.description.length > SKILL_DESCRIPTION_MAX).map(({ source, name, description }) => ({ source, name, length: description.length }));
    expect(over).toEqual([]);
    expect(skills.filter((skill) => skill.description === "").map((skill) => skill.source)).toEqual([]);
});

// The owner's computers are described once, in what `mcp__reach__devices` answers (devices-on-demand.ts): a computer's own
// skill line names it and says when to read it, without restating its tools.
test("a computer's skill line names the computer and when to read it, and leaves its tools to the reach loader", () => {
    for (const name of ["linux", "windows"]) {
        const description = packSkills.find((skill) => skill.name === name)?.description ?? "";
        expect(description).toContain(PACK_VALUE);
        expect(description).toContain("before your first action on it");
        expect(description).not.toContain("run commands");
    }
});

// An account skill's line ends with its accounts (account-skills.ts), which are the owner's data rather than words held
// to the cap above, so that tail is kept to two ids and a count however many accounts a site has.
test("an account skill's line names two of its accounts and counts the rest", () => {
    const ids = ["reddit-radarsuspam", "reddit-radarsuspam2", "reddit-radarsuspam3", "reddit-radarsuspam4", "reddit-radarsuspam5"];
    expect(rosterSummary(ids)).toBe("reddit-radarsuspam, reddit-radarsuspam2 and 3 more");
    expect(rosterSummary(ids.slice(0, 2))).toBe("reddit-radarsuspam, reddit-radarsuspam2");
});
